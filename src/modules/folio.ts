import { z } from 'zod';
import { audit, type Ctx, type Route } from '../context.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { dateRange, id, money, text } from '../schemas.ts';
import { applyTaxes } from '../tax.ts';
import { getTaxRules } from './rates.ts';

/** Kunci reservasi. Semua perubahan status dan tagihan melewati ini supaya tidak saling mendahului. */
export async function lockReservation(ctx: Ctx, reservationId: string) {
  const r = await ctx.tx.one('select * from reservations where id = $1 for no key update', [reservationId]);
  if (!r) throw notFound('Reservasi');
  return r;
}
async function lockOpenFolio(ctx: Ctx, reservationId: string) {
  const r = await lockReservation(ctx, reservationId);
  if (await ctx.tx.one('select 1 as ok from invoices where reservation_id = $1 and voided_at is null', [reservationId]))
    throw conflict('folio_locked', 'Invoice sudah terbit. Batalkan invoice dulu untuk mengubah tagihan');
  return r;
}

interface Charge {
  reservationId: string; category: string; description: string; price: number;
  tax: 'room' | 'extra' | null; includesTax: boolean; nightId?: string; date: string;
}
/** Pemanggil sudah memegang kunci reservasi. */
export async function postCharge(ctx: Ctx, c: Charge) {
  const t = applyTaxes(c.price, c.tax ? await getTaxRules(ctx, c.tax) : [], c.includesTax);
  const e = await ctx.tx.insert('folio_entries', {
    propertyId: ctx.propertyId, reservationId: c.reservationId, kind: 'charge', category: c.category, description: c.description,
    businessDate: c.date, netAmount: t.net, amount: t.total, reservationNightId: c.nightId, createdBy: ctx.userId,
  });
  for (const l of t.taxes) await ctx.tx.many(
    'insert into folio_entry_taxes (property_id, entry_id, tax_id, name, rate_bp, amount) values ($1,$2,$3,$4,$5,$6)',
    [ctx.propertyId, e.id, l.taxId, l.name, l.rateBp, l.amount]);
  return { ...e, taxes: t.taxes };
}
/** Tagihkan malam sebelum `before` yang belum pernah ditagih. Aman dipanggil berulang. */
export async function postRoomNights(ctx: Ctx, reservationRoomId: string, before: string): Promise<number> {
  const nights = await ctx.tx.many(
    `select n.id, n.date, n.price, rr.reservation_id, rr.price_includes_tax, t.name as type_name
     from reservation_nights n join reservation_rooms rr on rr.id = n.reservation_room_id join room_types t on t.id = rr.room_type_id
     where rr.id = $1 and n.date < $2 and not exists (select 1 from folio_entries f where f.reservation_night_id = n.id)
     order by n.date`, [reservationRoomId, before]);
  for (const n of nights) await postCharge(ctx, {
    reservationId: n.reservationId, category: 'room', description: `Kamar ${n.typeName}, malam ${n.date}`,
    price: n.price, tax: 'room', includesTax: n.priceIncludesTax, nightId: n.id, date: n.date,
  });
  return nights.length;
}
export async function getBalance(ctx: Ctx, reservationId: string): Promise<number> {
  return (await ctx.tx.one(
    `select coalesce(sum(case kind when 'payment' then -amount else amount end), 0)::bigint as balance
     from folio_entries where reservation_id = $1 and voided_at is null`, [reservationId]))!.balance;
}

async function getFolio(ctx: Ctx, reservationId: string) {
  if (!(await ctx.tx.one('select 1 as ok from reservations where id = $1', [reservationId]))) throw notFound('Reservasi');
  const entries = await ctx.tx.many(
    `select f.*, coalesce((select jsonb_agg(jsonb_build_object('name', t.name, 'rateBp', t.rate_bp, 'amount', t.amount) order by t.name)
       from folio_entry_taxes t where t.entry_id = f.id), '[]') as taxes
     from folio_entries f where reservation_id = $1 order by business_date, created_at, id`, [reservationId]);
  const pending = await ctx.tx.many(
    `select n.price, rr.price_includes_tax from reservation_nights n join reservation_rooms rr on rr.id = n.reservation_room_id
     where rr.reservation_id = $1 and rr.status in ('confirmed', 'checked_in') and not n.released
       and not exists (select 1 from folio_entries f where f.reservation_night_id = n.id)`, [reservationId]);
  const rules = await getTaxRules(ctx, 'room');
  const pendingRoomCharges = pending.reduce((s, n) => s + applyTaxes(n.price, rules, n.priceIncludesTax).total, 0);
  const sum = (kind: string) => entries.filter((e) => e.kind === kind && !e.voidedAt).reduce((s, e) => s + e.amount, 0);
  const balance = await getBalance(ctx, reservationId);
  return {
    currency: ctx.property.currency, entries, totalCharges: sum('charge'), totalPayments: sum('payment'), totalRefunds: sum('refund'),
    balance, pendingRoomCharges, estimatedFinalBalance: balance + pendingRoomCharges,
    invoices: await ctx.tx.many('select id, number, issued_at, voided_at, void_reason from invoices where reservation_id = $1 order by issued_at', [reservationId]),
  };
}

