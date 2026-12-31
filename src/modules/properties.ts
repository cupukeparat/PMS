import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getSop, sopSchema } from '../check-in-sop.ts';
import { audit, authenticate, type Ctx, type Deps, type Route } from '../context.ts';
import { isTimezone } from '../dates.ts';
import { badRequest, conflict, forbidden, notFound, suspended } from '../errors.ts';
import { email, id, phone, text } from '../schemas.ts';
import { hashToken, newToken } from '../security.ts';
import { resetRefusal } from './access.ts';
import { sendWhatsapp, type Message } from './whatsapp.ts';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const decimals = { IDR: 0, USD: 2, SGD: 2, MYR: 2, EUR: 2, AUD: 2, THB: 2, JPY: 0 } as const;
const settings = z.object({
  name: text(),
  address: text(500).nullish(), city: text().nullish(), phone: text(50).nullish(), email: email.nullish(),
  timezone: z.string().refine(isTimezone, 'Zona waktu tidak dikenal').optional().describe('Contoh: Asia/Jakarta, Asia/Makassar'),
  pricesIncludeTax: z.boolean().optional().describe('true: harga jual sudah termasuk pajak dan service'),
  checkInTime: time.optional(), checkOutTime: time.optional(),
});
const role = z.enum(['owner', 'manager', 'receptionist', 'finance', 'housekeeping', 'security']);
const roleNames: Record<z.output<typeof role>, string> = { owner: 'Owner', manager: 'Admin', receptionist: 'Resepsionis', finance: 'Keuangan', housekeeping: 'Housekeeping', security: 'Satpam' };
const tax = z.object({
  name: text(100),
  rateBp: z.number().int().min(0).max(10_000).describe('Basis poin: 1000 = 10%'),
  compound: z.boolean().optional().describe('true: dihitung dari harga + pungutan sebelumnya'),
  appliesTo: z.array(z.enum(['room', 'extra'])).optional(),
  position: z.number().int().min(0).max(1000).optional(),
});

