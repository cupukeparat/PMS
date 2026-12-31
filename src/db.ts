import pg from 'pg';

pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`Angka di luar batas aman: ${v}`);
  return n;
});

export type Row = Record<string, any>;
const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Satu transaksi database. Nama kolom hasil diubah ke camelCase. */
export class Tx {
  #client: pg.PoolClient;
  constructor(client: pg.PoolClient) { this.#client = client; }

  async many<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    const { rows } = await this.#client.query(sql, params);
    return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [camel(k), v])) as T);
  }
  async one<T = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.many<T>(sql, params))[0];
  }
  /** Nama tabel dan kunci objek harus berasal dari kode, bukan dari masukan pengguna. */
  async insert<T = Row>(table: string, values: Row): Promise<T> {
    const keys = Object.keys(values).filter((k) => values[k] !== undefined);
    const sql = `insert into ${table} (${keys.map(snake).join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning *`;
    return (await this.one<T>(sql, keys.map((k) => values[k])))!;
  }
  async update<T = Row>(table: string, id: string, values: Row): Promise<T | undefined> {
    const keys = Object.keys(values).filter((k) => values[k] !== undefined);
    if (!keys.length) return this.one<T>(`select * from ${table} where id = $1`, [id]);
    const sql = `update ${table} set ${keys.map((k, i) => `${snake(k)} = $${i + 2}`).join(', ')} where id = $1 returning *`;
    return this.one<T>(sql, [id, ...keys.map((k) => values[k])]);
  }
  /** Konteks RLS; berlaku hanya sampai transaksi ini selesai. */
  async setContext(ctx: { userId?: string; orgId?: string; propertyId?: string; inviteHash?: string; platformUserId?: string; publicSite?: 'on'; bookingHash?: string; resetHash?: string }): Promise<void> {
    const names = { userId: 'app.user_id', orgId: 'app.org_id', propertyId: 'app.property_id', inviteHash: 'app.invite_hash', platformUserId: 'app.platform_user_id', publicSite: 'app.public_site', bookingHash: 'app.booking_hash', resetHash: 'app.reset_hash' } as const;
    for (const [k, v] of Object.entries(ctx))
      if (v !== undefined) await this.#client.query('select set_config($1, $2, true)', [names[k as keyof typeof names], v]);
  }
}

export class Db {
  pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 20 });
    this.pool.on('error', (e) => console.error('Koneksi database terputus:', e.message));
  }
  async tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('begin');
      const result = await fn(new Tx(client));
      await client.query('commit');
      return result;
    } catch (e) {
      await client.query('rollback').catch((err: Error) => { broken = err; });
      throw e;
    } finally {
      client.release(broken);
    }
  }
  /** Tolak jalan bila role aplikasi bisa melewati RLS: isolasi antar-hotel akan hilang. */
  async assertIsolated(): Promise<void> {
    const { rows } = await this.pool.query(
      `select r.rolsuper or r.rolbypassrls as bypass,
              exists (select 1 from pg_tables where schemaname = 'public' and tableowner = current_user) as owns
       from pg_roles r where r.rolname = current_user`);
    if (rows[0].bypass || rows[0].owns)
      throw new Error('DATABASE_URL memakai role superuser/pemilik tabel. Pakai role aplikasi biasa (pms_app).');
  }
  close(): Promise<void> { return this.pool.end(); }
}
