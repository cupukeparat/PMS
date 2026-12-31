import { z } from 'zod';
import { getSop } from '../check-in-sop.ts';
import { audit, requirePermission, type Ctx, type Route } from '../context.ts';
import { addDays, daysBetween, eachNight } from '../dates.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { date, dateRange, email, id, money, text } from '../schemas.ts';
import { reservationCode } from '../security.ts';
import { getStock, lockRoomTypes } from '../stock.ts';
import { getBalance, lockReservation, postCharge, postRoomNights } from './folio.ts';
import { getActivePlans, getRates, nightPrice, violations } from './rates.ts';

const guestFields = z.object({
  name: text(), email: email.nullish(), phone: text(50).nullish(), nationality: text(100).nullish(),
  idType: text(50).nullish(), idNumber: text(100).nullish(), notes: text(2000).nullish(),
});
const roomInput = z.object({
  ratePlanId: id, arrival: date, departure: date,
  adults: z.number().int().min(1).max(50), children: z.number().int().min(0).max(50).default(0),
  nightlyPrice: money.optional().describe('Harga khusus per malam (pemilik atau manajer)'),
  roomId: id.optional().describe('Langsung pilih nomor kamar'),
}).refine((v) => v.departure > v.arrival && daysBetween(v.arrival, v.departure) <= 365, 'Tanggal menginap tidak valid');
export const reservationInput = z.object({
  guestId: id.optional(), guest: guestFields.optional(),
  source: z.enum(['direct', 'walk_in', 'phone', 'website', 'ota']),
  channelName: text(100).optional(), externalRef: text(200).optional(), notes: text(5000).optional(),
  rooms: z.array(roomInput).min(1).max(50),
  allowOverbooking: z.boolean().default(false).describe('Tetap simpan walau stok habis (pemilik atau manajer)'),
  ignoreRestrictions: z.boolean().default(false).describe('Abaikan tutup jual dan minimal menginap (pemilik atau manajer)'),
}).refine((v) => !!v.guestId !== !!v.guest, 'Isi salah satu: guestId atau guest')
  .refine((v) => !v.externalRef || v.channelName, 'channelName wajib diisi bila ada externalRef');

/** Pemanggil sudah mengunci tipe kamar. Mengembalikan true bila hasilnya overbooking. */
async function checkStock(ctx: Ctx, nights: { roomTypeId: string; date: string }[], allowOverbooking: boolean): Promise<boolean> {
  const future = nights.filter((n) => n.date >= ctx.today);
  if (!future.length) return false;
  const dates = future.map((n) => n.date).sort();
  const need = new Map<string, number>();
  for (const n of future) need.set(`${n.roomTypeId} ${n.date}`, (need.get(`${n.roomTypeId} ${n.date}`) ?? 0) + 1);
  const stock = await getStock(ctx.tx, [...new Set(future.map((n) => n.roomTypeId))], dates[0]!, addDays(dates.at(-1)!, 1));
  const short = stock.filter((s) => (need.get(`${s.roomTypeId} ${s.date}`) ?? 0) > s.available);
  if (short.length && !allowOverbooking)
    throw conflict('no_availability', 'Kamar tidak cukup untuk tanggal tersebut', short.map((s) => ({ roomTypeId: s.roomTypeId, date: s.date, available: s.available })));
  return short.length > 0;
}
async function getActiveRoom(ctx: Ctx, roomId: string) {
  const r = await ctx.tx.one('select * from rooms where id = $1 and active for no key update', [roomId]);
  if (!r) throw notFound('Kamar');
  return r;
}
const occupy = (ctx: Ctx, reservationRoomId: string, roomId: string, from: string, to: string) => ctx.tx.many(
  'insert into room_occupancies (property_id, room_id, period, reservation_room_id) values ($1,$2,daterange($3,$4),$5)', [ctx.propertyId, roomId, from, to, reservationRoomId]);
const currentRoom = (ctx: Ctx, reservationRoomId: string) => ctx.tx.one(
  `select o.id, o.room_id, lower(o.period) as "from", upper(o.period) as "to", r.number, r.housekeeping_status
   from room_occupancies o join rooms r on r.id = o.room_id where o.reservation_room_id = $1 order by lower(o.period) desc limit 1`, [reservationRoomId]);

/** Kamar siap ditempati: bersih dan tamu sebelumnya sudah check-out. */
async function assertRoomReady(ctx: Ctx, roomId: string, reservationRoomId: string, allowDirty: boolean) {
  const r = await getActiveRoom(ctx, roomId);
  if (r.housekeepingStatus === 'dirty' && !allowDirty) throw conflict('room_dirty', `Kamar ${r.number} belum dibersihkan`);
  const other = await ctx.tx.one(
    `select rr.id from reservation_rooms rr
     cross join lateral (select room_id from room_occupancies o where o.reservation_room_id = rr.id order by lower(o.period) desc limit 1) c
     where rr.status = 'checked_in' and rr.id <> $2 and c.room_id = $1`, [roomId, reservationRoomId]);
  if (other) throw conflict('previous_guest_in_house', `Tamu sebelumnya di kamar ${r.number} belum check-out`);
}

