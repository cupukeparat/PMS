import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { damageLimits } from '../src/modules/housekeeping.ts';
import { addStaff, booking, createHotel, createWorld, type Hotel, type World } from './helpers.ts';

let w: World, h: Hotel, other: Hotel, ani: string, budi: string, rec: string, fin: string;
const jpeg = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size - 3, 1)]).toString('base64');
const photo = { image: jpeg(5000), thumb: jpeg(500) };
before(async () => {
  w = await createWorld('housekeeping'); h = await createHotel(w, 'hotel-h', 5); other = await createHotel(w, 'hotel-lain');
  ani = await addStaff(w, h, 'housekeeping', 'ani@contoh.test'); budi = await addStaff(w, h, 'housekeeping', 'budi@contoh.test');
  rec = await addStaff(w, h, 'receptionist', 'rec-h@contoh.test'); fin = await addStaff(w, h, 'finance', 'fin-h@contoh.test');
});
after(() => w?.close());
const tasks = (token = h.token) => w.ok(token, 'GET', `${h.base}/housekeeping/tasks`);
const room = async (i: number) => (await tasks()).rooms.find((r: any) => r.id === h.rooms[i]!.id);
const dirty = (i: number) => w.ok(h.token, 'PUT', `${h.base}/rooms/${h.rooms[i]!.id}/housekeeping-status`, { status: 'dirty' });
const move = (token: string, i: number, state: string) => w.call(token, 'PUT', `${h.base}/housekeeping/tasks/${h.rooms[i]!.id}`, { state });
const assign = (token: string, list: [number, string | null][], hotel = h) => w.call(token, 'PUT', `${h.base}/housekeeping/assignments`, { assignments: list.map(([i, userId]) => ({ roomId: hotel.rooms[i]!.id, userId })) });
const me = async (token: string) => (await tasks(token)).userId as string;

test('tugas: dibagi, dimulai, selesai, dan tidak bisa direbut petugas lain', async () => {
  assert.equal((await room(0)).state, null);
  await dirty(0); await dirty(1);
  assert.equal((await assign(ani, [[0, await me(ani)]])).status, 403);
  assert.equal((await assign(rec, [[0, await me(ani)]])).status, 200);
  assert.equal((await tasks()).staff.length, 2);
  assert.equal((await move(budi, 0, 'doing')).body.error.code, 'task_taken');
  assert.equal((await move(ani, 0, 'doing')).status, 200);
  assert.equal((await room(0)).state, 'doing');
  await move(ani, 0, 'todo');
  assert.equal((await room(0)).state, 'todo');
  await move(ani, 0, 'doing'); await move(ani, 0, 'done');
  const r = await room(0);
  assert.deepEqual([r.state, r.housekeepingStatus, r.finishedByName], ['done', 'clean', 'housekeeping']);
  // Belum dibagi: menjadi milik yang memulai
  await move(budi, 1, 'doing');
  assert.equal((await room(1)).assignedTo, await me(budi));
  assert.equal((await move(ani, 1, 'done')).status, 409);
  // Dipindah ke orang lain: pekerjaan mulai lagi dari awal
  await assign(rec, [[1, await me(ani)]]);
  assert.equal((await room(1)).state, 'todo');
  // Salah tekan selesai bisa dibatalkan
  await move(ani, 1, 'done'); await move(ani, 1, 'todo');
  assert.deepEqual([(await room(1)).state, (await room(1)).housekeepingStatus], ['todo', 'dirty']);
  // Ditandai bersih lewat menu Kamar ikut selesai, lalu diperiksa tanpa mengganti nama petugas
  await w.ok(budi, 'PUT', `${h.base}/rooms/${h.rooms[1]!.id}/housekeeping-status`, { status: 'clean' });
  await w.ok(rec, 'PUT', `${h.base}/rooms/${h.rooms[1]!.id}/housekeeping-status`, { status: 'inspected' });
  const checked = await room(1);
  assert.deepEqual([checked.state, checked.housekeepingStatus], ['done', 'inspected']);
});

test('kamar tamu pulang menunggu check-out, lalu menjadi tugas petugas yang sama; besok mulai kosong', async () => {
  const r = await w.ok(h.token, 'POST', `${h.base}/reservations`, booking(h, '2027-03-01', '2027-03-02'));
  const rr = r.rooms[0].id;
  await w.ok(h.token, 'POST', `${h.base}/reservation-rooms/${rr}/check-in`, { roomId: h.rooms[2]!.id });
  assert.equal((await room(2)).state, null);
  w.clock.now = new Date('2027-03-02T03:00:00Z');
  assert.deepEqual([(await room(0)).state, (await room(0)).assignedTo], [null, null]);
  await w.ok(h.token, 'POST', `${h.base}/night-audit`);
  assert.equal((await room(2)).state, 'waiting');
  await assign(rec, [[2, await me(ani)]]);
  await w.ok(h.token, 'POST', `${h.base}/reservation-rooms/${rr}/check-out`, { allowOpenBalance: true });
  assert.deepEqual([(await room(2)).state, (await room(2)).assignedTo], ['todo', await me(ani)]);
  await move(ani, 2, 'done');
  assert.equal((await room(2)).state, 'done');
  await dirty(2);
  assert.equal((await room(2)).state, 'todo');
});

