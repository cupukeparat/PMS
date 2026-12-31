import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { addStaff, booking, createHotel, createWorld, type Hotel, type World } from './helpers.ts';

let w: World, a: Hotel, b: Hotel;
const jpeg = (n = 1) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20, n)]).toString('base64');
const token = () => randomBytes(32).toString('base64url');
const profile = { published: true, category: 'kota', summary: 'Dekat stasiun', description: 'Hotel kecil.', freeCancelDays: 2 };
async function publish(h: Hotel, slug: string, city: string, extra: object = {}) {
  await w.ok(h.token, 'PATCH', h.base, { city, address: 'Jl. Contoh 1', phone: '021 555 0101' });
  await w.ok(h.token, 'POST', `${h.base}/listing/photos`, { image: jpeg(), thumb: jpeg(2) });
  return w.ok(h.token, 'PUT', `${h.base}/listing`, { ...profile, slug, ...extra });
}
const get = (path: string) => w.ok(null as never, 'GET', `/v1/public${path}`);
const order = (h: Hotel, extra: object = {}) => ({ token: token(), ratePlanId: h.planId, arrival: '2027-03-10', departure: '2027-03-12', adults: 2, children: 0, rooms: 1,
  guest: { name: 'Sari', phone: '0812 555 0101', email: 'sari@contoh.test' }, payment: 'hotel', expectedTotal: 1_210_000, ...extra });
const book = (slug: string, body: object) => w.call(null, 'POST', `/v1/public/hotels/${slug}/bookings`, body);
const view = (t: string) => w.call(null, 'POST', '/v1/public/bookings/view', { token: t });

before(async () => { w = await createWorld('public'); a = await createHotel(w, 'hotel-a'); b = await createHotel(w, 'hotel-b'); });
after(() => w?.close());

test('hotel baru tampil setelah profilnya lengkap dan dinyalakan', async () => {
  assert.deepEqual(await get('/hotels'), { cities: [], hotels: [] });
  const early = await w.call(a.token, 'PUT', `${a.base}/listing`, { ...profile, slug: 'hotel-a' });
  assert.equal(early.body.error.code, 'listing_incomplete');
  await w.ok(a.token, 'PUT', `${a.base}/listing`, { ...profile, slug: 'hotel-a', published: false });
  assert.equal((await w.call(null, 'GET', '/v1/public/hotels/hotel-a')).status, 404);
  assert.deepEqual((await publish(a, 'hotel-a', 'Bandung')).missing, []);
  await publish(b, 'hotel-b', 'Malang');
  assert.equal((await w.call(b.token, 'PUT', `${b.base}/listing`, { ...profile, slug: 'hotel-a' })).body.error.code, 'slug_taken');
  assert.deepEqual((await get('/hotels')).cities, ['Bandung', 'Malang']);
  assert.deepEqual((await get('/hotels?city=bandung')).hotels.map((h: any) => h.slug), ['hotel-a']);
});

test('halaman publik tidak membocorkan data internal', async () => {
  const text = JSON.stringify([await get('/hotels'), await get('/hotels/hotel-a?arrival=2027-03-10&departure=2027-03-12')]);
  for (const secret of [a.orgId, 'hotel-a@contoh.test', 'channelBuffer', 'orgId']) assert.ok(!text.includes(secret), secret);
});

test('foto diperiksa isinya dan bisa dibuka tanpa login', async () => {
  const bad = await w.call(a.token, 'POST', `${a.base}/listing/photos`, { image: Buffer.from('<svg onload=alert(1)>').toString('base64'), thumb: jpeg() });
  assert.equal(bad.body.error.code, 'not_an_image');
  const [url] = (await get('/hotels?city=bandung')).hotels[0].photos;
  const res = await w.app.inject({ url });
  assert.equal(res.headers['content-type'], 'image/jpeg'); assert.equal(res.rawPayload.toString('base64'), jpeg());
  assert.equal((await w.app.inject({ url: `${url}?size=thumb` })).rawPayload.toString('base64'), jpeg(2));
  assert.equal((await w.call(null, 'GET', url.replace(a.id, b.id))).status, 404);
  assert.equal((await w.call(a.token, 'DELETE', `${a.base}/listing/photos/${url.split('/').pop()}`)).body.error.code, 'last_photo');
  const rec = await addStaff(w, a, 'receptionist', 'rec@contoh.test');
  assert.equal((await w.call(rec, 'GET', `${a.base}/listing`)).status, 403);
});

