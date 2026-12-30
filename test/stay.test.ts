import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { addStaff, booking, createHotel, createWorld, type Hotel, type World } from './helpers.ts';

let w: World, h: Hotel, n = 0;
const at = (date: string) => { w.clock.now = new Date(`${date}T03:00:00Z`); };
before(async () => { w = await createWorld('stay'); });
after(() => w?.close());
beforeEach(async () => { at('2027-03-01'); h = await createHotel(w, `hotel-${++n}`); });

const post = (path: string, body: unknown = {}) => w.ok(h.token, 'POST', h.base + path, body);
const fails = async (method: string, path: string, body: unknown, code: string) => {
  const r = await w.call(h.token, method, h.base + path, body);
  assert.equal(r.body.error?.code, code, JSON.stringify(r.body));
  return r.body.error;
};
const available = async (date: string, to: string) =>
  (await w.ok(h.token, 'GET', `${h.base}/inventory?from=${date}&to=${to}`)).map((d: any) => d.available);

test('satu hari penuh resepsionis: booking, check-in, layanan, tutup hari, bayar, check-out, invoice', async () => {
  const rec = await addStaff(w, h, 'receptionist', `rec${n}@contoh.test`);
  const call = (m: string, p: string, b?: unknown) => w.ok(rec, m, h.base + p, b);
  const offers = await call('GET', '/availability?arrival=2027-03-01&departure=2027-03-03&adults=3');
  assert.deepEqual([offers[0].available, offers[0].total], [2, 1_452_000]); // (500rb + 100rb) x 1,21 x 2 malam

  const r = await call('POST', '/reservations', booking(h, '2027-03-01', '2027-03-03'));
  const rr = r.rooms[0].id;
  await call('POST', `/reservations/${r.id}/payments`, { amount: 300_000, method: 'qris', isDeposit: true });
  await fails('POST', `/reservation-rooms/${rr}/check-in`, {}, 'room_not_assigned');
  await call('POST', `/reservation-rooms/${rr}/check-in`, { roomId: h.rooms[0]!.id });
  assert.equal((await call('GET', '/today')).inHouse.length, 1);
  await call('POST', `/reservations/${r.id}/charges`, { category: 'laundry', description: 'Cuci baju', unitPrice: 20_000, quantity: 2 });

  at('2027-03-02');
  assert.equal((await call('POST', '/night-audit')).postedNights, 1);
  assert.equal((await call('POST', '/night-audit')).postedNights, 0);
  const folio = await call('GET', `/reservations/${r.id}/folio`);
  assert.equal(folio.balance, 605_000 + 48_400 - 300_000);
  assert.equal(folio.estimatedFinalBalance, 2 * 605_000 + 48_400 - 300_000);

  at('2027-03-03');
  const err = await fails('POST', `/reservation-rooms/${rr}/check-out`, {}, 'balance_not_zero');
  assert.equal(err.details.balance, folio.estimatedFinalBalance);
  await call('POST', `/reservations/${r.id}/payments`, { amount: err.details.balance, method: 'card' });
  await fails('POST', `/reservations/${r.id}/invoice`, undefined, 'stay_not_finished');
  const out = await call('POST', `/reservation-rooms/${rr}/check-out`, {});
  assert.deepEqual([out.rooms[0].status, out.balance], ['checked_out', 0]);
  const board = await call('GET', '/housekeeping');
  assert.equal(board.find((x: any) => x.id === h.rooms[0]!.id).housekeepingStatus, 'dirty');

  const inv = await call('POST', `/reservations/${r.id}/invoice`);
  assert.equal(inv.number, 'INV-2027-00001');
  assert.equal(inv.snapshot.totalCharges, 1_258_400);
  await fails('POST', `/reservations/${r.id}/payments`, { amount: 1, method: 'cash' }, 'folio_locked');
});

test('kamar terakhir: 10 booking bersamaan, hanya 2 kamar yang terjual', async () => {
  const results = await Promise.all(Array.from({ length: 10 }, () =>
    w.call(h.token, 'POST', `${h.base}/reservations`, booking(h, '2027-03-05', '2027-03-08'))));
  assert.equal(results.filter((r) => r.status === 200).length, 2);
  assert.ok(results.filter((r) => r.status !== 200).every((r) => r.body.error.code === 'no_availability'));
  assert.deepEqual(await available('2027-03-04', '2027-03-09'), [2, 0, 0, 0, 2]);
});

test('satu nomor kamar tidak bisa dipilih dua reservasi secara bersamaan', async () => {
  const room = { roomId: h.rooms[0]!.id };
  const rs = await Promise.all([1, 2].map(() => w.call(h.token, 'POST', `${h.base}/reservations`, booking(h, '2027-03-05', '2027-03-06', room))));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
  // Pergantian tamu di hari yang sama tetap boleh
  await post('/reservations', booking(h, '2027-03-06', '2027-03-07', room));
});

