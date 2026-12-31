import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authenticate, type Deps } from '../context.ts';
import { todayIn } from '../dates.ts';
import type { Row, Tx } from '../db.ts';
import { conflict, forbidden, notFound } from '../errors.ts';
import { hotelBill, type Pricing } from '../pricing.ts';
import { email, id, money, text } from '../schemas.ts';
import { hashToken, newToken } from '../security.ts';

const billingZone = 'Asia/Jakarta'; // batas bulan untuk menghitung pemakaian
const months = 6;

/** Rute pengelola SaaS. Hanya angka pemakaian yang dibuka, bukan data tamu atau tagihan hotel. */
export function platformRoutes(app: FastifyInstance, deps: Deps): void {
  const base = { tags: ['Pengelola SaaS'], security: [{ bearer: [] }] };

  async function asPlatform<T>(req: FastifyRequest, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const { userId } = await authenticate(deps, req);
    return deps.db.tx(async (tx) => {
      await tx.setContext({ platformUserId: userId });
      if (!(await tx.one('select 1 as ok from platform_admins where user_id = $1', [userId]))) throw forbidden('Khusus pengelola layanan');
      return fn(tx);
    });
  }
  async function getOrg(tx: Tx, orgId: string): Promise<Row> {
    const org = await tx.one('select * from organizations where id = $1', [orgId]);
    if (!org) throw notFound('Pelanggan');
    return org;
  }
  const getPricing = async (tx: Tx) => (await tx.one<Pricing & { updatedAt: Date }>('select tiers, booked_room_fee, fee_basis, updated_at from platform_pricing'))!;
  /**
   * Pemakaian per bulan dan perkiraan tagihan bulan ini, dihitung hotel demi hotel di bawah RLS.
   * bookedRooms: kamar per booking menurut bulan booking dibuat, tanpa yang batal.
   * soldNights: malam terjual menurut tanggal malamnya, tanpa yang batal atau dilepas.
   */
  async function usage(tx: Tx, properties: Row[]) {
    const pricing = await getPricing(tx);
    const thisMonth = `${todayIn(billingZone, deps.now()).slice(0, 7)}-01`;
    const out = [];
    for (const p of properties) {
      await tx.setContext({ propertyId: p.id });
      const { roomCount } = (await tx.one('select count(*)::int as room_count from rooms where active'))!;
      const bookedRooms = await tx.many<{ month: string; count: number; soldNights: number }>(
        `select to_char(m, 'YYYY-MM') as month,
           (select count(*)::int from reservation_rooms rr join reservations r on r.id = rr.reservation_id
            where rr.status <> 'cancelled' and r.created_at >= m at time zone $2 and r.created_at < (m + interval '1 month') at time zone $2) as count,
           (select count(*)::int from reservation_nights n join reservation_rooms rr on rr.id = n.reservation_room_id
            where not n.released and rr.status <> 'cancelled' and n.date >= m::date and n.date < (m + interval '1 month')::date) as sold_nights
         from generate_series($1::timestamp - make_interval(months => $3), $1::timestamp, interval '1 month') m order by m`,
        [thisMonth, billingZone, months - 1]);
      const now = bookedRooms.at(-1)!;
      out.push({ ...p, roomCount: roomCount as number, bookedRooms, bill: hotelBill(pricing, roomCount, { bookedRooms: now.count, soldNights: now.soldNights }) });
    }
    return out;
  }
  async function inviteOwner(tx: Tx, orgId: string, address: string) {
    const token = newToken();
    const inv = await tx.one(
      `insert into invitations (org_id, email, role, token_hash, expires_at)
       values ($1,$2,'owner',$3, now() + interval '7 days') returning email, expires_at`, [orgId, address, hashToken(token)]);
    return { ...inv, token };
  }

  app.get('/v1/platform/organizations', { schema: { ...base, summary: 'Daftar pelanggan beserta jumlah hotel, kamar, dan pemakaian' } },
    (req) => asPlatform(req, async (tx) => {
      const orgs = await tx.many('select * from organizations order by created_at desc');
      const hotels = Map.groupBy(await usage(tx, await tx.many('select id, org_id, name from properties')), (p) => (p as Row).orgId);
      return orgs.map((o) => {
        const own = hotels.get(o.id) ?? [];
        const booked = own[0]?.bookedRooms.map(({ month }, i) => ({
          month, count: own.reduce((s, p) => s + p.bookedRooms[i]!.count, 0), soldNights: own.reduce((s, p) => s + p.bookedRooms[i]!.soldNights, 0) })) ?? [];
        return { ...o, propertyCount: own.length, roomCount: own.reduce((s, p) => s + p.roomCount, 0), bookedRooms: booked, estimatedBill: own.reduce((s, p) => s + p.bill.total, 0) };
      });
    }));

  app.get('/v1/platform/pricing', { schema: { ...base, summary: 'Harga layanan yang berlaku (rupiah)' } }, (req) => asPlatform(req, getPricing));
  const pricing = z.object({
    tiers: z.array(z.object({ name: text(50), maxRooms: z.number().int().min(1).max(100_000).nullable().describe('null: tanpa batas, khusus golongan terakhir'), monthlyFee: money })).min(1).max(10)
      .refine((t) => t.every((x, i) => (i === t.length - 1 ? x.maxRooms === null : x.maxRooms !== null && (i === 0 || x.maxRooms > (t[i - 1]!.maxRooms ?? Infinity)))),
        'Batas kamar harus naik, dan hanya golongan terakhir yang tanpa batas'),
    bookedRoomFee: money, feeBasis: z.enum(['booking', 'night']).describe('booking: sekali per kamar per booking; night: per kamar per malam'),
  });
  app.put('/v1/platform/pricing', { schema: { ...base, summary: 'Ubah harga layanan', body: pricing } }, (req) => asPlatform(req, async (tx) => {
    const b = req.body as z.output<typeof pricing>;
    req.log.info({ from: await getPricing(tx), to: b }, 'pengelola mengubah harga');
    await tx.many('update platform_pricing set tiers = $1, booked_room_fee = $2, fee_basis = $3, updated_at = now()', [JSON.stringify(b.tiers), b.bookedRoomFee, b.feeBasis]);
    return getPricing(tx);
  }));

  const create = z.object({ organizationName: text(), ownerEmail: email });
  app.post('/v1/platform/organizations', {
    schema: { ...base, summary: 'Tambah pelanggan. Token undangan pemilik hanya ditampilkan sekali dan berlaku 7 hari', body: create },
  }, (req) => asPlatform(req, async (tx) => {
    const b = req.body as z.output<typeof create>;
    const orgId = randomUUID();
    await tx.setContext({ orgId });
    const org = await tx.insert('organizations', { id: orgId, name: b.organizationName });
    return { ...org, invitation: await inviteOwner(tx, orgId, b.ownerEmail) };
  }));

  const params = z.object({ organizationId: id });
  app.get('/v1/platform/organizations/:organizationId', { schema: { ...base, summary: 'Detail pelanggan', params } },
    (req) => asPlatform(req, async (tx) => {
      const org = await getOrg(tx, (req.params as z.output<typeof params>).organizationId);
      await tx.setContext({ orgId: org.id });
      return {
        ...org,
        owners: await tx.many(
          `select u.name, u.email from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.role = 'owner' order by u.name`, [org.id]),
        invitations: await tx.many(
          `select id, email, expires_at from invitations where org_id = $1 and role = 'owner' and accepted_at is null and expires_at > now() order by created_at desc`, [org.id]),
        properties: await usage(tx, await tx.many('select id, name, city, created_at from properties where org_id = $1 order by name', [org.id])),
      };
    }));

  const patch = z.object({ name: text().optional(), suspended: z.boolean().optional().describe('true: semua staf pelanggan ini tidak bisa membuka hotelnya; data tetap tersimpan') });
  app.patch('/v1/platform/organizations/:organizationId', { schema: { ...base, summary: 'Ubah nama, nonaktifkan, atau aktifkan pelanggan', params, body: patch } },
    (req) => asPlatform(req, async (tx) => {
      const b = req.body as z.output<typeof patch>;
      const org = await getOrg(tx, (req.params as z.output<typeof params>).organizationId);
      await tx.setContext({ orgId: org.id });
      req.log.info({ organizationId: org.id, change: b }, 'pengelola mengubah pelanggan');
      return tx.update('organizations', org.id, {
        name: b.name, suspendedAt: b.suspended === undefined ? undefined : b.suspended ? org.suspendedAt ?? deps.now() : null });
    }));

  const invite = z.object({ email });
  app.post('/v1/platform/organizations/:organizationId/owner-invitations', {
    schema: { ...base, summary: 'Buat undangan pemilik baru; undangan lama untuk email yang sama tidak berlaku lagi', params, body: invite },
  }, (req) => asPlatform(req, async (tx) => {
    const org = await getOrg(tx, (req.params as z.output<typeof params>).organizationId);
    const address = (req.body as z.output<typeof invite>).email;
    await tx.setContext({ orgId: org.id });
    if (await tx.one(`select 1 as ok from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.role = 'owner' and u.email = $2`, [org.id, address]))
      throw conflict('already_member', 'Orang ini sudah menjadi pemilik');
    await tx.many(`update invitations set expires_at = now() where org_id = $1 and role = 'owner' and email = $2 and accepted_at is null and expires_at > now()`, [org.id, address]);
    return inviteOwner(tx, org.id, address);
  }));
}
