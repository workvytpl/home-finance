// Budget V1.1: account-wise utilization. Calculation, who may analyze what, saved selection, drill-down, through the services and real HTTP.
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
import { budgetMonth, pctBp } from '../src/budgets.ts';
import { homeBudget } from '../src/budget_screens.ts';
import { analyzable, budgetByAccount, clearSelection, loadSaved, myOwn, parseSaved, resolveSelection, saveSelection } from '../src/budget_accounts.ts';
import type { Db } from '../src/db.ts';

let pool: TestDb, server: Server, base: string, db: Db, db2: Db, fam: string, fam2: string;
const T = today(), M = T.slice(0, 7);
const R = (n: number) => n * 100;
const id: Record<string, string> = {}, acc: Record<string, string> = {}, cat: Record<string, string> = {}, sid: Record<string, string> = {};
const owner = (): Actor => ({ memberId: id.owner!, isAdmin: true });
const asha = (): Actor => ({ memberId: id.asha!, isAdmin: false });
const ravi = (): Actor => ({ memberId: id.ravi!, isAdmin: false });
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const go = async (who: string, url: string, body?: Record<string, string | string[]>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(body ?? {})) for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? p : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  const out = await r.text(); return { status: r.status, html: out, text: txt(out), loc: r.headers.get('location') };
};
const spend = (account: string, name: string, rupees: number, date = T) => addEntry(db, owner(), { type: 'expense', amountPaise: R(rupees), accountId: account, categoryId: cat[name]!, date, clientId: randomUUID() });

async function session(userId: string, family: string): Promise<string> {
  const s = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(s), userId, family]);
  return s;
}