const method = z.enum(['cash', 'bank_transfer', 'card', 'qris', 'ewallet', 'ota', 'other']).describe('ota = tamu sudah membayar ke OTA');
const positive = money.min(1);

export function folioRoutes(route: Route): void {
  const tag = 'Tagihan';
  const params = z.object({ reservationId: id });
  route({ method: 'GET', url: '/reservations/:reservationId/folio', tag, summary: 'Tagihan tamu dan sisa yang harus dibayar', permission: 'reservations:read', params,
    handler: (ctx, { params }) => getFolio(ctx, params.reservationId) });

  route({ method: 'POST', url: '/reservations/:reservationId/charges', tag, summary: 'Tambah biaya layanan (pajak dihitung otomatis)', permission: 'folio:write', params, idempotent: true,
    body: z.object({
      category: z.enum(['fnb', 'laundry', 'minibar', 'spa', 'transport', 'extra_bed', 'damage', 'other']),
      description: text(500), unitPrice: money, quantity: z.number().int().min(1).max(1000).default(1),
      taxable: z.boolean().default(true),
    }),
    handler: async (ctx, { params, body }) => {
      await lockOpenFolio(ctx, params.reservationId);
      const e = await postCharge(ctx, {
        reservationId: params.reservationId, category: body.category, description: body.quantity > 1 ? `${body.description} x${body.quantity}` : body.description,
        price: body.unitPrice * body.quantity, tax: body.taxable ? 'extra' : null, includesTax: ctx.property.pricesIncludeTax, date: ctx.today,
      });
      await audit(ctx, 'folio.charge', params.reservationId, body);
      return e;
    } });

  const pay = z.object({ amount: positive, method, description: text(500).optional(), isDeposit: z.boolean().default(false) });
  route({ method: 'POST', url: '/reservations/:reservationId/payments', tag, summary: 'Catat pembayaran atau deposit', permission: 'folio:write', params, idempotent: true, body: pay,
    handler: async (ctx, { params, body }) => {
      await lockOpenFolio(ctx, params.reservationId);
      await audit(ctx, 'folio.payment', params.reservationId, body);
      return ctx.tx.insert('folio_entries', {
        propertyId: ctx.propertyId, reservationId: params.reservationId, kind: 'payment', category: body.method,
        description: body.description ?? (body.isDeposit ? 'Deposit' : 'Pembayaran'), businessDate: ctx.today,
        netAmount: body.amount, amount: body.amount, isDeposit: body.isDeposit, createdBy: ctx.userId,
      });
    } });
  route({ method: 'POST', url: '/reservations/:reservationId/refunds', tag, summary: 'Catat pengembalian uang ke tamu', permission: 'folio:write', params, idempotent: true,
    body: pay.omit({ isDeposit: true }),
    handler: async (ctx, { params, body }) => {
      await lockOpenFolio(ctx, params.reservationId);
      const { paid } = (await ctx.tx.one(
        `select coalesce(sum(case kind when 'payment' then amount when 'refund' then -amount else 0 end), 0)::bigint as paid
         from folio_entries where reservation_id = $1 and voided_at is null`, [params.reservationId]))!;
      if (body.amount > paid) throw badRequest('refund_too_large', 'Pengembalian melebihi uang yang diterima', { paid });
      await audit(ctx, 'folio.refund', params.reservationId, body);
      return ctx.tx.insert('folio_entries', {
        propertyId: ctx.propertyId, reservationId: params.reservationId, kind: 'refund', category: body.method,
        description: body.description ?? 'Pengembalian uang', businessDate: ctx.today, netAmount: body.amount, amount: body.amount, createdBy: ctx.userId,
      });
    } });
  route({ method: 'POST', url: '/folio-entries/:entryId/void', tag, summary: 'Batalkan satu baris tagihan atau pembayaran; barisnya tetap tersimpan', permission: 'folio:void',
    params: z.object({ entryId: id }), body: z.object({ reason: text(500) }),
    handler: async (ctx, { params, body }) => {
      const found = await ctx.tx.one('select reservation_id from folio_entries where id = $1', [params.entryId]);
      if (!found) throw notFound('Baris tagihan');
      await lockOpenFolio(ctx, found.reservationId);
      const e = await ctx.tx.one(
        'update folio_entries set voided_at = now(), voided_by = $2, void_reason = $3 where id = $1 and voided_at is null returning *', [params.entryId, ctx.userId, body.reason]);
      if (!e) throw conflict('already_voided', 'Baris ini sudah dibatalkan');
      await audit(ctx, 'folio.void', found.reservationId, { entryId: e.id, amount: e.amount, reason: body.reason });
      return e;
    } });

  route({ method: 'POST', url: '/reservations/:reservationId/invoice', tag, summary: 'Terbitkan invoice; tagihan terkunci setelahnya', permission: 'folio:write', params,
    handler: async (ctx, { params }) => {
      const r = await lockOpenFolio(ctx, params.reservationId);
      if (await ctx.tx.one(`select 1 as ok from reservation_rooms where reservation_id = $1 and status in ('confirmed', 'checked_in')`, [r.id]))
        throw conflict('stay_not_finished', 'Invoice baru bisa terbit setelah semua kamar check-out atau dibatalkan');
      const folio = await getFolio(ctx, r.id);
      const year = Number(ctx.today.slice(0, 4));
      const { lastNumber } = (await ctx.tx.one(
        `insert into invoice_counters (property_id, year, last_number) values ($1,$2,1)
         on conflict (property_id, year) do update set last_number = invoice_counters.last_number + 1 returning last_number`, [ctx.propertyId, year]))!;
      const guest = await ctx.tx.one('select name, email, phone from guests where id = $1', [r.guestId]);
      const { name, address, city, phone, email } = ctx.property;
      const snapshot = {
        property: { name, address, city, phone, email }, guest, reservationCode: r.code, date: ctx.today, currency: folio.currency,
        currencyDecimals: ctx.property.currencyDecimals,
        entries: folio.entries.filter((e) => !e.voidedAt).map((e) => ({
          date: e.businessDate, kind: e.kind, category: e.category, description: e.description, net: e.netAmount, taxes: e.taxes, amount: e.amount })),
        totalCharges: folio.totalCharges, totalPayments: folio.totalPayments, totalRefunds: folio.totalRefunds, balance: folio.balance,
      };
      const inv = await ctx.tx.insert('invoices', {
        propertyId: ctx.propertyId, reservationId: r.id, number: `INV-${year}-${String(lastNumber).padStart(5, '0')}`, issuedBy: ctx.userId, snapshot });
      await audit(ctx, 'invoice.issue', r.id, { number: inv.number });
      return inv;
    } });
  route({ method: 'GET', url: '/invoices/:invoiceId', tag, summary: 'Isi invoice', permission: 'reservations:read', params: z.object({ invoiceId: id }),
    handler: async (ctx, { params }) => {
      const inv = await ctx.tx.one('select * from invoices where id = $1', [params.invoiceId]);
      if (!inv) throw notFound('Invoice');
      return inv;
    } });
  route({ method: 'POST', url: '/invoices/:invoiceId/void', tag, summary: 'Batalkan invoice; nomornya tidak dipakai ulang', permission: 'folio:void',
    params: z.object({ invoiceId: id }), body: z.object({ reason: text(500) }),
    handler: async (ctx, { params, body }) => {
      const inv = await ctx.tx.one('update invoices set voided_at = now(), void_reason = $2 where id = $1 and voided_at is null returning *', [params.invoiceId, body.reason]);
      if (!inv) throw notFound('Invoice aktif');
      await audit(ctx, 'invoice.void', inv.reservationId, { number: inv.number, reason: body.reason });
      return inv;
    } });

  route({ method: 'GET', url: '/revenue', tag, permission: 'reports:read', query: dateRange(366),
    summary: 'Pendapatan yang sudah ditagihkan, sebelum pajak dan service, menurut tanggal bisnis (`to` tidak ikut)',
    handler: (ctx, { query }) => ctx.tx.one(
      `select coalesce(sum(net_amount) filter (where category = 'room'), 0)::bigint as room,
              coalesce(sum(net_amount) filter (where category <> 'room'), 0)::bigint as other, coalesce(sum(net_amount), 0)::bigint as total
       from folio_entries where kind = 'charge' and voided_at is null and business_date >= $1 and business_date < $2`, [query.from, query.to]) });

  route({ method: 'POST', url: '/night-audit', tag, permission: 'folio:write',
    summary: 'Tutup hari: tagihkan malam yang sudah lewat untuk semua tamu menginap. Aman diulang',
    handler: async (ctx) => {
      const rooms = await ctx.tx.many(`select id, reservation_id from reservation_rooms where status = 'checked_in' order by reservation_id, id`);
      let postedNights = 0;
      for (const rr of rooms) {
        await lockReservation(ctx, rr.reservationId);
        // Bisa saja baru check-out saat menunggu kunci.
        if (!(await ctx.tx.one(`select 1 as ok from reservation_rooms where id = $1 and status = 'checked_in'`, [rr.id]))) continue;
        const n = await postRoomNights(ctx, rr.id, ctx.today);
        postedNights += n;
        if (n) await ctx.tx.many(
          `update rooms set housekeeping_status = 'dirty' where id =
             (select room_id from room_occupancies where reservation_room_id = $1 order by lower(period) desc limit 1)`, [rr.id]);
      }
      const lateArrivals = await ctx.tx.many(
        `select rr.id as reservation_room_id, r.id as reservation_id, r.code, g.name as guest_name, rr.arrival
         from reservation_rooms rr join reservations r on r.id = rr.reservation_id join guests g on g.id = r.guest_id
         where rr.status = 'confirmed' and rr.arrival < $1 order by rr.arrival`, [ctx.today]);
      await audit(ctx, 'night_audit', null, { date: ctx.today, postedNights });
      return { date: ctx.today, postedNights, lateArrivals };
    } });
}