export async function createReservation(ctx: Ctx, input: z.output<typeof reservationInput>) {
  if (input.allowOverbooking || input.ignoreRestrictions || input.rooms.some((r) => r.nightlyPrice !== undefined))
    requirePermission(ctx, 'reservations:override');
  const plans = new Map((await getActivePlans(ctx.tx, [...new Set(input.rooms.map((r) => r.ratePlanId))])).map((p) => [p.id, p]));
  for (const r of input.rooms) {
    const p = plans.get(r.ratePlanId);
    if (!p) throw badRequest('invalid_rate_plan', 'Paket harga tidak ada atau sudah tidak dijual');
    // Kemarin masih boleh: tamu yang datang lewat tengah malam.
    if (r.arrival < addDays(ctx.today, -1)) throw badRequest('past_date', 'Tanggal kedatangan sudah lewat');
    if (r.adults > p.maxAdults || r.children > p.maxChildren) throw badRequest('too_many_guests', `Jumlah tamu melebihi kapasitas ${p.roomTypeName}`);
  }
  await lockRoomTypes(ctx.tx, [...plans.values()].map((p) => p.roomTypeId));

  const priced = [];
  for (const r of input.rooms) {
    const plan = plans.get(r.ratePlanId)!;
    const days = await getRates(ctx.tx, [plan.id], r.arrival, addDays(r.departure, 1));
    const broken = violations(days, r.arrival, r.departure);
    if (broken.length && !input.ignoreRestrictions) throw conflict('restricted', 'Aturan jual melarang tanggal ini', { ratePlanId: plan.id, restrictions: broken });
    priced.push({ ...r, plan, nights: eachNight(r.arrival, r.departure).map((d, i) => ({
      date: d, roomTypeId: plan.roomTypeId, price: r.nightlyPrice ?? nightPrice(plan, days[i]!.price, r.adults, r.children) })) });
  }
  const overbooked = await checkStock(ctx, priced.flatMap((r) => r.nights), input.allowOverbooking);

  const guestId = input.guestId ?? (await ctx.tx.insert('guests', { ...input.guest, propertyId: ctx.propertyId })).id;
  const res = await ctx.tx.insert('reservations', {
    propertyId: ctx.propertyId, code: reservationCode(), guestId, source: input.source, channelName: input.channelName,
    externalRef: input.externalRef, notes: input.notes, overbooked, createdBy: ctx.userId,
  });
  for (const r of priced) {
    const rr = await ctx.tx.insert('reservation_rooms', {
      propertyId: ctx.propertyId, reservationId: res.id, roomTypeId: r.plan.roomTypeId, ratePlanId: r.plan.id,
      arrival: r.arrival, departure: r.departure, adults: r.adults, children: r.children, priceIncludesTax: ctx.property.pricesIncludeTax,
    });
    await insertNights(ctx, rr.id, r.nights);
    if (r.roomId) {
      const room = await getActiveRoom(ctx, r.roomId);
      if (room.roomTypeId !== r.plan.roomTypeId) throw badRequest('wrong_room_type', `Kamar ${room.number} bukan tipe ${r.plan.roomTypeName}`);
      await occupy(ctx, rr.id, room.id, r.arrival, r.departure);
    }
  }
  await audit(ctx, 'reservation.create', res.id, { code: res.code, source: res.source, rooms: input.rooms, overbooked });
  return getReservation(ctx, res.id);
}
const insertNights = (ctx: Ctx, reservationRoomId: string, nights: { date: string; roomTypeId: string; price: number }[]) => ctx.tx.many(
  `insert into reservation_nights (property_id, reservation_room_id, date, room_type_id, price)
   select $1, $2, * from unnest($3::date[], $4::uuid[], $5::bigint[])`,
  [ctx.propertyId, reservationRoomId, nights.map((n) => n.date), nights.map((n) => n.roomTypeId), nights.map((n) => n.price)]);

