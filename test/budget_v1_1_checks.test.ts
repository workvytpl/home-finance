// Budget V1.1 follow-up checks: (1) read-only reconciliation of counted entries to ledger lines, (2) timing on a large synthetic month.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, voidEntry } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { createLoan } from '../src/loans.ts';
import { createMember, today } from '../src/people.ts';
import { budgetMonth } from '../src/budgets.ts';
import { analyzable, budgetByAccount } from '../src/budget_accounts.ts';
import type { Db } from '../src/db.ts';

const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
const T = today(), M = T.slice(0, 7), R = (n: number) => n * 100;
let pool: TestDb, server: Server, base: string;

const family = async (name: string) => {
  const f = (await pool.owner.query(`insert into families (name) values ($1) returning id`, [name])).rows[0].id as string;
  await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [f]);
  return f;
};
const check = async (db: Db) => { const r = (await db.query(RECONCILE)).rows[0]; return [r.counted_without_ledger_line, r.paise_without_ledger_line, r.counted_with_several_lines, r.counted_with_wrong_amount].map(Number); };

before(async () => { pool = await testPool(); });
after(async () => { server?.close(); await pool.end(); });

test('reconciliation: legacy-shaped synthetic data has no counted entry without a ledger line; the check does catch one when it exists', async () => {
  const fam = await family('Legacy shaped'), db = pool.inFamily(fam);
  const me: Actor = { memberId: await createMember(db, 'Owner', true), isAdmin: true };
  const bank = async (n: string, status = 'active') => (await db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date, status) values ($1, 'bank', 90000000000000, '2015-01-01', $2) returning id`, [n, status])).rows[0].id as string;
  const [a, old] = [await bank('Main'), await bank('Closed 2016')];
  const cat = Object.fromEntries((await db.query('select id, name from categories')).rows.map((c) => [c.name, c.id as string]));
  const add = (o: Record<string, unknown>) => addEntry(db, me, { clientId: randomUUID(), ...o } as never);
  // old dates, a closed account, no-category loan repayments, a voided entry, a take-out and a loan given: the shapes older data takes
  await add({ type: 'expense', amountPaise: R(100), accountId: old, categoryId: cat.Groceries!, date: '2016-03-04' });
  await add({ type: 'expense', amountPaise: R(250), accountId: a, categoryId: cat.Groceries!, date: '2019-01-31' });
  const v = await add({ type: 'expense', amountPaise: R(7), accountId: a, categoryId: cat.Groceries!, date: T }); await voidEntry(db, me, v.id);
  const inv = (await db.query(`insert into investments (name, kind, created_by) values ('MF', 'mutual_fund', $1) returning id`, [me.memberId])).rows[0].id;
  await add({ type: 'investment', subtype: 'put_in', investmentId: inv, amountPaise: R(900), accountId: a, categoryId: cat['Mutual fund']!, date: '2020-02-02' });
  await add({ type: 'investment', subtype: 'take_out', investmentId: inv, amountPaise: R(50), accountId: a, categoryId: cat['Mutual fund']!, date: T });
  const taken = await createLoan(db, me, { direction: 'taken', who: 'Bank', total: R(5000), paidBefore: 0, start: '2018-01-01', end: '2099-01-01', note: '' }); // no category
  const given = await createLoan(db, me, { direction: 'given', who: 'Cousin', total: R(500), paidBefore: 0, start: '2018-01-01', end: '2099-01-01', note: '' });
  await add({ type: 'loan', subtype: 'repayment', loanId: taken, amountPaise: R(300), accountId: a, date: '2021-05-05' });
  await add({ type: 'loan', subtype: 'disburse', loanId: given, amountPaise: R(500), accountId: a, date: '2018-01-01' });
  await pool.owner.query(`update accounts set status = 'closed' where id = $1`, [old]);
  assert.deepEqual(await check(db), [0, 0, 0, 0]); // nothing counted is missing a ledger line
  assert.equal((await budgetByAccount(db, '2019-01', [a])).reduce((s, u) => s + u.paise, 0), R(250)); // and the account rows give the same sum as the entries

  // Prove the check can fail: build what a legacy gap would look like (the database normally refuses it, so switch its commit-time check off for these rows only).
  await pool.owner.query('alter table transactions disable trigger txn_ok');
  const ghost = randomUUID();
  await pool.owner.query(`insert into transactions (family_id, type, txn_date, amount_paise, category_id, member_id, client_id, created_by) values ($1, 'expense', $2, $3, $4, $5, $6, $5)`, [fam, '2019-01-15', R(40), cat.Groceries, me.memberId, ghost]);
  await pool.owner.query('alter table transactions enable trigger txn_ok');
  assert.deepEqual(await check(db), [1, R(40), 0, 0]);
  await pool.owner.query('delete from transactions where client_id = $1', [ghost]);
  assert.deepEqual(await check(db), [0, 0, 0, 0]);
});

test('timing: a large synthetic month (100,000 counted entries, 60 accounts, 80 categories) stays within bounds', async () => {
  const fam = await family('Large'), db = pool.inFamily(fam);
  const me: Actor = { memberId: await createMember(db, 'Owner', true), isAdmin: true };
  const N = 100_000, ACC = 60, CAT = 80;
  await pool.owner.query(`insert into accounts (family_id, name, kind, opening_balance_paise, opening_date) select $1, 'Acct ' || g, 'bank', 90000000000000, '2026-01-01' from generate_series(1, ${ACC}) g`, [fam]);
  await pool.owner.query(`insert into categories (family_id, type, name) select $1, 'expense', 'Cat ' || g from generate_series(1, ${CAT}) g`, [fam]);
  await pool.owner.query('insert into budget_periods (family_id, start_month, created_by) values ($1, $2, $3)', [fam, `${M}-01`, me.memberId]);
  await pool.owner.query(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, created_by) select $1, id, 'expense', $2, 5000000, $3 from categories where name like 'Cat %' and right(name, 1) in ('1','3','5','7')`, [fam, `${M}-01`, me.memberId]);
  // The commit-time check scans ledger_entries by transaction_id (no index on it), so bulk loading 100,000 rows with it on is quadratic. The rows below are consistent by construction.
  await pool.owner.query('alter table transactions disable trigger txn_ok'); await pool.owner.query('alter table ledger_entries disable trigger entry_ok');
  // all in one month; amounts and spread are deterministic so the expected total is known
  await pool.owner.query(`with a as (select id, row_number() over (order by name) n from accounts where family_id = $1 and name like 'Acct %'),
      c as (select id, row_number() over (order by name) n from categories where family_id = $1 and name like 'Cat %'),
      t as (insert into transactions (family_id, type, txn_date, amount_paise, category_id, member_id, client_id, created_by)
            select $1, 'expense', $2::date + (g % 27), 100 + g % 9000, (select id from c where n = 1 + g % ${CAT}), $3, gen_random_uuid(), $3 from generate_series(1, ${N}) g returning id, amount_paise, category_id)
    insert into ledger_entries (family_id, transaction_id, account_id, amount_paise)
      select $1, t.id, (select id from a where n = 1 + (abs(hashtext(t.id::text)) % ${ACC})), -t.amount_paise from t`, [fam, `${M}-01`, me.memberId]);
  await pool.owner.query('alter table transactions enable trigger txn_ok'); await pool.owner.query('alter table ledger_entries enable trigger entry_ok');
  await pool.owner.query('analyze transactions; analyze ledger_entries');
  const expected = Number((await pool.owner.query(`select sum(amount_paise)::text s from transactions where family_id = $1 and type = 'expense'`, [fam])).rows[0].s);

  const ms = async <X>(f: () => Promise<X>): Promise<[X, number]> => { const t0 = performance.now(); const r = await f(); return [r, Math.round(performance.now() - t0)]; };
  const [m, tMonth] = await ms(() => budgetMonth(db, M));
  assert.equal(m.state, 'on'); const total = m.state === 'on' ? m.totals.totalActual : -1;
  const [ids, tAllowed] = await ms(async () => (await analyzable(db, me, M)).map((x) => x.id));
  const [uses, tAcc] = await ms(() => budgetByAccount(db, M, ids));
  assert.equal(total, expected); assert.equal(uses.reduce((s, u) => s + u.paise, 0), expected); // large month still reconciles to the paisa
  assert.deepEqual(await check(db), [0, 0, 0, 0]);

  const u = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ('perf@x.test', 'x', now(), $1) returning id`, [fam])).rows[0].id;
  await pool.owner.query('update members set user_id = $1 where id = $2', [u, me.memberId]);
  const sid = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid), u, fam]);
  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  const page = async () => { const r = await fetch(`${base}/budgets?month=${M}`, { headers: { cookie: `sid=${sid}` } }); assert.equal(r.status, 200); return (await r.text()).length; };
  await page(); // warm up
  const runs: number[] = []; let bytes = 0;
  for (let i = 0; i < 5; i++) { const [b, t] = await ms(page); bytes = b; runs.push(t); }
  runs.sort((x, y) => x - y);
  console.log(`TIMING entries=${N} accounts=${ACC} categories=${CAT} | budgetMonth ${tMonth} ms | analyzable ${tAllowed} ms | budgetByAccount ${tAcc} ms | GET /budgets (5 runs, ms) ${runs.join(', ')} median ${runs[2]} | page ${Math.round(bytes / 1024)} KB`);
  assert.ok(runs[2]! < 3000, `page median ${runs[2]} ms`); // regression guard, not a target
  assert.ok(tAcc < 2000 && tMonth < 2000, `service ${tMonth} / ${tAcc} ms`);
});
