// Budget phase 5: money that must not count, the contextual budget block, loan repayments, cancelling a scheduled budget, navigation.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, addMonths, voidEntry } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { createLoan } from '../src/loans.ts';
import { createMember, today } from '../src/people.ts';
import { budgetMonth, cancelScheduledBudget, coverage, enableBudget, monthIncome, NotAllowed, savePlan, setAllocation, setLoanCategory } from '../src/budgets.ts';

let db: TestDb, server: Server, base: string, bank: string, secret: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {}, cat: Record<string, string> = {};
const T = today(), CUR = T.slice(0, 7), NEXT = addMonths(CUR, 1), R = (n: number) => n * 100;
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  const fl = /flash=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
  return { status: r.status, text: await r.text(), flash: fl ? decodeURIComponent(fl) : '' };
};
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const o = (): Actor => ({ memberId: ids.owner!, isAdmin: true });
const MONEY = ['transactions', 'ledger_entries', 'accounts', 'investments', 'investment_values', 'loans'];
const money = async (id = db.familyId) => JSON.stringify(await Promise.all(MONEY.map(async (t) => (await db.owner.query(`select * from ${t} where family_id = $1 order by 1`, [id])).rows)));

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha']) ids[n] = await createMember(db, n, n === 'owner');
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 100000000, '2026-01-01') returning id`)).id;
  secret = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Hidden Account 9911', 'bank', 100000000, '2026-01-01') returning id`)).id;
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [ids.asha, bank]);
  await db.query(`insert into categories (type, name) values ('loan', 'EMI')`);
  for (const c of (await db.query('select id, name from categories')).rows) cat[c.name] = c.id;
  server = createApp({ pool: db.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  for (const n of ['owner', 'asha']) {
    const u = (await db.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${n}@x.test`, db.familyId])).rows[0].id;
    await db.owner.query('update members set user_id = $1 where id = $2', [u, ids[n]]);
    sid[n] = newToken();
    await db.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[n]!), u, db.familyId]);
  }
});
after(async () => { server.close(); await db.end(); });

/** A throw-away family on the 2090 calendar (clear of the real one) with the starter categories. */
async function fresh() {
  const id = (await db.owner.query(`insert into families (name) values ('P5') returning id`)).rows[0].id;
  await db.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [id]);
  const f = db.inFamily(id), owner: Actor = { memberId: await createMember(f, 'Own', true), isAdmin: true }, member: Actor = { memberId: await createMember(f, 'Mem', false), isAdmin: false };
  const acct = (await f.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Bank', 'bank', 90000000000, '2020-01-01') returning id`)).rows[0].id;
  const c = async (n: string) => (await f.query('select id from categories where name = $1', [n])).rows[0].id as string;
  const entry = (e: object) => addEntry(f, owner, { accountId: acct, clientId: randomUUID(), ...e } as never);
  return { id, f, owner, member, acct, c, entry };
}
const cov = async (f: Awaited<ReturnType<typeof fresh>>, month: string) => { const m = await budgetMonth(f.f, month); return m.state === 'on' ? coverage(m.target, await monthIncome(f.f, month)) : null; };

test('voided income recalculates the Monthly Budget Coverage', async () => {
  const f = await fresh();
  await enableBudget(f.f, f.owner, '2090-12', undefined, '2090-12-01');
  await setAllocation(f.f, f.owner, { categoryId: await f.c('Rent'), effectiveMonth: '2090-12', basePaise: R(1000) }, undefined, '2090-12-01');
  await f.entry({ type: 'income', categoryId: await f.c('Salary'), amountPaise: R(600), date: '2090-12-05' });
  const big = await f.entry({ type: 'income', categoryId: await f.c('Salary'), amountPaise: R(400), date: '2090-12-06' });
  assert.deepEqual(await cov(f, '2090-12'), { kind: 'ok', target: R(1000), income: R(1000), coverageBp: 10000, shortfall: 0, surplus: 0, shortfallBp: 0, surplusBp: 0 });
  await voidEntry(f.f, f.owner, big.id, 'test');
  const after = (await cov(f, '2090-12')) as { income: number; coverageBp: number; shortfall: number };
  assert.deepEqual([after.income, after.coverageBp, after.shortfall], [R(600), 6000, R(400)]);
});

test('opening balances and investment valuations never change utilization or income coverage', async () => {
  const f = await fresh();
  await enableBudget(f.f, f.owner, '2090-12', undefined, '2090-12-01');
  await setAllocation(f.f, f.owner, { categoryId: await f.c('Rent'), effectiveMonth: '2090-12', basePaise: R(1000) }, undefined, '2090-12-01');
  await setAllocation(f.f, f.owner, { categoryId: await f.c('Mutual fund'), effectiveMonth: '2090-12', basePaise: R(500) }, undefined, '2090-12-01');
  await f.entry({ type: 'expense', categoryId: await f.c('Rent'), amountPaise: R(300), date: '2090-12-03' });
  await f.entry({ type: 'income', categoryId: await f.c('Salary'), amountPaise: R(200), date: '2090-12-03' });
  const snap = async () => JSON.stringify([(await budgetMonth(f.f, '2090-12')), await monthIncome(f.f, '2090-12'), await cov(f, '2090-12')]);
  const before = await snap();
  // a new account opened in the month with a large opening balance, a second one dated in the month
  await f.f.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Savings', 'bank', 55500000, '2090-12-02'), ('Cash', 'cash', 100, '2090-12-15')`);
  assert.equal(await snap(), before, 'opening balances');
  // an investment with values recorded in the month, rising and falling
  const inv = (await f.f.query(`insert into investments (name, kind, created_by) values ('Fund', 'mutual_fund', $1) returning id`, [f.owner.memberId])).rows[0].id;
  await f.f.query(`insert into investment_values (investment_id, as_of, value_paise, created_by) values ($1, '2090-12-10', 99999900, $2), ($1, '2090-12-20', 100, $2)`, [inv, f.owner.memberId]);
  assert.equal(await snap(), before, 'valuations');
  const invLine = (await budgetMonth(f.f, '2090-12')) as { areas: { area: string; lines: { name: string; actual: number }[] }[] };
  assert.equal(invLine.areas.find((a) => a.area === 'investment')!.lines.find((l) => l.name === 'Mutual fund')!.actual, 0);
});

test('cancelling a scheduled budget: owner only, only before it starts, nothing else changes, and it can be set up again', async () => {
  const f = await fresh();
  const now = '2090-12-15';
  // an earlier, finished budget (history) and a scheduled one for January
  await db.owner.query('insert into budget_periods (family_id, start_month, end_month, created_by) values ($1, $2, $3, $4)', [f.id, '2090-01-01', '2090-03-01', f.owner.memberId]);
  await db.owner.query(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, carry_mode, created_by) values ($1, $2, 'expense', '2090-01-01', 100000, 'unused', $3)`, [f.id, await f.c('Rent'), f.owner.memberId]);
  await f.entry({ type: 'expense', categoryId: await f.c('Rent'), amountPaise: R(300), date: '2090-02-03' });
  await savePlan(f.f, f.owner, { start: '2091-01', items: [{ categoryId: await f.c('Fuel'), basePaise: R(700), carry: 'reset' }] }, undefined, now);
  assert.equal((await budgetMonth(f.f, '2091-01')).state, 'on');
  const hist = JSON.stringify(await budgetMonth(f.f, '2090-02')), cash = await money(f.id);
  await assert.rejects(cancelScheduledBudget(f.f, f.member, undefined, now), NotAllowed);
  await cancelScheduledBudget(f.f, f.owner, undefined, now);
  assert.equal((await budgetMonth(f.f, '2091-01')).state, 'off');
  assert.equal(await money(f.id), cash, 'no money table changed');
  assert.equal(JSON.stringify(await budgetMonth(f.f, '2090-02')), hist, 'the earlier budget is exactly as it was');
  assert.equal((await db.owner.query(`select count(*)::int n from budget_audit where family_id = $1 and action = 'cancel'`, [f.id])).rows[0].n, 1);
  assert.equal((await db.owner.query(`select count(*)::int n from budget_allocations where family_id = $1 and effective_month >= '2091-01-01' and active`, [f.id])).rows[0].n, 0); // its amounts are inactive, not deleted
  assert.equal((await db.owner.query(`select count(*)::int n from budget_allocations where family_id = $1`, [f.id])).rows[0].n, 2);
  await assert.rejects(cancelScheduledBudget(f.f, f.owner, undefined, now), /no scheduled budget/i); // twice: nothing left to cancel
  await enableBudget(f.f, f.owner, '2091-01', undefined, now); // the same month can be scheduled again
  assert.equal((await db.owner.query(`select count(*)::int n from budget_periods where family_id = $1`, [f.id])).rows[0].n, 3);
  await assert.rejects(cancelScheduledBudget(f.f, f.owner, undefined, '2091-01-10'), /already started/i); // started: switch off instead
  // the database refuses cancelling a started period, or changing a cancelled one
  await assert.rejects(db.owner.query(`update budget_periods set cancelled_at = now() where family_id = $1 and start_month = '2090-01-01'`, [f.id]), /not started|cancel/i);
  await assert.rejects(db.owner.query(`update budget_periods set end_month = '2091-06-01' where family_id = $1 and cancelled_at is not null`, [f.id]), /cancelled/i);
  // another family cannot see or cancel it
  const other = await fresh();
  await assert.rejects(cancelScheduledBudget(other.f, other.owner, undefined, now), /no scheduled budget/i);
});

test('cancel through the screens: confirmation says what happens, owner only, money untouched', async () => {
  await savePlan(db, o(), { start: NEXT, items: [{ categoryId: cat.Rent!, basePaise: R(5000), carry: 'reset' }] });
  const set = txt((await go('owner', '/budgets/settings')).text);
  assert.match(set, /Cancel the scheduled budget/); assert.doesNotMatch(set, /Switch the budget off/);
  const page = txt((await go('owner', '/budgets/disable')).text);
  assert.match(page, /set to start in/); assert.match(page, /No entries, balances or earlier budgets change/);
  assert.equal((await go('asha', '/budgets/disable')).status, 403); assert.equal((await go('asha', '/budgets/disable', {})).status, 403);
  const cash = await money();
  const rev = (/name="rev" value="([^"]*)"/.exec((await go('owner', '/budgets/disable')).text) ?? [])[1]!.replace(/&amp;/g, '&');
  const r = await go('owner', '/budgets/disable', { rev });
  assert.equal(r.status, 302); assert.match(r.flash, /^ok:The scheduled budget is cancelled/);
  assert.match(txt((await go('owner', '/budgets')).text), /Budgeting is not set up/);
  assert.equal(await money(), cash);
  assert.equal((await go('owner', '/budgets/disable')).status, 302); // nothing to cancel: back to setup
});

test('the budget block on Add entry: allocated, used and left under the category, for the chosen date; names only in the list', async () => {
  await savePlan(db, o(), { start: CUR, items: [{ categoryId: cat.Groceries!, basePaise: R(1200), carry: 'unused' }, { categoryId: cat['Mutual fund']!, basePaise: R(1000), carry: 'reset' }, { categoryId: cat.EMI!, basePaise: R(3000), carry: 'reset' }] });
  await addEntry(db, o(), { type: 'expense', amountPaise: R(500), accountId: bank, categoryId: cat.Groceries!, date: T, clientId: randomUUID(), note: 'private note QQ' });
  const page = (await go('asha', `/add?type=expense&category=${cat.Groceries}&date=${T}&amount=42&note=hello`)).text;
  const t = txt(page);
  assert.match(t, /Budget for Groceries · /); assert.match(t, /Allocated ₹1,200\.00 Used so far ₹500\.00 Left ₹700\.00/);
  assert.doesNotMatch(page, /Hidden Account 9911|private note QQ/); // sums only
  assert.match(page, /value="42"/); assert.match(page, /value="hello"/); // the no-script update keeps what was typed
  assert.match(page, /<noscript><p><button class="btn sec" formmethod="get" formaction="\/add"/); // the no-script update button
  assert.match(page, new RegExp(`<option value="${cat.Groceries}" selected`));
  assert.match(page, /id="bind"/);
  // the date decides the month: next month shows next month's amounts (a budget in its second month), a month before the budget shows nothing
  const nextDate = `${NEXT}-10`;
  assert.match(txt((await go('asha', `/add?type=expense&category=${cat.Groceries}&date=${nextDate}`)).text), new RegExp(`Budget for Groceries · .*${NEXT.slice(0, 4)}`));
  const before = addMonths(CUR, -1);
  assert.doesNotMatch(txt((await go('asha', `/add?type=expense&category=${cat.Groceries}&date=${before}-10`)).text), /Budget for|Allocated/);
  // the live refresh is the same block as a fragment
  const frag = await go('asha', `/budgets/hint?type=expense&category=${cat.Groceries}&date=${T}`);
  assert.equal(frag.status, 200); assert.match(txt(frag.text), /Allocated ₹1,200\.00/); assert.doesNotMatch(frag.text, /<html|<body/);
  assert.equal((await go('asha', `/budgets/hint?type=expense&category=${cat.Groceries}&date=${before}-10`)).text, '');
  assert.equal((await go('asha', `/budgets/hint?type=income&category=${cat.Salary}&date=${T}`)).text, ''); // income has no budget
  assert.equal((await go('asha', `/budgets/hint?type=expense&category=not-an-id&date=nonsense`)).text.includes('Budget for'), false);
});

test('investments: the block and the Saved sentence appear for put-ins only, never for take-outs', async () => {
  const mf = cat['Mutual fund']!;
  assert.match(txt((await go('owner', `/add?type=investment&subtype=put_in&category=${mf}`)).text), /Budget for Mutual fund · .*Allocated ₹1,000\.00/);
  assert.doesNotMatch(txt((await go('owner', `/add?type=investment&subtype=take_out&category=${mf}`)).text), /Budget for|Allocated/);
  assert.equal((await go('owner', `/budgets/hint?type=investment&sub=take_out&category=${mf}&date=${T}`)).text, '');
  assert.match((await go('owner', `/budgets/hint?type=investment&sub=put_in&category=${mf}&date=${T}`)).text, /Allocated/);
  const inv = (await one(`insert into investments (name, kind, created_by) values ('Index', 'mutual_fund', $1) returning id`, [ids.owner])).id;
  const put = await go('owner', '/add', { type: 'investment', subtype: 'put_in', investment: inv, client_id: randomUUID(), amount: '100', account: bank, category: mf, date: T });
  assert.match(put.flash, /Mutual fund: ₹900\.00 left of ₹1,000\.00/);
  const out = await go('owner', '/add', { type: 'investment', subtype: 'take_out', investment: inv, client_id: randomUUID(), amount: '50', account: bank, category: mf, date: T });
  assert.match(out.flash, /^ok:Saved\./); assert.doesNotMatch(out.flash, /budget|left of/i);
});

test('loan repayments show the category remaining; loans given, loan money in and loans without a category do not', async () => {
  const taken = await createLoan(db, o(), { direction: 'taken', who: 'City Bank', total: R(100000), paidBefore: 0, start: '2026-01-01', end: '2040-01-01', note: '', categoryId: cat.EMI });
  const plain = await createLoan(db, o(), { direction: 'taken', who: 'Uncle Ramu', total: R(5000), paidBefore: 0, start: '2026-01-01', end: '2040-01-01', note: '' });
  const given = await createLoan(db, o(), { direction: 'given', who: 'Friend', total: R(5000), paidBefore: 0, start: '2026-01-01', end: '2040-01-01', note: '', categoryId: undefined });
  const q = (id: string, sub = 'repayment') => `/add?type=loan&sub=${sub}&loan=${id}`;
  assert.match(txt((await go('owner', q(taken))).text), /Budget for EMI · .*Allocated ₹3,000\.00 Used so far ₹0\.00 Left ₹3,000\.00/);
  assert.doesNotMatch(txt((await go('owner', q(taken, 'disburse'))).text), /Budget for|Allocated/); // loan money in
  assert.match(txt((await go('owner', q(plain))).text), /no budget category/);
  assert.doesNotMatch(txt((await go('owner', q(given))).text), /Budget for|Allocated|no budget category/); // loans given are never counted
  await addEntry(db, o(), { type: 'loan', loanId: taken, subtype: 'disburse', amountPaise: R(100000), accountId: bank, date: T, clientId: randomUUID() });
  const r = await go('owner', '/add', { type: 'loan', subtype: 'repayment', loan: taken, client_id: randomUUID(), amount: '1,000', account: bank, date: T });
  assert.match(r.flash, /EMI: ₹2,000\.00 left of ₹3,000\.00/);
  assert.match(txt((await go('owner', q(taken))).text), /Used so far ₹1,000\.00 Left ₹2,000\.00/);
  assert.equal(txt((await go('owner', `/budgets/hint?type=loan&sub=repayment&loan=${taken}&date=${T}`)).text).includes('Left ₹2,000.00'), true);
  const g = await go('owner', '/add', { type: 'loan', subtype: 'repayment', loan: given, client_id: randomUUID(), amount: '10', account: bank, date: T });
  assert.doesNotMatch(g.flash, /left of/);
  // a member who has no part in the loan cannot even learn its category
  assert.equal((await go('asha', `/budgets/hint?type=loan&sub=repayment&loan=${taken}&date=${T}`)).text, '');
});

test('hint permissions and isolation: a member sees sums only, a guessed id from another family shows nothing, and it is empty when the budget is off', async () => {
  const other = await fresh();
  await enableBudget(other.f, other.owner, CUR);
  await setAllocation(other.f, other.owner, { categoryId: await other.c('Rent'), effectiveMonth: CUR, basePaise: R(9999) });
  const guessed = await go('owner', `/budgets/hint?type=expense&category=${await other.c('Rent')}&date=${T}`);
  assert.equal(guessed.text, ''); // another family's category id: not visible, not an error
  const mine = txt((await go('asha', `/budgets/hint?type=expense&category=${cat.Groceries}&date=${T}`)).text);
  assert.doesNotMatch(mine, /Hidden Account|HDFC|private note|owner|asha/i);
  assert.equal((await go('asha', '/budgets/hint')).status, 200);
  assert.equal((await fetch(base + `/budgets/hint?type=expense&category=${cat.Groceries}`, { redirect: 'manual' })).status, 302); // signed out: sent to sign in
});

test('the budget block exists once per form (the refresh script needs a single id)', async () => {
  for (const u of ['/add?type=expense', '/add?type=investment', `/add?type=loan&loan=${(await one('select id from loans limit 1'))?.id}`]) assert.equal(((await go('owner', u)).text.match(/id="bind"/g) ?? []).length, u.includes('loan') && !(await one('select 1 from loans limit 1')) ? 0 : 1, u);
  for (const u of ['/add?type=income', '/add?type=transfer']) assert.equal(((await go('owner', u)).text.match(/id="bind"/g) ?? []).length, 0, u);
});

test('the menu marks exactly one budget link as current', async () => {
  const cur = (h: string) => [...h.matchAll(/<a href="([^"]+)"[^>]*aria-current="page"/g)].map((m) => m[1]);
  assert.deepEqual(cur((await go('owner', '/budgets')).text).filter((x) => x!.startsWith('/budgets')), ['/budgets']);
  assert.deepEqual(cur((await go('owner', '/budgets/settings')).text).filter((x) => x!.startsWith('/budgets')), ['/budgets/settings']);
  assert.deepEqual(cur((await go('owner', '/loans')).text).filter((x) => !x!.includes('show=')), ['/loans']); // other links unchanged (the loan filter tabs are not menu links)
});

test('Budget settings: Expenses, Investments and Loan repayments are collapsible groups; every field is still in the form', async () => {
  const h = (await go('owner', '/budgets/settings')).text;
  assert.equal((h.match(/<details class="barea"/g) ?? []).length, 3);
  assert.equal((h.match(/<details class="barea" open>/g) ?? []).length, 1); // only the first group opens by default
  assert.match(txt(h), /Expenses \d+ categories · \d+ with an amount/); assert.match(h, /name="amt_/);
  assert.equal((h.match(/name="amt_[0-9a-f-]{36}"/g) ?? []).length, (await one(`select count(*)::int n from categories where type in ('expense', 'investment', 'loan')`)).n);
});

test('changing a loan category recalculates every month it touches, including earlier months and the carry that follows; saved amounts never change', async () => {
  const f = await fresh();
  await db.owner.query(`insert into categories (family_id, type, name) values ($1, 'loan', 'EMI A'), ($1, 'loan', 'EMI B')`, [f.id]);
  const a = await f.c('EMI A'), b = await f.c('EMI B');
  await db.owner.query('insert into budget_periods (family_id, start_month, created_by) values ($1, $2, $3)', [f.id, '2090-01-01', f.owner.memberId]);
  for (const c of [a, b]) await db.owner.query(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, carry_mode, created_by) values ($1, $2, 'loan', '2090-01-01', $3, 'unused', $4)`, [f.id, c, R(3000), f.owner.memberId]);
  const loan = await createLoan(f.f, f.owner, { direction: 'taken', who: 'Bank', total: R(100000), paidBefore: 0, start: '2090-01-01', end: '2095-01-01', note: '', categoryId: a });
  await f.entry({ type: 'loan', loanId: loan, subtype: 'repayment', amountPaise: R(2000), date: '2090-01-05' });
  const line = async (m: string, id: string) => { const x = await budgetMonth(f.f, m); return x.state === 'on' ? x.areas[2]!.lines.find((l) => l.categoryId === id)! : null; };
  const f1 = (l: Awaited<ReturnType<typeof line>>) => [l!.base, l!.actual, l!.effective].map((n) => n / 100);
  assert.deepEqual([f1(await line('2090-01', a)), f1(await line('2090-01', b)), f1(await line('2090-02', a)), f1(await line('2090-02', b))], [[3000, 2000, 3000], [3000, 0, 3000], [3000, 0, 4000], [3000, 0, 6000]]);
  await setLoanCategory(f.f, f.owner, loan, b);
  // January (already over) now shows the repayment under B, and February's carry moves with it; the saved amounts are exactly as before
  assert.deepEqual([f1(await line('2090-01', a)), f1(await line('2090-01', b)), f1(await line('2090-02', a)), f1(await line('2090-02', b))], [[3000, 0, 3000], [3000, 2000, 3000], [3000, 0, 6000], [3000, 0, 4000]]);
  assert.equal((await db.owner.query(`select sum(base_paise)::int s from budget_allocations where family_id = $1`, [f.id])).rows[0].s, R(6000)); // two saved amounts of 3,000, untouched
  assert.equal((await db.owner.query(`select count(*)::int n from budget_audit where family_id = $1 and action = 'set_loan_category'`, [f.id])).rows[0].n, 1);
});
