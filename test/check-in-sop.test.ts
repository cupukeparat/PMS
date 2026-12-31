import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { addStaff, booking, createHotel, createWorld, type Hotel, type World } from './helpers.ts';

let w: World, h: Hotel, rec: string, n = 0;
before(async () => { w = await createWorld('check_in_sop'); });
after(() => w?.close());
beforeEach(async () => { h = await createHotel(w, `sop-${++n}`, 2, true); rec = await addStaff(w, h, 'receptionist', `rec-sop${n}@contoh.test`); });

const post = (path: string, body: unknown = {}) => w.ok(rec, 'POST', h.base + path, body);
const fails = async (path: string, body: unknown, code: string) => {
  const r = await w.call(rec, 'POST', h.base + path, body);
  assert.equal(r.body.error?.code, code, JSON.stringify(r.body));
};
const arrive = async (i = 0) => {
  const r = await post('/reservations', booking(h, '2027-03-01', '2027-03-02', { roomId: h.rooms[i]!.id }));
  return { id: r.id as string, rr: `/reservation-rooms/${r.rooms[0].id}` };
};
const identity = { name: 'budi', idType: 'KTP', idNumber: '3171 2345 6789 0001' };
const required = async () => (await w.ok(rec, 'GET', `${h.base}/check-in-sop`)).steps.filter((s: any) => s.required).map((s: any) => s.id);

test('SOP bawaan: identitas, jawaban titip kartu, dan langkah wajib harus lengkap', async () => {
  const { id, rr } = await arrive();
  const stepsDone = await required();
  assert.ok(stepsDone.length);
  await fails(`${rr}/check-in`, { stepsDone, cardHeld: false }, 'identity_required');
  await fails(`${rr}/check-in`, { stepsDone, identity }, 'card_answer_required');
  await fails(`${rr}/check-in`, { identity, cardHeld: true }, 'sop_incomplete');
  assert.equal((await w.call(rec, 'POST', `${h.base}${rr}/check-in`, { stepsDone, cardHeld: true, identity: { ...identity, idNumber: '123' } })).status, 400);
  assert.equal((await w.ok(rec, 'GET', `${h.base}/reservations/${id}`)).rooms[0].status, 'confirmed');

  const r = await post(`${rr}/check-in`, { stepsDone, cardHeld: true, identity });
  assert.deepEqual([r.rooms[0].checkIn.idNumber, r.rooms[0].checkIn.cardHeld, r.guest.idNumber], ['3171234567890001', true, '3171234567890001']);
  assert.equal(r.rooms[0].checkIn.steps.filter((s: any) => s.done).length, stepsDone.length);
  assert.equal((await w.ok(rec, 'GET', `${h.base}/today`)).heldCards[0].idType, 'KTP');
  // Nomor identitas tidak ikut masuk riwayat atau halaman satpam.
  const guard = await addStaff(w, h, 'security', `satpam${n}@contoh.test`);
  for (const body of [await w.ok(h.token, 'GET', `${h.base}/audit-log`), await w.ok(guard, 'GET', `${h.base}/gate`)])
    assert.ok(!JSON.stringify(body).includes('3171234567890001'));
  assert.equal((await w.call(guard, 'GET', `${h.base}/reservations/${id}`)).status, 403);
});

test('kartu titipan ditanyakan saat check-out dan bisa dikembalikan sesudahnya', async () => {
  const stepsDone = await required();
  const a = await arrive(0), b = await arrive(1);
  for (const x of [a, b]) {
    await post(`${x.rr}/check-in`, { stepsDone, cardHeld: true, identity });
    await post(`/reservations/${x.id}/payments`, { amount: 605_000, method: 'cash' });
    await fails(`${x.rr}/check-out`, {}, 'card_held');
  }
  assert.ok((await post(`${a.rr}/check-out`, { cardReturned: true })).rooms[0].checkIn.cardReturnedAt);
  await fails(`${a.rr}/card-return`, undefined, 'no_card_held');
  await post(`${b.rr}/check-out`, { cardReturned: false });
  const held = async () => (await w.ok(rec, 'GET', `${h.base}/today`)).heldCards.map((x: any) => [x.reservationId, x.status]);
  assert.deepEqual(await held(), [[b.id, 'checked_out']]);
  await post(`${b.rr}/card-return`, undefined);
  assert.deepEqual(await held(), []);
});

test('Owner mengubah SOP; resepsionis tidak bisa; data pemesan tidak tertimpa tamu lain', async () => {
  const sop = { identityRequired: true, cardDeposit: 'required', steps: [{ id: 'x', text: 'Beri minuman selamat datang', required: false }] };
  assert.equal((await w.call(rec, 'PUT', `${h.base}/check-in-sop`, sop)).status, 403);
  await w.ok(h.token, 'PUT', `${h.base}/check-in-sop`, sop);
  const { rr } = await arrive();
  const other = { name: 'Sari', idType: 'Paspor', idNumber: 'C1234567' };
  await fails(`${rr}/check-in`, { identity: other, cardHeld: false }, 'card_required');
  const r = await post(`${rr}/check-in`, { identity: other, cardHeld: true });
  assert.deepEqual([r.rooms[0].checkIn.guestName, r.guest.idNumber, r.rooms[0].checkIn.steps[0].done], ['Sari', null, false]);
});
