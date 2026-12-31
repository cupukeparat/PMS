import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authenticate, type Deps } from '../context.ts';
import type { Tx } from '../db.ts';
import { AppError, badRequest, conflict, forbidden } from '../errors.ts';
import { email, password, text } from '../schemas.ts';
import { hashPassword, hashToken, newToken, verifyPassword } from '../security.ts';
import { resetRefusal, selfResetChannel } from './access.ts';
import { sendWhatsapp } from './whatsapp.ts';

export function authRoutes(app: FastifyInstance, deps: Deps): void {
  const tags = ['Akun'];
  const strict = { rateLimit: { max: 10, timeWindow: '1 minute' } };
  const security = [{ bearer: [] }];

  async function startSession(tx: Tx, userId: string) {
    const token = newToken();
    const expiresAt = new Date(Date.now() + deps.config.sessionDays * 86_400_000);
    await tx.many('delete from sessions where user_id = $1 and expires_at < now()', [userId]);
    await tx.insert('sessions', { tokenHash: hashToken(token), userId, expiresAt });
    return { token, expiresAt };
  }

  const register = z.object({ name: text(), email, password, organizationName: text() });
  app.post('/v1/auth/register', {
    config: strict, schema: { tags, summary: 'Daftarkan perusahaan hotel baru beserta pemiliknya', body: register },
  }, async (req) => {
    if (!deps.config.allowSignup) throw forbidden('Pendaftaran mandiri sedang ditutup');
    const b = req.body as z.output<typeof register>;
    const passwordHash = await hashPassword(b.password);
    return deps.db.tx(async (tx) => {
      const user = await tx.one('insert into users (email, name, password_hash) values ($1,$2,$3) on conflict do nothing returning id', [b.email, b.name, passwordHash]);
      if (!user) throw conflict('email_taken', 'Email ini sudah terdaftar');
      const orgId = randomUUID();
      await tx.setContext({ userId: user.id, orgId });
      await tx.insert('organizations', { id: orgId, name: b.organizationName });
      await tx.insert('memberships', { orgId, userId: user.id, role: 'owner' });
      return { ...(await startSession(tx, user.id)), organizationId: orgId };
    });
  });

  const login = z.object({ email, password: z.string().min(1).max(200) });
  app.post('/v1/auth/login', { config: strict, schema: { tags, summary: 'Masuk', body: login } }, async (req) => {
    const b = req.body as z.output<typeof login>;
    const user = await deps.db.tx((tx) => tx.one('select id, password_hash from users where email = $1', [b.email]));
    if (!(await verifyPassword(b.password, user?.passwordHash)))
      throw new AppError(401, 'invalid_credentials', 'Email atau password salah');
    return deps.db.tx((tx) => startSession(tx, user!.id));
  });

  app.post('/v1/auth/logout', { schema: { tags, summary: 'Keluar', security } }, async (req) => {
    const { tokenHash } = await authenticate(deps, req);
    await deps.db.tx((tx) => tx.many('delete from sessions where token_hash = $1', [tokenHash]));
    return { ok: true };
  });

  const change = z.object({ currentPassword: z.string().max(200), newPassword: password });
  app.post('/v1/auth/change-password', {
    config: strict, schema: { tags, summary: 'Ganti password; semua sesi lain dikeluarkan', body: change, security },
  }, async (req) => {
    const { userId, tokenHash } = await authenticate(deps, req);
    const b = req.body as z.output<typeof change>;
    const user = await deps.db.tx((tx) => tx.one('select password_hash from users where id = $1', [userId]));
    if (!(await verifyPassword(b.currentPassword, user?.passwordHash)))
      throw badRequest('invalid_credentials', 'Password saat ini salah');
    const passwordHash = await hashPassword(b.newPassword);
    await deps.db.tx(async (tx) => {
      await tx.setContext({ userId });
      await tx.update('users', userId, { passwordHash });
      await tx.many('delete from password_resets where user_id = $1', [userId]);
      await tx.many('delete from sessions where user_id = $1 and token_hash <> $2', [userId, tokenHash]);
    });
    return { ok: true };
  });

  const accept = z.object({ token: z.string().max(200), password, name: text().optional() });
  app.post('/v1/auth/accept-invitation', {
    config: strict,
    schema: { tags, summary: 'Terima undangan staf. Bila email sudah terdaftar, isi password akun yang ada', body: accept },
  }, async (req) => {
    const b = req.body as z.output<typeof accept>;
    const inviteHash = hashToken(b.token);
    return deps.db.tx(async (tx) => {
      await tx.setContext({ inviteHash });
      const inv = await tx.one('select * from invitations where token_hash = $1 and accepted_at is null and expires_at > now()', [inviteHash]);
      if (!inv) throw badRequest('invalid_invitation', 'Undangan tidak berlaku atau sudah dipakai');
      const user = await tx.one('select id, password_hash from users where email = $1', [inv.email]);
      let userId: string;
      if (user) {
        userId = user.id;
        if (!(await verifyPassword(b.password, user.passwordHash)))
          throw new AppError(401, 'invalid_credentials', 'Email ini sudah punya akun; masukkan password akun tersebut');
      } else {
        if (!b.name) throw badRequest('name_required', 'Nama wajib diisi');
        userId = (await tx.insert('users', { email: inv.email, name: b.name, passwordHash: await hashPassword(b.password) })).id;
      }
      await tx.setContext({ orgId: inv.orgId });
      const used = await tx.one('update invitations set accepted_at = now() where id = $1 and accepted_at is null returning id', [inv.id]);
      if (!used) throw badRequest('invalid_invitation', 'Undangan tidak berlaku atau sudah dipakai');
      // Undangan lama untuk orang yang sama ikut hangus, supaya tidak bisa dipakai nanti untuk membalikkan perubahan peran.
      await tx.many('delete from invitations where org_id = $1 and property_id is not distinct from $2 and email = $3 and accepted_at is null', [inv.orgId, inv.propertyId, inv.email]);
      await tx.many(
        `insert into memberships (org_id, property_id, user_id, role, phone) values ($1,$2,$3,$4,$5)
         on conflict (org_id, property_id, user_id) do update set role = excluded.role, phone = coalesce(excluded.phone, memberships.phone), disabled_at = null`,
        [inv.orgId, inv.propertyId, userId, inv.role, inv.phone]);
      return startSession(tx, userId);
    });
  });

  async function sendForgotLink(address: string): Promise<void> {
    const token = newToken();
    const job = await deps.db.tx(async (tx) => {
      // Kunci baris akun supaya batas jumlah tetap berlaku untuk permintaan bersamaan.
      const user = await tx.one('select id, name from users where email = $1 for update', [address]);
      const c = user && await selfResetChannel(tx, user.id);
      if (!user || !c) return;
      const recent = (await tx.one(`select count(*)::int as n from password_resets where user_id = $1 and created_by = $1 and created_at > now() - interval '1 hour'`, [user.id]))!.n;
      if (recent >= 3) return;
      await tx.many(`insert into password_resets (token_hash, property_id, user_id, created_by, expires_at) values ($1,$2,$3,$3, now() + interval '1 hour')`, [hashToken(token), c.propertyId, user.id]);
      await tx.many(`insert into audit_log (property_id, user_id, action, entity_id, details) values ($1,$2,'member.forgot_password',$3,$4)`, [c.propertyId, user.id, c.membershipId, JSON.stringify({ name: user.name })]);
      return { propertyId: c.propertyId, name: user.name as string, phone: c.phone, hotel: c.hotel };
    });
    if (job) await sendWhatsapp(deps, job.propertyId, { kind: 'reset', recipient: job.name, phone: job.phone,
      text: `Halo ${job.name}, ada permintaan membuat password baru Hotelku (${job.hotel}):\n${deps.config.hotelkuUrl}/#/reset/${token}\n\nBerlaku 1 jam dan hanya bisa dipakai sekali. Bila bukan Anda yang meminta, abaikan pesan ini dan jangan teruskan.` });
  }
  const forgot = z.object({ email });
  app.post('/v1/auth/forgot-password', {
    config: strict, schema: { tags, summary: 'Lupa password: kirim tautan reset ke WhatsApp akun ini. Jawabannya selalu sama, terdaftar atau tidak', body: forgot },
  }, async (req) => {
    // Tidak ditunggu, supaya lama jawaban tidak membocorkan email yang terdaftar.
    sendForgotLink((req.body as z.output<typeof forgot>).email).catch((e: Error) => console.error('Lupa password gagal:', e.message));
    return { ok: true };
  });

  const reset = z.object({ token: z.string().max(200), password });
  app.post('/v1/auth/reset-password', {
    config: strict, schema: { tags, summary: 'Buat password baru dengan tautan reset; semua sesi lama dikeluarkan', body: reset },
  }, async (req) => {
    const b = req.body as z.output<typeof reset>;
    const resetHash = hashToken(b.token);
    return deps.db.tx(async (tx) => {
      const invalid = () => badRequest('invalid_reset', 'Tautan reset tidak berlaku atau sudah dipakai. Minta yang baru ke Admin atau Owner hotel');
      await tx.setContext({ resetHash });
      const r = await tx.one('delete from password_resets where token_hash = $1 and expires_at > now() returning *', [resetHash]);
      if (!r) throw invalid();
      if (r.createdBy === r.userId) {
        if ((await selfResetChannel(tx, r.userId))?.propertyId !== r.propertyId) throw invalid();
      } else {
        await tx.setContext({ propertyId: r.propertyId });
        const { orgId } = (await tx.one('select org_id from properties where id = $1', [r.propertyId]))!;
        await tx.setContext({ orgId });
        // Diperiksa ulang: sejak tautan dibuat, perannya bisa naik, bergabung ke hotel lain, atau pembuatnya sudah diberhentikan.
        if (await resetRefusal(tx, { orgId, propertyId: r.propertyId, actorId: r.createdBy, targetId: r.userId })) throw invalid();
      }
      await tx.setContext({ userId: r.userId });
      await tx.update('users', r.userId, { passwordHash: await hashPassword(b.password) });
      await tx.many('delete from password_resets where user_id = $1', [r.userId]);
      await tx.many('delete from sessions where user_id = $1', [r.userId]);
      return startSession(tx, r.userId);
    });
  });

  app.get('/v1/me', { schema: { tags, summary: 'Profil dan daftar hotel yang bisa diakses', security } }, async (req) => {
    const { userId } = await authenticate(deps, req);
    return deps.db.tx(async (tx) => {
      await tx.setContext({ userId, platformUserId: userId });
      return {
        isPlatformAdmin: !!(await tx.one('select 1 as ok from platform_admins where user_id = $1', [userId])),
        user: await tx.one('select id, name, email from users where id = $1', [userId]),
        organizations: await tx.many(
          `select o.id, o.name, bool_or(m.role = 'owner') as is_owner, o.suspended_at is not null as suspended from organizations o
           join memberships m on m.org_id = o.id and m.user_id = $1 and m.disabled_at is null group by o.id, o.name order by o.name`, [userId]),
        properties: await tx.many(
          `select distinct on (p.id) p.id, p.name, p.city, p.org_id as organization_id, m.role from properties p
           join memberships m on m.org_id = p.org_id and m.user_id = $1 and m.disabled_at is null and (m.property_id is null or m.property_id = p.id)
           order by p.id, (m.role = 'owner') desc`, [userId]),
      };
    });
  });
}
