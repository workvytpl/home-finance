import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createMember } from '../src/people.ts';
import { addEntry, voidEntry, UserError } from '../src/ledger.ts';
import type { Actor, NewEntry } from '../src/ledger.ts';
import { createLoan } from '../src/loans.ts';
import type { Db } from '../src/db.ts';
import {
  budgetMonth, carryOut, coverage, deactivateAllocation, disableBudget, enableBudget, lastChange, monthIncome, NotAllowed, pctBp, safe,
  setAllocation, setLoanCategory,
} from '../src/budgets.ts';
import type { Carry } from '../src/budgets.ts';

// Phase 1 of the budget module: calculations, lifecycle rules, security. Dates are in the year 2090 so they never meet the real calendar.
let pool: TestDb;
before(async () => { pool = await testPool(); });
after(async () => { await pool.end(); });

type F = { db: Db; id: string; owner: Actor; member: Actor; bank: string; cat: (name: string) => string; entry: (e: Partial<NewEntry> & { amountPaise: number; date: string }) => Promise<string> };
/** A fresh family so tests do not share a budget. Member has Add on the bank account. */
async function fresh(): Promise<F> {
  const id = (await pool.owner.query(`insert into families (name) values ('T') returning id`)).rows[0].id;
  await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [id]);
  const db = pool.inFamily(id);
  const owner: Actor = { memberId: await createMember(db, 'Owner', true), isAdmin: true };
  const member: Actor = { memberId: await createMember(db, 'Asha', false), isAdmin: false };
  const bank = (await db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 90000000000000, '2026-01-01') returning id`)).rows[0].id;
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [member.memberId, bank]);
  const cats = new Map((await db.query('select id, name, type from categories')).rows.map((c) => [c.name, c.id]));
  return {
    db, id, owner, member, bank, cat: (n) => cats.get(n)!,
    entry: async (e) => (await addEntry(db, owner, { type: 'expense', accountId: bank, clientId: randomUUID(), ...e })).id,
  };
}
const R = (n: number) => n * 100; // rupees to paise
// Seeds periods and amounts directly (owner pool, bypassing the app rules) so calculation tests can use any month.
const period = (f: F, start: string, end: string | null = null) =>
  pool.owner.query('insert into budget_periods (family_id, start_month, end_month, created_by) values ($1, $2, $3, $4)', [f.id, `${start}-01`, end && `${end}-01`, f.owner.memberId]);
const alloc = (f: F, name: string, from: string, rupees: number, mode: Carry = 'reset', active = true) =>
  pool.owner.query(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, carry_mode, active, created_by)
    select $1, c.id, c.type, $3, $4, $5, $6, $7 from categories c where c.id = $2`, [f.id, f.cat(name), `${from}-01`, R(rupees), mode, active, f.owner.memberId]);
const line = async (f: F, month: string, name: string) => {
  const m = await budgetMonth(f.db, month);
  assert.equal(m.state, 'on');
  return m.state === 'on' ? m.areas.flatMap((a) => a.lines).find((l) => l.name === name) : undefined;
};
const figs = (l: { base: number; carry: number; effective: number; actual: number; remaining: number } | undefined) => l && [l.base, l.carry, l.effective, l.actual, l.remaining].map((x) => x / 100);