before(async () => {
  pool = await testPool();
  const mk = async (name: string) => {
    const f = (await pool.owner.query(`insert into families (name) values ($1) returning id`, [name])).rows[0].id;
    await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [f]);
    return f as string;
  };
  fam = await mk('A'); fam2 = await mk('B');
  db = pool.inFamily(fam); db2 = pool.inFamily(fam2);
  id.owner = await createMember(db, 'Owner', true); id.asha = await createMember(db, 'Asha', false); id.ravi = await createMember(db, 'Ravi', false);
  id.owner2 = await createMember(db2, 'Owner2', true); id.asha2 = await createMember(db2, 'Asha', false);
  const bank = async (d: Db, name: string, extra = '') => (await d.query(`insert into accounts (name, kind, opening_balance_paise, opening_date ${extra ? ', status' : ''}) values ($1, 'bank', 90000000000000, '2026-01-01' ${extra ? `, '${extra}'` : ''}) returning id`, [name])).rows[0].id as string;
  for (const n of ['HDFC', 'SBI', 'ICICI']) acc[n] = await bank(db, n);
  acc.OLD = await bank(db, 'OLD');
  acc.NOSPEND = await bank(db, 'NOSPEND');
  acc.B1 = await bank(db2, 'OtherFamilyBank');
  acc.WALLET = (await db.query(`select id from accounts where kind = 'wallet' and member_id = $1`, [id.asha])).rows[0].id; // createMember made it
  await db.query(`update accounts set name = 'Asha wallet' where id = $1`, [acc.WALLET]);
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view'), ($3, $4, 'add')`, [id.asha, acc.HDFC, id.ravi, acc.SBI]);
  await db.query(`insert into categories (type, name) values ('loan', 'Home loan'), ('expense', 'Entertainment') on conflict do nothing`);
  for (const c of (await db.query('select id, name from categories')).rows) cat[c.name] = c.id;
  // budget on from this month: Groceries 15,000, Fuel 10,000, Mutual fund (investment) 20,000, Home loan 20,000. Medical, Utilities, Entertainment and Rent stay unbudgeted.
  await pool.owner.query('insert into budget_periods (family_id, start_month, created_by) values ($1, $2, $3)', [fam, `${M}-01`, id.owner]);
  cat['Mutual fund'] = (await db.query(`select id from categories where name = 'Mutual fund'`)).rows[0].id;
  for (const [n, r] of [['Groceries', 15000], ['Fuel', 10000], ['Mutual fund', 20000], ['Home loan', 20000]] as const)
    await pool.owner.query(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, created_by) select $1, c.id, c.type, $3, $4, $5 from categories c where c.id = $2`, [fam, cat[n], `${M}-01`, R(r), id.owner]);

  await spend(acc.HDFC!, 'Groceries', 4000); await spend(acc.SBI!, 'Groceries', 2000); await spend(acc.ICICI!, 'Groceries', 6000);
  const voided = await spend(acc.HDFC!, 'Groceries', 999); await voidEntry(db, owner(), voided.id); // a voided entry never counts
  await spend(acc.HDFC!, 'Fuel', 600); await spend(acc.ICICI!, 'Medical', 800); await spend(acc.HDFC!, 'Medical', 200);
  await spend(acc.WALLET!, 'Utilities', 100);
  await spend(acc.OLD!, 'Rent', 500);
  await pool.owner.query(`update accounts set status = 'closed' where id in ($1, $2)`, [acc.OLD, acc.NOSPEND]);
  const inv = (await db.query(`insert into investments (name, kind, created_by) values ('MF', 'mutual_fund', $1) returning id`, [id.owner])).rows[0].id;
  await addEntry(db, owner(), { type: 'investment', subtype: 'put_in', investmentId: inv, amountPaise: R(10000), accountId: acc.HDFC!, categoryId: cat['Mutual fund']!, date: T, clientId: randomUUID() });
  await addEntry(db, owner(), { type: 'investment', subtype: 'take_out', investmentId: inv, amountPaise: R(3000), accountId: acc.HDFC!, categoryId: cat['Mutual fund']!, date: T, clientId: randomUUID() }); // not counted
  const taken = await createLoan(db, owner(), { direction: 'taken', who: 'Bank', total: R(500000), paidBefore: 0, start: T, end: '2099-01-01', note: '', categoryId: cat['Home loan'] });
  const loose = await createLoan(db, owner(), { direction: 'taken', who: 'Friend', total: R(50000), paidBefore: 0, start: T, end: '2099-01-01', note: '' }); // no category
  const given = await createLoan(db, owner(), { direction: 'given', who: 'Cousin', total: R(50000), paidBefore: 0, start: T, end: '2099-01-01', note: '' });
  const loan = (l: string, sub: 'disburse' | 'repayment', rupees: number, a: string) => addEntry(db, owner(), { type: 'loan', subtype: sub, loanId: l, amountPaise: R(rupees), accountId: a, date: T, clientId: randomUUID() });
  await loan(taken, 'repayment', 15000, acc.SBI!); await loan(taken, 'disburse', 50000, acc.SBI!); await loan(loose, 'repayment', 200, acc.ICICI!); // disbursement and loans given never count
  await loan(given, 'disburse', 7000, acc.SBI!); await loan(given, 'repayment', 100, acc.SBI!);
  await addEntry(db, owner(), { type: 'transfer', amountPaise: R(5000), accountId: acc.HDFC!, toAccountId: acc.SBI!, date: T, clientId: randomUUID() });
  await addEntry(db, owner(), { type: 'income', amountPaise: R(90000), accountId: acc.HDFC!, categoryId: cat.Salary!, date: T, clientId: randomUUID() });

  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  const user = async (n: string, mem: string) => (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${n}@x.test`, fam])).rows[0].id as string;
  for (const n of ['owner', 'asha', 'ravi']) {
    const u = await user(n, id[n]!);
    await pool.owner.query('update members set user_id = $1 where id = $2', [u, id[n]]);
    sid[n] = await session(u, fam);
    if (n === 'asha') { await pool.owner.query('update members set user_id = $1 where id = $2', [u, id.asha2]); sid.asha2 = await session(u, fam2); }
    if (n === 'owner') sid.owner2 = await session(u, fam); // a second login of the same person
  }
});
after(async () => { server.close(); await pool.end(); });

