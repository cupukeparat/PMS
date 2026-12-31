// Jadikan seseorang pengelola SaaS (admin.bobohost.id), atau buat ulang password akunnya.
// Pemakaian: node --env-file=.env src/create-admin.ts email@contoh.com "Nama" [--reset-password]
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { hashPassword } from './security.ts';

export async function createAdmin(adminUrl: string, address: string, name: string, resetPassword = false): Promise<string | null> {
  const email = address.trim().toLowerCase();
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('begin');
    let id: string | undefined = (await client.query('select id from users where email = $1', [email])).rows[0]?.id;
    const password = !id || resetPassword ? randomBytes(12).toString('base64url') : null;
    if (!id) id = (await client.query('insert into users (email, name, password_hash) values ($1,$2,$3) returning id', [email, name, await hashPassword(password!)])).rows[0].id;
    else if (password) {
      await client.query('update users set password_hash = $2 where id = $1', [id, await hashPassword(password)]);
      await client.query('delete from sessions where user_id = $1', [id]);
    }
    await client.query(`select set_config('app.platform_user_id', $1, true)`, [id]);
    await client.query('insert into platform_admins (user_id) values ($1) on conflict do nothing', [id]);
    await client.query('commit');
    return password;
  } finally {
    await client.end();
  }
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  const args = process.argv.slice(2);
  const [email, name] = args.filter((a) => !a.startsWith('--'));
  if (!process.env.DATABASE_ADMIN_URL) throw new Error('Isi DATABASE_ADMIN_URL');
  if (!email?.includes('@') || !name) throw new Error('Pemakaian: node src/create-admin.ts email@contoh.com "Nama" [--reset-password]');
  const password = await createAdmin(process.env.DATABASE_ADMIN_URL, email, name, args.includes('--reset-password'));
  console.log(password ? `Password sementara (hanya tampil sekali, ganti setelah masuk): ${password}` : 'Akun sudah ada; sekarang menjadi pengelola. Password tidak berubah');
}
