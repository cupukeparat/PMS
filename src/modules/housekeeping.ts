import { z } from 'zod';
import { audit, type Ctx, type Route } from '../context.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { base64, imageType } from '../image.ts';
import { can } from '../permissions.ts';
import { id, text } from '../schemas.ts';
import type { TaskNotifier } from './task-notice.ts';

// Tidak ada data tamu di seluruh berkas ini: petugas hanya tahu kamar terisi, akan kosong, atau ditunggu.
const status = z.enum(['clean', 'dirty', 'inspected']);
const categories = ['ac', 'lampu', 'air', 'tv', 'pintu', 'perabot', 'lainnya'] as const;
/** Foto kerusakan tersimpan di database dan disk server terbatas. */
export const damageLimits = { image: 250_000, thumb: 30_000, perReport: 3, total: 20_000_000 };

interface RoomToday { id: string; number: string; floor: string | null; roomTypeName: string; housekeepingStatus: z.output<typeof status>; blocked: boolean; occupied: boolean; departingToday: boolean; arrivingToday: boolean }
const roomsToday = (ctx: Ctx) => ctx.tx.many<RoomToday>(
  `select r.id, r.number, r.floor, t.name as room_type_name, r.housekeeping_status,
     exists (select 1 from room_occupancies o where o.room_id = r.id and o.block_reason is not null and o.period @> $1::date) as blocked,
     exists (select 1 from room_occupancies o join reservation_rooms rr on rr.id = o.reservation_room_id
             where o.room_id = r.id and rr.status = 'checked_in'
               and not exists (select 1 from room_occupancies n where n.reservation_room_id = rr.id and lower(n.period) > lower(o.period))) as occupied,
     exists (select 1 from room_occupancies o join reservation_rooms rr on rr.id = o.reservation_room_id
             where o.room_id = r.id and rr.status = 'checked_in' and rr.departure = $1 and upper(o.period) = $1) as departing_today,
     exists (select 1 from room_occupancies o join reservation_rooms rr on rr.id = o.reservation_room_id
             where o.room_id = r.id and rr.status = 'confirmed' and rr.arrival = $1) as arriving_today
   from rooms r join room_types t on t.id = r.room_type_id where r.active order by r.number`, [ctx.today]);

interface TaskRow { roomId: string; assignedTo: string | null; assignedName: string | null; startedAt: Date | null; finishedAt: Date | null; finishedByName: string | null }
/** Penugasan ke staf yang aksesnya sudah dicabut dianggap kosong, supaya tugasnya bisa diambil orang lain. */
const taskRows = (ctx: Ctx, roomId: string | null = null) => ctx.tx.many<TaskRow>(
  `select k.room_id, u.id as assigned_to, u.name as assigned_name, k.started_at, k.finished_at, f.name as finished_by_name
   from housekeeping_tasks k left join users f on f.id = k.finished_by
   left join users u on u.id = k.assigned_to and exists (select 1 from memberships m where m.user_id = u.id and m.disabled_at is null and m.org_id = $2 and (m.property_id is null or m.property_id = k.property_id))
   where k.date = $1 and ($3::uuid is null or k.room_id = $3)`, [ctx.today, ctx.property.orgId, roomId]);

/**
 * Tugas tidak dibuat di awal hari, tetapi dibaca dari keadaan kamar, jadi tidak pernah tertinggal:
 * kamar yang kotor lagi setelah selesai (misalnya tamu check-out) otomatis menjadi tugas baru.
 */
