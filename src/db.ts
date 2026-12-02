import pg from 'pg';
import { readdirSync, readFileSync } from 'node:fs';

pg.types.setTypeParser(20, Number); // bigint (paise) -> number, safe far beyond our cap
pg.types.setTypeParser(1082, (v) => v); // date stays 'YYYY-MM-DD'

export type Pool = pg.Pool;
export const makePool = (url: string): Pool => new pg.Pool({ connectionString: url });

/** Runs each migrations/*.sql once, in name order. */
export async function migrate(pool: Pool): Promise<void> {
  await pool.query(
    'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
  );
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if ((await pool.query('select 1 from schema_migrations where name = $1', [file])).rowCount) continue;
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(readFileSync(new URL(file, dir), 'utf8'));
      await c.query('insert into schema_migrations (name) values ($1)', [file]);
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
}
