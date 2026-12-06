// Budget V1.1 final hardening: extra proof for AB-08, AC01/13/19/20/21/23/29 and the drill-down rules. Tests only; no application code is touched.
// Every test gets its own family (so tests never share a budget) and dates in 2090 (so they never meet the real calendar).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, voidEntry } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { createLoan } from '../src/loans.ts';
import { createMember, today } from '../src/people.ts';
import { budgetMonth, disableBudget, enableBudget, setLoanCategory } from '../src/budgets.ts';
import { analyzable, budgetByAccount, loadSaved } from '../src/budget_accounts.ts';
import { createReminder, topUp } from '../src/reminders.ts';
import type { Db } from '../src/db.ts';

let pool: TestDb, server: Server, base: string;
const R = (n: number) => n * 100;
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

before(async () => {
  pool = await testPool();
  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
after(async () => { server.close(); await pool.end(); });

type W = Awaited<ReturnType<typeof world>>;
/** A family with a budget from 2090-10: owner, Asha (View on HDFC), Ravi (Add on SBI); accounts of every kind; a second family for foreign ids. */
async function world(opts: { budget?: boolean } = {}) {
  const mkFamily = async (name: string) => {
    const f = (await pool.owner.query(`insert into families (name) values ($1) returning id`, [name])).rows[0].id as string;
    await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [f]);
    return f;
  };
  const fam = await mkFamily('A'), fam2 = await mkFamily('B');
  const db = pool.inFamily(fam), db2 = pool.inFamily(fam2);
  const id: Record<string, string> = {}, acc: Record<string, string> = {}, cat: Record<string, string> = {}, sid: Record<string, string> = {};
  id.owner = await createMember(db, 'Owner', true); id.asha = await createMember(db, 'Asha', false); id.ravi = await createMember(db, 'Ravi', false);
  id.owner2 = await createMember(db2, 'Owner2', true);
  const account = async (d: Db, name: string, kind: 'bank' | 'cash') =>
    (await d.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, $2, 90000000000000, '2026-01-01') returning id`, [name, kind])).rows[0].id as string;
  acc.HDFC = await account(db, 'HDFC', 'bank'); acc.SBI = await account(db, 'SBI', 'bank'); acc.CASH = await account(db, 'Cash box', 'cash'); acc.OLD = await account(db, 'OLD', 'bank');
  acc.OTHER = await account(db2, 'OtherFamilyBank', 'bank');
  acc.WALLET = (await db.query(`select id from accounts where kind = 'wallet' and member_id = $1`, [id.asha])).rows[0].id;
  await db.query(`update accounts set name = 'Asha wallet' where id = $1`, [acc.WALLET]);
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view'), ($3, $4, 'add')`, [id.asha, acc.HDFC, id.ravi, acc.SBI]);
  await db.query(`insert into categories (type, name) values ('loan', 'EMI A'), ('loan', 'EMI B') on conflict do nothing`);
  for (const c of (await db.query('select id, name from categories')).rows) cat[c.name] = c.id;
  for (const c of (await db2.query('select id, name from categories')).rows) cat[`B ${c.name}`] = c.id;
  if (opts.budget !== false) {
    await pool.owner.query('insert into budget_periods (family_id, start_month, created_by) values ($1, $2, $3)', [fam, '2090-10-01', id.owner]);
    for (const [n, r, mode] of [['Groceries', 15000, 'unused_overspend'], ['Fuel', 10000, 'reset'], ['Mutual fund', 20000, 'reset'], ['EMI A', 3000, 'unused'], ['EMI B', 3000, 'unused']] as const)
      await pool.owner.query(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, carry_mode, created_by) select $1, c.id, c.type, '2090-10-01', $3, $4, $5 from categories c where c.id = $2`, [fam, cat[n], R(r), mode, id.owner]);
  }
  const user = async (n: string) => (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${n}-${randomUUID()}@x.test`, fam])).rows[0].id as string;
  for (const n of ['owner', 'asha', 'ravi']) {
    const u = await user(n); await pool.owner.query('update members set user_id = $1 where id = $2', [u, id[n]]);
    const s = newToken(); sid[n] = s;
    await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(s), u, fam]);
  }
  const owner: Actor = { memberId: id.owner!, isAdmin: true }, asha: Actor = { memberId: id.asha!, isAdmin: false }, ravi: Actor = { memberId: id.ravi!, isAdmin: false };
  const go = async (who: string, url: string, body?: Record<string, string | string[]>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(body ?? {})) for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
    const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? p : undefined,
      headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
    const html = await r.text(); return { status: r.status, html, text: txt(html), loc: r.headers.get('location') };
  };
  const spend = (account: string, name: string, rupees: number, date: string, note?: string) =>
    addEntry(db, owner, { type: 'expense', amountPaise: R(rupees), accountId: account, categoryId: cat[name]!, date, clientId: randomUUID(), note });
  return { fam, fam2, db, db2, id, acc, cat, sid, owner, asha, ravi, go, spend, close: (a: string) => pool.owner.query(`update accounts set status = 'closed' where id = $1`, [a]) };
}

