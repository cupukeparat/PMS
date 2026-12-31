import { z } from 'zod';
import { audit, type Ctx, type Route } from '../context.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { code, date, dateRange, id, text } from '../schemas.ts';
import { getStock, lockRoomTypes } from '../stock.ts';

const count = (min: number) => z.number().int().min(min).max(50);
const roomType = z.object({
  code, name: text(), description: text(5000).nullish(),
  baseOccupancy: count(1).optional().describe('Jumlah dewasa yang sudah termasuk harga dasar'),
  maxAdults: count(1).optional(), maxChildren: count(0).optional(),
  beds: text().nullish().describe('Contoh: 1 kasur besar'), sizeM2: z.number().int().min(1).max(2000).nullish(),
  channelBuffer: count(0).optional().describe('Stok cadangan yang tidak dijual ke OTA atau situs lain'),
});
const room = z.object({ roomTypeId: id, number: text(20), floor: text(20).nullish() });
const status = z.enum(['clean', 'dirty', 'inspected']);

async function futureUse(ctx: Ctx, roomId: string): Promise<boolean> {
  return !!(await ctx.tx.one('select 1 as ok from room_occupancies where room_id = $1 and upper(period) > $2 limit 1', [roomId, ctx.today]));
}
async function overbookedDates(ctx: Ctx, roomTypeId: string, from: string, to: string): Promise<string[]> {
  return (await getStock(ctx.tx, [roomTypeId], from, to)).filter((d) => d.available < 0).map((d) => d.date);
}

