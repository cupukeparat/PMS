import { z } from 'zod';
import { daysBetween } from './dates.ts';

export const id = z.uuid();
export const date = z.iso.date().describe('YYYY-MM-DD');
export const money = z.number().int().min(0).max(1_000_000_000_000).describe('Bilangan bulat satuan terkecil mata uang; untuk IDR = rupiah');
export const text = (max = 200) => z.string().trim().min(1).max(max);
export const email = z.email().max(200).transform((v) => v.toLowerCase());
export const password = z.string().min(10).max(200);
export const code = z.string().trim().min(1).max(30).regex(/^[A-Za-z0-9_-]+$/);
/** Rentang tanggal; `to` tidak ikut dihitung kecuali disebutkan lain. */
export const dateRange = (maxDays: number) => z.object({ from: date, to: date })
  .refine((v) => v.to > v.from && daysBetween(v.from, v.to) <= maxDays, `Tanggal akhir harus setelah tanggal awal, paling jauh ${maxDays} hari`);