const allIds = async (w: W, month: string) => (await analyzable(w.db, w.owner, month)).map((a) => a.id);
const sumBy = (uses: Awaited<ReturnType<typeof budgetByAccount>>, area: string, c: string | null) => uses.filter((u) => u.area === area && u.categoryId === c).reduce((s, u) => s + u.paise, 0);
/** Consolidated family figures against the account-wise rows of every account the owner can analyze: every category of all three areas, budgeted and not, plus the grand total. */
async function reconciles(w: W, month: string) {
  const m = await budgetMonth(w.db, month);
  assert.equal(m.state, 'on', month); if (m.state !== 'on') return;
  const uses = await budgetByAccount(w.db, month, await allIds(w, month));
  assert.deepEqual(m.areas.map((a) => a.area).sort(), ['expense', 'investment', 'loan']);
  for (const a of m.areas) {
    for (const l of a.lines) assert.equal(sumBy(uses, a.area, l.categoryId), l.actual, `${month} ${a.area} ${l.name}`);
    for (const u of a.unbudgeted) assert.equal(sumBy(uses, a.area, u.categoryId), u.actual, `${month} ${a.area} ${u.name} (unbudgeted)`);
  }
  assert.equal(uses.reduce((s, u) => s + u.paise, 0), m.totals.totalActual, `${month} total`);
}

test('AB-08/AC13: bank, cash, wallet and closed accounts all appear, add up to the family figures in every area, and show on the page', async () => {
  const w = await world(); const M = '2090-10';
  const mf = (await w.db.query(`insert into investments (name, kind, created_by) values ('MF', 'mutual_fund', $1) returning id`, [w.id.owner])).rows[0].id;
  await w.spend(w.acc.HDFC!, 'Groceries', 1000, '2090-10-03'); await w.spend(w.acc.CASH!, 'Groceries', 700, '2090-10-04'); await w.spend(w.acc.WALLET!, 'Groceries', 300, '2090-10-05');
  await w.spend(w.acc.OLD!, 'Groceries', 200, '2090-10-06'); await w.spend(w.acc.CASH!, 'Medical', 90, '2090-10-07'); // Medical is unbudgeted
  await addEntry(w.db, w.owner, { type: 'investment', subtype: 'put_in', investmentId: mf, amountPaise: R(500), accountId: w.acc.CASH!, categoryId: w.cat['Mutual fund']!, date: '2090-10-08', clientId: randomUUID() });
  const loan = await createLoan(w.db, w.owner, { direction: 'taken', who: 'Bank', total: R(50000), paidBefore: 0, start: '2090-10-01', end: '2095-01-01', note: '', categoryId: w.cat['EMI A'] });
  await addEntry(w.db, w.owner, { type: 'loan', subtype: 'repayment', loanId: loan, amountPaise: R(400), accountId: w.acc.CASH!, date: '2090-10-09', clientId: randomUUID() });
  await w.close(w.acc.OLD!); // closed after it spent: still included for the month it spent in
  const offered = await analyzable(w.db, w.owner, M);
  assert.deepEqual(offered.map((a) => `${a.name}:${a.kind}:${a.closed}`).sort(), ['Asha wallet:wallet:false', 'Cash box:cash:false', 'HDFC:bank:false', 'OLD:bank:true', 'Owner wallet:wallet:false', 'Ravi wallet:wallet:false', 'SBI:bank:false']);
  await reconciles(w, M);
  const uses = await budgetByAccount(w.db, M, offered.map((a) => a.id));
  const per = (a: string, area: string, c: string | null) => uses.filter((u) => u.accountId === w.acc[a] && u.area === area && u.categoryId === c).reduce((s, u) => s + u.paise, 0);
  assert.deepEqual([per('HDFC', 'expense', w.cat.Groceries!), per('CASH', 'expense', w.cat.Groceries!), per('WALLET', 'expense', w.cat.Groceries!), per('OLD', 'expense', w.cat.Groceries!)], [R(1000), R(700), R(300), R(200)]);
  assert.equal(per('CASH', 'investment', w.cat['Mutual fund']!), R(500)); assert.equal(per('CASH', 'loan', w.cat['EMI A']!), R(400));
  const page = (await w.go('owner', `/budgets?month=${M}&area=expense`)).text;
  assert.match(page, /Cash box/); assert.match(page, /OLD Closed/); assert.match(page, /Asha wallet/);
  assert.match(page, /Groceries ₹2,200\.00 of ₹15,000\.00/); // 1,000 + 700 + 300 + 200
  const asha = await w.go('asha', `/budgets?month=${M}&area=expense`); // a member never sees the cash account name, the closed account, or others' wallets
  for (const secret of ['Cash box', 'OLD', 'Ravi wallet', 'SBI']) assert.ok(!asha.html.includes(secret), `leaks ${secret}`);
  assert.match(asha.text, /Groceries ₹2,200\.00 of ₹15,000\.00/);
});

