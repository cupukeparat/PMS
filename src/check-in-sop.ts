import { z } from 'zod';
import type { Property } from './context.ts';
import { text } from './schemas.ts';

export const sopSchema = z.object({
  identityRequired: z.boolean().describe('Nomor identitas wajib dicatat saat check-in'),
  phoneRequired: z.boolean().default(true).describe('Nomor HP tamu wajib ada saat check-in'),
  cardDeposit: z.enum(['off', 'ask', 'required']).describe('Titip kartu: off = tidak ditanyakan, ask = staf wajib menjawab, required = wajib dititipkan'),
  steps: z.array(z.object({ id: text(50), text: text(300), required: z.boolean() })).max(30)
    .refine((v) => new Set(v.map((s) => s.id)).size === v.length, 'Langkah tercatat dua kali'),
});
export type CheckInSop = z.output<typeof sopSchema>;

/** Dipakai sampai hotel menyimpan SOP-nya sendiri di Pengaturan. */
const defaultSop: CheckInSop = {
  identityRequired: true,
  phoneRequired: true,
  cardDeposit: 'ask',
  steps: [
    { id: 'cocokkan', text: 'Cocokkan nama, tipe kamar, dan tanggal menginap dengan reservasi', required: true },
    { id: 'bayar', text: 'Terima pembayaran atau deposit, lalu catat di Tagihan', required: false },
    { id: 'jelaskan', text: 'Jelaskan jam check-out, sarapan, Wi-Fi, dan aturan hotel', required: true },
    { id: 'kunci', text: 'Serahkan kunci dan tunjukkan arah kamar', required: true },
  ],
};
/** SOP yang disimpan sebelum ada pilihan baru memakai nilai bawaan untuk pilihan itu. */
export const getSop = (p: Property): CheckInSop => ({ ...defaultSop, ...(p.checkInSop as Partial<CheckInSop> | null) });