export function roomRoutes(route: Route): void {
  const tag = 'Kamar';
  route({ method: 'GET', url: '/room-types', tag, summary: 'Daftar tipe kamar', permission: 'property:read',
    handler: (ctx) => ctx.tx.many(
      `select t.*, (select count(*)::int from rooms r where r.room_type_id = t.id and r.active) as room_count from room_types t order by t.name`) });
  route({ method: 'POST', url: '/room-types', tag, summary: 'Tambah tipe kamar', permission: 'property:write', body: roomType,
    handler: async (ctx, { body }) => {
      const t = await ctx.tx.insert('room_types', { ...body, propertyId: ctx.propertyId });
      await audit(ctx, 'room_type.create', t.id, body);
      return t;
    } });
  route({ method: 'PATCH', url: '/room-types/:roomTypeId', tag, summary: 'Ubah tipe kamar; nonaktif = tidak dijual lagi', permission: 'property:write',
    params: z.object({ roomTypeId: id }), body: roomType.partial().extend({ active: z.boolean().optional() }),
    handler: async (ctx, { params, body }) => {
      const t = await ctx.tx.update('room_types', params.roomTypeId, body);
      if (!t) throw notFound('Tipe kamar');
      await audit(ctx, 'room_type.update', t.id, body);
      return t;
    } });

  route({ method: 'GET', url: '/rooms', tag, summary: 'Daftar kamar', permission: 'property:read',
    handler: (ctx) => ctx.tx.many(
      'select r.*, t.name as room_type_name from rooms r join room_types t on t.id = r.room_type_id order by r.number') });
  route({ method: 'POST', url: '/rooms', tag, summary: 'Tambah kamar (bisa banyak sekaligus)', permission: 'property:write',
    body: z.object({ rooms: z.array(room).min(1).max(500) }),
    handler: async (ctx, { body }) => {
      const rooms = [];
      for (const r of body.rooms) rooms.push(await ctx.tx.insert('rooms', { ...r, propertyId: ctx.propertyId }));
      await audit(ctx, 'room.create', null, { numbers: body.rooms.map((r) => r.number) });
      return rooms;
    } });
  const roomId = z.object({ roomId: id });
  route({ method: 'PATCH', url: '/rooms/:roomId', tag, summary: 'Ubah nomor, lantai, atau nonaktifkan kamar', permission: 'property:write',
    params: roomId, body: room.omit({ roomTypeId: true }).partial().extend({ active: z.boolean().optional() }),
    handler: async (ctx, { params, body }) => {
      const r = await ctx.tx.one('select * from rooms where id = $1', [params.roomId]);
      if (!r) throw notFound('Kamar');
      await lockRoomTypes(ctx.tx, [r.roomTypeId]);
      if (body.active === false && (await futureUse(ctx, r.id)))
        throw conflict('room_in_use', 'Kamar masih dipakai tamu atau penutupan yang akan datang; pindahkan dulu');
      await audit(ctx, 'room.update', r.id, body);
      return ctx.tx.update('rooms', r.id, body);
    } });

  // ---------- Kamar rusak ----------
  route({ method: 'GET', url: '/room-blocks', tag, summary: 'Daftar kamar rusak atau ditutup', permission: 'property:read', query: dateRange(750),
    handler: (ctx, { query }) => ctx.tx.many(
      `select o.id, o.room_id, r.number as room_number, lower(o.period) as "from", upper(o.period) as "to", o.block_reason as reason
       from room_occupancies o join rooms r on r.id = o.room_id
       where o.block_reason is not null and o.period && daterange($1, $2) order by lower(o.period), r.number`, [query.from, query.to]) });
  route({ method: 'POST', url: '/room-blocks', tag, permission: 'rooms:block',
    summary: 'Tutup kamar (misalnya rusak); stok berkurang. `to` = tanggal kamar bisa dijual lagi',
    body: z.object({ roomId: id, from: date, to: date, reason: text(500) }).refine((v) => v.to > v.from, 'Tanggal akhir harus setelah tanggal awal'),
    handler: async (ctx, { body }) => {
      const r = await ctx.tx.one('select * from rooms where id = $1 and active', [body.roomId]);
      if (!r) throw notFound('Kamar');
      if (body.to <= ctx.today) throw badRequest('past_date', 'Tanggal akhir sudah lewat');
      await lockRoomTypes(ctx.tx, [r.roomTypeId]);
      const b = await ctx.tx.one(
        `insert into room_occupancies (property_id, room_id, period, block_reason) values ($1,$2,daterange($3,$4),$5) returning id`,
        [ctx.propertyId, r.id, body.from, body.to, body.reason]);
      await audit(ctx, 'room.block', r.id, body);
      return { id: b!.id, ...body, overbookedDates: await overbookedDates(ctx, r.roomTypeId, body.from, body.to) };
    } });
  route({ method: 'DELETE', url: '/room-blocks/:blockId', tag, summary: 'Buka kembali kamar', permission: 'rooms:block', params: z.object({ blockId: id }),
    handler: async (ctx, { params }) => {
      const b = await ctx.tx.one('delete from room_occupancies where id = $1 and block_reason is not null returning room_id, block_reason', [params.blockId]);
      if (!b) throw notFound('Penutupan kamar');
      await audit(ctx, 'room.unblock', b.roomId, { reason: b.blockReason });
      return { ok: true };
    } });

  // ---------- Housekeeping (tanpa data pribadi tamu) ----------
  route({ method: 'GET', url: '/housekeeping', tag: 'Housekeeping', summary: 'Status semua kamar hari ini', permission: 'property:read',
    handler: (ctx) => ctx.tx.many(
      `select r.id, r.number, r.floor, t.name as room_type_name, r.housekeeping_status,
         exists (select 1 from room_occupancies o where o.room_id = r.id and o.block_reason is not null and o.period @> $1::date) as blocked,
         exists (select 1 from room_occupancies o join reservation_rooms rr on rr.id = o.reservation_room_id
                 where o.room_id = r.id and rr.status = 'checked_in'
                   and not exists (select 1 from room_occupancies n where n.reservation_room_id = rr.id and lower(n.period) > lower(o.period))) as occupied,
         exists (select 1 from room_occupancies o join reservation_rooms rr on rr.id = o.reservation_room_id
                 where o.room_id = r.id and rr.status = 'checked_in' and rr.departure = $1 and upper(o.period) = $1) as departing_today,
         exists (select 1 from room_occupancies o join reservation_rooms rr on rr.id = o.reservation_room_id
                 where o.room_id = r.id and rr.status = 'confirmed' and rr.arrival = $1) as arriving_today
       from rooms r join room_types t on t.id = r.room_type_id where r.active order by r.number`, [ctx.today]) });
  route({ method: 'PUT', url: '/rooms/:roomId/housekeeping-status', tag: 'Housekeeping', summary: 'Ubah status kebersihan', permission: 'housekeeping:write',
    params: roomId, body: z.object({ status }),
    handler: async (ctx, { params, body }) => {
      const r = await ctx.tx.update('rooms', params.roomId, { housekeepingStatus: body.status });
      if (!r) throw notFound('Kamar');
      await audit(ctx, 'room.housekeeping', r.id, body);
      return r;
    } });
}