export function propertyRoutes(app: FastifyInstance, route: Route, deps: Deps): void {
  const create = settings.extend({
    organizationId: id,
    currency: z.enum(Object.keys(decimals) as [keyof typeof decimals]).default('IDR').describe('Tidak bisa diubah setelah hotel dibuat'),
  });
  app.post('/v1/properties', {
    schema: { tags: ['Hotel'], summary: 'Tambah hotel (khusus pemilik)', body: create, security: [{ bearer: [] }] },
  }, async (req) => {
    const { userId } = await authenticate(deps, req);
    const { organizationId, ...b } = req.body as z.output<typeof create>;
    return deps.db.tx(async (tx) => {
      await tx.setContext({ userId });
      const org = await tx.one(
        `select o.suspended_at from organizations o join memberships m on m.org_id = o.id where o.id = $1 and m.user_id = $2 and m.role = 'owner'`, [organizationId, userId]);
      if (!org) throw forbidden('Hanya pemilik yang bisa menambah hotel');
      if (org.suspendedAt) throw suspended();
      await tx.setContext({ orgId: organizationId });
      return tx.insert('properties', { ...b, orgId: organizationId, currencyDecimals: decimals[b.currency] });
    });
  });

  route({ method: 'GET', url: '', tag: 'Hotel', summary: 'Detail hotel', permission: 'property:read',
    handler: async (ctx) => ({ ...ctx.property, role: ctx.role, today: ctx.today }) });
  route({ method: 'PATCH', url: '', tag: 'Hotel', summary: 'Ubah data hotel', permission: 'property:write', body: settings.partial(),
    handler: async (ctx, { body }) => {
      await audit(ctx, 'property.update', ctx.propertyId, body);
      return ctx.tx.update('properties', ctx.propertyId, body);
    } });

  route({ method: 'GET', url: '/check-in-sop', tag: 'Hotel', summary: 'SOP check-in hotel', permission: 'reservations:read', handler: async (ctx) => getSop(ctx.property) });
  route({ method: 'PUT', url: '/check-in-sop', tag: 'Hotel', summary: 'Ganti SOP check-in; berlaku untuk check-in berikutnya', permission: 'property:write', body: sopSchema,
    handler: async (ctx, { body }) => {
      await ctx.tx.update('properties', ctx.propertyId, { checkInSop: JSON.stringify(body) });
      await audit(ctx, 'property.check_in_sop', ctx.propertyId, { steps: body.steps.length });
      return body;
    } });

  route({ method: 'GET', url: '/taxes', tag: 'Hotel', summary: 'Daftar pajak dan service charge', permission: 'rates:read',
    handler: (ctx) => ctx.tx.many('select * from taxes order by position, id') });
  route({ method: 'POST', url: '/taxes', tag: 'Hotel', summary: 'Tambah pajak atau service charge', permission: 'property:write', body: tax,
    handler: async (ctx, { body }) => {
      const t = await ctx.tx.insert('taxes', { ...body, propertyId: ctx.propertyId });
      await audit(ctx, 'tax.create', t.id, body);
      return t;
    } });
  route({ method: 'PATCH', url: '/taxes/:taxId', tag: 'Hotel', summary: 'Ubah atau nonaktifkan pajak; tagihan yang sudah tercatat tidak berubah',
    permission: 'property:write', params: z.object({ taxId: id }), body: tax.partial().extend({ active: z.boolean().optional() }),
    handler: async (ctx, { params, body }) => {
      const t = await ctx.tx.update('taxes', params.taxId, body);
      if (!t) throw notFound('Pajak');
      await audit(ctx, 'tax.update', t.id, body);
      return t;
    } });

  // ---------- Pengguna ----------
  const top = (r: string) => r === 'owner' || r === 'manager';
  const link = (path: string, token: string) => `${deps.config.hotelkuUrl}/#/${path}/${token}`;
  /** Kirim tautan lewat WhatsApp bila diminta; kegagalan kirim tidak membatalkan undangan karena tautannya masih bisa disalin. */
  const deliver = async <T extends object>({ message, ...rest }: T & { message: Message | null }, propertyId: string) =>
    ({ ...rest, whatsapp: message && await sendWhatsapp(deps, propertyId, message) });

  route({ method: 'GET', url: '/members', tag: 'Staf', summary: 'Daftar staf hotel ini', permission: 'members:write',
    handler: (ctx) => ctx.tx.many(
      `select m.id, m.role, m.phone, m.disabled_at is null as active, u.id as user_id, u.name, u.email from memberships m join users u on u.id = m.user_id
       where m.org_id = $1 and (m.property_id = $2 or m.property_id is null) order by m.disabled_at is not null, u.name`, [ctx.property.orgId, ctx.propertyId]) });
  route({ method: 'GET', url: '/invitations', tag: 'Staf', summary: 'Undangan yang belum diterima', permission: 'members:write',
    handler: (ctx) => ctx.tx.many(
      `select id, email, role, phone, expires_at from invitations where org_id = $1 and (property_id = $2 or property_id is null) and accepted_at is null and expires_at > now() order by created_at desc`,
      [ctx.property.orgId, ctx.propertyId]) });
  route({ method: 'DELETE', url: '/invitations/:invitationId', tag: 'Staf', summary: 'Batalkan undangan; tautannya langsung tidak berlaku', permission: 'members:write', params: z.object({ invitationId: id }),
    handler: async (ctx, { params }) => {
      const inv = await ctx.tx.one('select id, email, role from invitations where id = $1 and org_id = $2 and (property_id = $3 or property_id is null) and accepted_at is null for update',
        [params.invitationId, ctx.property.orgId, ctx.propertyId]);
      if (!inv) throw notFound('Undangan');
      if (ctx.role !== 'owner' && top(inv.role)) throw forbidden('Hanya Owner yang bisa membatalkan undangan ini');
      await ctx.tx.many('delete from invitations where id = $1', [inv.id]);
      await audit(ctx, 'member.invite_cancel', inv.id, { email: inv.email });
      return { ok: true };
    } });
  route({ method: 'POST', url: '/invitations', tag: 'Staf', permission: 'members:write',
    summary: 'Undang staf. Token hanya ditampilkan sekali dan berlaku 7 hari; sendWhatsapp: kirim tautannya ke nomor itu',
    body: z.object({ email, role, phone: phone.optional(), sendWhatsapp: z.boolean().default(false) })
      .refine((v) => !v.sendWhatsapp || v.phone, { path: ['phone'], message: 'Isi nomor WhatsApp untuk mengirim undangan' }),
    handler: async (ctx, { body }) => {
      if (ctx.role !== 'owner' && top(body.role)) throw forbidden('Hanya Owner yang bisa mengundang Owner atau Admin');
      if (await ctx.tx.one(
        `select 1 as ok from memberships m join users u on u.id = m.user_id
         where u.email = $1 and m.org_id = $2 and (m.property_id is null or m.property_id = $3)`, [body.email, ctx.property.orgId, ctx.propertyId]))
        throw conflict('already_member', 'Orang ini sudah ada di daftar pengguna; ubah perannya di sana');
      const token = newToken();
      const inv = (await ctx.tx.one(
        `insert into invitations (org_id, property_id, email, role, phone, token_hash, expires_at)
         values ($1,$2,$3,$4,$5,$6, now() + interval '7 days') returning id, email, role, expires_at`,
        [ctx.property.orgId, body.role === 'owner' ? null : ctx.propertyId, body.email, body.role, body.phone, hashToken(token)]))!;
      await audit(ctx, 'member.invite', inv.id, { email: body.email, role: body.role });
      return { ...inv, token, message: body.sendWhatsapp ? { kind: 'invite', recipient: body.email, phone: body.phone!,
        text: `Halo, Anda diundang bergabung di ${ctx.property.name} sebagai ${roleNames[body.role]}.\n\nBuka tautan ini untuk membuat akun:\n${link('undangan', token)}\n\nBerlaku 7 hari dan hanya bisa dipakai sekali. Jangan teruskan ke orang lain.` } satisfies Message : null };
    },
    after: deliver });

  const memberId = z.object({ memberId: id });
  const lockMember = async (ctx: Ctx, member: string) => {
    const m = await ctx.tx.one(
      `select m.*, u.name, u.email from memberships m join users u on u.id = m.user_id where m.id = $1 and m.org_id = $2 and (m.property_id = $3 or m.property_id is null) for update of m`,
      [member, ctx.property.orgId, ctx.propertyId]);
    if (!m) throw notFound('Pengguna');
    return m;
  };
  route({ method: 'PATCH', url: '/members/:memberId', tag: 'Staf', summary: 'Ubah peran atau nomor WhatsApp staf, atau nonaktifkan (active: false, langsung berlaku)', permission: 'members:write',
    params: memberId, body: z.object({ role: role.exclude(['owner']).optional(), phone: phone.nullish(), active: z.boolean().optional() }),
    handler: async (ctx, { params, body }) => {
      const m = await lockMember(ctx, params.memberId);
      const phoneOnly = body.role === undefined && body.active === undefined;
      if (m.role === 'owner' && !phoneOnly) throw ctx.role === 'owner' ? badRequest('owner_fixed', 'Peran Owner tidak bisa diubah atau dinonaktifkan; cabut aksesnya bila perlu') : forbidden('Hanya Owner yang bisa mengatur Owner');
      if (ctx.role !== 'owner' && (top(m.role) || body.role === 'manager') && !(phoneOnly && m.userId === ctx.userId)) throw forbidden('Hanya Owner yang bisa mengatur Owner dan Admin');
      const active = !m.disabledAt;
      await ctx.tx.update('memberships', m.id, {
        role: body.role, phone: body.phone,
        ...(body.active !== undefined && body.active !== active && { disabledAt: body.active ? null : new Date() }),
      });
      if (body.role && body.role !== m.role) await audit(ctx, 'member.update', m.id, { name: m.name, from: m.role, to: body.role });
      if (body.active !== undefined && body.active !== active) await audit(ctx, body.active ? 'member.enable' : 'member.disable', m.id, { name: m.name });
      if (body.phone !== undefined && body.phone !== m.phone) await audit(ctx, 'member.phone', m.id, { name: m.name });
      return { ok: true };
    } });
  route({ method: 'POST', url: '/members/:memberId/password-reset', tag: 'Staf', permission: 'members:write', params: memberId,
    summary: 'Buat tautan reset password sekali pakai, berlaku 24 jam. Staf membuat password barunya sendiri', body: z.object({ sendWhatsapp: z.boolean().default(false) }),
    handler: async (ctx, { params, body }) => {
      const m = await lockMember(ctx, params.memberId);
      const refusal = await resetRefusal(ctx.tx, { orgId: ctx.property.orgId, propertyId: ctx.propertyId, actorId: ctx.userId!, targetId: m.userId });
      if (refusal) throw forbidden(refusal);
      if (body.sendWhatsapp && !m.phone) throw badRequest('phone_required', 'Nomor WhatsApp staf ini belum diisi');
      const token = newToken();
      await ctx.tx.many('delete from password_resets where user_id = $1', [m.userId]);
      const r = (await ctx.tx.one(
        `insert into password_resets (token_hash, property_id, user_id, created_by, expires_at) values ($1,$2,$3,$4, now() + interval '24 hours') returning expires_at`,
        [hashToken(token), ctx.propertyId, m.userId, ctx.userId]))!;
      await audit(ctx, 'member.password_reset', m.id, { name: m.name });
      return { name: m.name as string, token, expiresAt: r.expiresAt as Date, message: body.sendWhatsapp ? { kind: 'reset', recipient: m.name, phone: m.phone,
        text: `Halo ${m.name}, ini tautan untuk membuat password baru Hotelku di ${ctx.property.name}:\n${link('reset', token)}\n\nBerlaku 24 jam dan hanya bisa dipakai sekali. Jangan teruskan ke orang lain.` } satisfies Message : null };
    },
    after: deliver });
  route({ method: 'DELETE', url: '/members/:memberId', tag: 'Staf', summary: 'Cabut akses staf (langsung berlaku)', permission: 'members:write', params: memberId,
    handler: async (ctx, { params }) => {
      const m = await lockMember(ctx, params.memberId);
      if (ctx.role !== 'owner' && top(m.role)) throw forbidden('Hanya Owner yang bisa mencabut akses ini');
      if (m.role === 'owner') {
        const owners = await ctx.tx.many(`select id from memberships where org_id = $1 and role = 'owner' order by id for update`, [ctx.property.orgId]);
        if (owners.length === 1) throw badRequest('last_owner', 'Pemilik terakhir tidak bisa dihapus');
      }
      await ctx.tx.many('delete from memberships where id = $1', [m.id]);
      await audit(ctx, 'member.remove', m.id, { userId: m.userId, name: m.name, role: m.role });
      return { ok: true };
    } });

  route({ method: 'GET', url: '/audit-log', tag: 'Hotel', summary: 'Riwayat perubahan', permission: 'audit:read',
    query: z.object({ beforeId: z.coerce.number().int().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }),
    handler: (ctx, { query }) => ctx.tx.many(
      `select a.*, u.name as user_name from audit_log a left join users u on u.id = a.user_id
       where ($1::bigint is null or a.id < $1) order by a.id desc limit $2`, [query.beforeId ?? null, query.limit]) });
}
