import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addStaff, booking, createHotel, createWorld, type Hotel, type World } from './helpers.ts';

let w: World, a: Hotel, b: Hotel;
before(async () => { w = await createWorld('isolation'); a = await createHotel(w, 'hotel-a'); b = await createHotel(w, 'hotel-b'); });
after(() => w?.close());

test('setiap tabel berisi property_id wajib memakai RLS yang dipaksakan', async () => {
  const { rows } = await w.admin.query(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not (c.relrowsecurity and c.relforcerowsecurity)
     order by 1`);
  // users dan sessions milik lintas hotel dan hanya disentuh modul akun.
  assert.deepEqual(rows.map((r) => r.relname), ['schema_migrations', 'sessions', 'users']);
});

test('setiap foreign key antar-tabel hotel ikut membawa property_id', async () => {
  const { rows } = await w.admin.query(
    `select c.conrelid::regclass::text as t, c.conname from pg_constraint c
     where c.contype = 'f' and exists (select 1 from pg_attribute x where x.attrelid = c.confrelid and x.attname = 'property_id')
       and exists (select 1 from pg_attribute x where x.attrelid = c.conrelid and x.attname = 'property_id' and x.attnum = any(c.conkey)) is false`);
  assert.deepEqual(rows, []);
});

test('hotel A ditolak di semua alamat hotel B', async () => {
  const r = await w.ok(b.token, 'POST', `${b.base}/reservations`, booking(b, '2027-03-01', '2027-03-02'));
  for (const path of ['', '/rooms', '/reservations', `/reservations/${r.id}`, `/reservations/${r.id}/folio`, '/today', '/members', '/audit-log'])
    assert.equal((await w.call(a.token, 'GET', b.base + path)).status, 404, path);
  // Memakai alamat hotel sendiri dengan id milik hotel B
  assert.equal((await w.call(a.token, 'GET', `${a.base}/reservations/${r.id}`)).status, 404);
  assert.equal((await w.call(a.token, 'POST', `${a.base}/reservations/${r.id}/payments`, { amount: 1000, method: 'cash' })).status, 404);
  assert.equal((await w.call(a.token, 'PATCH', `${a.base}/room-types/${b.typeId}`, { name: 'X' })).status, 404);
  assert.equal((await w.call(a.token, 'POST', `${a.base}/rooms`, { rooms: [{ roomTypeId: b.typeId, number: '900' }] })).status, 400);
  assert.equal((await w.call(a.token, 'POST', `${a.base}/reservations`, booking(b, '2027-03-01', '2027-03-02'))).status, 400);
  assert.equal((await w.call(a.token, 'POST', `${a.base}/reservations`, { ...booking(a, '2027-03-01', '2027-03-02'), guest: undefined, guestId: r.guest.id })).status, 400);
  assert.deepEqual((await w.ok(a.token, 'GET', '/v1/me')).properties.map((p: any) => p.id), [a.id]);
  assert.equal((await w.call(a.token, 'POST', '/v1/properties', { organizationId: b.orgId, name: 'Penyusup' })).status, 403);
});

test('database sendiri menyembunyikan data tanpa konteks hotel', async () => {
  await w.db.tx(async (tx) => {
    for (const t of ['rooms', 'reservations', 'guests', 'properties', 'memberships', 'organizations'])
      assert.equal((await tx.many(`select * from ${t}`)).length, 0, t);
  });
  await assert.rejects(w.db.tx(async (tx) => {
    await tx.setContext({ propertyId: a.id });
    await tx.insert('guests', { propertyId: b.id, name: 'Penyusup' });
  }), /row-level security/);
});

test('peran staf dibatasi dan akses bisa dicabut seketika', async () => {
  const hk = await addStaff(w, a, 'housekeeping', 'hk@contoh.test');
  const rec = await addStaff(w, a, 'receptionist', 'rec@contoh.test');
  const mgr = await addStaff(w, a, 'manager', 'mgr@contoh.test');
  assert.equal((await w.call(hk, 'GET', `${a.base}/reservations`)).status, 403);
  await w.ok(hk, 'PUT', `${a.base}/rooms/${a.rooms[0]!.id}/housekeeping-status`, { status: 'inspected' });
  assert.equal((await w.call(rec, 'PUT', `${a.base}/rates`, { ratePlanIds: [a.planId], from: '2027-03-01', to: '2027-03-01', price: 1 })).status, 403);
  assert.equal((await w.call(rec, 'POST', `${a.base}/reservations`, booking(a, '2027-03-01', '2027-03-02', { nightlyPrice: 1 }))).status, 403);
  assert.equal((await w.call(mgr, 'POST', `${a.base}/invitations`, { email: 'x@contoh.test', role: 'owner' })).status, 403);
  assert.equal((await w.call(rec, 'GET', b.base)).status, 404);

  const members = await w.ok(a.token, 'GET', `${a.base}/members`);
  const owner = members.find((m: any) => m.role === 'owner');
  assert.equal((await w.call(mgr, 'DELETE', `${a.base}/members/${owner.id}`)).status, 403);
  assert.equal((await w.call(a.token, 'DELETE', `${a.base}/members/${owner.id}`)).status, 400);
  await w.ok(a.token, 'DELETE', `${a.base}/members/${members.find((m: any) => m.email === 'rec@contoh.test').id}`);
  assert.equal((await w.call(rec, 'GET', a.base)).status, 404);
});

test('login, logout, dan undangan sekali pakai', async () => {
  assert.equal((await w.call(null, 'GET', '/v1/me')).status, 401);
  assert.equal((await w.call(null, 'POST', '/v1/auth/login', { email: 'hotel-a@contoh.test', password: 'salah' })).status, 401);
  assert.equal((await w.call(null, 'POST', '/v1/auth/login', { email: 'tidak-ada@contoh.test', password: 'salah' })).status, 401);
  const { token } = await w.ok(null as never, 'POST', '/v1/auth/login', { email: 'HOTEL-A@contoh.test', password: 'rahasia-sekali' });
  await w.ok(token, 'POST', '/v1/auth/logout');
  assert.equal((await w.call(token, 'GET', '/v1/me')).status, 401);
  const inv = await w.ok(a.token, 'POST', `${a.base}/invitations`, { email: 'fin@contoh.test', role: 'finance' });
  const accept = { token: inv.token, name: 'Fin', password: 'rahasia-sekali' };
  await w.ok(null as never, 'POST', '/v1/auth/accept-invitation', accept);
  assert.equal((await w.call(null, 'POST', '/v1/auth/accept-invitation', accept)).status, 400);
});

test('dokumentasi OpenAPI bisa dibuat', async () => {
  const doc = await w.ok(null as never, 'GET', '/docs/json');
  assert.ok(Object.keys(doc.paths).length > 40);
});