export async function getReservation(ctx: Ctx, reservationId: string) {
  const r = await ctx.tx.one('select * from reservations where id = $1', [reservationId]);
  if (!r) throw notFound('Reservasi');
  const { guestId, ...rest } = r;
  const rooms = await ctx.tx.many(
    `select rr.*, t.name as room_type_name, p.name as rate_plan_name,
       (select jsonb_agg(jsonb_build_object('date', n.date, 'price', n.price, 'roomTypeId', n.room_type_id, 'released', n.released) order by n.date)
        from reservation_nights n where n.reservation_room_id = rr.id) as nights,
       coalesce((select jsonb_agg(jsonb_build_object('roomId', o.room_id, 'number', rm.number, 'from', lower(o.period), 'to', upper(o.period)) order by lower(o.period))
        from room_occupancies o join rooms rm on rm.id = o.room_id where o.reservation_room_id = rr.id), '[]') as assignments,
       (select jsonb_build_object('guestName', k.guest_name, 'idType', k.id_type, 'idNumber', k.id_number, 'cardHeld', k.card_held, 'cardReturnedAt', k.card_returned_at,
          'steps', k.steps, 'by', u.name, 'at', k.created_at) from check_in_records k left join users u on u.id = k.created_by where k.reservation_room_id = rr.id) as check_in
     from reservation_rooms rr join room_types t on t.id = rr.room_type_id join rate_plans p on p.id = rr.rate_plan_id
     where rr.reservation_id = $1 order by rr.arrival, rr.id`, [reservationId]);
  return { ...rest, guest: await ctx.tx.one('select * from guests where id = $1', [guestId]), rooms, balance: await getBalance(ctx, reservationId) };
}

/** Kunci reservasi lewat salah satu kamarnya, lalu baca keadaan terbarunya. */
async function lockRoomOf(ctx: Ctx, reservationRoomId: string, statuses: string[]) {
  const found = await ctx.tx.one('select reservation_id from reservation_rooms where id = $1', [reservationRoomId]);
  if (!found) throw notFound('Kamar reservasi');
  await lockReservation(ctx, found.reservationId);
  const rr = (await ctx.tx.one('select * from reservation_rooms where id = $1', [reservationRoomId]))!;
  if (!statuses.includes(rr.status)) throw conflict('invalid_status', `Tindakan ini tidak berlaku untuk status ${rr.status}`, { status: rr.status });
  return rr;
}

async function assignRoom(ctx: Ctx, rr: Record<string, any>, roomId: string, opts: { allowOverbooking: boolean; allowDirty: boolean }) {
  const inHouse = rr.status === 'checked_in';
  const from: string = inHouse ? ctx.today : rr.arrival;
  if (from >= rr.departure) throw conflict('stay_ended', 'Masa menginap sudah habis; perpanjang dulu');
  const target = await ctx.tx.one('select * from rooms where id = $1 and active', [roomId]);
  if (!target) throw notFound('Kamar');
  const nights = await ctx.tx.many('select date, room_type_id from reservation_nights where reservation_room_id = $1 and date >= $2 and not released', [rr.id, from]);
  await lockRoomTypes(ctx.tx, [target.roomTypeId, ...nights.map((n) => n.roomTypeId)]);
  const moved = nights.filter((n) => n.roomTypeId !== target.roomTypeId).map((n) => ({ date: n.date as string, roomTypeId: target.roomTypeId as string }));
  if (await checkStock(ctx, moved, opts.allowOverbooking)) await ctx.tx.many('update reservations set overbooked = true where id = $1', [rr.reservationId]);

  const old = await currentRoom(ctx, rr.id);
  if (old?.roomId === roomId && old.from <= from && old.to === rr.departure) return;
  if (inHouse) await assertRoomReady(ctx, roomId, rr.id, opts.allowDirty);
  if (old && old.from < from) await ctx.tx.many('update room_occupancies set period = daterange(lower(period), $2) where id = $1', [old.id, from]);
  else if (old) await ctx.tx.many('delete from room_occupancies where id = $1', [old.id]);
  await occupy(ctx, rr.id, roomId, from, rr.departure);
  if (moved.length) await ctx.tx.many(
    'update reservation_nights set room_type_id = $2 where reservation_room_id = $1 and date >= $3 and not released', [rr.id, target.roomTypeId, from]);
  if (inHouse && old) await ctx.tx.update('rooms', old.roomId, { housekeepingStatus: 'dirty' });
  await audit(ctx, 'reservation.assign_room', rr.reservationId, { reservationRoomId: rr.id, from: old?.number ?? null, to: target.number, date: from });
}

/** Batal atau no-show: lepas stok dan nomor kamar, lalu catat denda bila ada. */
async function releaseRoom(ctx: Ctx, rr: Record<string, any>, status: 'cancelled' | 'no_show') {
  await ctx.tx.many('update reservation_nights set released = true where reservation_room_id = $1', [rr.id]);
  await ctx.tx.many('delete from room_occupancies where reservation_room_id = $1', [rr.id]);
  await ctx.tx.update('reservation_rooms', rr.id, { status });
}
/** Batalkan kamar yang belum check-in. Pemanggil sudah mengunci reservasi. */
export async function cancelRooms(ctx: Ctx, reservationId: string, only: string[] | null) {
  const rooms = await ctx.tx.many(`select * from reservation_rooms where reservation_id = $1 and status = 'confirmed' and ($2::uuid[] is null or id = any($2))`, [reservationId, only]);
  if (!rooms.length || (only && rooms.length !== only.length)) throw conflict('invalid_status', 'Hanya kamar yang belum check-in yang bisa dibatalkan');
  for (const rr of rooms) await releaseRoom(ctx, rr, 'cancelled');
  return rooms;
}
const fee = money.default(0).describe('Denda, jumlah akhir tanpa tambahan pajak');
async function postFee(ctx: Ctx, reservationId: string, amount: number, category: 'cancellation' | 'no_show') {
  if (amount) await postCharge(ctx, {
    reservationId, category, description: category === 'cancellation' ? 'Denda pembatalan' : 'Denda tidak datang (no-show)',
    price: amount, tax: null, includesTax: true, date: ctx.today });
}