test('fasilitas hotel dan kamar, termasuk isian bebas, tampil di situs', async () => {
  const [t] = await w.ok(a.token, 'GET', `${a.base}/room-types`);
  assert.equal((await w.call(a.token, 'PUT', `${a.base}/facilities`, { facilities: ['helipad'] })).body.error.code, 'unknown_facility');
  await w.ok(a.token, 'PUT', `${a.base}/facilities`, { facilities: ['wifi', 'kolam', 'wifi'], other: ['Kolam pancing', 'kolam pancing'] });
  await w.ok(a.token, 'PUT', `${a.base}/facilities/${t.id}`, { facilities: ['ac', 'wifi'], other: ['Radio antik'] });
  assert.equal((await w.call(b.token, 'PUT', `${b.base}/facilities/${t.id}`, { facilities: [] })).status, 404);
  const h = await get('/hotels/hotel-a');
  assert.deepEqual(h.facilities.sort(), ['ac', 'kolam', 'wifi']);
  assert.deepEqual(h.facilityGroups.at(-1), { title: 'Lainnya', items: [{ key: null, label: 'Kolam pancing' }] });
  assert.deepEqual(h.rooms.find((r: any) => r.id === t.id).facilityGroups.flatMap((g: any) => g.items.map((i: any) => i.label)), ['AC', 'Wi-Fi di kamar', 'Radio antik']);
  const saved = await w.ok(a.token, 'GET', `${a.base}/facilities`);
  assert.deepEqual(saved.hotel, { facilities: ['wifi', 'kolam'], other: ['Kolam pancing'] });
});

test('foto dibatasi ukuran dan jumlahnya', async () => {
  const [t] = await w.ok(b.token, 'GET', `${b.base}/room-types`), url = `${b.base}/listing/photos`;
  const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600_001)]).toString('base64');
  assert.equal((await w.call(b.token, 'POST', url, { image: big, thumb: jpeg() })).status, 400);
  const sent = await Promise.all(Array.from({ length: 12 }, () => w.call(b.token, 'POST', url, { roomTypeId: t.id, image: jpeg(), thumb: jpeg() })));
  assert.equal(sent.filter((r) => r.status < 300).length, 10);
  assert.equal(sent.find((r) => r.status === 409)!.body.error.code, 'too_many_photos');
  await w.ok(b.token, 'POST', url, { image: jpeg(), thumb: jpeg() }); // batas foto hotel terpisah
});

test('harga situs sama dengan tagihan di PMS, dan pesanan masuk ke hotel yang benar', async () => {
  const { offers } = await get('/hotels/hotel-a?arrival=2027-03-10&departure=2027-03-12&adults=5&rooms=2');
  // Kamar 3 + 2 dewasa: (600.000 + 500.000) x 1,21 x 2 malam
  assert.equal(offers[0].total, 2_662_000);
  const o = order(a, { adults: 5, rooms: 2, expectedTotal: 2_662_000 }), r = await book('hotel-a', o);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.freeCancelUntil, '2027-03-08'); assert.equal(r.body.canCancel, true);
  const [row] = await w.ok(a.token, 'GET', `${a.base}/reservations?search=${r.body.code}`);
  const folio = await w.ok(a.token, 'GET', `${a.base}/reservations/${row.reservationId}/folio`);
  assert.equal(folio.estimatedFinalBalance, 2_662_000);
  assert.equal((await w.ok(b.token, 'GET', `${b.base}/reservations`)).length, 0);
  assert.equal((await w.ok(a.token, 'GET', `${a.base}/today`)).newWebBookings.length, 2);
  // Stok habis: tidak ditawarkan dan tidak bisa dipesan
  assert.equal((await get('/hotels/hotel-a?arrival=2027-03-11&departure=2027-03-12')).offers[0].problem, 'sold_out');
  assert.equal((await book('hotel-a', order(a))).body.error.code, 'not_available');

  assert.equal((await view(o.token)).body.code, r.body.code);
  assert.equal((await view(token())).status, 404);
  const cancelled = await w.call(null, 'POST', '/v1/public/bookings/cancel', { token: o.token });
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal((await w.call(null, 'POST', '/v1/public/bookings/cancel', { token: o.token })).body.error.code, 'cannot_cancel');
  assert.equal((await get('/hotels/hotel-a?arrival=2027-03-11&departure=2027-03-12')).offers[0].left, 2);
});

