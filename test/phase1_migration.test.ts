// Migration 018 (Phase 1). In its own file because it rebuilds the shared test database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { testPool } from './helpers.ts';
import { migrate } from '../src/db.ts';

test('migration 018 keeps every loan and investment, asks for a backup first, and rolls back cleanly', async () => {
  const p = await testPool('018_loan_investment_edit.sql');
  const q = async (sql: string, a: unknown[] = []) => (await p.query(sql, a)).rows;
  const f = (await q(`insert into families (name) values ('Old') returning id`))[0].id;
  const m = (await q(`insert into members (family_id, name, is_admin) values ($1, 'O', true) returning id`, [f]))[0].id;
  await q(`insert into loans (family_id, direction, counterparty, total_paise, start_date, end_date, note, created_by) values ($1, 'taken', 'Bank', 500000, '2025-01-01', '2030-01-01', 'keep', $2)`, [f, m]);
  await q(`insert into investments (family_id, name, kind, note, created_by) values ($1, 'Gold', 'gold', 'keep', $2)`, [f, m]);
  const snap = async () => JSON.stringify([await q('select counterparty, total_paise::text, start_date, end_date, note from loans'), await q('select name, kind, status, note from investments')]);
  const before = await snap();
  delete process.env.HMS_MIGRATE_CONFIRMED;
  await assert.rejects(migrate(p), /Back up first/); // it changes existing data: refused without the backup confirmation
  process.env.HMS_MIGRATE_CONFIRMED = 'yes';
  try { await migrate(p); } finally { delete process.env.HMS_MIGRATE_CONFIRMED; }
  assert.equal(await snap(), before); // nothing existing changed
  assert.deepEqual((await q('select institution, category_id, expected_return_bp from investments'))[0], { institution: null, category_id: null, expected_return_bp: null });
  await q(`update loans set end_date = null`); // now a loan with no end date exists
  const rollback = readFileSync(new URL('../docs/PHASE_1_ROLLBACK.sql', import.meta.url), 'utf8');
  await assert.rejects(p.query(rollback), /no end date/); // the rollback refuses rather than invent a date
  await q(`update loans set end_date = '2030-01-01'`);
  await p.query(rollback);
  assert.equal(await snap(), before);
  assert.equal((await q(`select count(*)::int n from information_schema.tables where table_name = 'record_audit'`))[0].n, 0);
  assert.equal((await q(`select is_nullable from information_schema.columns where table_name = 'loans' and column_name = 'end_date'`))[0].is_nullable, 'NO');
  process.env.HMS_MIGRATE_CONFIRMED = 'yes';
  try { await migrate(p); } finally { delete process.env.HMS_MIGRATE_CONFIRMED; } // and it applies again
  assert.equal(await snap(), before);
  await p.end();
});
