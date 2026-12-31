import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.ts';
import type { Db, Tx } from './db.ts';
import { todayIn } from './dates.ts';
import { AppError, forbidden, notFound, suspended } from './errors.ts';
import { hashToken } from './security.ts';

export type Role = 'owner' | 'manager' | 'receptionist' | 'finance' | 'housekeeping';
const permissions = {
  'property:read': ['owner', 'manager', 'receptionist', 'finance', 'housekeeping'],
  'property:write': ['owner', 'manager'],
  'members:write': ['owner', 'manager'],
  'audit:read': ['owner', 'manager'],
  'rates:write': ['owner', 'manager'],
  'reservations:read': ['owner', 'manager', 'receptionist', 'finance'],
  'reservations:write': ['owner', 'manager', 'receptionist'],
  'reservations:override': ['owner', 'manager'],
  'folio:write': ['owner', 'manager', 'receptionist', 'finance'],
  'folio:void': ['owner', 'manager', 'finance'],
  'housekeeping:write': ['owner', 'manager', 'receptionist', 'housekeeping'],
  'rooms:block': ['owner', 'manager', 'receptionist'],
} satisfies Record<string, Role[]>;
export type Permission = keyof typeof permissions;
export const can = (role: Role, p: Permission) => (permissions[p] as Role[]).includes(role);

export interface Deps { db: Db; config: Config; now: () => Date }
export interface Property {
  id: string; orgId: string; name: string; timezone: string; currency: string;
  currencyDecimals: number; pricesIncludeTax: boolean; [k: string]: unknown;
}
/** Konteks satu permintaan yang sudah terbukti berhak atas satu hotel. */
export interface Ctx { tx: Tx; userId: string; role: Role; property: Property; propertyId: string; today: string }

export function requirePermission(ctx: Ctx, p: Permission): void {
  if (!can(ctx.role, p)) throw forbidden();
}
export async function audit(ctx: Ctx, action: string, entityId: string | null, details: object = {}): Promise<void> {
  // Tanpa RETURNING: role aplikasi cukup punya hak tambah.
  await ctx.tx.many('insert into audit_log (property_id, user_id, action, entity_id, details) values ($1,$2,$3,$4,$5)',
    [ctx.propertyId, ctx.userId, action, entityId, JSON.stringify(details)]);
}

export async function authenticate(deps: Deps, req: FastifyRequest): Promise<{ userId: string; tokenHash: string }> {
  const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
  if (token) {
    const tokenHash = hashToken(token);
    const s = await deps.db.tx((tx) =>
      tx.one('select user_id from sessions where token_hash = $1 and expires_at > now()', [tokenHash]));
    if (s) return { userId: s.userId, tokenHash };
  }
  throw new AppError(401, 'unauthenticated', 'Silakan masuk terlebih dahulu');
}

type Schema = z.ZodType;
type Out<S> = S extends Schema ? z.output<S> : undefined;
interface RouteDef<P, Q, B> {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string; // relatif terhadap /v1/properties/:propertyId
  tag: string;
  summary: string;
  permission: Permission;
  params?: P; query?: Q; body?: B;
  /** true: header Idempotency-Key diterima, permintaan ulang mengembalikan hasil pertama. */
  idempotent?: boolean;
  handler: (ctx: Ctx, input: { params: Out<P>; query: Out<Q>; body: Out<B> }) => Promise<unknown>;
}

/** Daftarkan rute milik hotel: cek login, keanggotaan, dan peran, lalu jalankan dalam satu transaksi ber-RLS. */
export function tenantRoutes(app: FastifyInstance, deps: Deps) {
  return function route<P extends z.ZodObject | undefined = undefined, Q extends Schema | undefined = undefined, B extends Schema | undefined = undefined>(
    def: RouteDef<P, Q, B>,
  ): void {
    app.route({
      method: def.method,
      url: `/v1/properties/:propertyId${def.url}`,
      schema: {
        tags: [def.tag],
        summary: def.summary,
        security: [{ bearer: [] }],
        params: z.object({ propertyId: z.uuid(), ...(def.params?.shape ?? {}) }),
        ...(def.query && { querystring: def.query }),
        ...(def.body && { body: def.body }),
        ...(def.idempotent && { headers: z.looseObject({ 'idempotency-key': z.string().min(8).max(200).optional() }) }),
      },
      handler: async (req) => {
        const { userId } = await authenticate(deps, req);
        const { propertyId } = req.params as { propertyId: string };
        return deps.db.tx(async (tx) => {
          await tx.setContext({ userId });
          const m = await tx.one<{ role: Role; orgId: string; suspendedAt: Date | null }>(
            `select m.role, m.org_id, o.suspended_at from properties p join organizations o on o.id = p.org_id
             join memberships m on m.org_id = p.org_id and m.user_id = $2 and (m.property_id is null or m.property_id = p.id)
             where p.id = $1 order by (m.role = 'owner') desc limit 1`, [propertyId, userId]);
          // 404, bukan 403: jangan bocorkan bahwa hotel milik pihak lain itu ada.
          if (!m) throw notFound('Hotel');
          if (m.suspendedAt) throw suspended();
          if (!can(m.role, def.permission)) throw forbidden();
          await tx.setContext({ orgId: m.orgId, propertyId });
          const property = (await tx.one<Property>('select * from properties where id = $1', [propertyId]))!;
          const ctx: Ctx = { tx, userId, role: m.role, property, propertyId, today: todayIn(property.timezone, deps.now()) };
          const input = { params: req.params, query: req.query, body: req.body } as never;
          const key = def.idempotent ? (req.headers['idempotency-key'] as string | undefined) : undefined;
          if (!key) return def.handler(ctx, input);

          const scope = `${userId} ${def.method} ${req.url}`;
          const requestHash = hashToken(JSON.stringify(req.body ?? null));
          // Permintaan kembar yang datang bersamaan menunggu di sini sampai yang pertama selesai.
          const fresh = await tx.one(
            `insert into idempotency_keys (property_id, scope, key, request_hash) values ($1,$2,$3,$4)
             on conflict do nothing returning key`, [propertyId, scope, key, requestHash]);
          if (!fresh) {
            const old = (await tx.one('select request_hash, response from idempotency_keys where scope = $1 and key = $2', [scope, key]))!;
            if (old.requestHash !== requestHash)
              throw new AppError(422, 'idempotency_key_reused', 'Idempotency-Key ini sudah dipakai untuk permintaan yang berbeda');
            return old.response;
          }
          const result = await def.handler(ctx, input);
          await tx.many('update idempotency_keys set response = $3 where scope = $1 and key = $2', [scope, key, JSON.stringify(result)]);
          return result;
        });
      },
    });
  };
}
export type Route = ReturnType<typeof tenantRoutes>;
