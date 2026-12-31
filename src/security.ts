import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

const params = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const derive = (password: string, salt: Buffer) => new Promise<Buffer>((ok, fail) =>
  scrypt(password.normalize('NFKC'), salt, 32, params, (e, k) => (e ? fail(e) : ok(k))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await derive(password, salt)).toString('base64')}`;
}
const dummy = `scrypt$${randomBytes(16).toString('base64')}$${randomBytes(32).toString('base64')}`;
/** Tanpa `stored`, tetap menghitung supaya lama respons tidak membocorkan email yang terdaftar. */
export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  const [, salt, key] = (stored ?? dummy).split('$');
  const actual = await derive(password, Buffer.from(salt!, 'base64'));
  return timingSafeEqual(actual, Buffer.from(key!, 'base64')) && stored !== undefined;
}
export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** AES-256-GCM: nonce, tag, lalu isi. `owner` ikut dikunci, jadi hasilnya tidak bisa dipindah ke hotel lain. */
export function encryptSecret(key: Buffer, value: string, owner: string): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, nonce).setAAD(Buffer.from(owner));
  const body = Buffer.concat([c.update(value, 'utf8'), c.final()]);
  return Buffer.concat([nonce, c.getAuthTag(), body]);
}
/** null bila kuncinya sudah diganti atau datanya rusak. */
export function decryptSecret(key: Buffer, data: Buffer, owner: string): string | null {
  try {
    const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(owner)).setAuthTag(data.subarray(12, 28));
    return Buffer.concat([d.update(data.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}

const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // tanpa 0/O dan 1/I
export const reservationCode = () => Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