const checkInInput = z.object({
  roomId: id.optional().describe('Pilih kamar sekaligus'),
  allowDirty: z.boolean().default(false).describe('Izinkan kamar yang belum dibersihkan'),
  identity: z.object({ name: text(), idType: text(50), idNumber: text(100) })
    .refine((v) => v.idType !== 'KTP' || /^\d{16}$/.test(v.idNumber.replace(/[\s.-]/g, '')), { path: ['idNumber'], message: 'Nomor KTP (NIK) harus 16 angka' })
    .transform((v) => (v.idType === 'KTP' ? { ...v, idNumber: v.idNumber.replace(/\D/g, '') } : v)).optional().describe('Identitas tamu yang menempati kamar ini'),
  phone: text(50).refine((v) => /^\+?[\d\s().-]+$/.test(v) && v.replace(/\D/g, '').length >= 8, 'Nomor HP tidak valid').optional().describe('Nomor HP tamu; menggantikan nomor di data pemesan'),
  cardHeld: z.boolean().optional().describe('true: kartu identitas dititipkan di hotel'),
  stepsDone: z.array(text(50)).max(30).default([]).describe('id langkah SOP yang sudah dikerjakan'),
});
/** Periksa isian terhadap SOP hotel, lalu simpan catatannya. */
async function recordCheckIn(ctx: Ctx, rr: Record<string, any>, body: z.output<typeof checkInInput>) {
  const sop = getSop(ctx.property);
  const { identity } = body;
  if (!identity && (sop.identityRequired || body.cardHeld)) throw badRequest('identity_required', 'Isi nama, jenis, dan nomor identitas tamu');
  const guest = (await ctx.tx.one('select g.id, g.phone from guests g join reservations r on r.guest_id = g.id where r.id = $1', [rr.reservationId]))!;
  if (sop.phoneRequired && !body.phone && !guest.phone?.trim()) throw badRequest('phone_required', 'Isi nomor HP tamu');
  if (body.phone) await ctx.tx.update('guests', guest.id, { phone: body.phone });
  if (sop.cardDeposit !== 'off' && body.cardHeld === undefined) throw badRequest('card_answer_required', 'Pilih apakah kartu identitas dititipkan');
  if (sop.cardDeposit === 'required' && !body.cardHeld) throw badRequest('card_required', 'SOP hotel mewajibkan kartu identitas dititipkan');
  const steps = sop.steps.map((s) => ({ text: s.text, required: s.required, done: body.stepsDone.includes(s.id) }));
  const missed = steps.filter((s) => s.required && !s.done);
  if (missed.length) throw badRequest('sop_incomplete', `Langkah wajib belum dicentang: ${missed.map((s) => s.text).join('; ')}`);
  await ctx.tx.insert('check_in_records', {
    reservationRoomId: rr.id, propertyId: ctx.propertyId, guestName: identity?.name, idType: identity?.idType, idNumber: identity?.idNumber,
    cardHeld: body.cardHeld ?? false, steps: JSON.stringify(steps), createdBy: ctx.userId,
  });
  // Data tamu hanya diisi bila pemegang kartunya memang si pemesan.
  if (identity) await ctx.tx.many(
    `update guests g set id_type = $2, id_number = $3 from reservations r where r.id = $1 and g.id = r.guest_id and lower(trim(g.name)) = lower($4)`,
    [rr.reservationId, identity.idType, identity.idNumber, identity.name]);
}
/** true bila ada kartu yang baru saja dikembalikan. */
async function returnCard(ctx: Ctx, rr: Record<string, any>): Promise<boolean> {
  const k = await ctx.tx.one(
    `update check_in_records set card_returned_at = now(), card_returned_by = $2 where reservation_room_id = $1 and card_held and card_returned_at is null returning reservation_room_id`, [rr.id, ctx.userId]);
  if (k) await audit(ctx, 'reservation.card_return', rr.reservationId, { reservationRoomId: rr.id });
  return !!k;
}

const listSql = `
  select rr.id as reservation_room_id, r.id as reservation_id, r.code, r.source, r.channel_name, r.overbooked, g.name as guest_name,
    rr.status, rr.arrival, rr.departure, rr.adults, rr.children, t.name as room_type_name, c.room_id, c.number as room_number
  from reservation_rooms rr join reservations r on r.id = rr.reservation_id join guests g on g.id = r.guest_id
  join room_types t on t.id = rr.room_type_id
  left join lateral (select o.room_id, rm.number from room_occupancies o join rooms rm on rm.id = o.room_id
                     where o.reservation_room_id = rr.id order by lower(o.period) desc limit 1) c on true`;

