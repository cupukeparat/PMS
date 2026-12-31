import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addStaff, booking, createHotel, createWorld, type Hotel, type World } from './helpers.ts';

let w: World, h: Hotel;
before(async () => { w = await createWorld('revenue'); h = await createHotel(w, 'hotel-r'); });
after(() => w?.close());

test('pendapatan: hanya tagihan aktif, sebelum pajak, dalam rentang; tertutup untuk resepsionis', async () => {
  const r = await w.ok(h.token, 'POST', `${h.base}/reservations`, booking(h, '2027-03-01', '2027-03-02'));
  const charge = (unitPrice: number) => w.ok(h.token, 'POST', `${h.base}/reservations/${r.id}/charges`, { category: 'fnb', description: 'Makan', unitPrice });
  await charge(50_000);
  const wrong = await charge(70_000);
  await w.ok(h.token, 'POST', `${h.base}/folio-entries/${wrong.id}/void`, { reason: 'salah' });
  await w.ok(h.token, 'POST', `${h.base}/reservations/${r.id}/payments`, { amount: 10_000, method: 'cash' });
  await w.ok(h.token, 'POST', `${h.base}/reservation-rooms/${r.rooms[0].id}/check-in`, { roomId: h.rooms[0]!.id });
  w.clock.now = new Date('2027-03-02T03:00:00Z');
  await w.ok(h.token, 'POST', `${h.base}/night-audit`);
  const get = (from: string, to: string) => w.ok(h.token, 'GET', `${h.base}/revenue?from=${from}&to=${to}`);
  assert.deepEqual(await get('2027-03-01', '2027-03-02'), { room: 500_000, other: 50_000, total: 550_000 });
  assert.deepEqual(await get('2027-03-02', '2027-03-03'), { room: 0, other: 0, total: 0 });
  const rec = await addStaff(w, h, 'receptionist', 'rec-r@contoh.test');
  assert.equal((await w.call(rec, 'GET', `${h.base}/revenue?from=2027-03-01&to=2027-03-02`)).status, 403);
});