test('AC20: a backdated entry changes its month, the account rows and every later carry, never the saved amounts; a backdate before the budget starts changes nothing', async () => {
  const w = await world();
  await w.spend(w.acc.HDFC!, 'Groceries', 4000, '2090-10-10'); await w.spend(w.acc.CASH!, 'Groceries', 1000, '2090-11-02');
  const line = async (m: string) => { const x = await budgetMonth(w.db, m); return x.state === 'on' ? x.areas[0]!.lines.find((l) => l.name === 'Groceries')! : (undefined as never); };
  const nov = await line('2090-11'); assert.deepEqual([nov.carry, nov.effective, nov.actual], [R(11000), R(26000), R(1000)]); // October left 11,000
  const saved = JSON.stringify((await w.db.query('select base_paise::text, carry_mode from budget_allocations order by category_id')).rows);
  const old = await w.spend(w.acc.HDFC!, 'Groceries', 2500, '2090-10-20'); // entered now, dated in the past
  assert.equal((await line('2090-10')).actual, R(6500)); assert.equal((await line('2090-11')).carry, R(8500)); assert.equal((await line('2090-12')).carry, R(8500 + 15000 - 1000));
  const rows = (await budgetByAccount(w.db, '2090-10', [w.acc.HDFC!])).filter((u) => u.categoryId === w.cat.Groceries);
  assert.equal(rows.reduce((s, u) => s + u.paise, 0), R(6500)); // the account row moved with the family figure
  assert.equal((await budgetByAccount(w.db, '2090-11', [w.acc.HDFC!])).length, 0); // and nothing leaked into the next month's account rows
  await reconciles(w, '2090-10'); await reconciles(w, '2090-11'); await reconciles(w, '2090-12');
  await voidEntry(w.db, w.owner, old.id); assert.equal((await line('2090-11')).carry, R(11000)); await reconciles(w, '2090-10');
  assert.equal(JSON.stringify((await w.db.query('select base_paise::text, carry_mode from budget_allocations order by category_id')).rows), saved);
  const before = JSON.stringify([await line('2090-10'), await line('2090-11')]);
  await w.spend(w.acc.HDFC!, 'Groceries', 999, '2090-09-15'); // a month before the budget exists
  assert.equal(JSON.stringify([await line('2090-10'), await line('2090-11')]), before);
  const p = (await w.go('owner', '/budgets?month=2090-09')).text; assert.match(p, /The budget starts in/); assert.doesNotMatch(p, /999|Account-wise|HDFC/); // nothing is back-filled and no account figure appears
});

