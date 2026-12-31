import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, type Ctx, type Deps, type Property } from '../context.ts';
import type { Tx } from '../db.ts';
import { addDays, daysBetween, eachNight, todayIn } from '../dates.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { describe, hotelFacilities, roomFacilities } from '../facilities.ts';
import { date, email, id, money, text } from '../schemas.ts';
import { hashToken } from '../security.ts';
import { getStock, lockRoomTypes } from '../stock.ts';
import { applyTaxes } from '../tax.ts';
import { lockReservation } from './folio.ts';
import { photoList } from './listing.ts';
import { getActivePlans, getRates, getTaxRules, nightPrice, violations, type Plan } from './rates.ts';
import { cancelRooms, createReservation, getReservation, reservationInput } from './reservations.ts';

const MAX_NIGHTS = 30, MAX_AHEAD = 400;
const party = { adults: z.coerce.number().int().min(1).max(16).default(2), children: z.coerce.number().int().min(0).max(8).default(0), rooms: z.coerce.number().int().min(1).max(8).default(1) };
type Party = { adults: number; children: number; rooms: number };
type Stay = Party & { arrival?: string; departure?: string };
const validStay = (v: Stay) => v.rooms <= v.adults && !v.arrival === !v.departure
  && (!v.arrival || (v.departure! > v.arrival && daysBetween(v.arrival, v.departure!) <= MAX_NIGHTS));
const stayMessage = 'Tanggal atau jumlah tamu tidak valid';
const stayQuery = z.object({ arrival: date.optional(), departure: date.optional(), ...party });

/** Tamu dibagi rata ke semua kamar; pembagian yang sama dipakai untuk menghitung harga dan membuat reservasi. */
export function splitParty(p: Party): { adults: number; children: number }[] {
  const share = (n: number, i: number) => Math.floor(n / p.rooms) + (i < n % p.rooms ? 1 : 0);
  // Anak dibagi dari kamar terakhir, supaya kamar yang dewasanya lebih sedikit terisi anak lebih dulu.
  return Array.from({ length: p.rooms }, (_, i) => ({ adults: share(p.adults, i), children: share(p.children, p.rooms - 1 - i) }));
}

/** Masuk ke satu hotel sebagai calon tamu. Kosong bila hotelnya sudah dinonaktifkan. */
async function enter(tx: Tx, deps: Deps, propertyId: string): Promise<Ctx | undefined> {
  await tx.setContext({ propertyId });
  const property = (await tx.one<Property>('select * from properties where id = $1', [propertyId]))!;
  await tx.setContext({ orgId: property.orgId });
  if ((await tx.one('select suspended_at from organizations where id = $1', [property.orgId]))!.suspendedAt) return undefined;
  return { tx, userId: null, role: 'guest', property, propertyId, today: todayIn(property.timezone, deps.now()) };
}

async function offers(ctx: Ctx, s: Stay, only?: string) {
  const plans = (await getActivePlans(ctx.tx, only ? [only] : null));
  if (!plans.length) return [];
  const rules = await getTaxRules(ctx, 'room'), rooms = splitParty(s);
  const total = (p: Plan, base: number) => rooms.reduce((sum, r) => sum + applyTaxes(nightPrice(p, base, r.adults, r.children), rules, ctx.property.pricesIncludeTax).total, 0);
  const fits = (p: Plan) => rooms.every((r) => r.adults <= p.maxAdults && r.children <= p.maxChildren);
  // Tanpa tanggal: harga dasar paket sebagai gambaran "mulai dari".
  if (!s.arrival || !s.departure) {
    const base = new Map((await ctx.tx.many('select id, base_price from rate_plans')).map((p) => [p.id, p.basePrice as number]));
    return plans.map((p) => ({ ratePlanId: p.id, name: p.name, mealPlan: p.mealPlan, roomTypeId: p.roomTypeId, nightly: total(p, base.get(p.id)!), total: null, nights: [], left: null, minStay: null, problem: fits(p) ? null : 'capacity' }));
  }
  const { arrival, departure } = s, open = arrival >= ctx.today && arrival <= addDays(ctx.today, MAX_AHEAD);
  const buffers = new Map((await ctx.tx.many('select id, channel_buffer from room_types')).map((t) => [t.id, t.channelBuffer as number]));
  const stock = Map.groupBy(await getStock(ctx.tx, [...new Set(plans.map((p) => p.roomTypeId))], arrival, departure), (d) => d.roomTypeId);
  const rates = Map.groupBy(await getRates(ctx.tx, plans.map((p) => p.id), arrival, addDays(departure, 1)), (d) => d.ratePlanId);
  return plans.map((p) => {
    const days = rates.get(p.id)!, broken = violations(days, arrival, departure);
    const nights = eachNight(arrival, departure).map((d, i) => ({ date: d, total: total(p, days[i]!.price) }));
    const left = Math.max(0, Math.min(...stock.get(p.roomTypeId)!.map((d) => d.available)) - buffers.get(p.roomTypeId)!);
    const sum = nights.reduce((n, d) => n + d.total, 0);
    const problem = !fits(p) ? 'capacity' : !open || left < s.rooms ? 'sold_out' : broken.includes('min_stay') ? 'min_stay' : broken.length ? 'closed' : null;
    return { ratePlanId: p.id, name: p.name, mealPlan: p.mealPlan, roomTypeId: p.roomTypeId, nightly: Math.round(sum / nights.length), total: sum, nights, left, minStay: days[0]!.minStay, problem };
  });
}
type Offer = Awaited<ReturnType<typeof offers>>[number];
const cheapest = (list: Offer[]) => list.filter((o) => !o.problem).sort((a, b) => a.nightly - b.nightly)[0] ?? null;

