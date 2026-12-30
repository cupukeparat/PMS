import { z } from 'zod';
import { audit, type Ctx, type Route } from '../context.ts';
import type { Tx } from '../db.ts';
import { addDays, daysBetween, eachNight } from '../dates.ts';
import { badRequest, notFound } from '../errors.ts';
import { code, date, dateRange, id, money, text } from '../schemas.ts';
import { getStock } from '../stock.ts';
import { applyTaxes, type TaxRule } from '../tax.ts';

export interface RateDay {
  ratePlanId: string; date: string; price: number; minStay: number | null; maxStay: number | null;
  closedToArrival: boolean; closedToDeparture: boolean; stopSell: boolean;
}
export interface Plan {
  id: string; code: string; name: string; mealPlan: string; roomTypeId: string; roomTypeName: string; extraAdultPrice: number; extraChildPrice: number;
  baseOccupancy: number; maxAdults: number; maxChildren: number;
}

/** Harga dan aturan yang berlaku per tanggal (`to` tidak ikut). */
export function getRates(tx: Tx, ratePlanIds: string[] | null, from: string, to: string): Promise<RateDay[]> {
  return tx.many<RateDay>(
    `select p.id as rate_plan_id, d::date as date, coalesce(r.price, p.base_price) as price, r.min_stay, r.max_stay,
            coalesce(r.closed_to_arrival, false) as closed_to_arrival, coalesce(r.closed_to_departure, false) as closed_to_departure,
            coalesce(r.stop_sell, false) as stop_sell
     from rate_plans p cross join generate_series($2::date, $3::date - 1, interval '1 day') d
     left join rate_days r on r.rate_plan_id = p.id and r.date = d::date
     where ($1::uuid[] is null or p.id = any($1)) order by p.id, d`, [ratePlanIds, from, to]);
}
/** Paket yang masih dijual: paket dan tipe kamarnya aktif. */
export function getActivePlans(tx: Tx, ids: string[] | null): Promise<Plan[]> {
  return tx.many<Plan>(
    `select p.id, p.code, p.name, p.meal_plan, p.room_type_id, t.name as room_type_name, p.extra_adult_price, p.extra_child_price,
            t.base_occupancy, t.max_adults, t.max_children
     from rate_plans p join room_types t on t.id = p.room_type_id
     where p.active and t.active and ($1::uuid[] is null or p.id = any($1)) order by t.name, p.name`, [ids]);
}
export const nightPrice = (plan: Plan, base: number, adults: number, children: number): number =>
  base + Math.max(0, adults - plan.baseOccupancy) * plan.extraAdultPrice + children * plan.extraChildPrice;

/** Aturan jual yang dilanggar; `days` harus mencakup tanggal keberangkatan. */
export function violations(days: RateDay[], arrival: string, departure: string): string[] {
  const nights = daysBetween(arrival, departure);
  const first = days.find((d) => d.date === arrival)!;
  const last = days.find((d) => d.date === departure)!;
  const out: string[] = [];
  if (days.some((d) => d.stopSell && d.date >= arrival && d.date < departure)) out.push('stop_sell');
  if (first.closedToArrival) out.push('closed_to_arrival');
  if (last.closedToDeparture) out.push('closed_to_departure');
  if (first.minStay && nights < first.minStay) out.push('min_stay');
  if (first.maxStay && nights > first.maxStay) out.push('max_stay');
  return out;
}
export function getTaxRules(ctx: Ctx, target: 'room' | 'extra'): Promise<TaxRule[]> {
  return ctx.tx.many<TaxRule>(
    'select id, name, rate_bp, compound from taxes where active and $1 = any(applies_to) order by position, id', [target]);
}

const plan = z.object({
  roomTypeId: id, code, name: text(),
  mealPlan: z.enum(['room_only', 'breakfast', 'half_board', 'full_board', 'all_inclusive']).optional(),
  basePrice: money, extraAdultPrice: money.optional(), extraChildPrice: money.optional(),
});
const stay = z.number().int().min(1).max(365).nullish();

