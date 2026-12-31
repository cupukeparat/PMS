// Pengiriman WhatsApp lewat Fonnte (https://docs.fonnte.com). Tiap hotel memakai token perangkatnya sendiri.

/** Alasan penolakan dari dokumentasi Fonnte, diterjemahkan untuk pengguna. */
const reasons: [RegExp, string][] = [
  [/token invalid|invalid token|unknown (token|user)/i, 'Token ditolak Fonnte. Salin ulang token perangkat dari dasbor Fonnte'],
  [/disconnect/i, 'Nomor WhatsApp hotel sedang terputus dari Fonnte. Sambungkan lagi (scan QR) di dasbor Fonnte'],
  [/quota/i, 'Kuota pesan Fonnte sudah habis'],
  [/expired/i, 'Paket Fonnte sudah berakhir'],
  [/target/i, 'Nomor tujuan ditolak Fonnte'],
  [/belong to an account/i, 'Token ini belum terhubung ke akun Fonnte'],
];

/** Kirim satu pesan. Mengembalikan null bila diterima Fonnte, atau alasan gagalnya. Tidak pernah melempar galat. */
export async function sendFonnte(baseUrl: string, token: string, phone: string, message: string): Promise<string | null> {
  let data: { status?: unknown; Status?: unknown; reason?: unknown } | null;
  try {
    const res = await fetch(new URL('/send', baseUrl), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { authorization: token },
      // Nomor sudah lengkap dengan kode negara, jadi pengubahan awalan oleh Fonnte dimatikan.
      body: new URLSearchParams({ target: phone, message, countryCode: '0', preview: 'false' }),
    });
    data = await res.json() as typeof data;
  } catch {
    return 'Fonnte tidak bisa dihubungi. Coba lagi sebentar';
  }
  if ((data?.status ?? data?.Status) === true) return null;
  const reason = typeof data?.reason === 'string' ? data.reason : '';
  return reasons.find(([r]) => r.test(reason))?.[1]
    ?? (reason ? `Ditolak Fonnte: ${reason.replaceAll(token, '***').slice(0, 150)}` : 'Fonnte menolak pesan tanpa alasan');
}