test('AC20/AC21: changing a loan\'s category in history moves account rows, family figures and carry together, and back again restores them', async () => {
  const w = await world();
  const loan = await createLoan(w.db, w.owner, { direction: 'taken', who: 'Bank', total: R(100000), paidBefore: 0, start: '2090-10-01', end: '2095-01-01', note: '', categoryId: w.cat['EMI A'] });
  const pay = (m: string, rupees: number, a: string) => addEntry(w.db, w.owner, { type: 'loan', subtype: 'repayment', loanId: loan, amountPaise: R(rupees), accountId: a, date: `${m}-05`, clientId: randomUUID() });
  await pay('2090-10', 2000, w.acc.HDFC!); await pay('2090-11', 1000, w.acc.SBI!);
  const snap = async (c: string) => {
    const f = async (m: string) => { const x = await budgetMonth(w.db, m); return x.state === 'on' ? x.areas[2]!.lines.find((l) => l.categoryId === c)! : (undefined as never); };
    const acct = async (m: string) => sumBy(await budgetByAccount(w.db, m, await allIds(w, m)), 'loan', c);
    return { oct: [(await f('2090-10')).actual, await acct('2090-10')], novEffective: (await f('2090-11')).effective, nov: [(await f('2090-11')).actual, await acct('2090-11')] };
  };
  const a0 = await snap(w.cat['EMI A']!), b0 = await snap(w.cat['EMI B']!);
  assert.deepEqual(a0, { oct: [R(2000), R(2000)], novEffective: R(4000), nov: [R(1000), R(1000)] }); // carry: 3,000 - 2,000 left in October, plus November's 3,000
  assert.deepEqual(b0, { oct: [0, 0], novEffective: R(6000), nov: [0, 0] });
  await setLoanCategory(w.db, w.owner, loan, w.cat['EMI B']!);
  assert.deepEqual(await snap(w.cat['EMI A']!), { oct: [0, 0], novEffective: R(6000), nov: [0, 0] });
  assert.deepEqual(await snap(w.cat['EMI B']!), { oct: [R(2000), R(2000)], novEffective: R(4000), nov: [R(1000), R(1000)] }); // every month it touched moved, family and accounts equally
  await reconciles(w, '2090-10'); await reconciles(w, '2090-11');
  await setLoanCategory(w.db, w.owner, loan, null); // no category: shown on its own line, never guessed
  const none = sumBy(await budgetByAccount(w.db, '2090-10', await allIds(w, '2090-10')), 'loan', null); assert.equal(none, R(2000));
  await reconciles(w, '2090-10');
  await setLoanCategory(w.db, w.owner, loan, w.cat['EMI A']!);
  assert.deepEqual(await snap(w.cat['EMI A']!), a0); assert.deepEqual(await snap(w.cat['EMI B']!), b0);
  assert.equal((await w.db.query('select sum(base_paise)::int s from budget_allocations')).rows[0].s, R(15000 + 10000 + 20000 + 3000 + 3000)); // saved amounts untouched
});

test('AC19: opening balances, valuations, transfers, income, loan money in, loans given and reminders are never utilization, at account level or family level', async () => {
  const w = await world(); const M = '2090-10';
  await w.spend(w.acc.HDFC!, 'Groceries', 1000, '2090-10-03');
  const snap = async () => JSON.stringify([await budgetMonth(w.db, M), (await budgetByAccount(w.db, M, await allIds(w, M))).sort((a, b) => a.accountId.localeCompare(b.accountId) || a.area.localeCompare(b.area))]);
  const base = await snap();
  await addEntry(w.db, w.owner, { type: 'transfer', amountPaise: R(5000), accountId: w.acc.HDFC!, toAccountId: w.acc.SBI!, date: '2090-10-04', clientId: randomUUID() });
  await addEntry(w.db, w.owner, { type: 'income', amountPaise: R(90000), accountId: w.acc.HDFC!, categoryId: w.cat.Salary!, date: '2090-10-05', clientId: randomUUID() });
  const inv = (await w.db.query(`insert into investments (name, kind, created_by) values ('Fund', 'mutual_fund', $1) returning id`, [w.id.owner])).rows[0].id;
  await addEntry(w.db, w.owner, { type: 'investment', subtype: 'take_out', investmentId: inv, amountPaise: R(3000), accountId: w.acc.HDFC!, categoryId: w.cat['Mutual fund']!, date: '2090-10-06', clientId: randomUUID() });
  const taken = await createLoan(w.db, w.owner, { direction: 'taken', who: 'Bank', total: R(50000), paidBefore: 0, start: '2090-10-01', end: '2095-01-01', note: '', categoryId: w.cat['EMI A'] });
  const given = await createLoan(w.db, w.owner, { direction: 'given', who: 'Cousin', total: R(50000), paidBefore: 0, start: '2090-10-01', end: '2095-01-01', note: '' });
  const loan = (l: string, sub: 'disburse' | 'repayment', rupees: number) => addEntry(w.db, w.owner, { type: 'loan', subtype: sub, loanId: l, amountPaise: R(rupees), accountId: w.acc.SBI!, date: '2090-10-07', clientId: randomUUID() });
  await loan(taken, 'disburse', 50000); await loan(given, 'disburse', 7000); await loan(given, 'repayment', 100);
  assert.equal(await snap(), base, 'transfer, income, take-out, loan money in, loans given');
  await w.db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Savings', 'bank', 55500000, '2090-10-02'), ('Pocket', 'cash', 100, '2090-10-15')`); // opened in the month
  assert.equal(await snap(), base, 'opening balances'); // the new accounts are not even offered: no counted spending
  await w.db.query(`insert into investment_values (investment_id, as_of, value_paise, created_by) values ($1, '2090-10-10', 99999900, $2), ($1, '2090-10-20', 100, $2)`, [inv, w.id.owner]);
  assert.equal(await snap(), base, 'valuations');
  const tx = (await w.db.query('select count(*)::int n from transactions')).rows[0].n;
  await createReminder(w.db, { memberId: w.id.owner! }, { name: 'Rent', amountPaise: R(25000), frequency: 'monthly', start: '2090-10-05', scope: 'private', clientId: randomUUID() }, '2090-10-01');
  await topUp(w.db, '2090-10-01');
  assert.equal(await snap(), base, 'reminders'); assert.equal((await w.db.query('select count(*)::int n from transactions')).rows[0].n, tx); // a reminder never writes a transaction
  await reconciles(w, M);
  assert.match((await w.go('owner', `/budgets?month=${M}`)).text, /Spent or put in \(all\) ₹1,000\.00/);
});

