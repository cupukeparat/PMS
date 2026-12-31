import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, authenticate, type Deps, type Route } from '../context.ts';
import { isTimezone } from '../dates.ts';
import { badRequest, conflict, forbidden, notFound, suspended } from '../errors.ts';
import { email, id, text } from '../schemas.ts';
import { hashToken, newToken } from '../security.ts';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const decimals = { IDR: 0, USD: 2, SGD: 2, MYR: 2, EUR: 2, AUD: 2, THB: 2, JPY: 0 } as const;
const settings = z.object({
  name: text(),
  address: text(500).nullish(), city: text().nullish(), phone: text(50).nullish(), email: email.nullish(),
  timezone: z.string().refine(isTimezone, 'Zona waktu tidak dikenal').optional().describe('Contoh: Asia/Jakarta, Asia/Makassar'),
  pricesIncludeTax: z.boolean().optional().describe('true: harga jual sudah termasuk pajak dan service'),
  checkInTime: time.optional(), checkOutTime: time.optional(),
});
const role = z.enum(['owner', 'manager', 'receptionist', 'finance', 'housekeeping']);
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

  route({ method: 'GET', url: '/taxes', tag: 'Hotel', summary: 'Daftar pajak dan service charge', permission: 'property:read',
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

  route({ method: 'GET', url: '/members', tag: 'Staf', summary: 'Daftar staf hotel ini', permission: 'members:write',
    handler: (ctx) => ctx.tx.many(
      `select m.id, m.role, u.id as user_id, u.name, u.email from memberships m join users u on u.id = m.user_id
       where m.org_id = $1 and (m.property_id = $2 or m.property_id is null) order by u.name`, [ctx.property.orgId, ctx.propertyId]) });
  route({ method: 'POST', url: '/invitations', tag: 'Staf', permission: 'members:write',
    summary: 'Undang staf. Token hanya ditampilkan sekali dan berlaku 7 hari; kirimkan sendiri ke staf',
    body: z.object({ email, role }),
    handler: async (ctx, { body }) => {
      if (ctx.role !== 'owner' && (body.role === 'owner' || body.role === 'manager'))
        throw forbidden('Hanya pemilik yang bisa mengundang pemilik atau manajer');
      if (await ctx.tx.one(
        `select 1 as ok from memberships m join users u on u.id = m.user_id
         where u.email = $1 and m.org_id = $2 and (m.property_id is null or m.property_id = $3)`, [body.email, ctx.property.orgId, ctx.propertyId]))
        throw conflict('already_member', 'Orang ini sudah menjadi staf; ubah perannya di daftar staf');
      const token = newToken();
      const inv = await ctx.tx.one(
        `insert into invitations (org_id, property_id, email, role, token_hash, expires_at)
         values ($1,$2,$3,$4,$5, now() + interval '7 days') returning id, email, role, expires_at`,
        [ctx.property.orgId, body.role === 'owner' ? null : ctx.propertyId, body.email, body.role, hashToken(token)]);
      await audit(ctx, 'member.invite', inv!.id, body);
      return { ...inv, token };
    } });

  const memberId = z.object({ memberId: id });
  route({ method: 'PATCH', url: '/members/:memberId', tag: 'Staf', summary: 'Ubah peran staf', permission: 'members:write',
    params: memberId, body: z.object({ role: role.exclude(['owner']) }),
    handler: async (ctx, { params, body }) => {
      const m = await ctx.tx.one('select * from memberships where id = $1 and property_id = $2', [params.memberId, ctx.propertyId]);
      if (!m) throw notFound('Staf');
      if (ctx.role !== 'owner' && (m.role === 'manager' || body.role === 'manager')) throw forbidden('Hanya pemilik yang bisa mengatur manajer');
      await audit(ctx, 'member.update', m.id, { from: m.role, to: body.role });
      return ctx.tx.update('memberships', m.id, body);
    } });
  route({ method: 'DELETE', url: '/members/:memberId', tag: 'Staf', summary: 'Cabut akses staf (langsung berlaku)', permission: 'members:write', params: memberId,
    handler: async (ctx, { params }) => {
      const m = await ctx.tx.one('select * from memberships where id = $1 and org_id = $2 and (property_id = $3 or property_id is null)',
        [params.memberId, ctx.property.orgId, ctx.propertyId]);
      if (!m) throw notFound('Staf');
      if (ctx.role !== 'owner' && (m.role === 'manager' || m.role === 'owner')) throw forbidden('Hanya pemilik yang bisa mencabut akses ini');
      if (m.role === 'owner') {
        const owners = await ctx.tx.many(`select id from memberships where org_id = $1 and role = 'owner' order by id for update`, [ctx.property.orgId]);
        if (owners.length === 1) throw badRequest('last_owner', 'Pemilik terakhir tidak bisa dihapus');
      }
      await ctx.tx.many('delete from memberships where id = $1', [m.id]);
      await audit(ctx, 'member.remove', m.id, { userId: m.userId, role: m.role });
      return { ok: true };
    } });

  route({ method: 'GET', url: '/audit-log', tag: 'Hotel', summary: 'Riwayat perubahan', permission: 'audit:read',
    query: z.object({ beforeId: z.coerce.number().int().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }),
    handler: (ctx, { query }) => ctx.tx.many(
      `select a.*, u.name as user_name from audit_log a left join users u on u.id = a.user_id
       where ($1::bigint is null or a.id < $1) order by a.id desc limit $2`, [query.beforeId ?? null, query.limit]) });
}
