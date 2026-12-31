import { z } from 'zod';
import { audit, type Ctx, type Route } from '../context.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { expenseCategories, financeMethods, incomeCategories, receiptLimits } from '../finance.ts';
import { base64, imageType } from '../image.ts';
import { date, dateRange, id, money, text } from '../schemas.ts';

const kind = z.enum(['income', 'expense']);
const has = (list: object, key: string) => Object.hasOwn(list, key);
const fields = z.object({
  kind, category: z.string().max(40), description: text(300), party: text(200).nullable().default(null), date, amount: money.min(1),
  paidOn: date.nullable().describe('null = belum dibayar (biaya) atau belum diterima (pendapatan)'), method: z.enum(financeMethods).nullable(),
  receipt: base64(receiptLimits.image).optional().describe('Foto bukti dalam base64; kosong = tidak berubah'),
}).refine((v) => has(v.kind === 'income' ? incomeCategories : expenseCategories, v.category), { path: ['category'], message: 'Kategori tidak dikenal' })
  .refine((v) => (v.paidOn === null) === (v.method === null), { path: ['method'], message: 'Tanggal dan cara bayar diisi bersama' });
type Fields = z.output<typeof fields>;

function check(ctx: Ctx, v: Fields): void {
  if (v.date > ctx.today || (v.paidOn && v.paidOn > ctx.today)) throw badRequest('future_date', 'Tanggal tidak boleh setelah hari ini');
}
async function saveReceipt(ctx: Ctx, entryId: string, image?: Buffer): Promise<void> {
  if (!image) return;
  const type = imageType(image);
  if (!type) throw badRequest('not_an_image', 'Berkas ini bukan foto JPEG, PNG, atau WebP');
  // Kunci baris hotel supaya batas tempat tetap berlaku saat beberapa bukti dikirim bersamaan.
  await ctx.tx.one('select id from properties where id = $1 for no key update', [ctx.propertyId]);
  const { used } = (await ctx.tx.one('select coalesce(sum(octet_length(image)), 0)::bigint as used from finance_receipts where entry_id <> $1', [entryId]))!;
  if (used + image.length > receiptLimits.total) throw conflict('receipt_space_full', 'Tempat foto bukti sudah penuh. Simpan catatan tanpa foto');
  await ctx.tx.many(
    `insert into finance_receipts (entry_id, property_id, content_type, image) values ($1,$2,$3,$4)
     on conflict (entry_id) do update set content_type = $3, image = $4, created_at = now()`, [entryId, ctx.propertyId, type, image]);
}
async function lockEntry(ctx: Ctx, entryId: string) {
  const e = await ctx.tx.one('select * from finance_entries where id = $1 for update', [entryId]);
  if (!e) throw notFound('Catatan keuangan');
  if (e.voidedAt) throw conflict('already_voided', 'Catatan ini sudah dibatalkan');
  return e;
}