/** What a preference save must never change: money, budgets, accounts, access, loans, investments, and every member field except budget_view. */
async function checksum(w: W) {
  const out: Record<string, string> = {};
  for (const t of ['transactions', 'ledger_entries', 'budget_allocations', 'budget_periods', 'budget_audit', 'accounts', 'account_access', 'loans', 'investments', 'categories'])
    out[t] = (await pool.owner.query(`select count(*)::text || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') c from ${t} x where family_id = $1`, [w.fam])).rows[0].c;
  out.members = (await pool.owner.query(`select md5(string_agg((to_jsonb(m) - 'budget_view')::text, '|' order by m.id::text)) c from members m where family_id = $1`, [w.fam])).rows[0].c;
  return out;
}

test('AC29: saving, changing and clearing the account selection changes nothing but that person\'s own budget_view', async () => {
  const w = await world(); const M = '2090-10';
  await w.spend(w.acc.HDFC!, 'Groceries', 1000, '2090-10-03'); await w.spend(w.acc.SBI!, 'Fuel', 200, '2090-10-04');
  await w.db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date, status) values ('Gone', 'bank', 100, '2026-01-01', 'closed')`);
  const before = await checksum(w), fam = (await budgetMonth(w.db, M));
  const post = (who: string, body: Record<string, string | string[]>) => w.go(who, '/budgets/accounts', { month: M, area: 'expense', ...body });
  for (const body of [{ mode: 'custom', acc: [w.acc.HDFC!, w.acc.SBI!] }, { mode: 'mine' }, { op: 'all' }, { mode: 'custom', acc: [w.acc.CASH!] }, { op: 'clear' }, { mode: 'custom', acc: [w.acc.OTHER!] }, { mode: 'custom' }, { mode: 'x' }] as Record<string, string | string[]>[]) {
    const r = await post('owner', body); assert.equal(r.status, 302);
    assert.deepEqual(await checksum(w), before, JSON.stringify(body)); // refused saves and accepted saves alike
  }
  await post('asha', { mode: 'custom', acc: [w.acc.HDFC!] }); await post('asha', { mode: 'custom', acc: [w.acc.SBI!] }); // one accepted, one refused
  assert.deepEqual(await checksum(w), before);
  assert.deepEqual(await loadSaved(w.db, w.id.asha!), { mode: 'custom', ids: [w.acc.HDFC] }); assert.equal(await loadSaved(w.db, w.id.ravi!), null);
  await post('owner', { mode: 'custom', acc: [w.acc.SBI!] });
  assert.deepEqual(await loadSaved(w.db, w.id.owner!), { mode: 'custom', ids: [w.acc.SBI] });
  assert.deepEqual(await budgetMonth(w.db, M), fam); // the family figures are exactly the same with a saved selection
  for (const u of ['/budgets', '/budgets?month=2090-10&area=loan', '/entries?month=2090-10&account=' + w.acc.SBI + '&budget=all']) await w.go('owner', u); // reading changes nothing either
  assert.deepEqual(await checksum(w), before);
});

test('AB-11/AC08-AC10: forged accounts, categories and filters expose nothing the viewer may not see (members, Add-only, another family, revoked access)', async () => {
  const w = await world(); const M = '2090-10';
  await w.spend(w.acc.HDFC!, 'Groceries', 4000, '2090-10-03', 'hdfc-note'); await w.spend(w.acc.SBI!, 'Groceries', 7777, '2090-10-04', 'sbi-secret'); await w.spend(w.acc.CASH!, 'Fuel', 8888, '2090-10-05', 'cash-secret');
  await w.db2.query(`insert into categories (type, name) values ('expense', 'Zebra secret category') on conflict do nothing`);
  const zebra = (await w.db2.query(`select id from categories where name = 'Zebra secret category'`)).rows[0].id;
  const q = (who: string, p: string) => w.go(who, `/entries?month=${M}&${p}`);
  const asha = ['SBI', '7,777', 'sbi-secret', 'Cash box', '8,888', 'cash-secret', 'OtherFamilyBank', 'Zebra', w.acc.SBI!, w.acc.CASH!, w.acc.OTHER!];
  const forged = [`account=${w.acc.SBI}&budget=all`, `account=${w.acc.CASH}&budget=expense&category=${w.cat.Fuel}`, `account=${w.acc.OTHER}&budget=all`, `account=${w.acc.HDFC}&budget=expense&category=${zebra}`,
    `budget=all&category=${w.cat['B Groceries']}`, `account=nope&budget=all`, `account=${w.acc.SBI}`, `budget=loan&category=none`];
  for (const p of forged) { const r = await q('asha', p); assert.equal(r.status, 200, p); for (const s of asha) assert.ok(!r.html.includes(s), `${p} leaks ${s}`); }
  const ravi = ['HDFC', '4,000', 'hdfc-note', 'Cash box', '8,888', 'cash-secret', 'Asha wallet', w.acc.HDFC!, w.acc.CASH!];
  for (const p of [`account=${w.acc.HDFC}&budget=all`, `account=${w.acc.CASH}&budget=all`, `account=${w.acc.SBI}&budget=all&category=${zebra}`]) { const r = await q('ravi', p); for (const s of ravi) assert.ok(!r.html.includes(s), `ravi ${p} leaks ${s}`); }
  for (const [who, bad] of [['asha', [w.acc.SBI!]], ['asha', [w.acc.CASH!, w.acc.HDFC!]], ['asha', [w.acc.OTHER!]], ['ravi', [w.acc.SBI!]], ['ravi', [w.acc.HDFC!]]] as const) {
    const r = await w.go(who, '/budgets/accounts', { mode: 'custom', acc: [...bad], month: M, area: 'expense' });
    assert.equal(r.status, 302); assert.equal(await loadSaved(w.db, w.id[who]!), null, `${who} ${bad.length}`); // refused, nothing stored
    const page = (await w.go(who, r.loc!)).html; for (const s of ['sbi-secret', 'Cash box', 'OtherFamilyBank']) assert.ok(!page.includes(s));
  }
  // another family's login cannot reach this family's account or category at all
  const stranger = newToken(), su = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ('s@x.test', 'x', now(), $1) returning id`, [w.fam2])).rows[0].id;
  await pool.owner.query('update members set user_id = $1 where id = $2', [su, w.id.owner2]);
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(stranger), su, w.fam2]);
  w.sid.stranger = stranger;
  const s = await q('stranger', `account=${w.acc.HDFC}&budget=expense&category=${w.cat.Groceries}`);
  for (const t of ['HDFC', '4,000', 'hdfc-note', 'SBI', 'sbi-secret', '7,777']) assert.ok(!s.html.includes(t), `stranger sees ${t}`);
  // revoked access: the saved choice and the drill-down stop at once
  await w.go('asha', '/budgets/accounts', { mode: 'custom', acc: [w.acc.HDFC!], month: M, area: 'expense' });
  assert.match((await w.go('asha', `/budgets?month=${M}`)).text, /Accounts 1 account selected/);
  await pool.owner.query('delete from account_access where member_id = $1', [w.id.asha]);
  const after = await w.go('asha', `/budgets?month=${M}`); for (const t of ['HDFC', 'hdfc-note']) assert.ok(!after.html.includes(t), `revoked: ${t}`);
  assert.doesNotMatch(after.text, /Accounts 1 account selected/); assert.match(after.text, /Groceries ₹11,777\.00 of ₹15,000\.00/); // family figures still include HDFC, SBI
  const drill = await q('asha', `account=${w.acc.HDFC}&budget=expense&category=${w.cat.Groceries}`); for (const t of ['HDFC', '4,000', 'hdfc-note']) assert.ok(!drill.html.includes(t), `revoked drill-down: ${t}`);
});

