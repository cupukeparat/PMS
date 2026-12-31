import type { Tx } from '../db.ts';

/**
 * Bolehkah `actorId` membuat tautan reset password untuk `targetId`?
 * Satu akun berlaku di semua hotel, jadi memegang tautannya sama dengan memegang semua akses akun itu. Karena itu
 * seluruh akses akun tujuan harus berada di bawah kuasa pengirim: Admin hanya untuk staf yang hanya bekerja di hotelnya,
 * Owner hanya untuk staf di perusahaannya. Akun Owner dan pengelola SaaS tidak bisa direset lewat jalan ini.
 * Mengembalikan alasan penolakan, atau null bila boleh. Konteks org dan hotel harus sudah diisi.
 */
export async function resetRefusal(tx: Tx, a: { orgId: string; propertyId: string; actorId: string; targetId: string }): Promise<string | null> {
  if (a.actorId === a.targetId) return 'Ganti password Anda sendiri di Akun saya';
  const actor = await tx.one(
    `select role from memberships where org_id = $1 and user_id = $2 and disabled_at is null and (property_id is null or property_id = $3) order by (role = 'owner') desc limit 1`,
    [a.orgId, a.actorId, a.propertyId]);
  if (actor?.role !== 'owner' && actor?.role !== 'manager') return 'Pembuat tautan ini tidak lagi berhak mengatur pengguna';
  // Aturan database hanya membuka keanggotaan lintas perusahaan milik app.user_id.
  await tx.setContext({ userId: a.targetId, platformUserId: a.targetId });
  const all = await tx.many('select org_id, property_id, role, disabled_at from memberships where user_id = $1', [a.targetId]);
  const platform = await tx.one('select 1 as ok from platform_admins where user_id = $1', [a.targetId]);
  await tx.setContext({ userId: a.actorId, platformUserId: '' });
  if (platform || all.some((m) => m.role === 'owner')) return 'Password Owner hanya bisa diganti oleh orangnya sendiri';
  if (!all.some((m) => m.propertyId === a.propertyId && !m.disabledAt)) return 'Pengguna ini tidak aktif di hotel ini';
  if (actor.role === 'manager' && all.some((m) => m.role === 'manager')) return 'Hanya Owner yang bisa mereset password Admin';
  if (all.some((m) => (actor.role === 'owner' ? m.orgId !== a.orgId : m.propertyId !== a.propertyId)))
    return 'Akun ini juga dipakai di hotel lain, jadi passwordnya hanya bisa diganti oleh orangnya sendiri di Akun saya';
  return null;
}

export interface ResetChannel { membershipId: string; propertyId: string; orgId: string; phone: string; hotel: string }
/**
 * Hotel yang boleh mengirim tautan "lupa password" ke WhatsApp akun ini, atau undefined.
 * Nomor staf diisi Admin hotelnya, jadi nomor itu hanya dipercaya bila seluruh akses akun ada di hotel itu saja.
 * Nomor Owner dan Admin hanya bisa diisi Owner atau orangnya sendiri, jadi cukup bila seluruh aksesnya di satu perusahaan.
 * Akun yang dipakai di beberapa perusahaan dan akun pengelola SaaS tidak dilayani: hotel mana pun bisa mengambil alihnya.
 * Mengubah konteks database; panggil sebagai langkah pertama dalam transaksi.
 */
export async function selfResetChannel(tx: Tx, userId: string): Promise<ResetChannel | undefined> {
  await tx.setContext({ userId, platformUserId: userId });
  const platform = await tx.one('select 1 as ok from platform_admins where user_id = $1', [userId]);
  await tx.setContext({ platformUserId: '' });
  const all = await tx.many('select id, org_id, property_id, role, phone, disabled_at from memberships where user_id = $1 order by created_at, id', [userId]);
  if (platform || new Set(all.map((m) => m.orgId)).size !== 1) return;
  const usable = all.filter((m) => m.phone && !m.disabledAt && (all.length === 1 || m.role === 'owner' || m.role === 'manager'));
  const hotels = await tx.many(
    `select p.id, p.org_id, p.name from properties p join organizations o on o.id = p.org_id where p.org_id = $1 and o.suspended_at is null order by p.created_at, p.id`, [all[0]!.orgId]);
  for (const m of usable) for (const p of hotels) {
    if (m.propertyId && m.propertyId !== p.id) continue;
    await tx.setContext({ propertyId: p.id });
    if (await tx.one('select 1 as ok from whatsapp_settings')) return { membershipId: m.id, propertyId: p.id, orgId: p.orgId, phone: m.phone, hotel: p.name };
  }
}
