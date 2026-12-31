import type { Deps } from '../context.ts';
import { todayIn } from '../dates.ts';
import { sendWhatsapp } from './whatsapp.ts';

/**
 * Pemberitahuan tugas kebersihan. Pembagian ditunggu sebentar supaya kamar yang dibagi satu per satu menjadi satu pesan.
 * Antreannya di memori: bila server mulai ulang saat menunggu, pesannya hilang tetapi tugasnya tetap tampil di aplikasi.
 */
export class TaskNotifier {
  #deps: Deps;
  #timers = new Map<string, NodeJS.Timeout>();
  constructor(deps: Deps) { this.#deps = deps; }

  queue(propertyId: string, userId: string): void {
    const key = `${propertyId} ${userId}`;
    clearTimeout(this.#timers.get(key));
    this.#timers.set(key, setTimeout(() => {
      this.#timers.delete(key);
      this.#send(propertyId, userId).catch((e: Error) => console.error('Pemberitahuan tugas gagal:', e.message));
    }, this.#deps.noticeDelayMs ?? 30_000).unref());
  }
  stop(): void { for (const t of this.#timers.values()) clearTimeout(t); this.#timers.clear(); }

  async #send(propertyId: string, userId: string): Promise<void> {
    const { db, now, config } = this.#deps;
    const message = await db.tx(async (tx) => {
      await tx.setContext({ propertyId });
      if (!(await tx.one('select 1 as ok from whatsapp_settings where notify_tasks'))) return;
      const p = (await tx.one('select org_id, name, timezone from properties where id = $1', [propertyId]))!;
      await tx.setContext({ orgId: p.orgId });
      const staff = await tx.one(
        `select u.name, m.phone from memberships m join users u on u.id = m.user_id
         where m.org_id = $1 and m.user_id = $2 and (m.property_id = $3 or m.property_id is null) and m.disabled_at is null and m.phone is not null limit 1`, [p.orgId, userId, propertyId]);
      if (!staff) return;
      const rooms = await tx.many(
        `with sent as (update housekeeping_tasks k set notified_to = $2 where k.date = $1 and k.assigned_to = $2 and k.finished_at is null and k.notified_to is distinct from $2 returning k.room_id)
         select r.number from rooms r join sent on sent.room_id = r.id order by r.number`, [todayIn(p.timezone, now()), userId]);
      if (!rooms.length) return;
      return { kind: 'task' as const, recipient: staff.name, phone: staff.phone,
        text: `Halo ${staff.name}, ada tugas kebersihan untuk Anda hari ini di ${p.name}.\n\nKamar: ${rooms.map((r) => r.number).join(', ')}\n\nBuka daftar tugas: ${config.hotelkuUrl}/#/housekeeping` };
    });
    if (message) await sendWhatsapp(this.#deps, propertyId, message);
  }
}