export function reservationRoutes(route: Route): void {
  const tag = 'Reservasi';
  // Untuk satpam: jangan menambah harga, kontak, kode booking, atau tamu di luar hari ini.
  route({ method: 'GET', url: '/gate', tag, summary: 'Tamu yang datang dan pulang hari ini: nama, nomor kamar, dan sudah atau belum', permission: 'gate:read',
    handler: async (ctx) => {
      const rows = await ctx.tx.many(`select x.guest_name, x.room_number, x.status, x.arrival, x.departure from (${listSql}) x
        where (x.arrival = $1 and x.status in ('confirmed','checked_in')) or (x.departure = $1 and x.status in ('checked_in','checked_out')) order by x.guest_name, x.room_number`, [ctx.today]);
      const pick = (list: typeof rows, done: string) => list.map((r) => ({ guestName: r.guestName, roomNumber: r.roomNumber, done: r.status === done }));
      return {
        date: ctx.today,
        arrivals: pick(rows.filter((r) => r.arrival === ctx.today && r.status !== 'checked_out'), 'checked_in'),
        departures: pick(rows.filter((r) => r.departure === ctx.today && r.status !== 'confirmed'), 'checked_out'),
      };
    } });
  const params = z.object({ reservationId: id });
  const rrParams = z.object({ reservationRoomId: id });
  const overbook = z.boolean().default(false).describe('Pemilik atau manajer saja');
  const allowDirty = z.boolean().default(false).describe('Izinkan kamar yang belum dibersihkan');

  route({ method: 'POST', url: '/reservations', tag, summary: 'Buat reservasi (satu tamu, satu atau beberapa kamar)', permission: 'reservations:write',
    idempotent: true, body: reservationInput, handler: (ctx, { body }) => createReservation(ctx, body) });
  route({ method: 'GET', url: '/reservations', tag, summary: 'Cari reservasi', permission: 'reservations:read',
    query: z.object({
      search: text(100).optional().describe('Kode, nama tamu, telepon, atau nomor referensi OTA'),
      status: z.enum(['confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show']).optional(),
      from: date.optional(), to: date.optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0),
    }),
    handler: (ctx, { query: q }) => ctx.tx.many(
      `${listSql}
       where ($1::text is null or r.code ilike $1 or g.name ilike $1 or g.phone ilike $1 or r.external_ref ilike $1)
         and ($2::text is null or rr.status = $2) and ($3::date is null or rr.departure > $3) and ($4::date is null or rr.arrival < $4)
       order by rr.arrival desc, rr.id limit $5 offset $6`,
      [q.search ? `%${q.search.replace(/[\\%_]/g, '\\$&')}%` : null, q.status ?? null, q.from ?? null, q.to ?? null, q.limit, q.offset]) });
  route({ method: 'GET', url: '/reservations/:reservationId', tag, summary: 'Detail reservasi', permission: 'reservations:read', params,
    handler: (ctx, { params }) => getReservation(ctx, params.reservationId) });
  route({ method: 'PATCH', url: '/reservations/:reservationId', tag, summary: 'Ubah catatan atau data tamu', permission: 'reservations:write', params,
    body: z.object({ notes: text(5000).nullish(), guest: guestFields.partial().optional() }),
    handler: async (ctx, { params, body }) => {
      const r = await lockReservation(ctx, params.reservationId);
      await ctx.tx.update('reservations', r.id, { notes: body.notes });
      if (body.guest) await ctx.tx.update('guests', r.guestId, body.guest);
      await audit(ctx, 'reservation.update', r.id, { fields: [...Object.keys(body), ...Object.keys(body.guest ?? {})] });
      return getReservation(ctx, r.id);
    } });

  route({ method: 'POST', url: '/reservations/:reservationId/cancel', tag, summary: 'Batalkan semua kamar yang belum check-in, atau kamar tertentu', permission: 'reservations:write', params,
    body: z.object({ reason: text(500), fee, reservationRoomIds: z.array(id).min(1).optional() }),
    handler: async (ctx, { params, body }) => {
      const r = await lockReservation(ctx, params.reservationId);
      const rooms = await cancelRooms(ctx, r.id, body.reservationRoomIds ? [...new Set(body.reservationRoomIds)] : null);
      await postFee(ctx, r.id, body.fee, 'cancellation');
      await audit(ctx, 'reservation.cancel', r.id, { ...body, reservationRoomIds: rooms.map((x) => x.id) });
      return getReservation(ctx, r.id);
    } });
  route({ method: 'POST', url: '/reservation-rooms/:reservationRoomId/no-show', tag, summary: 'Tandai tamu tidak datang', permission: 'reservations:write', params: rrParams,
    body: z.object({ fee }),
    handler: async (ctx, { params, body }) => {
      const rr = await lockRoomOf(ctx, params.reservationRoomId, ['confirmed']);
      if (rr.arrival > ctx.today) throw conflict('too_early', 'Tanggal kedatangan belum tiba');
      await releaseRoom(ctx, rr, 'no_show');
      await postFee(ctx, rr.reservationId, body.fee, 'no_show');
      await audit(ctx, 'reservation.no_show', rr.reservationId, { reservationRoomId: rr.id, fee: body.fee });
      return getReservation(ctx, rr.reservationId);
    } });

  route({ method: 'PUT', url: '/reservation-rooms/:reservationRoomId/stay', tag, permission: 'reservations:write', params: rrParams,
    summary: 'Ubah tanggal menginap. Malam lama tetap memakai harga lama; malam tambahan memakai harga saat ini',
    body: z.object({ arrival: date, departure: date, allowOverbooking: overbook })
      .refine((v) => v.departure > v.arrival && daysBetween(v.arrival, v.departure) <= 365, 'Tanggal menginap tidak valid'),
    handler: async (ctx, { params, body }) => {
      if (body.allowOverbooking) requirePermission(ctx, 'reservations:override');
      const rr = await lockRoomOf(ctx, params.reservationRoomId, ['confirmed', 'checked_in']);
      if (rr.status === 'checked_in') {
        if (body.arrival !== rr.arrival) throw conflict('already_arrived', 'Tanggal kedatangan tidak bisa diubah setelah check-in');
        if (body.departure <= ctx.today) throw conflict('use_check_out', 'Untuk pulang hari ini, gunakan check-out');
      } else if (body.arrival !== rr.arrival && body.arrival < addDays(ctx.today, -1)) throw badRequest('past_date', 'Tanggal kedatangan sudah lewat');

      const old = await ctx.tx.many('select date, room_type_id from reservation_nights where reservation_room_id = $1 order by date', [rr.id]);
      // Tamu yang sudah dipindah ke tipe lain tetap di tipe itu untuk malam tambahan.
      const typeId: string = old.at(-1)!.roomTypeId;
      await lockRoomTypes(ctx.tx, [typeId]);
      const had = new Set(old.map((n) => n.date));
      const added = eachNight(body.arrival, body.departure).filter((d) => !had.has(d));
      if (await checkStock(ctx, added.map((d) => ({ date: d, roomTypeId: typeId })), body.allowOverbooking))
        await ctx.tx.many('update reservations set overbooked = true where id = $1', [rr.reservationId]);
      await ctx.tx.many('delete from reservation_nights where reservation_room_id = $1 and (date < $2 or date >= $3)', [rr.id, body.arrival, body.departure]);
      if (added.length) {
        const plan = (await ctx.tx.one(
          `select p.*, t.base_occupancy, t.max_adults, t.max_children from rate_plans p join room_types t on t.id = p.room_type_id where p.id = $1`, [rr.ratePlanId])) as any;
        const prices = new Map((await getRates(ctx.tx, [rr.ratePlanId], body.arrival, body.departure)).map((d) => [d.date, d.price]));
        await insertNights(ctx, rr.id, added.map((d) => ({ date: d, roomTypeId: typeId, price: nightPrice(plan, prices.get(d)!, rr.adults, rr.children) })));
      }
      const room = await currentRoom(ctx, rr.id);
      if (room) await ctx.tx.many('update room_occupancies set period = daterange($2, $3) where id = $1',
        [room.id, rr.status === 'confirmed' ? body.arrival : room.from, body.departure]);
      await ctx.tx.update('reservation_rooms', rr.id, { arrival: body.arrival, departure: body.departure });
      await audit(ctx, 'reservation.change_stay', rr.reservationId,
        { reservationRoomId: rr.id, from: [rr.arrival, rr.departure], to: [body.arrival, body.departure] });
      return getReservation(ctx, rr.reservationId);
    } });

  route({ method: 'GET', url: '/reservation-rooms/:reservationRoomId/assignable-rooms', tag, summary: 'Nomor kamar yang bebas untuk sisa masa menginap', permission: 'reservations:read', params: rrParams,
    handler: async (ctx, { params }) => {
      const rr = await ctx.tx.one('select * from reservation_rooms where id = $1', [params.reservationRoomId]);
      if (!rr) throw notFound('Kamar reservasi');
      const from = rr.status === 'checked_in' ? ctx.today : rr.arrival;
      if (from >= rr.departure) return [];
      return ctx.tx.many(
        `select r.id, r.number, r.floor, r.housekeeping_status, r.room_type_id, t.name as room_type_name, r.room_type_id = $4 as same_type
         from rooms r join room_types t on t.id = r.room_type_id
         where r.active and not exists (select 1 from room_occupancies o where o.room_id = r.id and o.period && daterange($1, $2)
                                          and o.reservation_room_id is distinct from $3)
         order by same_type desc, r.number`, [from, rr.departure, rr.id, rr.roomTypeId]);
    } });
  route({ method: 'PUT', url: '/reservation-rooms/:reservationRoomId/room', tag, permission: 'reservations:write', params: rrParams,
    summary: 'Pilih atau pindah kamar. Untuk tamu yang sudah check-in, berlaku mulai malam ini; harga tidak berubah. roomId null = lepas nomor kamar (sebelum check-in)',
    body: z.object({ roomId: id.nullable(), allowOverbooking: overbook, allowDirty }),
    handler: async (ctx, { params, body }) => {
      if (body.allowOverbooking) requirePermission(ctx, 'reservations:override');
      const rr = await lockRoomOf(ctx, params.reservationRoomId, ['confirmed', 'checked_in']);
      if (body.roomId) await assignRoom(ctx, rr, body.roomId, body);
      else {
        if (rr.status !== 'confirmed') throw conflict('invalid_status', 'Tamu sudah check-in; pilih kamar pengganti');
        await ctx.tx.many('delete from room_occupancies where reservation_room_id = $1', [rr.id]);
        await audit(ctx, 'reservation.unassign_room', rr.reservationId, { reservationRoomId: rr.id });
      }
      return getReservation(ctx, rr.reservationId);
    } });

  route({ method: 'POST', url: '/reservation-rooms/:reservationRoomId/check-in', tag, summary: 'Check-in sesuai SOP hotel', permission: 'reservations:write', params: rrParams,
    body: checkInInput,
    handler: async (ctx, { params, body }) => {
      const rr = await lockRoomOf(ctx, params.reservationRoomId, ['confirmed']);
      if (rr.arrival > ctx.today) throw conflict('too_early', 'Tamu datang lebih awal; ubah dulu tanggal menginapnya');
      if (rr.departure <= ctx.today) throw conflict('stay_ended', 'Tanggal menginap sudah lewat');
      if (body.roomId) await assignRoom(ctx, rr, body.roomId, { allowOverbooking: false, allowDirty: body.allowDirty });
      const room = await currentRoom(ctx, rr.id);
      if (!room) throw conflict('room_not_assigned', 'Pilih nomor kamar dulu');
      await assertRoomReady(ctx, room.roomId, rr.id, body.allowDirty);
      await recordCheckIn(ctx, rr, body);
      await ctx.tx.many(`update reservation_rooms set status = 'checked_in', checked_in_at = now() where id = $1`, [rr.id]);
      await audit(ctx, 'reservation.check_in', rr.reservationId, { reservationRoomId: rr.id, room: room.number, cardHeld: body.cardHeld ?? false });
      return getReservation(ctx, rr.reservationId);
    } });
  route({ method: 'POST', url: '/reservation-rooms/:reservationRoomId/card-return', tag, summary: 'Catat kartu identitas sudah dikembalikan; bisa juga setelah check-out', permission: 'reservations:write', params: rrParams,
    handler: async (ctx, { params }) => {
      const rr = await lockRoomOf(ctx, params.reservationRoomId, ['checked_in', 'checked_out']);
      if (!(await returnCard(ctx, rr))) throw conflict('no_card_held', 'Tidak ada kartu yang sedang dititipkan');
      return getReservation(ctx, rr.reservationId);
    } });
  route({ method: 'POST', url: '/reservation-rooms/:reservationRoomId/check-out', tag, permission: 'reservations:write', params: rrParams,
    summary: 'Check-out. Malam yang belum tertagih ditagihkan; tagihan harus lunas saat kamar terakhir keluar',
    body: z.object({
      chargeUnusedNights: z.boolean().default(false).describe('Pulang lebih awal: tetap tagihkan sisa malam'),
      allowOpenBalance: z.boolean().default(false).describe('Izinkan tagihan belum lunas (pemilik atau manajer)'),
      cardReturned: z.boolean().optional().describe('Wajib dijawab bila kartu identitas tamu masih dititipkan'),
    }),
    handler: async (ctx, { params, body }) => {
      if (body.allowOpenBalance) requirePermission(ctx, 'reservations:override');
      const rr = await lockRoomOf(ctx, params.reservationRoomId, ['checked_in']);
      if (body.cardReturned) await returnCard(ctx, rr);
      else if (body.cardReturned === undefined && await ctx.tx.one('select 1 as ok from check_in_records where reservation_room_id = $1 and card_held and card_returned_at is null', [rr.id]))
        throw conflict('card_held', 'Kartu identitas tamu masih dititipkan. Kembalikan dulu, atau tandai belum dikembalikan');
      // Malam pertama selalu ditagih, juga bila tamu datang dan pulang di hari yang sama.
      const firstNightEnd = addDays(rr.arrival, 1);
      await postRoomNights(ctx, rr.id, body.chargeUnusedNights ? rr.departure : ctx.today > firstNightEnd ? ctx.today : firstNightEnd);
      const others = await ctx.tx.one(`select 1 as ok from reservation_rooms where reservation_id = $1 and id <> $2 and status in ('confirmed', 'checked_in')`, [rr.reservationId, rr.id]);
      const balance = await getBalance(ctx, rr.reservationId);
      if (!others && balance !== 0 && !body.allowOpenBalance)
        throw conflict('balance_not_zero', balance > 0 ? 'Tagihan belum lunas' : 'Pembayaran berlebih; kembalikan dulu ke tamu', { balance });

      await ctx.tx.many('update reservation_nights set released = true where reservation_room_id = $1 and date >= $2', [rr.id, ctx.today]);
      const room = (await currentRoom(ctx, rr.id))!;
      if (room.to > ctx.today) {
        if (room.from < ctx.today) await ctx.tx.many('update room_occupancies set period = daterange(lower(period), $2) where id = $1', [room.id, ctx.today]);
        else await ctx.tx.many('delete from room_occupancies where id = $1', [room.id]);
      }
      await ctx.tx.update('rooms', room.roomId, { housekeepingStatus: 'dirty' });
      await ctx.tx.many(`update reservation_rooms set status = 'checked_out', checked_out_at = now() where id = $1`, [rr.id]);
      await audit(ctx, 'reservation.check_out', rr.reservationId, { reservationRoomId: rr.id, room: room.number, balance });
      return { ...(await getReservation(ctx, rr.reservationId)), unbilledOverstayNights: Math.max(0, daysBetween(rr.departure, ctx.today)) };
    } });

  route({ method: 'GET', url: '/today', tag, summary: 'Ringkasan hari ini: datang, pulang, menginap, terlambat', permission: 'reservations:read',
    handler: async (ctx) => {
      const rows = await ctx.tx.many(
        `${listSql} where (rr.status = 'confirmed' and rr.arrival <= $1) or rr.status = 'checked_in' order by c.number nulls first, g.name`, [ctx.today]);
      const stock = await getStock(ctx.tx, null, ctx.today, addDays(ctx.today, 1));
      const sum = (k: 'total' | 'sold' | 'blocked') => stock.reduce((s, d) => s + d[k], 0);
      return {
        date: ctx.today, rooms: { total: sum('total'), sold: sum('sold'), blocked: sum('blocked') },
        arrivals: rows.filter((r) => r.status === 'confirmed' && r.arrival === ctx.today),
        lateArrivals: rows.filter((r) => r.status === 'confirmed' && r.arrival < ctx.today),
        departures: rows.filter((r) => r.status === 'checked_in' && r.departure === ctx.today),
        overdueDepartures: rows.filter((r) => r.status === 'checked_in' && r.departure < ctx.today),
        inHouse: rows.filter((r) => r.status === 'checked_in' && r.departure > ctx.today),
        // Belum ada pemberitahuan otomatis, jadi pesanan situs dua hari terakhir ditampilkan ke staf di sini.
        newWebBookings: await ctx.tx.many(`${listSql} join web_bookings w on w.reservation_id = r.id where w.created_at > now() - interval '48 hours' order by w.created_at desc, rr.id limit 100`),
        heldCards: await ctx.tx.many(`select x.*, k.guest_name as card_name, k.id_type from (${listSql}) x join check_in_records k on k.reservation_room_id = x.reservation_room_id
          where k.card_held and k.card_returned_at is null order by x.departure, x.room_number`),
      };
    } });
  route({ method: 'GET', url: '/calendar', tag, summary: 'Kalender kamar: pemakaian per nomor kamar dan reservasi yang belum dapat kamar', permission: 'reservations:read', query: dateRange(120),
    handler: async (ctx, { query }) => ({
      rooms: await ctx.tx.many(`select r.id, r.number, r.floor, r.room_type_id, r.housekeeping_status from rooms r where r.active order by r.number`),
      occupancies: await ctx.tx.many(
        `select o.room_id, lower(o.period) as "from", upper(o.period) as "to", o.block_reason, rr.id as reservation_room_id, rr.status, r.id as reservation_id, r.code, g.name as guest_name
         from room_occupancies o left join reservation_rooms rr on rr.id = o.reservation_room_id
         left join reservations r on r.id = rr.reservation_id left join guests g on g.id = r.guest_id
         where o.period && daterange($1, $2) order by lower(o.period)`, [query.from, query.to]),
      unassigned: await ctx.tx.many(
        `${listSql} where rr.status = 'confirmed' and c.room_id is null and rr.arrival < $2 and rr.departure > $1 order by rr.arrival`, [query.from, query.to]),
    }) });

  route({ method: 'GET', url: '/guests', tag: 'Tamu', summary: 'Cari tamu', permission: 'reservations:read', query: z.object({ search: text(100) }),
    handler: (ctx, { query }) => ctx.tx.many('select * from guests where name ilike $1 or phone ilike $1 or email ilike $1 order by name limit 50',
      [`%${query.search.replace(/[\\%_]/g, '\\$&')}%`]) });
}