test('kamar terakhir hanya terjual sekali, dan permintaan ulang tidak menggandakan pesanan', async () => {
  const same = order(a), dates = { arrival: '2027-04-01', departure: '2027-04-03' };
  const twice = await Promise.all([1, 2, 3].map(() => book('hotel-a', { ...same, ...dates })));
  assert.equal(new Set(twice.map((r) => r.body.code)).size, 1, JSON.stringify(twice.map((r) => r.body)));
  const race = await Promise.all([1, 2, 3, 4].map(() => book('hotel-a', order(a, dates))));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409, 409, 409]);
});

test('harga berubah, stok cadangan, dan aturan jual dihormati', async () => {
  await w.ok(a.token, 'PUT', `${a.base}/rates`, { ratePlanIds: [a.planId], from: '2027-05-01', to: '2027-05-01', price: 700_000, minStay: 2 });
  const d = { arrival: '2027-05-01', departure: '2027-05-03' };
  const changed = await book('hotel-a', order(a, d));
  assert.equal(changed.body.error.code, 'price_changed'); assert.equal(changed.body.error.details.total, 1_452_000);
  const short = await get('/hotels/hotel-a?arrival=2027-05-01&departure=2027-05-02');
  assert.equal(short.offers[0].problem, 'min_stay'); assert.equal(short.best, null);
  await w.ok(a.token, 'PATCH', `${a.base}/room-types/${a.typeId}`, { channelBuffer: 2 });
  assert.equal((await book('hotel-a', order(a, { arrival: '2027-06-01', departure: '2027-06-03' }))).body.error.code, 'not_available');
  await w.ok(a.token, 'POST', `${a.base}/reservations`, booking(a, '2027-06-01', '2027-06-03')); // staf tetap bisa memakai cadangan
  await w.ok(a.token, 'PATCH', `${a.base}/room-types/${a.typeId}`, { channelBuffer: 0 });
});

test('masukan yang tidak wajar ditolak', async () => {
  for (const extra of [{ arrival: '2027-02-27' }, { departure: '2027-03-10' }, { rooms: 3 }, { token: 'pendek' }, { payment: 'online' }, { guest: { name: 'X', phone: '1', email: 'x' } }, { departure: '2027-06-10' }])
    assert.ok([400, 409].includes((await book('hotel-a', order(a, extra))).status), JSON.stringify(extra));
  assert.equal((await book('hotel-a', order(b))).body.error.code, 'invalid_rate_plan');
});

test('batas batal, hotel ditutup, dan perusahaan dinonaktifkan', async () => {
  const o = order(b, { arrival: '2027-03-02', departure: '2027-03-03', expectedTotal: 605_000 }), r = await book('hotel-b', o);
  assert.equal(r.body.freeCancelUntil, '2027-02-28');
  assert.equal((await w.call(null, 'POST', '/v1/public/bookings/cancel', { token: o.token })).body.error.code, 'cannot_cancel');
  await w.ok(b.token, 'PUT', `${b.base}/listing`, { ...profile, slug: 'hotel-b', published: false });
  assert.equal((await book('hotel-b', order(b))).status, 404);
  assert.equal((await view(o.token)).body.hotel.slug, null); // pesanan lama tetap bisa dibuka
  await w.admin.query('update organizations set suspended_at = now() where id = $1', [a.orgId]);
  assert.deepEqual((await get('/hotels')).hotels, []);
  assert.equal((await w.call(null, 'GET', '/v1/public/hotels/hotel-a')).status, 404);
});
