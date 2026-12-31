export class AppError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} tidak ditemukan`);
export const badRequest = (code: string, message: string, details?: unknown) => new AppError(400, code, message, details);
export const conflict = (code: string, message: string, details?: unknown) => new AppError(409, code, message, details);
export const forbidden = (message = 'Peran Anda tidak mengizinkan tindakan ini') => new AppError(403, 'forbidden', message);

export const suspended = () => new AppError(403, 'organization_suspended', 'Akses perusahaan ini sedang dinonaktifkan. Hubungi pengelola layanan');

/** Pelanggaran constraint database yang wajar terjadi, diterjemahkan ke pesan untuk pengguna. */
export function fromPgError(e: unknown): AppError | undefined {
  const { code, constraint } = e as { code?: string; constraint?: string };
  if (constraint === 'room_not_double_used')
    return conflict('room_occupied', 'Kamar sudah terisi atau ditutup pada tanggal tersebut');
  if (code === '23505') return conflict('duplicate', 'Data dengan kode, nomor, atau referensi yang sama sudah ada');
  if (code === '23503') return badRequest('invalid_reference', 'Data yang dirujuk tidak ada di hotel ini');
  if (code === '40P01' || code === '40001') return conflict('retry', 'Data sedang diubah pengguna lain, silakan coba lagi');
  return undefined;
}
