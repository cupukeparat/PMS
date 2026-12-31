import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

const dir = new URL('../migrations/', import.meta.url);

export async function migrate(adminUrl: string, appUrl: string): Promise<string[]> {
  const app = new URL(appUrl);
  const role = decodeURIComponent(app.username);
  const password = decodeURIComponent(app.password);
  if (!role || !password) throw new Error('DATABASE_URL harus memuat nama role dan password');
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('select pg_advisory_lock(727001)');
    await client.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await client.query('select name from schema_migrations')).rows.map((r) => r.name));
    for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await client.query('begin');
      try {
        await client.query(await readFile(new URL(name, dir), 'utf8'));
        await client.query('insert into schema_migrations (name) values ($1)', [name]);
        await client.query('commit');
      } catch (e) {
        await client.query('rollback');
        throw new Error(`Migrasi ${name} gagal: ${(e as Error).message}`, { cause: e });
      }
      applied.push(name);
    }
    const id = client.escapeIdentifier(role);
    const exists = (await client.query('select 1 from pg_roles where rolname = $1', [role])).rowCount;
    if (!exists) await client.query(`create role ${id} login nosuperuser nobypassrls password ${client.escapeLiteral(password)}`);
    await client.query(`grant usage on schema public to ${id}`);
    await client.query(`grant select, insert, update, delete on all tables in schema public to ${id}`);
    await client.query(`revoke all on schema_migrations from ${id}`);
    // Pengelola SaaS hanya bisa ditambah lewat src/create-admin.ts, tidak lewat API.
    await client.query(`revoke insert, update, delete on platform_admins from ${id}`);
    await client.query(`revoke insert, delete on platform_pricing from ${id}`);
    // Catatan audit hanya boleh ditambah, tidak diubah atau dihapus.
    await client.query(`revoke update, delete on audit_log from ${id}`);
  } finally {
    await client.end();
  }
  return applied;
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  const { DATABASE_ADMIN_URL, DATABASE_URL } = process.env;
  if (!DATABASE_ADMIN_URL || !DATABASE_URL) throw new Error('Isi DATABASE_ADMIN_URL dan DATABASE_URL');
  const applied = await migrate(DATABASE_ADMIN_URL, DATABASE_URL);
  console.log(applied.length ? `Migrasi selesai: ${applied.join(', ')}` : 'Database sudah versi terbaru');
}
