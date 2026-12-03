import pg from 'pg';
import { readdirSync, readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';

pg.types.setTypeParser(20, Number); // bigint (paise) -> number, safe far beyond our cap
pg.types.setTypeParser(1082, (v) => v); // date stays 'YYYY-MM-DD'

export type Pool = pg.Pool;
export const makePool = (url: string): Pool => new pg.Pool({ connectionString: url });

/** What screen and business code may use: a handle that only reaches one family's rows. `connect()` gives a client for `begin ... commit`. */
export type Tx = { query: (sql: string, params?: unknown[]) => Promise<pg.QueryResult<any>>; release: () => void };
export type Db = { query: Tx['query']; connect: () => Promise<Tx> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Every statement runs in a transaction that first sets app.family_id (only for that transaction), which the
 * row-level security policies (migration 010) read. The pool must connect as the app role, not the owner.
 */
export function familyDb(pool: Pool, familyId: string): Db {
  if (!UUID.test(familyId)) throw new Error('Invalid family id');
  const begin = `begin; select set_config('app.family_id', '${familyId}', true)`; // id checked above, safe to inline
  return {
    async query(sql, params) {
      const c = await pool.connect();
      try {
        await c.query(begin);
        const r = await c.query(sql, params);
        await c.query('commit');
        return r;
      } catch (e) {
        await c.query('rollback').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    async connect() {
      const c = await pool.connect();
      return { query: (sql, params) => c.query(sql === 'begin' ? begin : sql, params), release: () => c.release() };
    },
  };
}

// The active family of the request being served. Set once by the login check in app.ts; screen code never passes it.
const active = new AsyncLocalStorage<string>();
export const inFamily = <T>(familyId: string, fn: () => T): T => active.run(familyId, fn);

/** The handle given to screens: scoped to the request's active family. Outside a request family (login, reset) it
 *  is the plain pool, and family tables then show no rows because no family is set. */
export const requestDb = (pool: Pool): Db => ({
  query: (sql, params) => (active.getStore() ? familyDb(pool, active.getStore()!) : pool).query(sql, params),
  connect: () => (active.getStore() ? familyDb(pool, active.getStore()!) : pool).connect(),
});

/**
 * Runs each migrations/*.sql once, in name order (stops before `stopBefore`, used by tests).
 * A file starting with "-- requires-backup" is refused on a database that already holds data
 * unless HMS_MIGRATE_CONFIRMED=yes, so a restart can never change real data before a backup.
 */
export async function migrate(pool: Pool, stopBefore?: string): Promise<void> {
  await pool.query(
    'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
  );
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (stopBefore && file >= stopBefore) return;
    if ((await pool.query('select 1 from schema_migrations where name = $1', [file])).rowCount) continue;
    const sql = readFileSync(new URL(file, dir), 'utf8');
    if (sql.startsWith('-- requires-backup') && process.env.HMS_MIGRATE_CONFIRMED !== 'yes'
      && (await pool.query('select exists (select 1 from users) or exists (select 1 from members) as has')).rows[0].has)
      throw new Error(`${file} changes existing data. Back up first (scripts/backup-db.sh), then start with HMS_MIGRATE_CONFIRMED=yes.`);
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(sql);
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
