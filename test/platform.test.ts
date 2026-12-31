import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createAdmin } from '../src/create-admin.ts';
import { hotelBill } from '../src/pricing.ts';
import { booking, createHotel, createWorld, type Hotel, type World } from './helpers.ts';

let w: World, a: Hotel, admin: string;
const orgs = '/v1/platform/organizations';
before(async () => {
  w = await createWorld('platform');
  w.clock.now = new Date();
  a = await createHotel(w, 'hotel-a', 3);
  const password = await createAdmin(w.adminUrl, 'Bos@contoh.test', 'Bos');
  admin = (await w.ok(null as never, 'POST', '/v1/auth/login', { email: 'bos@contoh.test', password })).token;
});
after(() => w?.close());

test('hanya pengelola yang bisa membuka rute pengelola', async () => {
  assert.equal((await w.call(null, 'GET', orgs)).status, 401);
  for (const [method, url, body] of [['GET', orgs], ['GET', `${orgs}/${a.orgId}`], ['POST', orgs, { organizationName: 'X', ownerEmail: 'x@contoh.test' }],
    ['PATCH', `${orgs}/${a.orgId}`, { suspended: true }], ['POST', `${orgs}/${a.orgId}/owner-invitations`, { email: 'x@contoh.test' }]] as const)
    assert.equal((await w.call(a.token, method, url, body)).status, 403, `${method} ${url}`);
  assert.equal((await w.ok(admin, 'GET', '/v1/me')).isPlatformAdmin, true);
  assert.equal((await w.ok(a.token, 'GET', '/v1/me')).isPlatformAdmin, false);
});

test('aplikasi tidak bisa mengangkat pengelola sendiri', async () => {
  const { user } = await w.ok(a.token, 'GET', '/v1/me');
  await assert.rejects(w.db.tx(async (tx) => {
    await tx.setContext({ platformUserId: user.id });
    await tx.insert('platform_admins', { userId: user.id });
  }), /permission denied/);
});

test('pengelola melihat pemakaian, tetapi tidak data hotel', async () => {
  const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const next = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
  await w.ok(a.token, 'POST', `${a.base}/reservations`, booking(a, day, next));
  const cancelled = await w.ok(a.token, 'POST', `${a.base}/reservations`, booking(a, day, next));
  await w.ok(a.token, 'POST', `${a.base}/reservations/${cancelled.id}/cancel`, { reason: 'batal' });
  const o = (await w.ok(admin, 'GET', orgs)).find((x: any) => x.id === a.orgId);
  assert.deepEqual([o.propertyCount, o.roomCount, o.bookedRooms.length, o.bookedRooms.at(-1).count], [1, 3, 6, 1]);
  assert.equal((await w.call(admin, 'GET', a.base)).status, 404);
  assert.equal((await w.call(admin, 'GET', `${a.base}/reservations`)).status, 404);
  assert.deepEqual((await w.ok(admin, 'GET', '/v1/me')).properties, []);
});