test('pure rules: carry, percent rounding, safe sums, coverage formulas', () => {
  assert.deepEqual([carryOut('reset', 3000), carryOut('unused', 3000), carryOut('unused_overspend', 3000)], [0, 3000, 3000]);
  assert.deepEqual([carryOut('reset', -2000), carryOut('unused', -2000), carryOut('unused_overspend', -2000)], [0, 0, -2000]);
  assert.equal(pctBp(1, 3), 3333); assert.equal(pctBp(2, 3), 6667); assert.equal(pctBp(1, 8), 1250); assert.equal(pctBp(5, 4), 12500);
  assert.equal(pctBp(0, 100), 0); assert.equal(pctBp(5, 0), null); assert.equal(pctBp(5, -100), null); // no percentage when nothing is allocated or in deficit
  assert.equal(pctBp(10_000_000_000_000, 10_000_000_000_000), 10000); // exact limit with the largest amount
  assert.equal(safe(2 ** 53 - 1), 2 ** 53 - 1); assert.throws(() => safe(2 ** 53));
  assert.deepEqual(coverage(0, 500), { kind: 'none' }); assert.deepEqual(coverage(-5, 0), { kind: 'none' });
  const a = coverage(R(100000), R(50000));
  assert.deepEqual(a, { kind: 'ok', target: R(100000), income: R(50000), coverageBp: 5000, shortfall: R(50000), surplus: 0, shortfallBp: 5000, surplusBp: 0 });
  assert.deepEqual(coverage(R(100000), R(120000)), { kind: 'ok', target: R(100000), income: R(120000), coverageBp: 12000, shortfall: 0, surplus: R(20000), shortfallBp: 0, surplusBp: 2000 });
  assert.equal((coverage(R(100000), 0) as { coverageBp: number }).coverageBp, 0);
});

test('AT-06/07/08: carry examples for all three modes, underspend and overspend', async () => {
  for (const [spent, want] of [[7000, { reset: 10000, unused: 13000, unused_overspend: 13000 }], [12000, { reset: 10000, unused: 10000, unused_overspend: 8000 }]] as const) {
    const f = await fresh();
    await period(f, '2090-12');
    const names = { reset: 'Rent', unused: 'Fuel', unused_overspend: 'Groceries' } as const;
    for (const [mode, name] of Object.entries(names)) { await alloc(f, name, '2090-12', 10000, mode as Carry); await f.entry({ categoryId: f.cat(name), amountPaise: R(spent), date: '2090-12-10' }); }
    for (const [mode, name] of Object.entries(names)) assert.equal((await line(f, '2091-01', name))!.effective / 100, want[mode as Carry], `${mode} after ${spent}`);
  }
  const f = await fresh(); // December itself: base 10,000, used 7,000, left 3,000
  await period(f, '2090-12'); await alloc(f, 'Rent', '2090-12', 10000); await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(7000), date: '2090-12-31' });
  assert.deepEqual(figs(await line(f, '2090-12', 'Rent')), [10000, 0, 10000, 7000, 3000]);
  assert.equal((await line(f, '2090-12', 'Rent'))!.pctBp, 7000);
});

test('AT-09: negative effective amount shows a deficit and no percentage; exact limit; over 100 percent; zero amount', async () => {
  const f = await fresh();
  await period(f, '2090-12'); await alloc(f, 'Rent', '2090-12', 10000, 'unused_overspend'); await alloc(f, 'Rent', '2091-01', 1000, 'unused_overspend');
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(12000), date: '2090-12-05' });
  const jan = (await line(f, '2091-01', 'Rent'))!;
  assert.deepEqual(figs(jan), [1000, -2000, -1000, 0, -1000]); // the debt is shown, not hidden
  assert.equal(jan.pctBp, null);
  const m = await budgetMonth(f.db, '2091-01');
  assert.ok(m.state === 'on' && m.target === 0, 'a negative category counts as 0 for the coverage target only');
  await alloc(f, 'Fuel', '2090-12', 500); await f.entry({ categoryId: f.cat('Fuel'), amountPaise: R(500), date: '2090-12-01' });
  assert.equal((await line(f, '2090-12', 'Fuel'))!.pctBp, 10000); // exactly at the limit
  await f.entry({ categoryId: f.cat('Fuel'), amountPaise: R(250), date: '2090-12-02' });
  const over = (await line(f, '2090-12', 'Fuel'))!;
  assert.equal(over.pctBp, 15000); assert.equal(over.remaining, -R(250));
  await alloc(f, 'Tax', '2090-12', 0); // an explicit zero is a budget line, not "not budgeted"
  await f.entry({ categoryId: f.cat('Tax'), amountPaise: R(10), date: '2090-12-03' });
  const tax = (await line(f, '2090-12', 'Tax'))!;
  assert.deepEqual([tax.base, tax.pctBp, tax.remaining], [0, null, -R(10)]);
  await f.entry({ categoryId: f.cat('Utilities'), amountPaise: R(70), date: '2090-12-03' }); // never allocated
  const all = await budgetMonth(f.db, '2090-12');
  assert.ok(all.state === 'on');
  if (all.state === 'on') {
    assert.deepEqual(all.areas[0]!.unbudgeted, [{ categoryId: f.cat('Utilities'), name: 'Utilities', actual: R(70) }]);
    assert.equal(all.areas[0]!.lines.some((l) => l.name === 'Utilities'), false);
  }
});