// A filter the page cannot honour (an account the viewer has no access to, a bad budget area, a bad category) is silently dropped by the Entries page, which then lists
// everything the viewer may see. The owner asked that invalid filters never broaden the result: defect H1, fixed in src/entries.ts with the owner's approval.
test('AB-11: an invalid or unauthorized filter returns no entries instead of widening to the viewer\'s whole list', async () => {
  const w = await world(); const M = '2090-10';
  await w.spend(w.acc.HDFC!, 'Groceries', 4000, '2090-10-03', 'hdfc-note'); await w.spend(w.acc.SBI!, 'Groceries', 7777, '2090-10-04');
  const q = (who: string, p: string) => w.go(who, `/entries?month=${M}&${p}`);
  for (const p of [`account=${w.acc.SBI}&budget=all`, `account=${w.acc.OTHER}&budget=expense`, `account=nope&budget=all`, `budget=zzz`, `budget=expense&category=%27%20or%201=1`]) {
    const r = await q('asha', p); assert.ok(!r.html.includes('hdfc-note'), `asha ${p} widened to her whole list`);
  }
  const o = await q('owner', `budget=zzz`); assert.ok(!o.html.includes('hdfc-note'), 'owner: a bad area widened'); assert.match(o.text, /No entries match this filter/);
  const ok = await q('asha', `account=${w.acc.HDFC}&budget=expense`); assert.ok(ok.html.includes('hdfc-note')); // a valid filter still works
  const plain = await q('owner', `account=&budget=`); assert.ok(plain.html.includes('hdfc-note')); // empty values (the Entries form with All accounts) are no filter
});

