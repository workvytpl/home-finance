import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { testPool } from './helpers.ts';
import { createMember } from '../src/people.ts';
import { addEntry, balances, dashboard, voidEntry, UserError } from '../src/ledger.ts';
import type { Actor, NewEntry } from '../src/ledger.ts';
import { createLoan, listLoans, outstanding, position, setLoanStatus } from '../src/loans.ts';
import type { TestDb } from './helpers.ts';

let pool: TestDb, owner: Actor, asha: Actor, ravi: Actor, sita: Actor, bank: string, ashaWallet: string;
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const mk = (a: Actor, direction: string, total: number, before = 0, end = '2099-01-01') =>
  createLoan(pool, a, { direction, who: 'Uncle', total, paidBefore: before, start: '2026-01-01', end, note: '' });
const mv = (a: Actor, id: string, subtype: 'disburse' | 'repayment', amountPaise: number, extra: Partial<NewEntry> = {}) =>
  addEntry(pool, a, { type: 'loan', loanId: id, subtype, amountPaise, accountId: bank, date: '2026-12-02', clientId: randomUUID(), ...extra });
const get = async (a: Actor, id: string) => (await listLoans(pool, a)).find((l) => l.id === id);
const bal = async () => (await balances(pool, [bank])).get(bank)!;

before(async () => {
  pool = await testPool();
  owner = { memberId: await createMember(pool, 'Owner', true), isAdmin: true };
  asha = { memberId: await createMember(pool, 'Asha', false), isAdmin: false };
  ravi = { memberId: await createMember(pool, 'Ravi', false), isAdmin: false };
  sita = { memberId: await createMember(pool, 'Sita', false), isAdmin: false };
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 10000000, '2026-01-01') returning id`)).id;
  ashaWallet = (await one(`select id from accounts where member_id = $1`, [asha.memberId])).id;
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [asha.memberId, bank]);
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [ravi.memberId, bank]);
});
after(() => pool.end());

test('position: paid, remaining, overdue', () => {
  assert.deepEqual(position(10000000, 2000000, 3000000, '2099-01-01', 'active', '2026-12-02'), { paid: 5000000, remaining: 5000000, overdue: false });
  assert.equal(position(100, 0, 0, '2026-12-01', 'active', '2026-12-02').overdue, true);
  assert.equal(position(100, 0, 0, '2026-12-02', 'active', '2026-12-02').overdue, false); // end date itself is not late
  assert.equal(position(100, 0, 100, '2020-01-01', 'active', '2026-12-02').overdue, false); // nothing left
  assert.equal(position(100, 0, 0, '2020-01-01', 'closed', '2026-12-02').overdue, false);
});

test('loan taken ₹1,00,000, ₹20,000 repaid before app, ₹30,000 repaid: paid ₹50,000, remaining ₹50,000; void restores', async () => {
  const id = await mk(owner, 'taken', 10000000, 2000000);
  const start = await bal();
  await mv(owner, id, 'disburse', 10000000); // money received into the bank
  assert.equal(await bal(), start + 10000000);
  const r1 = await mv(owner, id, 'repayment', 3000000);
  assert.equal(await bal(), start + 7000000);
  let l = (await get(owner, id))!;
  assert.deepEqual([l.paid, l.remaining], [5000000, 5000000]);
  await voidEntry(pool, owner, r1.id);
  l = (await get(owner, id))!;
  assert.deepEqual([l.paid, l.remaining], [2000000, 8000000]);
  assert.equal(await bal(), start + 10000000);
  await mv(owner, id, 'repayment', 8000000); // exactly the rest is fine
  await assert.rejects(mv(owner, id, 'repayment', 1), UserError); // one paisa too much
  assert.equal((await get(owner, id))!.remaining, 0);
});

test('loan given: money goes out, repayments come back in; both directions in the totals', async () => {
  const given = await mk(owner, 'given', 5000000);
  await mk(owner, 'taken', 700000);
  const start = await bal();
  await mv(owner, given, 'disburse', 5000000);
  assert.equal(await bal(), start - 5000000);
  await mv(owner, given, 'repayment', 1000000);
  assert.equal(await bal(), start - 4000000);
  const o = outstanding(await listLoans(pool, owner));
  assert.equal(o.given, 4000000);
  assert.equal(o.taken, 700000); // the loan taken above is fully repaid and the new one has nothing repaid
  await assert.rejects(mv(owner, given, 'repayment', 4000001), UserError); // more than is left
  await setLoanStatus(pool, owner, given, 'closed');
  await assert.rejects(mv(owner, given, 'repayment', 100), UserError); // closed
  assert.equal(outstanding(await listLoans(pool, owner)).given, 0);
});

test('loan money is not income, expense or investment', async () => {
  const d = await dashboard(pool, owner, '2026-12');
  assert.deepEqual([d.income, d.expense, d.investment], [0, 0, 0]);
  assert.equal((await one(`select count(*)::int n from transactions where type in ('income', 'expense') `)).n, 0);
});

test('overdue shows when the end date has passed', async () => {
  const id = await mk(owner, 'taken', 100000, 0, '2026-01-02');
  assert.equal((await get(owner, id))!.overdue, true);
  await mv(owner, id, 'repayment', 100000);
  assert.equal((await get(owner, id))!.overdue, false);
});

test('roles: add access can record, view only sees, no access sees nothing; double submit once', async () => {
  const id = await mk(asha, 'given', 100000);
  await mv(asha, id, 'disburse', 100000);
  assert.ok(await get(asha, id));
  assert.ok(await get(ravi, id)); // view on the account the money moved through
  assert.equal(await get(sita, id), undefined);
  assert.ok(await get(owner, id));
  await assert.rejects(mv(ravi, id, 'repayment', 100), UserError); // view only
  await assert.rejects(setLoanStatus(pool, ravi, id, 'closed'), UserError);
  await assert.rejects(mk(ravi, 'taken', 100), UserError); // no add account
  await assert.rejects(mk(sita, 'taken', 100), UserError);
  const other = (await listLoans(pool, owner)).find((l) => l.id !== id)!.id;
  await assert.rejects(mv(asha, other, 'repayment', 100), UserError); // not hers
  await assert.rejects(mv(asha, id, 'repayment', 100, { accountId: ashaWallet }), UserError); // not via a wallet
  const clientId = randomUUID();
  await mv(asha, id, 'repayment', 5000, { clientId });
  await mv(asha, id, 'repayment', 5000, { clientId });
  assert.equal((await get(asha, id))!.repaid, 5000);
});

test('input checks and large amounts', async () => {
  await assert.rejects(mk(owner, 'taken', 100, 101), UserError); // paid before > total
  await assert.rejects(mk(owner, 'taken', 0), UserError);
  await assert.rejects(mk(owner, 'sideways', 100), UserError);
  await assert.rejects(createLoan(pool, owner, { direction: 'taken', who: 'X', total: 100, paidBefore: 0, start: '2026-05-01', end: '2026-04-01', note: '' }), UserError);
  const big = await mk(owner, 'taken', 999999999999, 1);
  assert.equal((await get(owner, big))!.remaining, 999999999998); // ₹99,99,99,999.99 minus one paisa, exact
});
