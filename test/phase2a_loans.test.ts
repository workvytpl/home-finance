// Phase 2a (docs/PHASES_2_TO_5_PLAN.md): principal and interest on loan repayments, month-end loan overview. Names start with the acceptance id.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, balances, dashboard, voidEntry } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { createLoan, listLoans, loanOverview } from '../src/loans.ts';
import { createMember, today } from '../src/people.ts';
import { budgetMonth, enableBudget, monthIncome, setAllocation } from '../src/budgets.ts';
import { summary } from '../src/summary.ts';

const T = today(), M = T.slice(0, 7), R = (n: number) => n * 100;
const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
let pool: TestDb, server: Server, base: string, bank: string, fam: string, famB: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {};
const owner = (): Actor => ({ memberId: ids.owner!, isAdmin: true });
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  const fl = /flash=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
  return { status: r.status, text: await r.text(), flash: fl ? decodeURIComponent(fl) : '' };
};
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const add = (o: Record<string, unknown>) => addEntry(pool, owner(), { clientId: randomUUID(), accountId: bank, date: T, ...o } as never);
const loan = (o: Partial<Parameters<typeof createLoan>[2]> = {}) => createLoan(pool, owner(), { direction: 'taken', who: 'Uncle', total: R(100000), paidBefore: 0, start: '2026-01-01', end: '', note: '', ...o });
const pay = (id: string, amount: number, interest = 0, o: Record<string, unknown> = {}) => add({ type: 'loan', loanId: id, subtype: 'repayment', amountPaise: amount, interestPaise: interest, ...o });
const bal = async () => (await balances(pool)).get(bank)!;
const session = async (name: string, memberId: string, family: string) => {
  const u = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${name}@x.test`, family])).rows[0].id;
  await pool.owner.query('update members set user_id = $1 where id = $2', [u, memberId]);
  sid[name] = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[name]!), u, family]);
};
const exceptions = async () => Object.values((await pool.query(RECONCILE)).rows[0]).map(Number);

before(async () => {
  pool = await testPool(); fam = pool.familyId;
  ids.owner = await createMember(pool, 'Owner', true); ids.asha = await createMember(pool, 'Asha', false);
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 100000000, '2026-01-01') returning id`)).id;
  famB = (await pool.owner.query(`insert into families (name) values ('Other family') returning id`)).rows[0].id as string;
  await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [famB]);
  ids.bob = await createMember(pool.inFamily(famB), 'Bob', true);
  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  await session('owner', ids.owner, fam); await session('asha', ids.asha, fam); await session('bob', ids.bob, famB);
});
after(async () => { server.close(); await pool.end(); });

test('P2-01 principal-only, interest-only and split repayments each move cash once, and only principal reduces the loan', async () => {
  const id = await loan({ total: R(100000) });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(100000) });
  const b0 = await bal();
  await pay(id, R(5000)); // principal only
  assert.equal(await bal(), b0 - R(5000));
  await pay(id, R(10000), R(1500)); // split: ₹8,500 principal + ₹1,500 interest, one debit of ₹10,000
  assert.equal(await bal(), b0 - R(15000));
  assert.equal((await one(`select count(*)::int n from ledger_entries e join transactions t on t.id = e.transaction_id where t.loan_id = $1 and t.subtype = 'repayment'`, [id])).n, 2); // one ledger line each
  await pay(id, R(700), R(700)); // interest only
  assert.equal(await bal(), b0 - R(15700));
  const l = (await listLoans(pool, owner(), id))[0]!;
  assert.deepEqual([l.repaid, l.interestPaid, l.remaining], [R(13500), R(2200), R(86500)]); // principal 5000 + 8500, interest 1500 + 700
  // interest cannot exceed the payment, and the loan part cannot exceed what is left
  await assert.rejects(pay(id, R(100), R(101)), /Interest cannot be more/);
  await assert.rejects(pay(id, R(90000), R(1)), /more than is left to repay/);
  const ok = await pay(id, R(86500), R(500)); // exactly the rest as principal plus interest on top
  assert.ok(ok.id);
  assert.equal((await listLoans(pool, owner(), id))[0]!.remaining, R(500)); // 86,500 - 86,000 principal = 500 left
});

