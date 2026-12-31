import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { addStaff, booking, createHotel, createWorld, testConfig, type Hotel, type World } from './helpers.ts';

const TOKEN = 'tokenRahasia-1234';
let w: World, h: Hotel, other: Hotel, mgr: string, fonnte: Server;
let sent: { auth: string; target: string; message: string; countryCode: string }[] = [];
let reply: object | string = { status: true };
const pw = 'rahasia-sekali', next = 'password-baru-1';
before(async () => {
  fonnte = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; }).on('end', () => {
      const f = Object.fromEntries(new URLSearchParams(raw));
      sent.push({ auth: req.headers.authorization!, target: f.target!, message: f.message!, countryCode: f.countryCode! });
      res.end(typeof reply === 'string' ? reply : JSON.stringify(reply));
    });
  });
  await new Promise<void>((ok) => { fonnte.listen(0, '127.0.0.1', ok); });
  w = await createWorld('users', { ...testConfig, fonnteUrl: `http://127.0.0.1:${(fonnte.address() as AddressInfo).port}` });
  h = await createHotel(w, 'hotel-u', 3); other = await createHotel(w, 'hotel-x');
  mgr = await addStaff(w, h, 'manager', 'mgr-u@contoh.test');
});
after(async () => { await w?.close(); fonnte?.close(); });
const login = (email: string, password: string) => w.call(null, 'POST', '/v1/auth/login', { email, password });
const member = async (email: string, hotel = h) => (await w.ok(hotel.token, 'GET', `${hotel.base}/members`)).find((m: any) => m.email === email);
const patch = (token: string, id: string, body: object) => w.call(token, 'PATCH', `${h.base}/members/${id}`, body);
const reset = (token: string, id: string, body: object = {}, hotel = h) => w.call(token, 'POST', `${hotel.base}/members/${id}/password-reset`, body);
const redeem = (token: string, password = next) => w.call(null, 'POST', '/v1/auth/reset-password', { token, password });
const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20)); };

test('token Fonnte: tersimpan terenkripsi, tidak pernah dikembalikan, dan hanya diisi owner', async () => {
  const wa = `${h.base}/whatsapp`;
  const rec = await addStaff(w, h, 'receptionist', 'rec-u@contoh.test');
  assert.equal((await w.call(rec, 'GET', wa)).status, 403);
  assert.equal((await w.call(rec, 'PUT', `${wa}/token`, { token: TOKEN })).status, 403);
  assert.equal((await w.call(other.token, 'GET', wa)).status, 404);
  assert.deepEqual((await w.ok(mgr, 'POST', `${wa}/test`, { phone: '0812-3456-7890' })).sent, false);
  assert.equal(sent.length, 0);
  assert.equal((await w.call(h.token, 'PUT', `${wa}/token`, { token: 'dua token' })).status, 400);
  assert.equal((await w.call(mgr, 'PUT', `${wa}/token`, { token: TOKEN })).status, 403);
  await w.ok(h.token, 'PUT', `${wa}/token`, { token: TOKEN });
  const got = await w.ok(h.token, 'GET', wa);
  assert.deepEqual([got.connected, got.tokenHint], [true, '1234']);
  assert.ok(!JSON.stringify([got, await w.ok(h.token, 'GET', `${h.base}/audit-log`)]).includes(TOKEN));
  const row = (await w.admin.query('select * from whatsapp_settings')).rows[0];
  assert.ok(!row.token_cipher.toString('latin1').includes(TOKEN));

  assert.deepEqual(await w.ok(mgr, 'POST', `${wa}/test`, { phone: '0812-3456-7890' }), { sent: true });
  assert.deepEqual([sent[0]!.auth, sent[0]!.target, sent[0]!.countryCode], [TOKEN, '6281234567890', '0']);
  for (const [answer, text] of [[{ status: false, reason: 'token invalid' }, /Token ditolak/], [{ Status: false, reason: 'insufficient quota' }, /Kuota/], [{ status: false, reason: `aneh ${TOKEN}` }, /aneh \*\*\*/], ['<html>', /tidak bisa dihubungi/]] as const) {
    reply = answer;
    assert.match((await w.ok(mgr, 'POST', `${wa}/test`, { phone: '+6281234567890' })).error, text);
  }
  reply = { status: true };
  assert.equal((await w.ok(mgr, 'GET', wa)).messages.length, 5);
  assert.equal((await w.call(mgr, 'POST', `${wa}/test`, { phone: '0812,0813' })).status, 400);

  // Sandi yang disalin ke hotel lain tidak bisa dibuka di sana.
  await w.admin.query('insert into whatsapp_settings (property_id, token_cipher, token_hint) values ($1,$2,$3)', [other.id, row.token_cipher, 'xxxx']);
  assert.match((await w.ok(other.token, 'POST', `${other.base}/whatsapp/test`, { phone: '081234567890' })).error, /Masukkan ulang/);
  await w.ok(other.token, 'DELETE', `${other.base}/whatsapp/token`);
  assert.equal((await w.ok(h.token, 'GET', wa)).connected, true);
});

