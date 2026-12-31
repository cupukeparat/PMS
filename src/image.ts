import { z } from 'zod';

/** Jenis gambar dibaca dari isinya, bukan dari keterangan pengirim. */
export function imageType(b: Buffer): string | undefined {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}
/** Isi berkas dalam base64, paling besar `max` byte. */
export const base64 = (max: number) => z.string().max(Math.ceil(max / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/).transform((s) => Buffer.from(s, 'base64'));