test('P2-01 the database refuses a repayment whose interest has no category, and a disbursement with interest', async () => {
  const id = await loan();
  const c = await pool.owner.connect();
  try {
    await c.query('begin');
    const t = await c.query(`insert into transactions (family_id, type, txn_date, amount_paise, member_id, client_id, created_by, subtype, loan_id, interest_paise)
      values ($1, 'loan', $2, 1000, $3, $4, $3, 'repayment', $5, 100) returning id`, [fam, T, ids.owner, randomUUID(), id]);
    await c.query('insert into ledger_entries (family_id, transaction_id, account_id, amount_paise) values ($1, $2, $3, -1000)', [fam, t.rows[0].id, bank]);
    await assert.rejects(c.query('commit'), /loan interest needs an expense category/);
  } finally { await c.query('rollback').catch(() => {}); c.release(); }
  await assert.rejects(pool.owner.query(`insert into transactions (family_id, type, txn_date, amount_paise, member_id, client_id, created_by, subtype, loan_id, interest_paise)
      values ($1, 'loan', $2, 1000, $3, $4, $3, 'disburse', $5, 100)`, [fam, T, ids.owner, randomUUID(), id]), /interest_only_on_repayment/);
});

test('P2-02 both directions: interest paid on a loan taken is an expense, interest received on a loan given is income, loan money never is', async () => {
  const m0 = await dashboard(pool, owner(), M), s0 = await summary(pool, owner(), M), inc0 = await monthIncome(pool, M);
  const taken = await loan({ who: 'Bank A', total: R(50000) });
  const given = await loan({ direction: 'given', who: 'Friend', total: R(20000) });
  await add({ type: 'loan', loanId: taken, subtype: 'disburse', amountPaise: R(50000) });
  await add({ type: 'loan', loanId: given, subtype: 'disburse', amountPaise: R(20000) });
  await pay(taken, R(4000), R(1000)); // ₹3,000 principal, ₹1,000 interest paid
  const b = await bal();
  await pay(given, R(2500), R(500)); // ₹2,000 principal back, ₹500 interest received
  assert.equal(await bal(), b + R(2500));
  const m1 = await dashboard(pool, owner(), M), s1 = await summary(pool, owner(), M), inc1 = await monthIncome(pool, M);
  assert.equal(m1.expense - m0.expense, R(1000)); // only the interest part
  assert.equal(m1.income - m0.income, R(500));
  assert.equal(inc1 - inc0, R(500)); // counts in income coverage
  assert.equal((m1.categories.find((c) => c.name === 'Loan interest')?.total ?? 0) - (m0.categories.find((c) => c.name === 'Loan interest')?.total ?? 0), R(1000));
  assert.deepEqual([s1.loanIn - s0.loanIn, s1.loanOut - s0.loanOut], [R(50000) + R(2000), R(20000) + R(3000)]); // loan money without the interest parts
  const mem = s1.byMember.reduce((s, r) => s + r.total, 0) - s0.byMember.reduce((s, r) => s + r.total, 0);
  assert.equal(mem, R(1000)); // expenses by member include the loan interest, once
  assert.equal(s1.byAccount.reduce((s, r) => s + r.total, 0) - s0.byAccount.reduce((s, r) => s + r.total, 0), R(1000));
});

test('P2-03 the month-end overview: past months use their own month end, voids are left out, a loan starting later is not counted', async () => {
  const id = await loan({ who: 'Overview loan', total: R(10000), start: '2025-01-10' });
  const late = await loan({ who: 'Starts later', total: R(777), start: '2025-04-05' });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(10000), date: '2025-01-10' });
  await pay(id, R(1000), R(100), { date: '2025-02-15' });
  await pay(id, R(2000), 0, { date: '2025-03-10' });
  const gone = await pay(id, R(5000), 0, { date: '2025-03-12' }); await voidEntry(pool, owner(), gone.id);
  const only = (o: Awaited<ReturnType<typeof loanOverview>>) => o;
  const feb = only(await loanOverview(pool, owner(), '2025-02')), mar = only(await loanOverview(pool, owner(), '2025-03')), apr = only(await loanOverview(pool, owner(), '2025-04'));
  const base0 = (await loanOverview(pool, owner(), '2025-01')).owe;
  // January: only the loan itself (nothing repaid yet); each later month subtracts the principal repaid by that month's end
  assert.equal(feb.owe, base0 - R(900)); assert.deepEqual([feb.paidPrincipal, feb.paidInterest], [R(900), R(100)]);
  assert.equal(mar.owe, base0 - R(2900)); assert.deepEqual([mar.paidPrincipal, mar.paidInterest], [R(2000), 0]); // the voided ₹5,000 never shows
  assert.equal(apr.owe, base0 - R(2900) + R(777)); // the loan that started on 5 April appears from April
  assert.ok(late);
});

