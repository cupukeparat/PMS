import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createAdmin } from '../src/create-admin.ts';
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