test('undangan lewat WhatsApp, dibatalkan, dan undangan lama hangus setelah diterima', async () => {
  sent = [];
  const invite = (body: object, token = mgr) => w.call(token, 'POST', `${h.base}/invitations`, body);
  assert.equal((await invite({ email: 'pos@contoh.test', role: 'security', sendWhatsapp: true })).status, 400);
  const first = (await invite({ email: 'pos@contoh.test', role: 'security', phone: '081311112222', sendWhatsapp: true })).body;
  assert.deepEqual(first.whatsapp, { sent: true });
  assert.equal(first.message, undefined);
  assert.equal(sent[0]!.target, '6281311112222');
  assert.ok(sent[0]!.message.includes(`https://hotelku.contoh.test/#/undangan/${first.token}`));
  assert.equal((await invite({ email: 'a@contoh.test', role: 'manager' })).status, 403);

  const boss = (await invite({ email: 'adm@contoh.test', role: 'manager' }, h.token)).body;
  assert.equal((await w.call(mgr, 'DELETE', `${h.base}/invitations/${boss.id}`)).status, 403);
  await w.ok(h.token, 'DELETE', `${h.base}/invitations/${boss.id}`);
  assert.equal((await w.call(null, 'POST', '/v1/auth/accept-invitation', { token: boss.token, name: 'X', password: pw })).status, 400);

  const second = (await invite({ email: 'pos@contoh.test', role: 'housekeeping' })).body;
  assert.equal((await w.ok(mgr, 'GET', `${h.base}/invitations`)).length, 2);
  await w.ok(null as never, 'POST', '/v1/auth/accept-invitation', { token: first.token, name: 'Pak Pos', password: pw });
  assert.equal((await w.call(null, 'POST', '/v1/auth/accept-invitation', { token: second.token, password: pw })).status, 400);
  assert.deepEqual([(await member('pos@contoh.test')).role, (await member('pos@contoh.test')).phone], ['security', '6281311112222']);
});

test('satpam hanya melihat nama dan kamar tamu hari ini', async () => {
  const guard = (await login('pos@contoh.test', pw)).body.token;
  const mk = async (name: string, from: string, to: string) => w.ok(h.token, 'POST', `${h.base}/reservations`, { ...booking(h, from, to), guest: { name, phone: '0899', email: 't@contoh.test' } });
  await mk('Datang', '2027-03-01', '2027-03-03'); await mk('Besok', '2027-03-02', '2027-03-03');
  const text = await w.ok(guard, 'GET', `${h.base}/gate`);
  assert.deepEqual(text, { date: '2027-03-01', arrivals: [{ guestName: 'Datang', roomNumber: null, done: false }], departures: [] });
  for (const path of ['/today', '/reservations', '/rooms', '/room-types', '/room-blocks?from=2027-03-01&to=2027-03-02', '/housekeeping', '/housekeeping/tasks', '/damage-reports', '/rate-plans', '/taxes', '/rates?from=2027-03-01&to=2027-03-02', '/inventory?from=2027-03-01&to=2027-03-02', '/members', '/invitations', '/whatsapp', '/audit-log'])
    assert.equal((await w.call(guard, 'GET', h.base + path)).status, 403, path);
  assert.equal((await w.ok(guard, 'GET', h.base)).role, 'security');
  const hk = await addStaff(w, h, 'housekeeping', 'hk-u@contoh.test');
  for (const path of ['/gate', '/rate-plans', '/taxes']) assert.equal((await w.call(hk, 'GET', h.base + path)).status, 403, path);
  // Pulang hari ini, lalu sudah check-out
  const r = await mk('Pulang', '2027-03-01', '2027-03-02');
  const rr = r.rooms[0].id;
  await w.ok(h.token, 'POST', `${h.base}/reservation-rooms/${rr}/check-in`, { roomId: h.rooms[0]!.id });
  assert.deepEqual((await w.ok(guard, 'GET', `${h.base}/gate`)).arrivals.find((x: any) => x.guestName === 'Pulang'), { guestName: 'Pulang', roomNumber: '101', done: true });
  w.clock.now = new Date('2027-03-02T03:00:00Z');
  assert.deepEqual((await w.ok(guard, 'GET', `${h.base}/gate`)).departures, [{ guestName: 'Pulang', roomNumber: '101', done: false }]);
  await w.ok(h.token, 'POST', `${h.base}/reservation-rooms/${rr}/check-out`, { allowOpenBalance: true });
  assert.deepEqual((await w.ok(guard, 'GET', `${h.base}/gate`)).departures, [{ guestName: 'Pulang', roomNumber: '101', done: true }]);
  w.clock.now = new Date('2027-03-01T03:00:00Z');
});