test('overbooking hanya lewat manajer dan diberi tanda', async () => {
  for (let i = 0; i < 2; i++) await post('/reservations', booking(h, '2027-03-05', '2027-03-06'));
  await fails('POST', '/reservations', booking(h, '2027-03-05', '2027-03-06'), 'no_availability');
  const r = await post('/reservations', booking(h, '2027-03-05', '2027-03-06', {}, { allowOverbooking: true }));
  assert.equal(r.overbooked, true);
  assert.deepEqual(await available('2027-03-05', '2027-03-06'), [-1]);
});

test('batal dan no-show mengembalikan stok', async () => {
  const a = await post('/reservations', booking(h, '2027-03-01', '2027-03-03', { roomId: h.rooms[0]!.id }));
  const b = await post('/reservations', booking(h, '2027-03-01', '2027-03-03'));
  assert.deepEqual(await available('2027-03-01', '2027-03-03'), [0, 0]);
  const c = await post(`/reservations/${a.id}/cancel`, { reason: 'Tamu sakit', fee: 100_000 });
  assert.deepEqual([c.rooms[0].status, c.balance], ['cancelled', 100_000]);
  await post(`/reservation-rooms/${b.rooms[0].id}/no-show`);
  assert.deepEqual(await available('2027-03-01', '2027-03-03'), [2, 2]);
  await fails('POST', `/reservations/${a.id}/cancel`, { reason: 'Lagi' }, 'invalid_status');
});

test('kamar rusak mengurangi stok dan bisa dibuka lagi', async () => {
  const b = await post('/room-blocks', { roomId: h.rooms[0]!.id, from: '2027-03-02', to: '2027-03-04', reason: 'AC mati' });
  assert.deepEqual(await available('2027-03-01', '2027-03-05'), [2, 1, 1, 2]);
  await fails('POST', '/reservations', booking(h, '2027-03-03', '2027-03-05', { roomId: h.rooms[0]!.id }), 'room_occupied');
  await w.ok(h.token, 'DELETE', `${h.base}/room-blocks/${b.id}`);
  assert.deepEqual(await available('2027-03-01', '2027-03-05'), [2, 2, 2, 2]);
});

test('harga per tanggal, hari tertentu, dan aturan jual', async () => {
  const put = (b: object) => w.ok(h.token, 'PUT', `${h.base}/rates`, { ratePlanIds: [h.planId], from: '2027-03-01', to: '2027-03-31', ...b });
  assert.equal((await put({ weekdays: [6], price: 800_000 })).updatedDays, 4);
  await put({ from: '2027-03-06', to: '2027-03-06', minStay: 2 }); // Sabtu; harganya tidak ikut berubah
  const r = await post('/reservations', booking(h, '2027-03-06', '2027-03-08'));
  assert.deepEqual(r.rooms[0].nights.map((x: any) => x.price), [800_000, 500_000]);
  const err = await fails('POST', '/reservations', booking(h, '2027-03-06', '2027-03-07'), 'restricted');
  assert.deepEqual(err.details.restrictions, ['min_stay']);
  await put({ from: '2027-03-10', to: '2027-03-10', stopSell: true });
  await fails('POST', '/reservations', booking(h, '2027-03-09', '2027-03-11'), 'restricted');
  await put({ from: '2027-03-15', to: '2027-03-15', closedToDeparture: true });
  await fails('POST', '/reservations', booking(h, '2027-03-14', '2027-03-15'), 'restricted');
  await post('/reservations', booking(h, '2027-03-14', '2027-03-16'));
});

test('perpanjang memakai harga baru untuk malam tambahan dan memeriksa stok', async () => {
  const r = await post('/reservations', booking(h, '2027-03-01', '2027-03-02', { roomId: h.rooms[0]!.id }));
  const rr = r.rooms[0].id;
  await w.ok(h.token, 'PATCH', `${h.base}/rate-plans/${h.planId}`, { basePrice: 700_000 });
  const x = await w.ok(h.token, 'PUT', `${h.base}/reservation-rooms/${rr}/stay`, { arrival: '2027-03-01', departure: '2027-03-03' });
  assert.deepEqual(x.rooms[0].nights.map((d: any) => d.price), [500_000, 700_000]);
  assert.equal(x.rooms[0].assignments[0].to, '2027-03-03');
  for (let i = 0; i < 2; i++) await post('/reservations', booking(h, '2027-03-03', '2027-03-04'));
  await fails('PUT', `/reservation-rooms/${rr}/stay`, { arrival: '2027-03-01', departure: '2027-03-04' }, 'no_availability');
  const y = await w.ok(h.token, 'PUT', `${h.base}/reservation-rooms/${rr}/stay`, { arrival: '2027-03-01', departure: '2027-03-02' });
  assert.equal(y.rooms[0].nights.length, 1);
  assert.deepEqual(await available('2027-03-01', '2027-03-04'), [1, 2, 0]);
});

