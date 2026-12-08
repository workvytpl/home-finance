// Migration 023 (Phase 5). In its own file because it rebuilds the shared test database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { testPool } from './helpers.ts';
import { migrate } from '../src/db.ts';

test('P5-19 migration 023 changes no existing row, adds nullable columns and two tables, and rolls back cleanly', async () => {
  const p = await testPool('023_family_migration.sql');
  const q = async (sql: string, a: unknown[] = []) => (await p.query(sql, a)).rows;
  const f = (await q(`insert into families (name) values ('Old') returning id`))[0].id;
  const m = (await q(`insert into members (family_id, name, is_admin) values ($1, 'O', true) returning id`, [f]))[0].id;
  const acc = (await q(`insert into accounts (family_id, name, kind, opening_balance_paise, opening_date) values ($1, 'Bank', 'bank', 5000000, '2025-01-01') returning id`, [f]))[0].id;
  const cat = (await q(`insert into categories (family_id, type, name) values ($1, 'expense', 'Food') returning id`, [f]))[0].id;
  const c = await p.connect();
  try {
    await c.query('begin');
    const t = (await c.query(`insert into transactions (family_id, type, txn_date, amount_paise, member_id, client_id, created_by, category_id) values ($1, 'expense', '2025-02-01', 1000, $2, $3, $2, $4) returning id`, [f, m, randomUUID(), cat])).rows[0].id;
    await c.query('insert into ledger_entries (family_id, transaction_id, account_id, amount_paise) values ($1, $2, $3, -1000)', [f, t, acc]);
    await c.query('commit');
  } catch (e) { await c.query('rollback'); c.release(); throw e; }
  c.release();
  const snap = async () => JSON.stringify([await q('select id, type, amount_paise::text, txn_date::text from transactions'), await q('select account_id, amount_paise::text from ledger_entries'), await q('select kind, opening_balance_paise::text from accounts'), await q('select id, name from families')]);
  const before = await snap();
  await migrate(p); // additive, so it needs no backup flag
  assert.equal(await snap(), before);
  assert.deepEqual(await q(`select source_package_id, source_family_id from families`), [{ source_package_id: null, source_family_id: null }]);
  assert.deepEqual((await q(`select table_name from information_schema.tables where table_name in ('migration_exports', 'migration_imports') order by 1`)).map((r) => r.table_name), ['migration_exports', 'migration_imports']);
  const rollback = readFileSync(new URL('../docs/PHASE_5_ROLLBACK.sql', import.meta.url), 'utf8');
  const u = (await q(`insert into users (email, password_hash, email_verified_at) values ('a@x.test', 'x', now()) returning id`))[0].id;
  const mig = (await q(`select migration_create_family($1, 'Moved', $2, $3, 3) id`, [u, randomUUID(), randomUUID()]))[0].id;
  await assert.rejects(p.query(rollback), /Migrated families exist/); // refuses while a migrated family exists
  await q('delete from migration_imports'); await q('delete from families where id = $1', [mig]);
  await p.query(rollback);
  assert.equal(await snap(), before);
  assert.equal((await q(`select count(*)::int n from information_schema.columns where table_name = 'families' and column_name in ('source_package_id', 'source_family_id')`))[0].n, 0);
  assert.equal((await q(`select count(*)::int n from information_schema.tables where table_name in ('migration_exports', 'migration_imports')`))[0].n, 0);
  assert.equal((await q(`select count(*)::int n from pg_proc where proname in ('in_migration', 'migration_create_family')`))[0].n, 0);
  await migrate(p); assert.equal(await snap(), before);
  await p.end();
});