export function financeRoutes(route: Route): void {
  const tag = 'Keuangan';
  const params = z.object({ entryId: id });
  route({ method: 'GET', url: '/finance/summary', tag, permission: 'finance:read', query: dateRange(366),
    summary: 'Pendapatan, biaya, dan laba menurut tanggal catatan (`to` tidak ikut). Pendapatan tamu dibaca dari tagihan, sebelum pajak dan service',
    handler: async (ctx, { query }) => {
      const range = [query.from, query.to];
      const guest = await ctx.tx.many<{ category: string; amount: number }>(
        `select category, sum(net_amount)::bigint as amount from folio_entries
         where kind = 'charge' and voided_at is null and business_date >= $1 and business_date < $2 group by category having sum(net_amount) <> 0 order by 2 desc, 1`, range);
      const manual = await ctx.tx.many<{ kind: string; category: string; amount: number }>(
        `select kind, category, sum(amount)::bigint as amount from finance_entries
         where voided_at is null and date >= $1 and date < $2 group by kind, category order by 3 desc, 2`, range);
      const { taxes } = (await ctx.tx.one(
        `select coalesce(sum(amount - net_amount), 0)::bigint as taxes from folio_entries
         where kind = 'charge' and voided_at is null and business_date >= $1 and business_date < $2`, range))!;
      const unpaid = (await ctx.tx.one(
        `select coalesce(sum(amount) filter (where kind = 'expense'), 0)::bigint as expense, coalesce(sum(amount) filter (where kind = 'income'), 0)::bigint as income
         from finance_entries where voided_at is null and paid_on is null`))!;
      const pick = (k: string) => manual.filter((m) => m.kind === k).map(({ category, amount }) => ({ category, amount }));
      const sum = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);
      const other = pick('income'), expense = pick('expense');
      const totalIncome = sum(guest) + sum(other), totalExpense = sum(expense);
      return { guest, other, expense, totalIncome, totalExpense, profit: totalIncome - totalExpense, taxes, unpaid };
    } });

  route({ method: 'GET', url: '/finance/entries', tag, summary: 'Catatan biaya atau pendapatan dalam rentang tanggal, atau semua yang belum lunas (`unpaid`)', permission: 'finance:read',
    query: z.object({ kind, from: date.optional(), to: date.optional(), unpaid: z.enum(['true', 'false']).default('false') })
      .refine((v) => v.unpaid === 'true' || (v.from && v.to), 'Isi rentang tanggal'),
    handler: (ctx, { query }) => ctx.tx.many(
      `select e.id, e.kind, e.category, e.description, e.party, e.date, e.amount, e.paid_on, e.method, e.voided_at, e.void_reason, u.name as created_by_name,
         exists (select 1 from finance_receipts r where r.entry_id = e.id) as has_receipt
       from finance_entries e left join users u on u.id = e.created_by
       where e.kind = $1 and case when $2 then e.paid_on is null and e.voided_at is null else e.date >= $3::date and e.date < $4::date end
       order by e.date desc, e.created_at desc, e.id`, [query.kind, query.unpaid === 'true', query.from ?? null, query.to ?? null]) });

  route({ method: 'POST', url: '/finance/entries', tag, summary: 'Catat biaya atau pendapatan di luar tagihan tamu', permission: 'finance:write', idempotent: true, body: fields,
    handler: async (ctx, { body }) => {
      check(ctx, body);
      const { receipt, ...values } = body;
      const e = await ctx.tx.insert('finance_entries', { propertyId: ctx.propertyId, ...values, createdBy: ctx.userId });
      await saveReceipt(ctx, e.id, receipt);
      await audit(ctx, `finance.${body.kind}_add`, e.id, { ...values, name: body.description });
      return { id: e.id };
    } });
  route({ method: 'PUT', url: '/finance/entries/:entryId', tag, summary: 'Ubah catatan; isi lamanya tersimpan di riwayat', permission: 'finance:write', params, body: fields,
    handler: async (ctx, { params, body }) => {
      const old = await lockEntry(ctx, params.entryId);
      if (old.kind !== body.kind) throw badRequest('kind_fixed', 'Biaya tidak bisa diubah menjadi pendapatan, atau sebaliknya');
      check(ctx, body);
      const { receipt, ...values } = body;
      await ctx.tx.update('finance_entries', old.id, values);
      await saveReceipt(ctx, old.id, receipt);
      const before = Object.fromEntries(Object.keys(values).map((k) => [k, old[k]]));
      await audit(ctx, 'finance.update', old.id, { ...values, name: body.description, receiptChanged: !!receipt, before });
      return { id: old.id };
    } });
  route({ method: 'POST', url: '/finance/entries/:entryId/void', tag, summary: 'Batalkan catatan; barisnya tetap tersimpan', permission: 'finance:write', params, body: z.object({ reason: text(500) }),
    handler: async (ctx, { params, body }) => {
      const e = await lockEntry(ctx, params.entryId);
      await ctx.tx.many('update finance_entries set voided_at = now(), voided_by = $2, void_reason = $3 where id = $1', [e.id, ctx.userId, body.reason]);
      await audit(ctx, 'finance.void', e.id, { name: e.description, amount: e.amount, reason: body.reason });
      return { ok: true };
    } });
  route({ method: 'GET', url: '/finance/entries/:entryId/receipt', tag, summary: 'Foto bukti dalam base64', permission: 'finance:read', params,
    handler: async (ctx, { params }) => {
      const r = await ctx.tx.one('select content_type, image from finance_receipts where entry_id = $1', [params.entryId]);
      if (!r) throw notFound('Bukti');
      return { contentType: r.contentType, data: r.image.toString('base64') };
    } });
}