test('AT-11/AT-12 mapping: only expenses, put-ins and repayments of loans taken count; income, transfers, take-outs, loan money in and loans given never do', async () => {
  const f = await fresh();
  await period(f, '2090-03'); await alloc(f, 'Rent', '2090-03', 1000); await alloc(f, 'Mutual fund', '2090-03', 2000);
  const inv = (await f.db.query(`insert into investments (name, kind, created_by) values ('MF', 'mutual_fund', $1) returning id`, [f.owner.memberId])).rows[0].id;
  await pool.owner.query(`insert into categories (family_id, type, name) values ($1, 'loan', 'EMI')`, [f.id]);
  const emi = (await f.db.query(`select id from categories where name = 'EMI'`)).rows[0].id;
  await alloc({ ...f, cat: () => emi } as F, 'EMI', '2090-03', 3000);
  const taken = await createLoan(f.db, f.owner, { direction: 'taken', who: 'Bank', total: R(100000), paidBefore: R(5000), start: '2090-01-01', end: '2095-01-01', note: '' });
  const given = await createLoan(f.db, f.owner, { direction: 'given', who: 'Uncle', total: R(100000), paidBefore: 0, start: '2090-01-01', end: '2095-01-01', note: '' });
  await setLoanCategory(f.db, f.owner, taken, emi);
  await setLoanCategory(f.db, f.owner, given, emi); // even tagged, a loan given is not a repayment budget
  const d = '2090-03-10', other = (await f.db.query(`select id from accounts where kind = 'wallet' and member_id = $1`, [f.owner.memberId])).rows[0].id;
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(400), date: d });
  const wasVoided = await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(999), date: d });
  await voidEntry(f.db, f.owner, wasVoided);
  await f.entry({ type: 'income', categoryId: f.cat('Salary'), amountPaise: R(60000), date: d });
  await f.entry({ type: 'transfer', toAccountId: other, amountPaise: R(5000), date: d }); // allowance to a wallet
  await f.entry({ type: 'expense', accountId: other, categoryId: f.cat('Rent'), amountPaise: R(100), date: d }); // spent from the wallet: one expense
  await f.entry({ type: 'investment', subtype: 'put_in', investmentId: inv, categoryId: f.cat('Mutual fund'), amountPaise: R(1500), date: d });
  await f.entry({ type: 'investment', subtype: 'take_out', investmentId: inv, categoryId: f.cat('Mutual fund'), amountPaise: R(700), date: d });
  await f.entry({ type: 'loan', loanId: taken, subtype: 'disburse', amountPaise: R(20000), date: d }); // borrowed money
  await f.entry({ type: 'loan', loanId: taken, subtype: 'repayment', amountPaise: R(2500), date: d });
  await f.entry({ type: 'loan', loanId: given, subtype: 'disburse', amountPaise: R(9000), date: d }); // lent out
  await f.entry({ type: 'loan', loanId: given, subtype: 'repayment', amountPaise: R(800), date: d }); // paid back to us
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(7), date: '2090-04-01' }); // next month
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(9), date: '2090-02-28' }); // before the period
  const m = await budgetMonth(f.db, '2090-03');
  assert.ok(m.state === 'on');
  if (m.state !== 'on') return;
  const [exp, invA, loanA] = m.areas;
  assert.equal(exp!.lines[0]!.actual, R(500)); // 400 bank + 100 wallet, voided 999 gone
  assert.equal(invA!.lines[0]!.actual, R(1500)); // gross put-in, the take-out is ignored
  assert.equal(loanA!.lines[0]!.actual, R(2500)); // only the repayment of the loan taken, not 5,000 paid before the app, not 20,000 borrowed
  assert.equal(m.totals.totalActual, R(4500));
  assert.equal(await monthIncome(f.db, '2090-03'), R(60000)); // borrowed 20,000, take-out, lent-money repayment are not income
  assert.equal((await budgetMonth(f.db, '2090-02')).state, 'off');
  const apr = await budgetMonth(f.db, '2090-04');
  assert.ok(apr.state === 'on' && apr.areas[0]!.lines[0]!.actual === R(7));
});