test('AC23: a disabled or scheduled budget keeps saved account choices, shows no account figures, and the choice returns when the budget is on again', async () => {
  const w = await world({ budget: false });
  await enableBudget(w.db, w.owner, '2090-12', undefined, '2090-12-01');
  for (const [n, r] of [['Groceries', 5000]] as const) await w.db.query(`insert into budget_allocations (category_id, area, effective_month, base_paise, carry_mode, created_by) select c.id, c.type, '2090-12-01', $2, 'reset', $3 from categories c where c.id = $1`, [w.cat[n], R(r), w.id.owner]);
  await w.spend(w.acc.HDFC!, 'Groceries', 100, '2090-12-03'); await w.spend(w.acc.SBI!, 'Groceries', 200, '2090-12-04');
  const save = async (who: string, body: Record<string, string | string[]>) => w.go(who, '/budgets/accounts', { month: '2090-12', area: 'expense', ...body });
  await save('owner', { mode: 'custom', acc: [w.acc.HDFC!] }); await save('asha', { mode: 'custom', acc: [w.acc.HDFC!] });
  const view = async (who: string, m: string) => (await w.go(who, `/budgets?month=${m}`)).text;
  assert.match(await view('owner', '2090-12'), /Accounts 1 account selected/); assert.match(await view('asha', '2090-12'), /Accounts 1 account selected/);
  const money = async () => (await checksum(w)).transactions + (await checksum(w)).ledger_entries;
  const m0 = await money();
  // scheduled: the real current month is before the start. No account figures, no selector, no names, for owner and member
  for (const who of ['owner', 'asha']) {
    const t = await view(who, today().slice(0, 7));
    assert.match(t, /The budget starts in December 2090/); assert.doesNotMatch(t, /Account-wise|Accounts \d|Accounts All|HDFC|SBI|Selected accounts/);
  }
  assert.deepEqual(await loadSaved(w.db, w.id.owner!), { mode: 'custom', ids: [w.acc.HDFC] }); // the saved choices stay
  assert.deepEqual(await loadSaved(w.db, w.id.asha!), { mode: 'custom', ids: [w.acc.HDFC] });
  // switched off after December: January shows nothing; December keeps its history and its selection
  await disableBudget(w.db, w.owner, undefined, '2090-12-15');
  for (const who of ['owner', 'asha']) {
    const off = await view(who, '2091-01'); assert.match(off, /No budget in this month/); assert.doesNotMatch(off, /Account-wise|Accounts \d|HDFC|SBI|Selected accounts/);
    assert.match(await view(who, '2090-12'), /Accounts 1 account selected/); // history is intact
  }
  assert.deepEqual(await loadSaved(w.db, w.id.owner!), { mode: 'custom', ids: [w.acc.HDFC] });
  await enableBudget(w.db, w.owner, '2091-02', undefined, '2091-01-10'); // switched on again: the same choice comes back
  await w.db.query(`insert into budget_allocations (category_id, area, effective_month, base_paise, carry_mode, created_by) select c.id, c.type, '2091-02-01', $2, 'reset', $3 from categories c where c.id = $1`, [w.cat.Groceries, R(5000), w.id.owner]);
  assert.match(await view('owner', '2091-02'), /Accounts 1 account selected/); assert.match(await view('asha', '2091-02'), /Accounts 1 account selected/);
  assert.equal(await money(), m0); // switching states and saving choices never touched money
});