export function rateRoutes(route: Route): void {
  const tag = 'Harga';
  route({ method: 'GET', url: '/rate-plans', tag, summary: 'Daftar paket harga', permission: 'property:read',
    handler: (ctx) => ctx.tx.many('select * from rate_plans order by name') });
  route({ method: 'POST', url: '/rate-plans', tag, summary: 'Tambah paket harga', permission: 'rates:write', body: plan,
    handler: async (ctx, { body }) => {
      const p = await ctx.tx.insert('rate_plans', { ...body, propertyId: ctx.propertyId });
      await audit(ctx, 'rate_plan.create', p.id, body);
      return p;
    } });
  route({ method: 'PATCH', url: '/rate-plans/:ratePlanId', tag, summary: 'Ubah paket harga; booking lama tetap memakai harga lama', permission: 'rates:write',
    params: z.object({ ratePlanId: id }), body: plan.omit({ roomTypeId: true }).partial().extend({ active: z.boolean().optional() }),
    handler: async (ctx, { params, body }) => {
      const p = await ctx.tx.update('rate_plans', params.ratePlanId, body);
      if (!p) throw notFound('Paket harga');
      await audit(ctx, 'rate_plan.update', p.id, body);
      return p;
    } });

  route({ method: 'GET', url: '/rates', tag, summary: 'Harga dan aturan per tanggal', permission: 'property:read', query: dateRange(120),
    handler: (ctx, { query }) => getRates(ctx.tx, null, query.from, query.to) });
  const change = z.object({
    price: money.nullish().describe('null: kembali ke harga dasar paket'),
    minStay: stay, maxStay: stay,
    closedToArrival: z.boolean().optional(), closedToDeparture: z.boolean().optional(), stopSell: z.boolean().optional(),
  });
  route({ method: 'PUT', url: '/rates', tag, summary: 'Ubah harga atau aturan secara massal. Kolom yang tidak dikirim tidak berubah', permission: 'rates:write',
    body: change.extend({
      ratePlanIds: z.array(id).min(1).max(200), from: date, to: date.describe('Tanggal terakhir, ikut diubah'),
      weekdays: z.array(z.number().int().min(1).max(7)).min(1).optional().describe('1 = Senin sampai 7 = Minggu'),
    }).refine((v) => v.to >= v.from && daysBetween(v.from, v.to) < 750, 'Rentang tanggal tidak valid (paling jauh 750 hari)'),
    handler: async (ctx, { body }) => {
      const { ratePlanIds, from, to, weekdays, ...rest } = body;
      if (from < ctx.today) throw badRequest('past_date', 'Harga tanggal yang sudah lewat tidak bisa diubah');
      const names = { price: 'price', minStay: 'min_stay', maxStay: 'max_stay', closedToArrival: 'closed_to_arrival', closedToDeparture: 'closed_to_departure', stopSell: 'stop_sell' };
      const keys = (Object.keys(names) as (keyof typeof names)[]).filter((k) => rest[k] !== undefined);
      if (!keys.length) throw badRequest('empty_change', 'Tidak ada yang diubah');
      const found = await ctx.tx.many('select id from rate_plans where id = any($1)', [ratePlanIds]);
      if (found.length !== new Set(ratePlanIds).size) throw notFound('Paket harga');
      const cols = keys.map((k) => names[k]);
      const rows = await ctx.tx.many(
        `insert into rate_days (property_id, rate_plan_id, date, ${cols.join(',')})
         select $1, p, d::date, ${cols.map((_, i) => `$${i + 6}`).join(',')}
         from (select distinct unnest($2::uuid[]) p) x cross join generate_series($3::date, $4::date, interval '1 day') d
         where $5::int[] is null or extract(isodow from d)::int = any($5)
         on conflict (rate_plan_id, date) do update set ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}
         returning 1 as ok`,
        [ctx.propertyId, ratePlanIds, from, to, weekdays ?? null, ...keys.map((k) => rest[k])]);
      await audit(ctx, 'rate.update', null, body);
      return { updatedDays: rows.length };
    } });

  route({ method: 'GET', url: '/inventory', tag, summary: 'Stok per tipe kamar per tanggal. Angka negatif berarti overbooking', permission: 'property:read', query: dateRange(120),
    handler: async (ctx, { query }) => {
      const buffers = new Map((await ctx.tx.many('select id, channel_buffer from room_types')).map((t) => [t.id, t.channelBuffer as number]));
      return (await getStock(ctx.tx, null, query.from, query.to))
        .map((d) => ({ ...d, availableForChannels: Math.max(0, d.available - buffers.get(d.roomTypeId)!) }));
    } });

  route({ method: 'GET', url: '/availability', tag, summary: 'Cari kamar kosong beserta total harga dan pajaknya', permission: 'reservations:read',
    query: z.object({ arrival: date, departure: date, adults: z.coerce.number().int().min(1).max(50).default(2), children: z.coerce.number().int().min(0).max(50).default(0) })
      .refine((v) => v.departure > v.arrival && daysBetween(v.arrival, v.departure) <= 365, 'Tanggal menginap tidak valid'),
    handler: async (ctx, { query: { arrival, departure, adults, children } }) => {
      const plans = await getActivePlans(ctx.tx, null);
      const stock = Map.groupBy(await getStock(ctx.tx, null, arrival, departure), (d) => d.roomTypeId);
      const rates = Map.groupBy(await getRates(ctx.tx, plans.map((p) => p.id), arrival, addDays(departure, 1)), (d) => d.ratePlanId);
      const rules = await getTaxRules(ctx, 'room');
      return plans.filter((p) => adults <= p.maxAdults && children <= p.maxChildren).map((p) => {
        const days = rates.get(p.id)!;
        const nights = eachNight(arrival, departure).map((d, i) => {
          const t = applyTaxes(nightPrice(p, days[i]!.price, adults, children), rules, ctx.property.pricesIncludeTax);
          return { date: d, net: t.net, total: t.total };
        });
        const restrictions = violations(days, arrival, departure);
        const available = Math.max(0, Math.min(...stock.get(p.roomTypeId)!.map((s) => s.available)));
        return {
          ratePlanId: p.id, ratePlanName: p.name, mealPlan: p.mealPlan, roomTypeId: p.roomTypeId, roomTypeName: p.roomTypeName,
          available, restrictions, bookable: available > 0 && !restrictions.length, currency: ctx.property.currency,
          net: nights.reduce((s, n) => s + n.net, 0), total: nights.reduce((s, n) => s + n.total, 0), nights,
        };
      });
    } });
}
