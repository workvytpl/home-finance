// Migration 022 (Phase 4). In its own file because it rebuilds the shared test database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { testPool } from './helpers.ts';
import { migrate } from '../src/db.ts';

test('P4-15 migration 022 changes no existing row, adds only nullable columns and four tables, and rolls back cleanly', async () => {
  const p = await testPool('022_export_import.sql');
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
  const snap = async () => JSON.stringify([await q('select id, type, amount_paise::text, txn_date::text from transactions'), await q('select account_id, amount_paise::text from ledger_entries'), await q('select kind, opening_balance_paise::text from accounts')]);
  const before = await snap();
  await migrate(p); // additive, so it needs no backup flag
  assert.equal(await snap(), before);
  assert.deepEqual(await q(`select import_batch_id, source_ref from transactions`), [{ import_batch_id: null, source_ref: null }]);
  assert.deepEqual((await q(`select table_name from information_schema.tables where table_name in ('export_audit', 'import_batches', 'import_rows', 'import_mappings') order by 1`)).map((r) => r.table_name), ['export_audit', 'import_batches', 'import_mappings', 'import_rows']);
  const rollback = readFileSync(new URL('../docs/PHASE_4_ROLLBACK.sql', import.meta.url), 'utf8');
  const batch = randomUUID();
  await q(`insert into import_batches (id, family_id, account_id, file_name, file_hash, rows_total, rows_imported, created_by) values ($1, $2, $3, 'f.csv', $4, 1, 1, $5)`, [batch, f, acc, 'a'.repeat(64), m]);
  await q('update transactions set import_batch_id = $1', [batch]);
  await assert.rejects(p.query(rollback), /Imported transactions exist/); // refuses while imported entries exist
  await q('update transactions set import_batch_id = null'); await q('delete from import_batches');
  await p.query(rollback);
  assert.equal(await snap(), before);
  assert.equal((await q(`select count(*)::int n from information_schema.columns where table_name = 'transactions' and column_name in ('import_batch_id', 'source_ref')`))[0].n, 0);
  assert.equal((await q(`select count(*)::int n from information_schema.tables where table_name like 'import_%' or table_name = 'export_audit'`))[0].n, 0);
  await migrate(p); assert.equal(await snap(), before);
  await p.end();
});
