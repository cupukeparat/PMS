import { addDays, daysBetween } from '../../src/dates.ts';
export { addDays, daysBetween };

const utc = (date: string) => new Date(`${date}T00:00:00Z`);
const fmt = (o: Intl.DateTimeFormatOptions) => { const f = new Intl.DateTimeFormat('id-ID', { ...o, timeZone: 'UTC' }); return (d: string) => f.format(utc(d)); };
export const dateLong = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const dateShort = fmt({ day: 'numeric', month: 'short', year: 'numeric' });
export const dayMonth = fmt({ day: 'numeric', month: 'short' });
export const weekday = fmt({ weekday: 'short' });
export const monthName = (m: string) => fmt({ month: 'short', year: '2-digit' })(`${m}-01`);
export const isWeekend = (d: string) => [0, 6].includes(utc(d).getUTCDay());
export const dateTime = (iso: string, timeZone?: string) => new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso));
export const dates = (from: string, count: number) => Array.from({ length: count }, (_, i) => addDays(from, i));
export const localToday = () => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export const stay = (r: { arrival: string; departure: string }) => `${dayMonth(r.arrival)} – ${dateShort(r.departure)}`;
export const number = (n: number) => n.toLocaleString('id-ID');

/** Uang disimpan sebagai bilangan bulat satuan terkecil (IDR: rupiah, USD: sen). */
export function money(amount: number, currency: string, decimals: number): string {
  return new Intl.NumberFormat('id-ID', { style: 'currency', currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(amount / 10 ** decimals);
}

export const statusText: Record<string, string> = { confirmed: 'Akan datang', checked_in: 'Menginap', checked_out: 'Sudah pulang', cancelled: 'Batal', no_show: 'Tidak datang' };
export const roleText: Record<string, string> = { owner: 'Owner', manager: 'Admin', receptionist: 'Resepsionis', finance: 'Keuangan', housekeeping: 'Housekeeping', security: 'Satpam' };
/** 6281234567890 menjadi 0812-3456-7890; nomor negara lain memakai +. */
export const phoneText = (p: string) => (p.startsWith('62') ? `0${p.slice(2)}`.replace(/^(\d{4})(\d{4})(\d+)$/, '$1-$2-$3') : `+${p}`);
export const sourceText: Record<string, string> = { direct: 'Langsung', walk_in: 'Datang langsung (walk-in)', phone: 'Telepon', website: 'Situs web', ota: 'OTA' };
export const methodText: Record<string, string> = { cash: 'Tunai', bank_transfer: 'Transfer bank', card: 'Kartu', qris: 'QRIS', ewallet: 'E-wallet', ota: 'Sudah dibayar ke OTA', other: 'Lainnya' };
export const chargeText: Record<string, string> = { fnb: 'Makanan dan minuman', laundry: 'Laundry', minibar: 'Minibar', spa: 'Spa', transport: 'Transportasi', extra_bed: 'Kasur tambahan', damage: 'Kerusakan', other: 'Lainnya' };
export const mealText: Record<string, string> = { room_only: 'Tanpa sarapan', breakfast: 'Dengan sarapan', half_board: 'Sarapan + 1 kali makan', full_board: 'Tiga kali makan', all_inclusive: 'Semua termasuk' };
export const restrictionText: Record<string, string> = { stop_sell: 'Tutup jual', closed_to_arrival: 'Tidak bisa datang di tanggal ini', closed_to_departure: 'Tidak bisa pulang di tanggal ini', min_stay: 'Kurang dari minimal menginap', max_stay: 'Melebihi maksimal menginap' };
export const cleanText: Record<string, string> = { clean: 'Bersih', dirty: 'Kotor', inspected: 'Siap (sudah dicek)' };
