import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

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

const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // tanpa 0/O dan 1/I
export const reservationCode = () => Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
