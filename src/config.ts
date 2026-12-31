function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variabel lingkungan ${name} belum diisi (lihat .env.example)`);
  return v;
}

export interface Config {
  databaseUrl: string;
  allowSignup: boolean;
  sessionDays: number;
  trustProxy: boolean;
  /** Kunci enkripsi token pihak ketiga; null = token belum bisa disimpan. */
  secretKey: Buffer | null;
  hotelkuUrl: string;
  fonnteUrl: string;
}

export function loadConfig(): Config {
  const sessionDays = Number(process.env.SESSION_DAYS ?? 14);
  if (!(sessionDays > 0)) throw new Error('SESSION_DAYS harus angka lebih dari 0');
  const secretKey = process.env.SECRET_KEY ? Buffer.from(process.env.SECRET_KEY, 'base64') : null;
  if (secretKey && secretKey.length !== 32) throw new Error('SECRET_KEY harus 32 byte dalam base64 (buat dengan: openssl rand -base64 32)');
  return {
    databaseUrl: required('DATABASE_URL'),
    allowSignup: process.env.ALLOW_SIGNUP === 'true',
    sessionDays,
    trustProxy: process.env.TRUST_PROXY === 'true',
    secretKey,
    hotelkuUrl: (process.env.HOTELKU_URL ?? 'https://hotelku.bobohost.id').replace(/\/+$/, ''),
    fonnteUrl: process.env.FONNTE_URL ?? 'https://api.fonnte.com',
  };
}