const family = async () => { const m = await budgetMonth(db, M); assert.equal(m.state, 'on'); return m.state === 'on' ? m : (undefined as never); };
const sumFor = (uses: Awaited<ReturnType<typeof budgetByAccount>>, area: string, c: string | null) => uses.filter((u) => u.area === area && u.categoryId === c).reduce((s, u) => s + u.paise, 0);

test('AT-04/05/08/09/10/11/24/26: account rows add up to the family figures, using the V1 rules (voided, take-outs, loan money and loans given never count)', async () => {
  const everyAccount = (await analyzable(db, owner())).map((a) => a.id);
  const uses = await budgetByAccount(db, M, everyAccount);
  const m = await family();
  for (const a of m.areas) {
    for (const l of a.lines) assert.equal(sumFor(uses, a.area, l.categoryId), l.actual, `${a.area} ${l.name}`);
    for (const u of a.unbudgeted) assert.equal(sumFor(uses, a.area, u.categoryId), u.actual, `${a.area} ${u.name}`);
  }
  assert.equal(uses.reduce((s, u) => s + u.paise, 0), m.totals.totalActual); // the account-wise summary reconciles with the family total
  const per = (a: string, area: string, c: string | null) => uses.filter((u) => u.accountId === acc[a] && u.area === area && u.categoryId === c).reduce((s, u) => s + u.paise, 0);
  assert.equal(per('HDFC', 'expense', cat.Groceries!), R(4000)); assert.equal(per('SBI', 'expense', cat.Groceries!), R(2000)); assert.equal(per('ICICI', 'expense', cat.Groceries!), R(6000)); // voided 999 is absent
  assert.equal(per('HDFC', 'investment', cat['Mutual fund']!), R(10000)); // put-in from HDFC; the 3,000 take-out is not utilization
  assert.equal(per('SBI', 'loan', cat['Home loan']!), R(15000)); // repayment from SBI; disbursement 50,000 and loans given are not counted
  assert.equal(per('ICICI', 'loan', null), R(200)); // a loan without a category stays "no category"
  assert.equal(per('OLD', 'expense', cat.Rent!), R(500)); // a closed account with spending is included
});

test('AT-04/06/07: the spec example. HDFC and SBI selected: 6,000 of 12,000 family used is 50%, the family figures and the 3,000 remaining do not move', async () => {
  const before = await family();
  const g = before.areas.find((a) => a.area === 'expense')!.lines.find((l) => l.name === 'Groceries')!;
  assert.deepEqual([g.effective, g.actual, g.remaining, g.pctBp], [R(15000), R(12000), R(3000), 8000]);
  const uses = await budgetByAccount(db, M, [acc.HDFC!, acc.SBI!]);
  const selected = sumFor(uses, 'expense', cat.Groceries!);
  assert.equal(selected, R(6000)); assert.equal(pctBp(selected, g.actual), 5000); // contribution = selected used ÷ family used (6,000 of 12,000), not of the 15,000 budget
  assert.deepEqual(await family(), before); // choosing accounts changes nothing about the family
  assert.equal(await budgetByAccount(db, M, []).then((x) => x.length), 0); // nothing selected, nothing read
});

test('who may analyze: owner everything incl. closed accounts with spending; member own wallet and View accounts; Add access and no access get nothing', async () => {
  const names = async (a: Actor) => (await analyzable(db, a)).map((x) => x.name).sort();
  assert.deepEqual(await names(owner()), ['Asha wallet', 'HDFC', 'ICICI', 'OLD', 'Owner wallet', 'Ravi wallet', 'SBI']); // NOSPEND is closed with no spending: not offered
  assert.deepEqual(await names(asha()), ['Asha wallet', 'HDFC']);
  assert.deepEqual(await names(ravi()), ['Ravi wallet']); // Add on SBI lets him enter entries, not analyze it; his own wallet is always his
  assert.ok((await analyzable(db, owner())).find((a) => a.name === 'OLD')!.closed);
});