test('loan repayments with no category are shown separately and never guessed; setting the category re-labels past repayments', async () => {
  const f = await fresh();
  await period(f, '2090-03');
  await pool.owner.query(`insert into categories (family_id, type, name) values ($1, 'loan', 'EMI')`, [f.id]);
  const emi = (await f.db.query(`select id from categories where name = 'EMI'`)).rows[0].id;
  await pool.owner.query(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, created_by) values ($1, $2, 'loan', '2090-03-01', $3, $4)`, [f.id, emi, R(3000), f.owner.memberId]);
  const taken = await createLoan(f.db, f.owner, { direction: 'taken', who: 'Bank', total: R(100000), paidBefore: 0, start: '2090-01-01', end: '2095-01-01', note: 'x' });
  await f.entry({ type: 'loan', loanId: taken, subtype: 'repayment', amountPaise: R(2000), date: '2090-03-05' });
  let m = await budgetMonth(f.db, '2090-03');
  assert.ok(m.state === 'on');
  if (m.state === 'on') { assert.deepEqual(m.areas[2]!.unbudgeted, [{ categoryId: null, name: 'Loan repayments (no category)', actual: R(2000) }]); assert.equal(m.areas[2]!.lines[0]!.actual, 0); }
  await setLoanCategory(f.db, f.owner, taken, emi);
  m = await budgetMonth(f.db, '2090-03');
  if (m.state === 'on') { assert.equal(m.areas[2]!.lines[0]!.actual, R(2000)); assert.deepEqual(m.areas[2]!.unbudgeted, []); }
  await assert.rejects(setLoanCategory(f.db, f.owner, taken, f.cat('Rent')), /loan category/); // an expense category is refused
  await setLoanCategory(f.db, f.owner, taken, null);
  assert.equal((await f.db.query('select category_id from loans where id = $1', [taken])).rows[0].category_id, null);
});

test('AT-10: a backdated entry and a void change the month and every later carry, never the saved amounts', async () => {
  const f = await fresh();
  await period(f, '2090-10'); await alloc(f, 'Rent', '2090-10', 10000, 'unused_overspend');
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(7000), date: '2090-10-09' });
  assert.equal((await line(f, '2090-12', 'Rent'))!.carry, R(13000)); // 3,000 left in October, then November adds its 10,000 and uses nothing
  const old = await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(4000), date: '2090-10-20' }); // backdated
  assert.deepEqual(figs(await line(f, '2090-10', 'Rent')), [10000, 0, 10000, 11000, -1000]);
  assert.equal((await line(f, '2090-11', 'Rent'))!.carry, -R(1000));
  assert.equal((await line(f, '2090-12', 'Rent'))!.carry, R(9000));
  await voidEntry(f.db, f.owner, old); // void it again
  assert.equal((await line(f, '2090-11', 'Rent'))!.carry, R(3000));
  assert.deepEqual((await f.db.query('select base_paise, carry_mode from budget_allocations')).rows.map((r) => [Number(r.base_paise), r.carry_mode]), [[R(10000), 'unused_overspend']]);
});

test('AT-04: year end, February in a leap year, and months with no activity at all', async () => {
  const f = await fresh();
  await period(f, '2091-12'); await alloc(f, 'Rent', '2091-12', 1000, 'unused');
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(100), date: '2091-12-31' });
  assert.equal((await line(f, '2092-01', 'Rent'))!.carry, R(900)); // across New Year
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(50), date: '2092-02-29' }); // 2092 is a leap year
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(60), date: '2092-03-01' });
  assert.equal((await line(f, '2092-02', 'Rent'))!.actual, R(50));
  assert.equal((await line(f, '2092-03', 'Rent'))!.actual, R(60));
  assert.equal((await line(f, '2092-02', 'Rent'))!.carry, R(900) + R(1000)); // January had no entries: 900 + 1000 left
  const far = await budgetMonth(f.db, '2095-12'); // four years of silence: still correct, nothing truncated
  assert.ok(far.state === 'on' && far.areas[0]!.lines[0]!.effective > 0);
});

test('AT-20: switching off and on keeps history, backfills nothing and carries nothing across the gap; a stopped category starts fresh', async () => {
  const f = await fresh();
  await period(f, '2090-01', '2090-02'); await period(f, '2090-04');
  await alloc(f, 'Rent', '2090-01', 1000, 'unused_overspend');
  assert.equal((await line(f, '2090-02', 'Rent'))!.carry, R(1000));
  assert.equal((await budgetMonth(f.db, '2090-03')).state, 'off');
  assert.equal((await line(f, '2090-04', 'Rent'))!.carry, 0);
  await alloc(f, 'Fuel', '2090-04', 500, 'unused_overspend'); await alloc(f, 'Fuel', '2090-06', 0, 'unused_overspend', false); await alloc(f, 'Fuel', '2090-08', 500, 'unused_overspend');
  await f.entry({ categoryId: f.cat('Fuel'), amountPaise: R(80), date: '2090-06-10' });
  const jun = await budgetMonth(f.db, '2090-06');
  assert.ok(jun.state === 'on' && jun.areas[0]!.lines.every((l) => l.name !== 'Fuel') && jun.areas[0]!.unbudgeted.some((u) => u.name === 'Fuel' && u.actual === R(80)));
  assert.equal((await line(f, '2090-05', 'Fuel'))!.carry, R(500)); // history before the stop is intact
  assert.equal((await line(f, '2090-08', 'Fuel'))!.carry, 0); // restarted, nothing from before the stop
  await pool.owner.query(`update categories set active = false where id = $1`, [f.cat('Fuel')]); // hidden category keeps its history
  assert.equal((await line(f, '2090-05', 'Fuel'))!.name, 'Fuel');
});

test('AT-02/AT-15 lifecycle through the services: owner only, this or next month, entries made earlier in the month count, nothing earlier exists', async () => {
  const f = await fresh();
  const now = '2090-12-15';
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(300), date: '2090-12-03' }); await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(50), date: '2090-11-20' });
  await assert.rejects(enableBudget(f.db, f.member, '2090-12', undefined, now), NotAllowed);
  await assert.rejects(enableBudget(f.db, f.owner, '2091-02', undefined, now), /this month or next/i);
  await assert.rejects(enableBudget(f.db, f.owner, '2090-11', undefined, now), /this month or next/i);
  await enableBudget(f.db, f.owner, '2090-12', undefined, now);
  await assert.rejects(enableBudget(f.db, f.owner, '2090-12', undefined, now), /already on/);
  await setAllocation(f.db, f.owner, { categoryId: f.cat('Rent'), effectiveMonth: '2090-12', basePaise: R(1000) }, undefined, now); // first month: allowed
  assert.equal((await line(f, '2090-12', 'Rent'))!.actual, R(300)); // Dec 1-14 entries included
  assert.equal((await budgetMonth(f.db, '2090-11')).state, 'off'); // November never generated
  // next-month start excludes this month
  const g = await fresh();
  await enableBudget(g.db, g.owner, '2091-01', undefined, now);
  assert.equal((await budgetMonth(g.db, '2090-12')).state, 'off');
  assert.equal((await budgetMonth(g.db, '2091-01')).state, 'on');
  // later in the month the first-month exception no longer applies: edits take effect next month
  const later = '2091-02-10';
  await assert.rejects(setAllocation(f.db, f.owner, { categoryId: f.cat('Rent'), effectiveMonth: '2091-02', basePaise: 1 }, undefined, later), /not allowed/i);
  await setAllocation(f.db, f.owner, { categoryId: f.cat('Rent'), basePaise: R(2000), carry: 'unused' }, undefined, '2090-12-20'); // default: next month
  assert.equal((await line(f, '2090-12', 'Rent'))!.base, R(1000)); // history untouched
  assert.equal((await line(f, '2091-01', 'Rent'))!.base, R(2000));
  await assert.rejects(setAllocation(f.db, f.owner, { categoryId: f.cat('Rent'), effectiveMonth: '2091-03', basePaise: R(1) }, undefined, '2091-05-01'), /this month or a later/);
  await deactivateAllocation(f.db, f.owner, f.cat('Rent'), '2091-03', undefined, '2091-01-05');
  assert.equal((await budgetMonth(f.db, '2091-03')).state === 'on' && (await line(f, '2091-03', 'Rent')) === undefined, true);
  await assert.rejects(deactivateAllocation(f.db, f.owner, f.cat('Fuel'), '2091-03', undefined, '2091-01-05'), /no budget to stop/);
  await assert.rejects(disableBudget(f.db, f.member, undefined, now), NotAllowed);
  await disableBudget(f.db, f.owner, undefined, '2091-01-20'); // off after January
  assert.equal((await budgetMonth(f.db, '2091-01')).state, 'on'); assert.equal((await budgetMonth(f.db, '2091-02')).state, 'off');
  await assert.rejects(disableBudget(f.db, f.owner, undefined, '2091-01-20'), /already off/);
  await assert.rejects(enableBudget(f.db, f.owner, '2091-01', undefined, '2091-01-21'), /after the last time/);
  await enableBudget(f.db, f.owner, '2091-02', undefined, '2091-01-21');
  assert.equal((await line(f, '2091-02', 'Rent'))?.carry ?? 0, 0); // no carry across the gap
  const audits = (await f.db.query('select action from budget_audit order by at')).rows.map((r) => r.action);
  assert.deepEqual(audits, ['enable', 'set_allocation', 'set_allocation', 'deactivate', 'disable', 'enable']);
});

test('input checks: negative, too large, fractional, foreign or bad category, unknown carry; nothing is saved', async () => {
  const f = await fresh(), other = await fresh();
  await enableBudget(f.db, f.owner, '2090-12', undefined, '2090-12-01');
  const bad = (a: object, re: RegExp) => assert.rejects(setAllocation(f.db, f.owner, { categoryId: f.cat('Rent'), effectiveMonth: '2090-12', basePaise: 100, ...a } as never, undefined, '2090-12-01'), re);
  await bad({ basePaise: -1 }, /zero or more/); await bad({ basePaise: 1e13 + 1 }, /zero or more/); await bad({ basePaise: 10.5 }, /zero or more/); await bad({ carry: 'x' }, /carry/i);
  await bad({ categoryId: other.cat('Rent') }, /Choose a category/); // another family's real id
  await bad({ categoryId: 'not-an-id' }, /Choose a category/); await bad({ categoryId: f.cat('Salary') }, /Choose a category/); // income is not a planning area
  await bad({ effectiveMonth: '2090-13' }, /month/); await bad({ effectiveMonth: '2090-11' }, /month/);
  await pool.owner.query('update categories set active = false where id = $1', [f.cat('Fuel')]);
  await bad({ categoryId: f.cat('Fuel') }, /Choose a category/); // hidden categories get no new amount
  assert.equal((await f.db.query('select count(*)::int n from budget_allocations')).rows[0].n, 0);
  assert.equal((await other.db.query('select count(*)::int n from budget_allocations')).rows[0].n, 0);
  await setAllocation(f.db, f.owner, { categoryId: f.cat('Rent'), effectiveMonth: '2090-12', basePaise: 1e13 }, undefined, '2090-12-01'); // the largest amount is accepted
});

test('AT-19: double saves and parallel saves leave one row; a stale form is refused', async () => {
  const f = await fresh();
  await enableBudget(f.db, f.owner, '2090-12', undefined, '2090-12-01');
  const save = (n: number, basedOn?: string | null) => setAllocation(f.db, f.owner, { categoryId: f.cat('Rent'), effectiveMonth: '2090-12', basePaise: R(n) }, basedOn, '2090-12-01');
  await Promise.all([save(10), save(10), save(10), save(10), save(10)]);
  assert.deepEqual((await f.db.query('select base_paise from budget_allocations')).rows.map((r) => Number(r.base_paise)), [R(10)]);
  const seen = await lastChange(f.db);
  await save(20, seen); // a form built from the latest state saves
  await assert.rejects(save(30, seen), /changed by someone else/); // the same old form again
  assert.equal((await line(f, '2090-12', 'Rent'))!.base, R(20));
  const parallelEnable = await fresh();
  const res = await Promise.allSettled([1, 2, 3].map(() => enableBudget(parallelEnable.db, parallelEnable.owner, '2090-12', undefined, '2090-12-01')));
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await parallelEnable.db.query('select count(*)::int n from budget_periods')).rows[0].n, 1);
});

test('AT-17/AT-16: two families never see or change each other; a member gets sums only and no account or person names', async () => {
  const a = await fresh(), b = await fresh();
  for (const f of [a, b]) { await period(f, '2090-05'); await alloc(f, 'Rent', '2090-05', 1000); }
  await a.entry({ categoryId: a.cat('Rent'), amountPaise: R(111), date: '2090-05-02' });
  await b.entry({ categoryId: b.cat('Rent'), amountPaise: R(222), date: '2090-05-02' });
  assert.equal((await line(a, '2090-05', 'Rent'))!.actual, R(111));
  assert.equal((await line(b, '2090-05', 'Rent'))!.actual, R(222));
  // a's owner tries to write into b with b's ids: refused, b unchanged
  await assert.rejects(setAllocation(a.db, a.owner, { categoryId: b.cat('Rent'), effectiveMonth: '2090-06', basePaise: 1 }, undefined, '2090-05-02'));
  await assert.rejects(setLoanCategory(a.db, a.owner, randomUUID(), null), /not found/);
  assert.equal((await b.db.query('select count(*)::int n from budget_audit')).rows[0].n, 0);
  // the whole result a member can get holds only budget figures
  await pool.owner.query(`update accounts set name = 'Secret Savings 4412' where id = $1`, [a.bank]);
  await a.entry({ categoryId: a.cat('Rent'), amountPaise: R(5), date: '2090-05-03', note: 'private note about Asha' });
  const json = JSON.stringify(await budgetMonth(a.db, '2090-05'));
  for (const s of ['Secret Savings', 'private note', 'Asha', a.bank, 'receipt', 'member']) assert.equal(json.includes(s), false, s);
  assert.deepEqual(Object.keys((await budgetMonth(a.db, '2090-05')) as object).sort(), ['areas', 'month', 'state', 'target', 'totals']);
  // members cannot change anything
  await assert.rejects(setAllocation(a.db, a.member, { categoryId: a.cat('Rent'), basePaise: 1 }), NotAllowed);
  await assert.rejects(deactivateAllocation(a.db, a.member, a.cat('Rent')), NotAllowed);
  await assert.rejects(setLoanCategory(a.db, a.member, randomUUID(), null), NotAllowed);
});

test('database rules: past months frozen, no deletes, audit insert-only, wrong-type categories, overlapping periods', async () => {
  const f = await fresh();
  const raw = (sql: string, p: unknown[] = []) => pool.owner.query(sql, p);
  await assert.rejects(raw(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, created_by) values ($1, $2, 'expense', '2020-01-01', 1, $3)`, [f.id, f.cat('Rent'), f.owner.memberId]), /past month/);
  await assert.rejects(raw(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, created_by) values ($1, $2, 'investment', '2099-01-01', 1, $3)`, [f.id, f.cat('Rent'), f.owner.memberId])); // wrong area for the category
  await assert.rejects(raw(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, created_by) values ($1, $2, 'expense', '2099-01-05', 1, $3)`, [f.id, f.cat('Rent'), f.owner.memberId])); // not the 1st
  await alloc(f, 'Rent', '2099-01', 5);
  await assert.rejects(alloc(f, 'Rent', '2099-01', 6)); // one amount per category per month
  await assert.rejects(raw(`delete from budget_allocations`), /never deleted/);
  // a month that has begun is frozen: move one into the past by hand, then try to edit it
  await raw('alter table budget_allocations disable trigger budget_alloc_frozen');
  await alloc(f, 'Fuel', '2020-01', 5);
  await raw('alter table budget_allocations enable trigger budget_alloc_frozen');
  await assert.rejects(raw(`update budget_allocations set base_paise = 9 where effective_month = '2020-01-01'`), /past month/);
  await assert.rejects(f.db.query(`delete from budget_periods`), /permission denied/);
  await f.db.query(`insert into budget_audit (actor_id, action) values ($1, 'enable')`, [f.owner.memberId]);
  await assert.rejects(f.db.query(`update budget_audit set action = 'disable'`), /permission denied/);
  await assert.rejects(f.db.query(`delete from budget_audit`), /permission denied/);
  await period(f, '2090-01', '2090-03');
  await assert.rejects(period(f, '2090-03', '2090-04'), /overlap/); await period(f, '2090-04');
  await assert.rejects(period(f, '2091-01'), /overlap|duplicate|unique/); // a second open period
  await assert.rejects(f.db.query(`insert into loans (direction, counterparty, total_paise, start_date, end_date, created_by, category_id) values ('taken', 'x', 1, '2090-01-01', '2090-02-01', $1, $2)`, [f.owner.memberId, f.cat('Rent')])); // loan with an expense category
});