const card = (ctx: Ctx, l: Record<string, any>) => ({
  slug: l.slug, name: ctx.property.name, city: String(ctx.property.city ?? '').trim(), area: l.area, category: l.category, summary: l.summary });
/** Kunci fasilitas hotel dan semua tipe kamarnya, untuk menyaring hasil pencarian. */
const facilityKeys = (ctx: Ctx, types: Record<string, any>[]) => [...new Set([...ctx.property.facilities as string[], ...types.flatMap((t) => t.facilities as string[])])];
const photoUrl = (propertyId: string, photoId: string) => `/v1/public/photos/${propertyId}/${photoId}`;
const time = (t: unknown) => String(t).slice(0, 5);
const cancelLimit = (arrival: string, days: number | null) => (days === null ? null : addDays(arrival, -days));

export function publicRoutes(app: FastifyInstance, deps: Deps): void {
  const tags = ['Situs publik'];
  const limit = (max: number, timeWindow: string) => ({ rateLimit: { max, timeWindow } });
  /** Satu transaksi untuk calon tamu: hanya hotel yang ditayangkan yang terlihat. */
  const visit = <T>(fn: (tx: Tx) => Promise<T>) => deps.db.tx(async (tx) => { await tx.setContext({ publicSite: 'on' }); return fn(tx); });
  const open = async (tx: Tx, slug: string) => {
    const l = await tx.one('select * from listings where slug = $1 and published', [slug]);
    const ctx = l && (await enter(tx, deps, l.propertyId));
    if (!l || !ctx) throw notFound('Hotel');
    return { l, ctx };
  };
  const slug = z.object({ slug: z.string().max(60) });

  const search = stayQuery.extend({ city: text().optional() }).refine(validStay, stayMessage);
  app.get('/v1/public/hotels', { config: limit(120, '1 minute'), schema: { tags, summary: 'Cari hotel yang dijual di situs, beserta penawaran termurahnya', querystring: search } }, async (req) => {
    const q = req.query as z.output<typeof search>;
    return visit(async (tx) => {
      const hotels = [], cities = new Map<string, string>();
      for (const l of await tx.many('select * from listings where published order by slug')) {
        const ctx = await enter(tx, deps, l.propertyId);
        if (!ctx) continue;
        const c = card(ctx, l), key = c.city.toLowerCase();
        if (!cities.has(key)) cities.set(key, c.city);
        if (q.city && key !== q.city.toLowerCase()) continue;
        hotels.push({ ...c, facilities: facilityKeys(ctx, await ctx.tx.many('select facilities from room_types where active')), photos: (await photoList(ctx)).slice(0, 6).map((p) => photoUrl(ctx.propertyId, p.id)), best: cheapest(await offers(ctx, q)) });
      }
      return { cities: [...cities.values()].sort((a, b) => a.localeCompare(b, 'id')), hotels };
    });
  });

  const detail = stayQuery.refine(validStay, stayMessage);
  app.get('/v1/public/hotels/:slug', { config: limit(120, '1 minute'), schema: { tags, summary: 'Halaman satu hotel: profil, tipe kamar, dan penawaran', params: slug, querystring: detail } }, async (req) =>
    visit(async (tx) => {
      const { l, ctx } = await open(tx, (req.params as z.output<typeof slug>).slug), q = req.query as z.output<typeof detail>;
      const photos = await photoList(ctx), list = await offers(ctx, q), sold = new Set(list.map((o) => o.roomTypeId));
      const types = await ctx.tx.many('select id, name, description, beds, size_m2, max_adults, max_children, facilities, facilities_other from room_types where active order by name');
      return {
        ...card(ctx, l), facilities: facilityKeys(ctx, types), facilityGroups: describe(hotelFacilities, ctx.property.facilities as string[], ctx.property.facilitiesOther as string[]), description: l.description, houseRules: l.houseRules, freeCancelDays: l.freeCancelDays, today: ctx.today,
        address: ctx.property.address, phone: ctx.property.phone, checkIn: time(ctx.property.checkInTime), checkOut: time(ctx.property.checkOutTime),
        photos: photos.map((p) => ({ url: photoUrl(ctx.propertyId, p.id), roomTypeId: p.roomTypeId })),
        rooms: types.filter((t) => sold.has(t.id)).map(({ facilities, facilitiesOther, ...t }) => ({ ...t, facilityGroups: describe(roomFacilities, facilities, facilitiesOther) })), offers: list, best: cheapest(list),
      };
    }));

  const photo = z.object({ propertyId: id, photoId: id });
  app.get('/v1/public/photos/:propertyId/:photoId', { schema: { tags, summary: 'Foto hotel; ?size=thumb untuk versi kecil', params: photo, querystring: z.object({ size: z.enum(['thumb', 'full']).default('full') }) } }, async (req, reply) => {
    const p = req.params as z.output<typeof photo>, col = (req.query as { size: string }).size === 'thumb' ? 'thumb' : 'image';
    const row = await deps.db.tx(async (tx) => { await tx.setContext({ propertyId: p.propertyId }); return tx.one(`select content_type, ${col} as data from listing_photos where id = $1`, [p.photoId]); });
    if (!row) throw notFound('Foto');
    return reply.type(row.contentType).header('cache-control', 'public, max-age=31536000, immutable').header('x-content-type-options', 'nosniff').send(row.data);
  });

  // ---------- Pesanan tamu ----------
  const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/).describe('32 byte acak (base64url) buatan peramban tamu; menjadi kunci tautan bukti pemesanan dan mencegah pesanan ganda');
  const booking = z.object({
    token, ratePlanId: id, arrival: date, departure: date, adults: party.adults, children: party.children, rooms: party.rooms,
    guest: z.object({ name: text().min(2), phone: z.string().trim().regex(/^\+?[\d\s().-]{9,20}$/), email }), notes: text(500).optional(),
    payment: z.enum(['hotel']), expectedTotal: money.describe('Total yang dilihat tamu; ditolak bila harganya sudah berubah'),
  }).refine(validStay, stayMessage);

  /** Bukti pemesanan. Pemegang token melihat pesanannya sendiri saja. */
  async function receipt(ctx: Ctx, w: Record<string, any>) {
    const r: Record<string, any> & { rooms: Record<string, any>[] } = await getReservation(ctx, w.reservationId);
    // Di API publik, hotel lain yang tayang juga terbaca, jadi hotelnya disebut jelas.
    const l = await ctx.tx.one('select slug, published from listings where property_id = $1', [ctx.propertyId]);
    const statuses = r.rooms.map((x) => x.status as string), first = r.rooms[0]!;
    const status = statuses.find((s) => s === 'checked_in') ?? statuses.find((s) => s === 'confirmed') ?? statuses[0]!;
    return {
      code: r.code, status, createdAt: w.createdAt, payment: w.payment, total: w.total, freeCancelUntil: w.freeCancelUntil,
      canCancel: w.freeCancelUntil !== null && ctx.today <= w.freeCancelUntil && statuses.every((s) => s === 'confirmed'),
      arrival: first.arrival, departure: first.departure, roomTypeName: first.roomTypeName, ratePlanName: first.ratePlanName, rooms: r.rooms.length,
      adults: r.rooms.reduce((n, x) => n + x.adults, 0), children: r.rooms.reduce((n, x) => n + x.children, 0), guestName: r.guest!.name,
      hotel: { name: ctx.property.name, slug: l?.published ? l.slug : null, address: ctx.property.address, city: ctx.property.city, phone: ctx.property.phone, checkIn: time(ctx.property.checkInTime), checkOut: time(ctx.property.checkOutTime) },
    };
  }

  app.post('/v1/public/hotels/:slug/bookings', { config: limit(10, '10 minutes'), schema: { tags, summary: 'Pesan kamar, bayar di hotel. Permintaan ulang dengan token yang sama mengembalikan pesanan pertama', params: slug, body: booking } }, async (req) => {
    const b = req.body as z.output<typeof booking>, tokenHash = hashToken(b.token);
    return visit(async (tx) => {
      const { l, ctx } = await open(tx, (req.params as z.output<typeof slug>).slug);
      const [plan] = await getActivePlans(tx, [b.ratePlanId]);
      if (!plan) throw badRequest('invalid_rate_plan', 'Kamar ini sudah tidak dijual');
      // Kunci dulu: harga, stok, dan pesanan kembar diperiksa dalam keadaan yang tidak bisa berubah.
      await lockRoomTypes(tx, [plan.roomTypeId]);
      const old = await tx.one('select * from web_bookings where token_hash = $1', [tokenHash]);
      if (old) return receipt(ctx, old);
      const [offer] = await offers(ctx, b, b.ratePlanId);
      if (offer!.problem) throw conflict('not_available', 'Kamar ini baru saja tidak tersedia untuk pilihan Anda. Silakan pilih kamar atau tanggal lain', { problem: offer!.problem });
      if (offer!.total !== b.expectedTotal) throw conflict('price_changed', 'Harga kamar baru saja berubah. Periksa harga terbarunya, lalu pesan lagi', { total: offer!.total });
      const r: Record<string, any> = await createReservation(ctx, reservationInput.parse({
        guest: b.guest, source: 'website', channelName: 'Bobo', notes: b.notes,
        rooms: splitParty(b).map((p) => ({ ratePlanId: b.ratePlanId, arrival: b.arrival, departure: b.departure, ...p })),
      }));
      const w = await tx.insert('web_bookings', { propertyId: ctx.propertyId, reservationId: r.id, tokenHash, payment: b.payment, total: offer!.total, freeCancelUntil: cancelLimit(b.arrival, l.freeCancelDays) });
      return receipt(ctx, w);
    });
  });

  const byToken = <T>(raw: string, fn: (ctx: Ctx, w: Record<string, any>) => Promise<T>) => deps.db.tx(async (tx) => {
    const tokenHash = hashToken(raw);
    await tx.setContext({ bookingHash: tokenHash });
    const w = await tx.one('select * from web_bookings where token_hash = $1', [tokenHash]);
    const ctx = w && (await enter(tx, deps, w.propertyId));
    if (!w || !ctx) throw notFound('Pesanan');
    return fn(ctx, w);
  });
  // Token dikirim di isi permintaan, bukan di alamat, supaya tidak tersimpan di catatan server.
  const secret = z.object({ token });
  app.post('/v1/public/bookings/view', { config: limit(60, '1 minute'), schema: { tags, summary: 'Bukti pemesanan', body: secret } }, (req) => byToken((req.body as { token: string }).token, receipt));
  app.post('/v1/public/bookings/cancel', { config: limit(10, '1 minute'), schema: { tags, summary: 'Tamu membatalkan pesanannya selama masih dalam batas batal gratis', body: secret } }, (req) =>
    byToken((req.body as { token: string }).token, async (ctx, w) => {
      await lockReservation(ctx, w.reservationId);
      if (!(await receipt(ctx, w)).canCancel) throw conflict('cannot_cancel', 'Pesanan ini tidak bisa dibatalkan lewat situs. Hubungi hotelnya');
      await cancelRooms(ctx, w.reservationId, null);
      await audit(ctx, 'reservation.cancel', w.reservationId, { reason: 'Dibatalkan tamu lewat situs' });
      return receipt(ctx, w);
    }));
}