test('closed accounts follow the selected month: offered where they have counted spending that month, not in a month without', async () => {
  const names = async (m?: string) => (await analyzable(db, owner(), m)).map((x) => x.name);
  assert.ok((await names(M)).includes('OLD')); // Rent 500 this month
  assert.ok(!(await names(addMonths(M, 1))).includes('OLD')); // closed, nothing counted next month
  assert.ok(!(await names(M)).includes('NOSPEND'));
  assert.ok((await names()).includes('OLD')); // no month given: any month
  assert.ok((await go('owner', `/budgets?month=${M}`)).text.includes('OLD Closed'));
  await assert.rejects(analyzable(db, owner(), '2026-13'), /valid month/);
});

test('"My accounts": own wallet plus allowed accounts the person has recorded a counted entry on, worked out live', async () => {
  const all = await analyzable(db, owner());
  assert.deepEqual([...await myOwn(db, owner(), all)].map((x) => x).sort(), [acc.HDFC, acc.SBI, acc.ICICI, acc.OLD, acc.WALLET, (await db.query("select id from accounts where kind = 'wallet' and member_id = $1", [id.owner])).rows[0].id].sort()); // the owner has a wallet of their own and entered all the counted entries
  assert.deepEqual([...await myOwn(db, asha(), await analyzable(db, asha()))], [acc.WALLET]); // wallet; she has made no entries
  assert.deepEqual([...await myOwn(db, ravi(), [])], []);
});

test('AT-13/14/15/19/20: modes resolve against what is allowed now, never wider, bad saved data is ignored', async () => {
  const ac = await analyzable(db, asha());
  assert.deepEqual(resolveSelection(null, ac, new Set()).mode, 'all');
  assert.deepEqual(resolveSelection({ mode: 'all', ids: [] }, ac, new Set()).ids.sort(), [acc.HDFC, acc.WALLET].sort());
  assert.deepEqual(resolveSelection({ mode: 'mine', ids: [] }, ac, new Set([acc.WALLET!])).ids, [acc.WALLET]);
  const c = resolveSelection({ mode: 'custom', ids: [acc.HDFC!, acc.SBI!, acc.B1!] }, ac, new Set()); // SBI (no View) and another family's account are dropped
  assert.deepEqual([c.mode, c.ids, c.pruned], ['custom', [acc.HDFC], true]);
  const e = resolveSelection({ mode: 'custom', ids: [acc.SBI!] }, ac, new Set()); // nothing left: back to All, flagged
  assert.deepEqual([e.mode, e.pruned, e.ids.length], ['all', true, 2]);
  assert.equal(resolveSelection({ mode: 'all', ids: [] }, [], new Set()).ids.length, 0); // no eligible accounts
  for (const bad of [null, 5, 'x', {}, { mode: 'custom' }, { mode: 'custom', accounts: 'a' }, { mode: 'root' }]) assert.equal(parseSaved(bad), null);
  assert.deepEqual(parseSaved({ mode: 'custom', accounts: [acc.HDFC, 'not-a-uuid', 7] }), { mode: 'custom', ids: [acc.HDFC] });
});

test('AT-16/18/20/21: saving is checked, stays with that person in that family, and survives a new login', async () => {
  const ac = await analyzable(db, asha());
  for (const bad of [{ mode: 'custom', ids: [] }, { mode: 'custom', ids: [acc.SBI!] }, { mode: 'custom', ids: [acc.B1!] }, { mode: 'custom', ids: ['nope'] }, { mode: 'custom', ids: [acc.HDFC!, acc.ICICI!] },
    { mode: 'weird', ids: [] }, { mode: 'custom', ids: Array.from({ length: 201 }, () => randomUUID()) }])
    await assert.rejects(saveSelection(db, asha(), bad, ac), /Choose/, JSON.stringify(bad).slice(0, 60));
  assert.equal(await loadSaved(db, id.asha!), null); // nothing was written by the refusals
  await saveSelection(db, asha(), { mode: 'custom', ids: [acc.HDFC!, acc.HDFC!] }, ac);
  assert.deepEqual(await loadSaved(db, id.asha!), { mode: 'custom', ids: [acc.HDFC] });
  assert.equal(await loadSaved(db, id.owner!), null); // another person
  assert.equal(await loadSaved(db2, id.asha2!), null); // the same person in the other family
  await saveSelection(db, owner(), { mode: 'mine', ids: [] }, await analyzable(db, owner()));
  assert.deepEqual(await loadSaved(db, id.owner!), { mode: 'mine', ids: [] });
  await clearSelection(db, owner()); assert.equal(await loadSaved(db, id.owner!), null);
  await pool.owner.query(`delete from account_access where member_id = $1 and account_id = $2`, [id.asha, acc.HDFC]); // permission revoked after saving
  const now = resolveSelection(await loadSaved(db, id.asha!), await analyzable(db, asha()), new Set());
  assert.deepEqual([now.mode, now.ids], ['all', [acc.WALLET]]); // dropped at once, never shown
  await pool.owner.query(`insert into account_access (family_id, member_id, account_id, role) values ($1, $2, $3, 'view')`, [fam, id.asha, acc.HDFC]);
  await clearSelection(db, asha());
});