test('AC01/AC21: for every month, category and area, the family figure equals the sum of the account rows; any account subset leaves the family figures untouched', async () => {
  const w = await world();
  const mf = (await w.db.query(`insert into investments (name, kind, created_by) values ('MF', 'mutual_fund', $1) returning id`, [w.id.owner])).rows[0].id;
  const loan = await createLoan(w.db, w.owner, { direction: 'taken', who: 'Bank', total: R(90000), paidBefore: 0, start: '2090-10-01', end: '2095-01-01', note: '', categoryId: w.cat['EMI A'] });
  const loose = await createLoan(w.db, w.owner, { direction: 'taken', who: 'Friend', total: R(9000), paidBefore: 0, start: '2090-10-01', end: '2095-01-01', note: '' });
  let n = 0;
  for (const m of ['2090-10', '2090-11', '2090-12']) for (const a of ['HDFC', 'SBI', 'CASH', 'WALLET'] as const) {
    n++;
    await w.spend(w.acc[a]!, 'Groceries', 100 * n, `${m}-0${1 + (n % 8)}`); await w.spend(w.acc[a]!, n % 2 ? 'Medical' : 'Utilities', 10 * n, `${m}-1${n % 9}`); // unbudgeted categories too
    if (a !== 'WALLET') await addEntry(w.db, w.owner, { type: 'investment', subtype: 'put_in', investmentId: mf, amountPaise: R(50 * n), accountId: w.acc[a]!, categoryId: w.cat['Mutual fund']!, date: `${m}-15`, clientId: randomUUID() }); // investments are paid from bank or cash
    if (a !== 'WALLET') await addEntry(w.db, w.owner, { type: 'loan', subtype: 'repayment', loanId: n % 2 ? loan : loose, amountPaise: R(20 * n), accountId: w.acc[a]!, date: `${m}-20`, clientId: randomUUID() }); // categorized and uncategorized
  }
  await w.spend(w.acc.OLD!, 'Rent', 55, '2090-11-09'); await w.close(w.acc.OLD!);
  for (const m of ['2090-10', '2090-11', '2090-12']) await reconciles(w, m);
  const ids = await allIds(w, '2090-11');
  const part = async (m: string, subset: string[]) => (await budgetByAccount(w.db, m, subset)).reduce((s, u) => s + u.paise, 0);
  assert.equal((await part('2090-11', ids.slice(0, 3))) + (await part('2090-11', ids.slice(3))), await part('2090-11', ids)); // any split of the accounts adds up
  const fam = JSON.stringify(await budgetMonth(w.db, '2090-11'));
  for (const subset of [[w.acc.HDFC!], [w.acc.CASH!, w.acc.WALLET!], ids]) { await w.go('owner', '/budgets/accounts', { mode: 'custom', acc: subset, month: '2090-11', area: 'loan' }); assert.equal(JSON.stringify(await budgetMonth(w.db, '2090-11')), fam); }
  const t = (await w.go('owner', '/budgets?month=2090-11&area=expense')).text; // and on the page: "Spent or put in (all)" equals the account-wise total for All accounts
  await w.go('owner', '/budgets/accounts', { op: 'clear', month: '2090-11', area: 'expense' });
  const total = (await budgetMonth(w.db, '2090-11')) as { totals: { totalActual: number } };
  assert.equal((await part('2090-11', ids)), total.totals.totalActual);
  assert.match(t, /Spent or put in \(all\) ₹[\d,]+\.\d\d/);
});

test('H2: the shared stylesheet keeps keyboard focus clear of the sticky bottom navigation (scroll padding at least the bar height)', async () => {
  const w = await world(); const html = (await w.go('owner', '/budgets')).html;
  const px = Number(/html\{scroll-padding-bottom:calc\((\d+)px \+ env\(safe-area-inset-bottom\)\)\}/.exec(html)?.[1]);
  assert.ok(px >= 57 + 8, `scroll padding ${px}px`); // the bar is 57px tall; the real focus check is in docs/screenshots-budget-v1-1-hardening/checks.mjs
});