test('petugas tidak menerima data tamu; keuangan dan hotel lain ditolak', async () => {
  await w.ok(h.token, 'POST', `${h.base}/reservations`, { ...booking(h, '2027-03-02', '2027-03-03'), guest: { name: 'Nama Rahasia' }, notes: 'Catatan Rahasia' });
  const seen = JSON.stringify([await tasks(ani), await w.ok(ani, 'GET', `${h.base}/housekeeping`), await w.ok(ani, 'GET', `${h.base}/damage-reports`)]);
  assert.doesNotMatch(seen, /Rahasia|price|guest|reservation|@contoh/i);
  assert.equal((await w.call(fin, 'GET', `${h.base}/housekeeping/tasks`)).status, 403);
  assert.equal((await w.call(other.token, 'GET', `${h.base}/housekeeping/tasks`)).status, 404);
  assert.equal((await assign(rec, [[0, await me(ani)]], other)).status, 404);
  const stranger = (await w.ok(other.token, 'GET', `${other.base}/housekeeping/tasks`)).userId;
  assert.equal((await assign(rec, [[0, stranger]])).status, 404);
});

test('akses dicabut: tugasnya kembali belum dibagi', async () => {
  const cici = await addStaff(w, h, 'housekeeping', 'cici@contoh.test');
  await dirty(3); await assign(rec, [[3, await me(cici)]]);
  const m = (await w.ok(h.token, 'GET', `${h.base}/members`)).find((x: any) => x.email === 'cici@contoh.test');
  await w.ok(h.token, 'DELETE', `${h.base}/members/${m.id}`);
  assert.equal((await room(3)).assignedTo, null);
  assert.equal((await move(budi, 3, 'doing')).status, 200);
  assert.equal((await room(3)).assignedTo, await me(budi));
});

test('kerusakan: dilaporkan dengan foto, tidak ganda saat dikirim ulang, diselesaikan resepsionis', async () => {
  const url = `${h.base}/damage-reports`, body = { roomId: h.rooms[0]!.id, category: 'ac', photos: [photo, photo] };
  const key = { 'idempotency-key': 'laporan-ani-1' };
  const d = await w.ok(ani, 'POST', url, body, key);
  assert.deepEqual(await w.ok(ani, 'POST', url, body, key), d);
  const open = await w.ok(budi, 'GET', url);
  assert.equal(open.length, 1);
  assert.deepEqual([open[0].place, open[0].photoIds.length, (await room(0)).openReports], ['101', 2, 1]);
  assert.equal((await w.ok(ani, 'GET', `${h.base}/damage-photos/${open[0].photoIds[0]}?size=full`)).data, photo.image);
  assert.equal((await w.call(other.token, 'GET', `${other.base}/damage-photos/${open[0].photoIds[0]}`)).status, 404);
  assert.equal((await w.call(ani, 'PUT', `${url}/${d.id}`, { resolved: true })).status, 403);
  await w.ok(rec, 'PUT', `${url}/${d.id}`, { resolved: true });
  assert.equal((await w.ok(ani, 'GET', `${url}?status=resolved`))[0].id, d.id);
  await w.ok(rec, 'PUT', `${url}/${d.id}`, { resolved: false });
  await w.ok(ani, 'POST', url, { place: 'Lobi', category: 'lampu', note: 'Mati' });

  assert.equal((await w.call(ani, 'POST', url, { category: 'ac' })).status, 400);
  assert.equal((await w.call(ani, 'POST', url, { roomId: other.rooms[0]!.id, category: 'ac' })).status, 404);
  assert.equal((await w.call(ani, 'POST', url, { place: 'Lobi', category: 'ac', photos: [{ image: Buffer.from('<svg onload=x>').toString('base64'), thumb: photo.thumb }] })).body.error.code, 'not_an_image');
  assert.equal((await w.call(ani, 'POST', url, { place: 'Lobi', category: 'ac', photos: [photo, photo, photo, photo] })).status, 400);
  const biggest = { image: jpeg(damageLimits.image), thumb: jpeg(damageLimits.thumb) };
  await w.ok(ani, 'POST', url, { place: 'Gudang', category: 'lainnya', photos: [biggest, biggest, biggest] });
});

test('tempat foto penuh: foto laporan selesai yang terlama dihapus, laporan terbuka tidak', async () => {
  const url = `${h.base}/damage-reports`, big = { image: jpeg(damageLimits.image), thumb: jpeg(damageLimits.thumb) };
  const old = await w.ok(ani, 'POST', url, { place: 'Tua', category: 'air', photos: [big] });
  await w.ok(rec, 'PUT', `${url}/${old.id}`, { resolved: true });
  await w.admin.query(`insert into damage_photos (property_id, report_id, content_type, image, thumb)
    select property_id, report_id, content_type, image, thumb from damage_photos p, generate_series(1, 67) where report_id = (select id from damage_reports where place = 'Gudang') and p.id = (select id from damage_photos where report_id = p.report_id limit 1)`);
  const count = async (id: string) => (await w.admin.query('select count(*)::int as n from damage_photos where report_id = $1', [id])).rows[0].n;
  await w.ok(ani, 'POST', url, { place: 'Baru', category: 'air', photos: [big] });
  assert.equal(await count(old.id), 0);
  assert.equal((await w.call(ani, 'POST', url, { place: 'Lagi', category: 'air', photos: [big, big] })).body.error.code, 'photo_space_full');
  await w.ok(ani, 'POST', url, { place: 'Tanpa foto', category: 'air' });
});