test('harga: hanya pengelola, golongan harus berurutan, dan tagihan mengikuti cara hitung', async () => {
  const url = '/v1/platform/pricing';
  assert.equal((await w.call(a.token, 'GET', url)).status, 403);
  assert.equal((await w.call(a.token, 'PUT', url, {})).status, 400);
  const p = await w.ok(admin, 'GET', url);
  assert.deepEqual([p.tiers.length, p.bookedRoomFee, p.feeBasis], [3, 9000, 'booking']);
  const tiers = [{ name: 'Mini', maxRooms: 2, monthlyFee: 100_000 }, { name: 'Biasa', maxRooms: null, monthlyFee: 200_000 }];
  assert.equal((await w.call(a.token, 'PUT', url, { tiers, bookedRoomFee: 0, feeBasis: 'night' })).status, 403);
  for (const bad of [[], [tiers[0]], [tiers[1], tiers[0]], [tiers[0], tiers[0], tiers[1]]])
    assert.equal((await w.call(admin, 'PUT', url, { tiers: bad, bookedRoomFee: 1, feeBasis: 'night' })).status, 400);

  // Hotel A (3 kamar) punya satu booking aktif dari tes sebelumnya; tambah satu booking 3 malam mulai hari ini.
  const { today } = await w.ok(a.token, 'GET', a.base);
  const end = new Date(Date.parse(today) + 3 * 86_400_000).toISOString().slice(0, 10);
  await w.ok(a.token, 'POST', `${a.base}/reservations`, booking(a, today, end));
  const hotel = async () => (await w.ok(admin, 'GET', `${orgs}/${a.orgId}`)).properties[0];
  await w.ok(admin, 'PUT', url, { tiers, bookedRoomFee: 5000, feeBasis: 'booking' });
  assert.deepEqual((await hotel()).bill, { tier: 'Biasa', subscription: 200_000, usageFee: 10_000, total: 210_000 });
  await w.ok(admin, 'PUT', url, { tiers, bookedRoomFee: 5000, feeBasis: 'night' });
  const h = await hotel();
  const { rows } = await w.admin.query(`select count(*)::int as n from reservation_nights where not released and to_char(date, 'YYYY-MM') = $1`, [h.bookedRooms.at(-1).month]);
  assert.ok(rows[0].n >= 1);
  assert.equal(h.bill.usageFee, rows[0].n * 5000);
  assert.equal((await w.ok(admin, 'GET', orgs)).find((o: any) => o.id === a.orgId).estimatedBill, h.bill.total);
});

test('pelanggan baru: undangan, akun pemilik, lalu hotel pertama', async () => {
  const org = await w.ok(admin, 'POST', orgs, { organizationName: 'Grup Baru', ownerEmail: 'baru@contoh.test' });
  const resent = await w.ok(admin, 'POST', `${orgs}/${org.id}/owner-invitations`, { email: 'baru@contoh.test' });
  const accept = (token: string) => w.call(null, 'POST', '/v1/auth/accept-invitation', { token, name: 'Baru', password: 'rahasia-sekali' });
  assert.equal((await accept(org.invitation.token)).status, 400); // undangan lama hangus
  const { body } = await accept(resent.token);
  await w.ok(body.token, 'POST', '/v1/properties', { organizationId: org.id, name: 'Hotel Baru' });
  const detail = await w.ok(admin, 'GET', `${orgs}/${org.id}`);
  assert.deepEqual([detail.owners[0].email, detail.invitations.length, detail.properties[0].name], ['baru@contoh.test', 0, 'Hotel Baru']);
  assert.equal((await w.call(admin, 'POST', `${orgs}/${org.id}/owner-invitations`, { email: 'baru@contoh.test' })).status, 409);
});

test('pelanggan nonaktif tidak bisa membuka hotelnya sampai diaktifkan lagi', async () => {
  await w.ok(admin, 'PATCH', `${orgs}/${a.orgId}`, { suspended: true });
  assert.equal((await w.call(a.token, 'GET', a.base)).body.error.code, 'organization_suspended');
  assert.equal((await w.call(a.token, 'POST', '/v1/properties', { organizationId: a.orgId, name: 'Y' })).body.error.code, 'organization_suspended');
  assert.equal((await w.ok(a.token, 'GET', '/v1/me')).organizations[0].suspended, true);
  await w.ok(admin, 'PATCH', `${orgs}/${a.orgId}`, { suspended: false });
  await w.ok(a.token, 'GET', a.base);
});

test('batas golongan ikut golongan itu, hotel tanpa kamar belum ditagih', () => {
  const p = { tiers: [{ name: 'K', maxRooms: 19, monthlyFee: 1 }, { name: 'B', maxRooms: null, monthlyFee: 2 }], bookedRoomFee: 10, feeBasis: 'booking' as const };
  const total = (rooms: number) => hotelBill(p, rooms, { bookedRooms: 1, soldNights: 5 }).total;
  assert.deepEqual([total(0), total(19), total(20)], [0, 11, 12]);
});
