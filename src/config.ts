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
}

export function loadConfig(): Config {
  const sessionDays = Number(process.env.SESSION_DAYS ?? 14);
  if (!(sessionDays > 0)) throw new Error('SESSION_DAYS harus angka lebih dari 0');
  return {
    databaseUrl: required('DATABASE_URL'),
    allowSignup: process.env.ALLOW_SIGNUP === 'true',
    sessionDays,
    trustProxy: process.env.TRUST_PROXY === 'true',
  };
}