test('P2-04 legacy repayments (no interest) behave exactly as before: all principal, same remaining, same budget', async () => {
  const id = await loan({ who: 'Legacy-shaped', total: R(1000) });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(1000) });
  await pay(id, R(250));
  const l = (await listLoans(pool, owner(), id))[0]!;
  assert.deepEqual([l.paid, l.remaining, l.interestPaid], [R(250), R(750), 0]);
  assert.equal((await one('select interest_paise::int i, category_id from transactions where loan_id = $1 and subtype = $2', [id, 'repayment'])).i, 0);
});

test('P2-13 interest is refused outside a repayment, another family cannot use the loan, and the screens need a login', async () => {
  const id = await loan({ who: 'Private' });
  await assert.rejects(add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(100), interestPaise: R(10) }), /Interest can only be part of a loan repayment/);
  await assert.rejects(add({ type: 'expense', categoryId: (await one(`select id from categories where type = 'expense' limit 1`)).id, amountPaise: R(100), interestPaise: R(10) }), /Interest can only be part of a loan repayment/);
  const b = pool.inFamily(famB);
  const bobBank = (await pool.owner.query(`insert into accounts (family_id, name, kind, opening_balance_paise, opening_date) values ($1, 'B', 'bank', 100000, '2026-01-01') returning id`, [famB])).rows[0].id;
  await assert.rejects(addEntry(b, { memberId: ids.bob!, isAdmin: true }, { type: 'loan', loanId: id, subtype: 'repayment', amountPaise: R(10), interestPaise: 0, date: T, accountId: bobBank, clientId: randomUUID() }), /Choose a loan/);
  assert.equal((await fetch(base + '/', { redirect: 'manual' })).status, 302);
});

test('P2-14 the form posts split payments, the budget counts principal in the loan area and interest as an expense, Home shows the overview, exceptions stay zero', async () => {
  await enableBudget(pool, owner(), M);
  const loanCat = (await one(`insert into categories (type, name) values ('loan', 'Home EMI') returning id`)).id as string;
  const intCat = (await one(`select id from categories where type = 'expense' and name = 'Loan interest'`)).id as string;
  await setAllocation(pool, owner(), { categoryId: loanCat, effectiveMonth: M, basePaise: R(20000), carry: 'reset' });
  await setAllocation(pool, owner(), { categoryId: intCat, effectiveMonth: M, basePaise: R(5000), carry: 'reset' });
  const used = async () => { const m = await budgetMonth(pool, M); if (m.state !== 'on') throw new Error('off'); const f = (area: string, c: string) => { const a = m.areas.find((x) => x.area === area)!; return (a.lines.find((l) => l.categoryId === c)?.actual ?? 0) + (a.unbudgeted.find((u) => u.categoryId === c)?.actual ?? 0); }; return [f('loan', loanCat), f('expense', intCat)]; };
  const before = await used();
  const ov0 = await loanOverview(pool, owner(), M);
  const id = await loan({ who: 'Budget bank', total: R(30000), categoryId: loanCat });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(30000) });
  const r = await go('owner', '/add', { type: 'loan', client_id: randomUUID(), amount: '10,000', interest: '1,500', loan: id, subtype: 'repayment', account: bank, date: T, note: '' });
  assert.match(r.flash, /Saved/);
  assert.deepEqual(await used(), [before[0]! + R(8500), before[1]! + R(1500)]); // no paise counted twice, none lost
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
  const drill = await go('owner', `/entries?month=${M}&budget=loan&category=${loanCat}`);
  assert.match(txt(drill.text), /Loan repayment/);
  const drillInt = await go('owner', `/entries?month=${M}&budget=expense&category=${intCat}`);
  assert.match(txt(drillInt.text), /Loan repayment/);
  const home = txt((await go('owner', `/?month=${M}`)).text);
  assert.match(home, /Loans this month/); assert.match(home, /Paid this month ₹[\d,.]+ \(principal ₹[\d,.]+, interest ₹[\d,.]+\)/);
  const ov1 = await loanOverview(pool, owner(), M);
  assert.deepEqual([ov1.paidPrincipal - ov0.paidPrincipal, ov1.paidInterest - ov0.paidInterest], [R(8500), R(1500)]);
  const det = txt((await go('owner', `/loans/${id}`)).text);
  assert.match(det, /Principal ₹8,500\.00, interest ₹1,500\.00/); assert.match(det, /Interest paid so far/);
  const bad = await go('owner', '/add', { type: 'loan', client_id: randomUUID(), amount: '100', interest: '200', loan: id, subtype: 'repayment', account: bank, date: T });
  assert.match(bad.flash, /Interest cannot be more/);
});