function taskState(r: RoomToday, k?: TaskRow): 'todo' | 'waiting' | 'doing' | 'done' | null {
  if (k?.startedAt && !k.finishedAt) return 'doing';
  if (r.occupied && r.departingToday) return 'waiting';
  if (r.housekeepingStatus === 'dirty') return 'todo';
  if (k?.finishedAt) return 'done';
  return k?.assignedTo ? 'todo' : null;
}
/** Status kebersihan yang diubah lewat jalan mana pun ikut tercatat di tugas hari ini. */
async function setStatus(ctx: Ctx, room: { id: string; number: string; housekeepingStatus: string }, to: z.output<typeof status>) {
  if (to === 'dirty') await ctx.tx.many('update housekeeping_tasks set started_at = null, finished_at = null, finished_by = null where room_id = $1 and date = $2', [room.id, ctx.today]);
  else if (room.housekeepingStatus === 'dirty') await finish(ctx, room.id);
  else await ctx.tx.many('update housekeeping_tasks set finished_at = now(), finished_by = $3 where room_id = $1 and date = $2 and finished_at is null', [room.id, ctx.today, ctx.userId]);
  const saved = await ctx.tx.update('rooms', room.id, { housekeepingStatus: to });
  await audit(ctx, 'room.housekeeping', room.id, { number: room.number, status: to });
  return saved!;
}
const finish = (ctx: Ctx, roomId: string) => ctx.tx.many(
  `insert into housekeeping_tasks (property_id, room_id, date, assigned_to, finished_at, finished_by) values ($1,$2,$3,$4,now(),$4)
   on conflict (property_id, room_id, date) do update set assigned_to = coalesce(housekeeping_tasks.assigned_to, $4), finished_at = now(), finished_by = $4`,
  [ctx.propertyId, roomId, ctx.today, ctx.userId]);
async function lockRoom(ctx: Ctx, roomId: string) {
  const r = await ctx.tx.one<{ id: string; number: string; housekeepingStatus: string }>('select id, number, housekeeping_status from rooms where id = $1 and active for no key update', [roomId]);
  if (!r) throw notFound('Kamar');
  return r;
}