test('nonaktif berlaku seketika dan admin tidak bisa mengatur owner atau admin lain', async () => {
  const hk = (await login('hk-u@contoh.test', pw)).body.token;
  const m = await member('hk-u@contoh.test');
  assert.equal((await patch(mgr, m.id, { active: false })).status, 200);
  assert.equal((await w.call(hk, 'GET', `${h.base}/housekeeping/tasks`)).status, 404);
  assert.deepEqual([(await w.ok(hk, 'GET', '/v1/me')).properties, (await w.ok(hk, 'GET', '/v1/me')).organizations], [[], []]);
  assert.equal((await w.ok(mgr, 'GET', `${h.base}/housekeeping/tasks`)).staff.length, 0);
  assert.equal((await w.call(mgr, 'PUT', `${h.base}/housekeeping/assignments`, { assignments: [{ roomId: h.rooms[0]!.id, userId: m.userId }] })).status, 404);
  assert.equal((await reset(mgr, m.id)).status, 403);
  assert.equal((await patch(mgr, m.id, { active: true })).status, 200);
  await w.ok(hk, 'GET', `${h.base}/housekeeping/tasks`);

  const owner = await member('hotel-u@contoh.test'), self = await member('mgr-u@contoh.test');
  for (const body of [{ active: false }, { role: 'security' }, { phone: '0812345678' }]) assert.equal((await patch(mgr, owner.id, body)).status, 403);
  assert.equal((await patch(h.token, owner.id, { active: false })).status, 400);
  assert.equal((await patch(mgr, m.id, { role: 'manager' })).status, 403);
  assert.equal((await patch(mgr, self.id, { active: false })).status, 403);
  assert.equal((await patch(mgr, self.id, { phone: '081200001111' })).status, 200);
  assert.equal((await reset(mgr, owner.id)).status, 403);
  assert.equal((await reset(h.token, owner.id)).status, 403);
  assert.equal((await w.call(mgr, 'DELETE', `${h.base}/members/${owner.id}`)).status, 403);
  assert.equal((await reset(other.token, m.id, {}, other)).status, 404);
});

test('reset password: sekali pakai, mengeluarkan sesi lama, dan tidak bisa mengambil alih akun lintas hotel', async () => {
  const old = (await login('hk-u@contoh.test', pw)).body.token;
  const m = await member('hk-u@contoh.test');
  assert.equal((await reset(mgr, m.id, { sendWhatsapp: true })).body.error.code, 'phone_required');
  await patch(mgr, m.id, { phone: '081399998888' });
  sent = [];
  const first = (await reset(mgr, m.id)).body, second = (await reset(mgr, m.id, { sendWhatsapp: true })).body;
  assert.deepEqual(second.whatsapp, { sent: true });
  assert.ok(sent[0]!.message.includes(`/#/reset/${second.token}`));
  assert.equal((await redeem(first.token)).status, 400);
  assert.equal((await redeem(second.token)).status, 200);
  assert.equal((await redeem(second.token)).status, 400);
  assert.equal((await w.call(old, 'GET', '/v1/me')).status, 401);
  assert.equal((await login('hk-u@contoh.test', pw)).status, 401);
  assert.equal((await login('hk-u@contoh.test', next)).status, 200);

  // Tautan lama mati begitu password diganti sendiri, akun bergabung ke hotel lain, atau perannya naik.
  const a = (await reset(mgr, m.id)).body.token;
  await w.ok((await login('hk-u@contoh.test', next)).body.token, 'POST', '/v1/auth/change-password', { currentPassword: next, newPassword: pw });
  assert.equal((await redeem(a)).status, 400);
  const b = (await reset(mgr, m.id)).body.token;
  await patch(h.token, m.id, { role: 'manager' });
  assert.equal((await redeem(b)).status, 400);
  assert.equal((await reset(mgr, m.id)).status, 403);
  await patch(h.token, m.id, { role: 'housekeeping' });
  const c = (await reset(h.token, m.id)).body.token;
  const inv = await w.ok(other.token, 'POST', `${other.base}/invitations`, { email: 'hk-u@contoh.test', role: 'finance' });
  await w.ok(null as never, 'POST', '/v1/auth/accept-invitation', { token: inv.token, password: pw });
  assert.equal((await redeem(c)).status, 400);
  for (const t of [mgr, h.token]) assert.match((await reset(t, m.id)).body.error.message, /hotel lain/);
  assert.equal((await login('hk-u@contoh.test', pw)).status, 200);

  // Pembuat tautan sudah diberhentikan
  const pos = await member('pos@contoh.test'), d = (await reset(mgr, pos.id)).body.token;
  await patch(h.token, (await member('mgr-u@contoh.test')).id, { active: false });
  assert.equal((await redeem(d)).status, 400);
  await patch(h.token, (await member('mgr-u@contoh.test')).id, { active: true });
});