test('pindah kamar ke tipe lain di tengah menginap memindahkan stok', async () => {
  const suite = await post('/room-types', { code: 'STE', name: 'Suite' });
  const [s] = await post('/rooms', { rooms: [{ roomTypeId: suite.id, number: '301' }] });
  const r = await post('/reservations', booking(h, '2027-03-01', '2027-03-04'));
  const rr = r.rooms[0].id;
  await post(`/reservation-rooms/${rr}/check-in`, { roomId: h.rooms[0]!.id });
  at('2027-03-02');
  const m = await w.ok(h.token, 'PUT', `${h.base}/reservation-rooms/${rr}/room`, { roomId: s.id });
  assert.deepEqual(m.rooms[0].assignments.map((a: any) => [a.number, a.from, a.to]), [['101', '2027-03-01', '2027-03-02'], ['301', '2027-03-02', '2027-03-04']]);
  const inv = await w.ok(h.token, 'GET', `${h.base}/inventory?from=2027-03-02&to=2027-03-04`);
  const of = (t: string) => inv.filter((d: any) => d.roomTypeId === t).map((d: any) => d.available);
  assert.deepEqual([of(h.typeId), of(suite.id)], [[2, 2], [0, 0]]);
});

test('pulang lebih awal melepas sisa malam; kamar kotor dan tamu lama menahan check-in', async () => {
  const room = h.rooms[0]!.id;
  const a = await post('/reservations', booking(h, '2027-03-01', '2027-03-04', { roomId: room }));
  await post(`/reservation-rooms/${a.rooms[0].id}/check-in`);
  at('2027-03-02');
  await post(`/reservations/${a.id}/payments`, { amount: 605_000, method: 'cash' });
  await post(`/reservation-rooms/${a.rooms[0].id}/check-out`);
  assert.deepEqual(await available('2027-03-02', '2027-03-04'), [2, 2]);
  const b = await post('/reservations', booking(h, '2027-03-02', '2027-03-03', { roomId: room }));
  await fails('POST', `/reservation-rooms/${b.rooms[0].id}/check-in`, {}, 'room_dirty');
  await w.ok(h.token, 'PUT', `${h.base}/rooms/${room}/housekeeping-status`, { status: 'clean' });
  await post(`/reservation-rooms/${b.rooms[0].id}/check-in`);
  at('2027-03-03');
  const c = await post('/reservations', booking(h, '2027-03-03', '2027-03-04', { roomId: room }));
  await fails('POST', `/reservation-rooms/${c.rooms[0].id}/check-in`, { allowDirty: true }, 'previous_guest_in_house');
});

test('datang dan pulang di hari yang sama tetap ditagih satu malam', async () => {
  const a = await post('/reservations', booking(h, '2027-03-01', '2027-03-02', { roomId: h.rooms[0]!.id }));
  await post(`/reservation-rooms/${a.rooms[0].id}/check-in`);
  const err = await fails('POST', `/reservation-rooms/${a.rooms[0].id}/check-out`, {}, 'balance_not_zero');
  assert.equal(err.details.balance, 605_000);
  await post(`/reservations/${a.id}/payments`, { amount: 605_000, method: 'cash' });
  await post(`/reservation-rooms/${a.rooms[0].id}/check-out`);
  assert.deepEqual(await available('2027-03-01', '2027-03-02'), [2]);
});

test('tagihan yang dibatalkan tidak muncul lagi saat tutup hari; refund dibatasi', async () => {
  const r = await post('/reservations', booking(h, '2027-03-01', '2027-03-03', { roomId: h.rooms[0]!.id }));
  await post(`/reservation-rooms/${r.rooms[0].id}/check-in`);
  at('2027-03-02');
  await post('/night-audit');
  const { entries } = await w.ok(h.token, 'GET', `${h.base}/reservations/${r.id}/folio`);
  await post(`/folio-entries/${entries[0].id}/void`, { reason: 'Komplimen' });
  assert.equal((await post('/night-audit')).postedNights, 0);
  await post(`/reservations/${r.id}/payments`, { amount: 100_000, method: 'cash' });
  await fails('POST', `/reservations/${r.id}/refunds`, { amount: 100_001, method: 'cash' }, 'refund_too_large');
  await post(`/reservations/${r.id}/refunds`, { amount: 100_000, method: 'cash' });
  assert.equal((await w.ok(h.token, 'GET', `${h.base}/reservations/${r.id}/folio`)).balance, 0);
});

test('Idempotency-Key: permintaan kembar hanya membuat satu reservasi', async () => {
  const body = booking(h, '2027-03-05', '2027-03-06');
  const headers = { 'idempotency-key': 'kunci-unik-123' };
  const rs = await Promise.all([1, 2, 3].map(() => w.ok(h.token, 'POST', `${h.base}/reservations`, body, headers)));
  assert.equal(new Set(rs.map((r) => r.id)).size, 1);
  assert.deepEqual(await available('2027-03-05', '2027-03-06'), [1]);
  const other = await w.call(h.token, 'POST', `${h.base}/reservations`, booking(h, '2027-03-06', '2027-03-07'), headers);
  assert.equal(other.status, 422);
});
