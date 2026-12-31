import type { FastifyInstance } from 'fastify';
import assert from 'node:assert/strict';
import pg from 'pg';
import { buildApp } from '../src/app.ts';
import { Db } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';

const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

export interface World {
  app: FastifyInstance; db: Db; admin: pg.Pool; clock: { now: Date };
  call: (token: string | null, method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }>;
  ok: (token: string, method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<any>;
  close: () => Promise<void>; adminUrl: string;
}
/** Database baru untuk tiap berkas tes; aplikasi memakai role biasa seperti di produksi. */
export const testConfig = { databaseUrl: '', allowSignup: true, sessionDays: 1, trustProxy: false, secretKey: Buffer.alloc(32, 7), hotelkuUrl: 'https://hotelku.contoh.test', fonnteUrl: 'http://127.0.0.1:9' };
export async function createWorld(name: string, config = testConfig): Promise<World> {
  const root = new pg.Client({ connectionString: adminUrl });
  await root.connect();
  const dbName = `pms_test_${name}`;
  await root.query(`drop database if exists ${dbName} with (force)`);
  await root.query(`create database ${dbName}`);
  await root.end();
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  const dbUrl = new URL(url);
  dbUrl.username = 'pms_test_app';
  dbUrl.password = 'pms_test_app';
  await migrate(url.href, dbUrl.href);

  const db = new Db(dbUrl.href);
  await db.assertIsolated();
  const clock = { now: new Date('2027-03-01T03:00:00Z') }; // 10.00 WIB
  const app = await buildApp({ db, now: () => clock.now, noticeDelayMs: 30, config }, { authRateLimit: false });
  const admin = new pg.Pool({ connectionString: url.href });
  const call: World['call'] = async (token, method, path, body, headers = {}) => {
    const res = await app.inject({ method: method as 'GET', url: path, payload: body as object, headers: { ...headers, ...(token && { authorization: `Bearer ${token}` }) } });
    return { status: res.statusCode, body: res.json() };
  };
  return {
    app, db, admin, clock, call, adminUrl: url.href,
    ok: async (...args) => {
      const r = await call(...args);
      assert.equal(r.status, 200, `${args[1]} ${args[2]} -> ${r.status} ${JSON.stringify(r.body)}`);
      return r.body;
    },
    close: async () => { await app.close(); await db.close(); await admin.end(); },
  };
}

export interface Hotel { token: string; orgId: string; id: string; base: string; typeId: string; planId: string; rooms: { id: string; number: string }[] }
/** Hotel siap jual: 1 tipe kamar, harga Rp500.000, service 10% + pajak 10% dari (harga + service). */
export async function createHotel(w: World, slug: string, roomCount = 2, defaultSop = false): Promise<Hotel> {
  const { token, organizationId } = await w.ok(null as never, 'POST', '/v1/auth/register',
    { name: `Pemilik ${slug}`, email: `${slug}@contoh.test`, password: 'rahasia-sekali', organizationName: slug });
  const { id } = await w.ok(token, 'POST', '/v1/properties', { organizationId, name: `Hotel ${slug}` });
  const base = `/v1/properties/${id}`;
  await w.ok(token, 'POST', `${base}/taxes`, { name: 'Service', rateBp: 1000, position: 1 });
  await w.ok(token, 'POST', `${base}/taxes`, { name: 'Pajak hotel', rateBp: 1000, compound: true, position: 2 });
  const type = await w.ok(token, 'POST', `${base}/room-types`, { code: 'DLX', name: 'Deluxe', maxAdults: 3 });
  const plan = await w.ok(token, 'POST', `${base}/rate-plans`, { roomTypeId: type.id, code: 'RO', name: 'Tanpa sarapan', basePrice: 500_000, extraAdultPrice: 100_000 });
  const rooms = await w.ok(token, 'POST', `${base}/rooms`, { rooms: Array.from({ length: roomCount }, (_, i) => ({ roomTypeId: type.id, number: String(101 + i) })) });
  // Tes lain tidak menguji SOP check-in, jadi langkahnya dikosongkan.
  if (!defaultSop) await w.ok(token, 'PUT', `${base}/check-in-sop`, { identityRequired: false, phoneRequired: false, cardDeposit: 'off', steps: [] });
  return { token, orgId: organizationId, id, base, typeId: type.id, planId: plan.id, rooms };
}
export const booking = (h: Hotel, arrival: string, departure: string, room: object = {}, extra: object = {}) =>
  ({ guest: { name: 'Budi' }, source: 'direct', rooms: [{ ratePlanId: h.planId, arrival, departure, adults: 2, ...room }], ...extra });
export async function addStaff(w: World, h: Hotel, role: string, address: string): Promise<string> {
  const inv = await w.ok(h.token, 'POST', `${h.base}/invitations`, { email: address, role });
  return (await w.ok(null as never, 'POST', '/v1/auth/accept-invitation', { token: inv.token, name: role, password: 'rahasia-sekali' })).token;
}
