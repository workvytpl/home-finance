// Migrations 019 and 020 (Phase 2). In its own file because it rebuilds the shared test database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { testPool } from './helpers.ts';
import { migrate } from '../src/db.ts';

test('P2-04 migrations 019 and 020 keep every existing loan, repayment and balance, refuse without a backup, and roll back cleanly', async () => {
  const p = await testPool('019_loan_interest.sql');
  const q = async (sql: string, a: unknown[] = []) => (await p.query(sql, a)).rows;
  const f = (await q(`insert into families (name) values ('Old') returning id`))[0].id;
  const m = (await q(`insert into members (family_id, name, is_admin) values ($1, 'O', true) returning id`, [f]))[0].id;
  const acc = (await q(`insert into accounts (family_id, name, kind, opening_balance_paise, opening_date) values ($1, 'Bank', 'bank', 5000000, '2025-01-01') returning id`, [f]))[0].id;
  const loan = (await q(`insert into loans (family_id, direction, counterparty, total_paise, start_date, end_date, created_by) values ($1, 'taken', 'Bank', 1000000, '2025-01-01', '2030-01-01', $2) returning id`, [f, m]))[0].id;
  const c = await p.connect();
  try {
    await c.query('begin');
    const t = (await c.query(`insert into transactions (family_id, type, txn_date, amount_paise, member_id, client_id, created_by, subtype, loan_id) values ($1, 'loan', '2025-02-01', 250000, $2, $3, $2, 'repayment', $4) returning id`, [f, m, randomUUID(), loan])).rows[0].id;
    await c.query('insert into ledger_entries (family_id, transaction_id, account_id, amount_paise) values ($1, $2, $3, -250000)', [f, t, acc]);
    await c.query('commit');
  } finally { c.release(); }
  const snap = async () => JSON.stringify([await q('select type, subtype, amount_paise::text, category_id from transactions'), await q('select account_id, amount_paise::text from ledger_entries'), await q('select kind, opening_balance_paise::text from accounts')]);
  const before = await snap();
  delete process.env.HMS_MIGRATE_CONFIRMED;
  await assert.rejects(migrate(p), /Back up first/);
  process.env.HMS_MIGRATE_CONFIRMED = 'yes';
  try { await migrate(p); } finally { delete process.env.HMS_MIGRATE_CONFIRMED; }
  assert.equal(await snap(), before); // nothing existing changed
  assert.equal((await q(`select interest_paise::int i from transactions`))[0].i, 0); // legacy repayment is all principal
  assert.equal((await q(`select count(*)::int n from categories where family_id = $1 and name = 'Loan interest'`, [f]))[0].n, 1);
  const rollback = readFileSync(new URL('../docs/PHASE_2_ROLLBACK.sql', import.meta.url), 'utf8');
  // rollback refuses while interest or a credit account exists
  await q(`update transactions set interest_paise = 100, category_id = (select id from categories where family_id = $1 and name = 'Loan interest')`, [f]).catch(() => {});
  await q(`insert into accounts (family_id, name, kind, opening_balance_paise, opening_date) values ($1, 'CC', 'credit', -100, '2025-01-01')`, [f]);
  await assert.rejects(p.query(rollback), /credit \(CC\/OD\) account exists/);
  await q(`delete from accounts where kind = 'credit'`);
  await q(`update transactions set interest_paise = 0, category_id = null`).catch(() => {});
  await p.query(rollback);
  assert.equal(await snap(), before);
  assert.equal((await q(`select count(*)::int n from information_schema.columns where table_name = 'transactions' and column_name = 'interest_paise'`))[0].n, 0);
  assert.equal((await q(`select count(*)::int n from information_schema.tables where table_name = 'credit_facilities'`))[0].n, 0);
  process.env.HMS_MIGRATE_CONFIRMED = 'yes';
  try { await migrate(p); } finally { delete process.env.HMS_MIGRATE_CONFIRMED; }
  assert.equal(await snap(), before);
  await p.end();
});