test('pembagian tugas dikirim sebagai satu pesan, sekali saja, dan bisa dimatikan', async () => {
  const m = await member('hk-u@contoh.test');
  const assign = (i: number, userId: string | null = m.userId) => w.ok(mgr, 'PUT', `${h.base}/housekeeping/assignments`, { assignments: [{ roomId: h.rooms[i]!.id, userId }] });
  sent = [];
  await assign(1); await assign(2);
  await until(() => sent.length > 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.message, /Kamar: 102, 103/);
  assert.ok(!/Datang|Pulang/.test(sent[0]!.message));
  await assign(1); await new Promise((r) => setTimeout(r, 150));
  assert.equal(sent.length, 1);
  await w.ok(mgr, 'PATCH', `${h.base}/whatsapp`, { notifyTasks: false });
  await assign(0); await new Promise((r) => setTimeout(r, 150));
  assert.equal(sent.length, 1);
});

test('lupa password: ke WhatsApp yang terdaftar, jawaban selalu sama, dan tidak membuka jalan ambil alih', async () => {
  const forgot = async (email: string, expected: number) => {
    sent = [];
    assert.deepEqual(await w.ok(null as never, 'POST', '/v1/auth/forgot-password', { email }), { ok: true });
    await until(() => sent.length > 0 && expected > 0);
    if (!expected) await new Promise((r) => setTimeout(r, 200));
    assert.equal(sent.length, expected, email);
    return /reset\/(\S+)/.exec(sent[0]?.message ?? '')?.[1] as string;
  };
  await forgot('tidak-ada@contoh.test', 0);
  await forgot('hotel-u@contoh.test', 0); // nomor belum diisi
  const owner = await member('hotel-u@contoh.test');
  await patch(h.token, owner.id, { phone: '081277770000' });
  const t = await forgot('hotel-u@contoh.test', 1);
  assert.equal(sent[0]!.target, '6281277770000');
  assert.equal((await redeem(t)).status, 200);
  assert.equal((await redeem(t)).status, 400);
  h.token = (await login('hotel-u@contoh.test', next)).body.token;

  // Hotel tanpa token, akun di dua perusahaan, staf nonaktif, dan pengelola SaaS
  await patch(other.token, (await member('hotel-x@contoh.test', other)).id, {});
  await w.ok(other.token, 'PATCH', `${other.base}/members/${(await member('hotel-x@contoh.test', other)).id}`, { phone: '081277771111' });
  await forgot('hotel-x@contoh.test', 0);
  assert.ok((await member('hk-u@contoh.test')).phone);
  await forgot('hk-u@contoh.test', 0);
  const pos = await member('pos@contoh.test'), link = await forgot('pos@contoh.test', 1);
  await patch(h.token, pos.id, { active: false });
  assert.equal((await redeem(link)).status, 400);
  await forgot('pos@contoh.test', 0);
  await patch(h.token, pos.id, { active: true });
  await forgot('pos@contoh.test', 1); await forgot('pos@contoh.test', 1);
  await forgot('pos@contoh.test', 0); // paling banyak 3 per jam
  await w.admin.query('insert into platform_admins (user_id) values ($1)', [owner.userId]);
  await forgot('hotel-u@contoh.test', 0);
  await w.admin.query('delete from platform_admins where user_id = $1', [owner.userId]);

  // Staf di dua hotel satu perusahaan: nomor dari Admin salah satu hotel tidak dipercaya
  const { id } = await w.ok(h.token, 'POST', '/v1/properties', { organizationId: h.orgId, name: 'Hotel kedua' });
  const inv = await w.ok(h.token, 'POST', `/v1/properties/${id}/invitations`, { email: 'rec-u@contoh.test', role: 'manager' });
  await w.ok(null as never, 'POST', '/v1/auth/accept-invitation', { token: inv.token, password: pw });
  await patch(mgr, (await member('rec-u@contoh.test')).id, { phone: '081255556666' });
  await forgot('rec-u@contoh.test', 0);
});
