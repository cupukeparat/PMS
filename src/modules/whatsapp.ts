import { z } from 'zod';
import { audit, type Deps, type Route } from '../context.ts';
import { AppError } from '../errors.ts';
import { sendFonnte } from '../fonnte.ts';
import { phone } from '../schemas.ts';
import { decryptSecret, encryptSecret } from '../security.ts';

export interface Message { kind: 'test' | 'invite' | 'reset' | 'task'; recipient: string; phone: string; text: string }
export type Sent = { sent: true } | { sent: false; error: string };

/** Panggil di luar transaksi: menunggu Fonnte tidak boleh menahan koneksi atau kunci database. */
export async function sendWhatsapp(deps: Deps, propertyId: string, m: Message): Promise<Sent> {
  const s = await deps.db.tx(async (tx) => { await tx.setContext({ propertyId }); return tx.one('select token_cipher from whatsapp_settings'); });
  if (!s) return { sent: false, error: 'Token Fonnte belum diisi di Pengaturan, tab WhatsApp' };
  const token = deps.config.secretKey && decryptSecret(deps.config.secretKey, s.tokenCipher, propertyId);
  const error = token ? await sendFonnte(deps.config.fonnteUrl, token, m.phone, m.text) : 'Token tersimpan tidak bisa dibaca. Masukkan ulang tokennya';
  await deps.db.tx(async (tx) => {
    await tx.setContext({ propertyId });
    await tx.many(`delete from whatsapp_messages where created_at < now() - interval '90 days'`);
    await tx.insert('whatsapp_messages', { propertyId, kind: m.kind, recipient: m.recipient, phone: m.phone, error });
  });
  return error ? { sent: false, error } : { sent: true };
}

export function whatsappRoutes(route: Route, deps: Deps): void {
  const tag = 'WhatsApp';
  route({ method: 'GET', url: '/whatsapp', tag, summary: 'Pengaturan Fonnte dan 20 pengiriman terakhir. Token tidak pernah dikembalikan', permission: 'property:write',
    handler: async (ctx) => {
      const s = await ctx.tx.one('select token_hint, notify_tasks, updated_at from whatsapp_settings');
      return {
        connected: !!s, tokenHint: s?.tokenHint ?? null, notifyTasks: s?.notifyTasks ?? true, updatedAt: s?.updatedAt ?? null,
        messages: await ctx.tx.many('select id, kind, recipient, phone, error, created_at from whatsapp_messages order by created_at desc limit 20'),
      };
    } });
  route({ method: 'PUT', url: '/whatsapp/token', tag, summary: 'Simpan atau ganti token perangkat Fonnte; disimpan terenkripsi', permission: 'whatsapp:token',
    body: z.object({ token: z.string().trim().min(8).max(200).regex(/^[\x21-\x2b\x2d-\x7e]+$/, 'Token tidak boleh berisi spasi atau koma') }),
    handler: async (ctx, { body }) => {
      if (!deps.config.secretKey) throw new AppError(503, 'secret_key_missing', 'Server belum siap menyimpan token. Hubungi BoboHost');
      await ctx.tx.many(
        `insert into whatsapp_settings (property_id, token_cipher, token_hint) values ($1,$2,$3)
         on conflict (property_id) do update set token_cipher = excluded.token_cipher, token_hint = excluded.token_hint, updated_at = now()`,
        [ctx.propertyId, encryptSecret(deps.config.secretKey, body.token, ctx.propertyId), body.token.slice(-4)]);
      await audit(ctx, 'whatsapp.token', null);
      return { ok: true };
    } });
  route({ method: 'DELETE', url: '/whatsapp/token', tag, summary: 'Hapus token; semua pengiriman WhatsApp berhenti', permission: 'whatsapp:token',
    handler: async (ctx) => {
      await ctx.tx.many('delete from whatsapp_settings');
      await audit(ctx, 'whatsapp.disconnect', null);
      return { ok: true };
    } });
  route({ method: 'PATCH', url: '/whatsapp', tag, summary: 'Nyalakan atau matikan pemberitahuan tugas kebersihan', permission: 'property:write', body: z.object({ notifyTasks: z.boolean() }),
    handler: async (ctx, { body }) => {
      await ctx.tx.many('update whatsapp_settings set notify_tasks = $1', [body.notifyTasks]);
      await audit(ctx, 'whatsapp.update', null, body);
      return { ok: true };
    } });
  route({ method: 'POST', url: '/whatsapp/test', tag, summary: 'Kirim pesan uji', permission: 'property:write', body: z.object({ phone }),
    handler: async (ctx, { body }) => {
      await audit(ctx, 'whatsapp.test', null);
      return { kind: 'test', recipient: 'Pesan uji', phone: body.phone, text: `Pesan uji dari ${ctx.property.name}. WhatsApp hotel sudah tersambung ke Hotelku.` } satisfies Message;
    },
    after: (message, propertyId) => sendWhatsapp(deps, propertyId, message) });
}