export function housekeepingRoutes(route: Route, notifier: TaskNotifier): void {
  const tag = 'Housekeeping';
  const roomId = z.object({ roomId: id });
  route({ method: 'GET', url: '/housekeeping', tag, summary: 'Status semua kamar hari ini', permission: 'rooms:read', handler: roomsToday });
  route({ method: 'PUT', url: '/rooms/:roomId/housekeeping-status', tag, summary: 'Ubah status kebersihan', permission: 'housekeeping:write',
    params: roomId, body: z.object({ status }),
    handler: async (ctx, { params, body }) => setStatus(ctx, await lockRoom(ctx, params.roomId), body.status) });

  // ---------- Tugas harian ----------
  const list = async (ctx: Ctx) => {
    const rows = new Map((await taskRows(ctx)).map((k) => [k.roomId, k]));
    const open = new Map((await ctx.tx.many('select room_id, count(*)::int as n from damage_reports where resolved_at is null and room_id is not null group by room_id')).map((x) => [x.roomId, x.n]));
    return {
      date: ctx.today, userId: ctx.userId,
      staff: await ctx.tx.many(`select u.id, u.name from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.property_id = $2 and m.role = 'housekeeping' and m.disabled_at is null order by u.name`, [ctx.property.orgId, ctx.propertyId]),
      openReports: (await ctx.tx.one('select count(*)::int as n from damage_reports where resolved_at is null'))!.n,
      rooms: (await roomsToday(ctx)).map((r) => {
        const k = rows.get(r.id);
        return { ...r, state: taskState(r, k), assignedTo: k?.assignedTo ?? null, assignedName: k?.assignedName ?? null, startedAt: k?.startedAt ?? null, finishedAt: k?.finishedAt ?? null, finishedByName: k?.finishedByName ?? null, openReports: open.get(r.id) ?? 0 };
      }),
    };
  };
  route({ method: 'GET', url: '/housekeeping/tasks', tag, summary: 'Tugas kebersihan hari ini untuk semua kamar; state null = tidak perlu dikerjakan', permission: 'housekeeping:write', handler: list });
  route({ method: 'PUT', url: '/housekeeping/assignments', tag, summary: 'Bagikan kamar ke petugas untuk hari ini; userId null = lepas tugas', permission: 'housekeeping:manage',
    body: z.object({ assignments: z.array(z.object({ roomId: id, userId: id.nullable() })).min(1).max(500) }),
    handler: async (ctx, { body }) => {
      const users = [...new Set(body.assignments.map((a) => a.userId).filter((u) => u !== null))];
      const known = await ctx.tx.many(`select distinct m.user_id from memberships m where m.user_id = any($1) and m.org_id = $2 and (m.property_id is null or m.property_id = $3) and m.role not in ('finance', 'security') and m.disabled_at is null`, [users, ctx.property.orgId, ctx.propertyId]);
      if (known.length !== users.length) throw notFound('Petugas');
      const byRoom = new Map(body.assignments.map((a) => [a.roomId, a.userId]));
      const rooms = await ctx.tx.many('select id, number from rooms where id = any($1) and active order by id for no key update', [[...byRoom.keys()]]);
      if (rooms.length !== byRoom.size) throw notFound('Kamar');
      for (const r of rooms) {
        // Pekerjaan yang sedang berjalan ikut berhenti saat berpindah tangan.
        await ctx.tx.many(
          `insert into housekeeping_tasks (property_id, room_id, date, assigned_to) values ($1,$2,$3,$4)
           on conflict (property_id, room_id, date) do update set assigned_to = $4,
             started_at = case when housekeeping_tasks.finished_at is null and housekeeping_tasks.assigned_to is distinct from $4 then null else housekeeping_tasks.started_at end`,
          [ctx.propertyId, r.id, ctx.today, byRoom.get(r.id)]);
      }
      await audit(ctx, 'housekeeping.assign', null, { number: rooms.map((r) => r.number).sort().join(', ') });
      return users.filter((u) => u !== ctx.userId);
    },
    after: async (users, propertyId) => { for (const u of users) notifier.queue(propertyId, u); return { ok: true }; } });
  route({ method: 'PUT', url: '/housekeeping/tasks/:roomId', tag, summary: 'Mulai (doing), selesaikan (done), atau batalkan (todo). Tugas yang belum dibagi menjadi milik yang memulai', permission: 'housekeeping:write',
    params: roomId, body: z.object({ state: z.enum(['todo', 'doing', 'done']) }),
    handler: async (ctx, { params, body }) => {
      const room = await lockRoom(ctx, params.roomId);
      const k = (await taskRows(ctx, room.id))[0];
      if (k?.assignedTo && k.assignedTo !== ctx.userId && !can(ctx.role as 'owner', 'housekeeping:manage')) throw conflict('task_taken', `Kamar ${room.number} sudah dipegang ${k.assignedName}`);
      if (body.state === 'done') await setStatus(ctx, room, 'clean');
      else if (body.state === 'doing') await ctx.tx.many(
        `insert into housekeeping_tasks (property_id, room_id, date, assigned_to, started_at) values ($1,$2,$3,$4,now())
         on conflict (property_id, room_id, date) do update set assigned_to = $4, started_at = now(), finished_at = null, finished_by = null`,
        [ctx.propertyId, room.id, ctx.today, k?.assignedTo ?? ctx.userId]);
      else if (k?.finishedAt) await setStatus(ctx, room, 'dirty');
      else await ctx.tx.many('update housekeeping_tasks set started_at = null where room_id = $1 and date = $2', [room.id, ctx.today]);
      return { ok: true };
    } });

  // ---------- Laporan kerusakan ----------
  const reportId = z.object({ reportId: id });
  route({ method: 'GET', url: '/damage-reports', tag, summary: 'Laporan kerusakan: yang belum diperbaiki, atau 50 terakhir yang sudah', permission: 'housekeeping:write',
    query: z.object({ status: z.enum(['open', 'resolved']).default('open') }),
    handler: (ctx, { query }) => ctx.tx.many(
      `select d.id, d.room_id, coalesce(r.number, d.place) as place, d.category, d.note, d.created_at, u.name as reported_by_name, d.resolved_at, v.name as resolved_by_name,
         array(select p.id from damage_photos p where p.report_id = d.id order by p.created_at, p.id) as photo_ids
       from damage_reports d left join rooms r on r.id = d.room_id left join users u on u.id = d.reported_by left join users v on v.id = d.resolved_by
       where (d.resolved_at is null) = $1 order by coalesce(d.resolved_at, d.created_at) desc limit $2`, [query.status === 'open', query.status === 'open' ? 200 : 50]) });
  route({ method: 'POST', url: '/damage-reports', tag, summary: 'Laporkan kerusakan di kamar (roomId) atau area umum (place), dengan foto', permission: 'housekeeping:write', idempotent: true, bodyLimit: 1_250_000,
    body: z.object({
      roomId: id.optional(), place: text(80).optional(), category: z.enum(categories), note: text(500).optional(),
      photos: z.array(z.object({ image: base64(damageLimits.image), thumb: base64(damageLimits.thumb) })).max(damageLimits.perReport).default([]),
    }).refine((v) => !v.roomId !== !v.place, 'Isi kamar atau tempatnya, salah satu'),
    handler: async (ctx, { body }) => {
      const photos = body.photos.map((p) => ({ ...p, type: imageType(p.image) }));
      if (photos.some((p) => !p.type || imageType(p.thumb) !== p.type)) throw badRequest('not_an_image', 'Berkas ini bukan foto JPEG, PNG, atau WebP');
      const room = body.roomId ? await ctx.tx.one('select number from rooms where id = $1', [body.roomId]) : undefined;
      if (body.roomId && !room) throw notFound('Kamar');
      if (photos.length) {
        // Kunci baris hotel supaya batas tempat tetap berlaku saat beberapa laporan dikirim bersamaan.
        await ctx.tx.one('select id from properties where id = $1 for no key update', [ctx.propertyId]);
        await makeSpace(ctx, photos.reduce((s, p) => s + p.image.length + p.thumb.length, 0));
      }
      const d = await ctx.tx.insert('damage_reports', { propertyId: ctx.propertyId, roomId: body.roomId, place: body.place, category: body.category, note: body.note, reportedBy: ctx.userId });
      for (const p of photos) await ctx.tx.many('insert into damage_photos (property_id, report_id, content_type, image, thumb) values ($1,$2,$3,$4,$5)', [ctx.propertyId, d.id, p.type, p.image, p.thumb]);
      await audit(ctx, 'damage.report', d.id, { number: room?.number ?? body.place, category: body.category });
      return { id: d.id };
    } });
  route({ method: 'PUT', url: '/damage-reports/:reportId', tag, summary: 'Tandai sudah diperbaiki, atau buka lagi', permission: 'housekeeping:manage', params: reportId, body: z.object({ resolved: z.boolean() }),
    handler: async (ctx, { params, body }) => {
      const d = await ctx.tx.one(
        `update damage_reports d set resolved_at = case when $2 then coalesce(resolved_at, now()) end, resolved_by = case when $2 then coalesce(resolved_by, $3::uuid) end
         where id = $1 returning id, coalesce((select number from rooms r where r.id = d.room_id), place) as place`, [params.reportId, body.resolved, ctx.userId]);
      if (!d) throw notFound('Laporan');
      await audit(ctx, body.resolved ? 'damage.resolve' : 'damage.reopen', d.id, { number: d.place });
      return { ok: true };
    } });
  // Dikirim sebagai JSON, bukan alamat gambar: foto bagian dalam kamar hanya untuk staf yang sudah masuk.
  route({ method: 'GET', url: '/damage-photos/:photoId', tag, summary: 'Satu foto kerusakan dalam base64', permission: 'housekeeping:write', params: z.object({ photoId: id }), query: z.object({ size: z.enum(['thumb', 'full']).default('thumb') }),
    handler: async (ctx, { params, query }) => {
      const p = await ctx.tx.one(`select content_type, ${query.size === 'full' ? 'image' : 'thumb'} as data from damage_photos where id = $1`, [params.photoId]);
      if (!p) throw notFound('Foto');
      return { contentType: p.contentType, data: p.data.toString('base64') };
    } });
}

/** Saat tempat penuh, foto dari laporan yang paling lama selesai dihapus; laporannya sendiri tetap ada. */
async function makeSpace(ctx: Ctx, need: number): Promise<void> {
  const photos = await ctx.tx.many(
    `select p.id, octet_length(p.image) + octet_length(p.thumb) as size, d.resolved_at from damage_photos p join damage_reports d on d.id = p.report_id order by d.resolved_at nulls last, p.created_at`);
  let over = photos.reduce((s, p) => s + p.size, need) - damageLimits.total;
  const drop: string[] = [];
  for (const p of photos) { if (over <= 0 || !p.resolvedAt) break; drop.push(p.id); over -= p.size; }
  if (over > 0) throw conflict('photo_space_full', 'Tempat foto kerusakan sudah penuh. Tandai laporan yang sudah diperbaiki, atau kirim tanpa foto');
  if (drop.length) await ctx.tx.many('delete from damage_photos where id = any($1)', [drop]);
}