test('AT-21: budget actions and screens-to-be never touch a money table; big amounts add up exactly', async () => {
  const f = await fresh();
  await f.entry({ categoryId: f.cat('Rent'), amountPaise: R(10), date: '2090-12-02' });
  const snap = async () => JSON.stringify(await Promise.all(['transactions', 'ledger_entries', 'accounts', 'investments', 'loans'].map(async (t) => (await pool.owner.query(`select * from ${t} where family_id = $1 order by 1`, [f.id])).rows)));
  const before = await snap();
  await enableBudget(f.db, f.owner, '2090-12', undefined, '2090-12-01');
  await setAllocation(f.db, f.owner, { categoryId: f.cat('Rent'), effectiveMonth: '2090-12', basePaise: R(100) }, undefined, '2090-12-01');
  await budgetMonth(f.db, '2090-12'); await monthIncome(f.db, '2090-12');
  await deactivateAllocation(f.db, f.owner, f.cat('Rent'), '2091-01', undefined, '2090-12-01');
  await disableBudget(f.db, f.owner, undefined, '2090-12-02');
  assert.equal(await snap(), before);
  const g = await fresh(); // three of the largest allowed entries
  await period(g, '2090-12'); await alloc(g, 'Rent', '2090-12', 1000);
  for (let i = 0; i < 3; i++) await g.entry({ categoryId: g.cat('Rent'), amountPaise: 1e13, date: '2090-12-09' });
  assert.equal((await line(g, '2090-12', 'Rent'))!.actual, 3e13);
  assert.equal((await line(g, '2090-12', 'Rent'))!.remaining, 100000 - 3e13);
});