test('AT-37: the number of queries does not grow with accounts or categories', async () => {
  let n = 0;
  const counting: Db = { query: (...a) => { n++; return db.query(...a); }, connect: () => db.connect() };
  const run = async () => { n = 0; const ac = await analyzable(counting, owner()); await budgetByAccount(counting, M, ac.map((a) => a.id)); return n; };
  const few = await run();
  for (let i = 0; i < 12; i++) { const a = (await db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, 'bank', 1000000000, '2026-01-01') returning id`, [`Extra ${i}`])).rows[0].id; await spend(a, 'Tax', 1); }
  assert.equal(await run(), few);
  assert.ok(few <= 4, `queries: ${few}`);
});

test('AT-01/03/13/15/16/17/06/07: owner page. All accounts by default; choose two; the family figures stay; the choice stays across months, areas and a new login', async () => {
  const p0 = (await go('owner', `/budgets?month=${M}`)).text;
  assert.match((await go('owner', `/budgets?month=${M}`)).html, /<form method="post" action="\/budgets\/accounts"><input type="hidden" name="_csrf" value="[\w-]+">/); // account selector form (Apply, Select all, Clear selection) carries the CSRF token
  assert.match(p0, /Accounts All accounts/); assert.match(p0, /Account-wise utilization/);
  assert.match(p0, /Groceries ₹12,000\.00 of ₹15,000\.00 Left ₹3,000\.00 · 80% used/); assert.match(p0, /Selected accounts ₹12,000\.00 100% of the family's spending in this category/);
  const r = await go('owner', '/budgets/accounts', { mode: 'custom', acc: [acc.HDFC!, acc.SBI!], month: M, area: 'expense' });
  assert.equal(r.status, 302); assert.equal(r.loc, `/budgets?month=${M}&area=expense`);
  const p1 = (await go('owner', r.loc!)).text;
  assert.match(p1, /Accounts 2 accounts selected/);
  assert.match(p1, /Groceries ₹12,000\.00 of ₹15,000\.00 Left ₹3,000\.00 · 80% used/); // family figures identical
  assert.match(p1, /Selected accounts ₹6,000\.00 50% of the family's spending in this category/);
  assert.doesNotMatch(p1, /Left ₹9,000/); assert.doesNotMatch(p1, /Over by ₹9,000/);
  assert.match(p1, /Fuel ₹600\.00 of ₹10,000\.00/);
  const other = (await go('owner', `/budgets?month=${addMonths(M, 1)}&area=loan`)).text; // another month and area: the choice is kept
  assert.match(other, /Accounts 2 accounts selected/);
  const again = (await go('owner2', `/budgets?month=${M}&area=investment`)).text; // a fresh login of the same person
  assert.match(again, /Accounts 2 accounts selected/); assert.match(again, /Mutual fund ₹10,000\.00 of ₹20,000\.00/);
  assert.match(again, /Selected accounts ₹10,000\.00 100% of the family's spending in this category/);
  const loans = (await go('owner', `/budgets?month=${M}&area=loan`)).text;
  assert.match(loans, /Home loan ₹15,000\.00 of ₹20,000\.00/); assert.match(loans, /Selected accounts ₹15,000\.00 100% of the family's spending in this category/); // from SBI
  assert.match(loans, /Loan repayments \(no category\) ₹200\.00/); // ICICI is not selected: no selected-accounts line for it
  const summary = (await go('owner', `/budgets?month=${M}`)).text;
  assert.match(summary, /Account-wise utilization .*2 accounts/);
  assert.match(summary, /HDFC .*Expenses ₹4,800\.00 Investments ₹10,000\.00 Loan repayments ₹0\.00/); // all three areas, whatever tab is open
  assert.match(summary, /SBI .*Expenses ₹2,000\.00 Investments ₹0\.00 Loan repayments ₹15,000\.00/);
});

test('AT-11/28/29: unbudgeted categories and zero or empty cases show no invalid percentages', async () => {
  await go('owner', '/budgets/accounts', { mode: 'all', month: M, area: 'expense' });
  const t = (await go('owner', `/budgets?month=${M}&area=expense`)).text;
  assert.match(t, /Medical ₹1,000\.00 Not budgeted/); assert.match(t, /Selected accounts ₹1,000\.00 Not budgeted, so no percentage/);
  await go('owner', '/budgets/accounts', { mode: 'mine', month: M, area: 'expense' });
  assert.match((await go('owner', `/budgets?month=${M}`)).text, /Accounts My accounts/);
  await go('owner', '/budgets/accounts', { mode: 'custom', acc: [acc.OLD!], month: M, area: 'expense' }); // a closed account with spending is selectable
  const z = (await go('owner', `/budgets?month=${M}&area=expense`)).text;
  assert.match(z, /OLD Closed/); assert.match(z, /Rent ₹500\.00 Not budgeted/);
  assert.match(z, /Fuel ₹600\.00 of ₹10,000\.00 Left ₹9,400\.00 · 6% used Selected accounts ₹0\.00 Nothing from the selected accounts/);
  const bad = await go('owner', '/budgets/accounts', { mode: 'custom', month: M, area: 'expense' }); // nothing ticked: refused, old choice kept
  assert.equal(bad.status, 302);
  assert.match((await go('owner', `/budgets?month=${M}`)).text, /Accounts 1 account selected/);
  await go('owner', '/budgets/accounts', { op: 'clear', month: M, area: 'expense' });
  assert.match((await go('owner', `/budgets?month=${M}`)).text, /Accounts All accounts/);
});

test('AT-02/20/21/38: a member sees only accounts she may analyze, in the page and in what she sends; family totals stay visible', async () => {
  const r = await go('asha', `/budgets?month=${M}`);
  assert.match(r.text, /Asha wallet/); assert.match(r.text, /HDFC/);
  for (const secret of ['SBI', 'ICICI', 'OLD', 'NOSPEND', 'OtherFamilyBank', acc.SBI!, acc.ICICI!, acc.B1!]) assert.ok(!r.html.includes(secret), `leaks ${secret}`);
  assert.match(r.text, /Groceries ₹12,000\.00 of ₹15,000\.00 Left ₹3,000\.00/); // consolidated figures include accounts she cannot see
  assert.match(r.text, /Selected accounts ₹4,000\.00 33.3% of the family's spending in this category/); // HDFC only (and her wallet has none in Groceries)
  for (const bad of [[acc.SBI!], [acc.B1!], ['x']]) {
    await go('asha', '/budgets/accounts', { mode: 'custom', acc: bad, month: M, area: 'expense' });
    assert.equal(await loadSaved(db, id.asha!), null, `refused ${bad}`);
  }
  await go('asha', '/budgets/accounts', { mode: 'custom', acc: [acc.WALLET!], month: M, area: 'expense' });
  const w = await go('asha', `/budgets?month=${M}&area=expense`);
  assert.match(w.text, /Accounts 1 account selected/); assert.match(w.text, /Utilities ₹100\.00 Not budgeted/); assert.match(w.text, /Selected accounts ₹100\.00/);
  await clearSelection(db, asha());
});

test('AT-02/38: a member with Add access only gets family totals and sees no bank account names (only her own wallet)', async () => {
  const r = await go('ravi', `/budgets?month=${M}`);
  assert.match(r.text, /Groceries ₹12,000\.00 of ₹15,000\.00 Left ₹3,000\.00/);
  for (const secret of ['HDFC', 'SBI', 'ICICI', 'Asha wallet', 'Owner wallet', 'OLD']) assert.ok(!r.html.includes(secret), `shows ${secret}`);
  assert.match(r.text, /Ravi wallet/); assert.match(r.text, /Selected accounts ₹0\.00/); // Add on SBI is for entering entries; his analysis is his own wallet only
  await go('ravi', '/budgets/accounts', { mode: 'custom', acc: [acc.SBI!], month: M, area: 'expense' });
  assert.equal(await loadSaved(db, id.ravi!), null);
  const area = (await go('ravi', `/budgets?month=${M}&area=<x>`)).text; // a bad area is ignored
  assert.match(area, /Groceries/);
});

test('AT-22/23/39: drill-down shows exactly the counted entries for the account, area and category, with a way back', async () => {
  const q = (who: string, p: string) => go(who, `/entries?month=${M}&${p}`);
  const g = await q('owner', `account=${acc.HDFC}&budget=expense&category=${cat.Groceries}`);
  assert.match(g.text, /Showing entries the budget counts: Expenses · Groceries/); assert.match(g.text, /-₹4,000\.00/);
  assert.doesNotMatch(g.text, /999|₹2,000\.00|₹600\.00/); // voided, other accounts and other categories
  assert.match(g.html, new RegExp(`href="/budgets\\?month=${M}&#38;area=expense"|href="/budgets\\?month=${M}&area=expense"`)); // back to the same month and area
  const l = await q('owner', `account=${acc.SBI}&budget=loan&category=${cat['Home loan']}`);
  assert.match(l.text, /-₹15,000\.00/); assert.doesNotMatch(l.text, /₹50,000\.00|₹7,000\.00|₹100\.00/); // disbursement and loans given never appear
  const i = await q('owner', `account=${acc.HDFC}&budget=investment`);
  assert.match(i.text, /-₹10,000\.00/); assert.doesNotMatch(i.text, /₹3,000\.00|₹90,000\.00|₹5,000\.00/); // take-out, income and transfer are not counted
  const none = await q('owner', `account=${acc.ICICI}&budget=loan&category=none`);
  assert.match(none.text, /no category/); assert.match(none.text, /-₹200\.00/);
  const all = await q('owner', `account=${acc.HDFC}&budget=all`);
  assert.match(all.text, /-₹4,000\.00/); assert.match(all.text, /-₹10,000\.00/); assert.match(all.text, /-₹600\.00/);
  const tamper = await q('owner', `budget=zzz&category=%27%20or%201=1`); // ignored: plain Entries
  assert.equal(tamper.status, 200); assert.doesNotMatch(tamper.text, /Showing entries the budget counts/);
  // existing permissions stay: Asha has no role on SBI, so its entries never show up for her even with the filter in the address
  const a = await q('asha', `account=${acc.SBI}&budget=all`);
  assert.doesNotMatch(a.text, /SBI|₹2,000\.00|₹15,000\.00/);
  const own = await q('asha', `account=${acc.HDFC}&budget=expense&category=${cat.Groceries}`);
  assert.match(own.text, /-₹4,000\.00/); // she has View on HDFC: the list adds up to the figure she saw
  const other = await q('asha2', `account=${acc.HDFC}&budget=all`); // her login in the other family cannot reach this family's account
  assert.doesNotMatch(other.text, /HDFC|₹4,000\.00/);
});

test('AT-30/31/32: Home and the family figures do not depend on any saved selection', async () => {
  const before = (await homeBudget(db, M)).toString();
  await saveSelection(db, owner(), { mode: 'custom', ids: [acc.ICICI!] }, await analyzable(db, owner()));
  assert.equal((await homeBudget(db, M)).toString(), before);
  assert.ok(!(await go('owner', '/')).html.includes('Account-wise'));
  await clearSelection(db, owner());
});
