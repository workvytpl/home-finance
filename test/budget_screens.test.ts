// Budget phase 2: owner setup screens, the Budget page and the loan category field, through real HTTP.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry } from '../src/ledger.ts';
import { createLoan } from '../src/loans.ts';
import { createMember, today } from '../src/people.ts';

let db: TestDb, server: Server, base: string, bank: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {}, cat: Record<string, string> = {};
const T = today(), CUR = T.slice(0, 7);
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  return { status: r.status, text: await r.text(), loc: r.headers.get('location') };
};
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const o = () => ({ memberId: ids.owner!, isAdmin: true });
const spend = (name: string, rupees: number) => addEntry(db, o(), { type: 'expense', amountPaise: rupees * 100, accountId: bank, categoryId: cat[name]!, date: T, clientId: randomUUID(), note: 'private note XYZ' });
const form = (extra: Record<string, string>, step = 'review', rev = '') => {
  const b: Record<string, string> = { step, rev, start: CUR };
  for (const n of ['Rent', 'Fuel', 'Mutual fund', 'EMI']) { b[`amt_${cat[n]}`] = ''; b[`carry_${cat[n]}`] = 'reset'; }
  return { ...b, ...extra };
};
const money = async () => JSON.stringify(await Promise.all(['transactions', 'ledger_entries', 'accounts', 'investments'].map(async (t) => (await db.query(`select * from ${t} order by 1`)).rows)));
const rev = async () => (/name="rev" value="([^"]*)"/.exec((await go('owner', '/budgets/settings')).text) ?? [])[1]!.replace(/&amp;/g, '&');
const counts = async () => (await one(`select (select count(*)::int from budget_allocations) a, (select count(*)::int from budget_audit) u, (select count(*)::int from budget_periods) p`));

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha']) ids[n] = await createMember(db, n, n === 'owner');
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Secret Savings 4412', 'bank', 100000000, '2026-01-01') returning id`)).id;
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [ids.asha, bank]);
  await db.query(`insert into categories (type, name) values ('loan', 'EMI'), ('expense', '<script>alert(1)</script>')`);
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

test('before setup: the owner is invited to set up, a member sees a neutral message, setup pages are owner only', async () => {
  const own = (await go('owner', '/budgets')).text, mem = (await go('asha', '/budgets')).text;
  assert.match(txt(own), /Budgeting is not set up/); assert.match(own, /href="\/budgets\/settings"/);
  assert.match(txt(mem), /owner has not set up a family budget/);
  assert.doesNotMatch(mem, /Set up budget|Manage budget/);
  for (const u of ['/budgets/settings', '/budgets/disable']) assert.equal((await go('asha', u)).status, 403, u);
  assert.equal((await go('asha', '/budgets/settings', form({}))).status, 403);
  assert.equal((await go('asha', '/budgets/disable', {})).status, 403);
  assert.deepEqual(await counts(), { a: 0, u: 0, p: 0 });
  const set = txt((await go('owner', '/budgets/settings')).text);
  assert.match(set, /Who sees what/); assert.match(set, /never see who paid or any notes. Account names and amounts appear only for accounts a person can already see/);
  assert.match(set, /First budget month/); assert.match(set, /Rent: monthly amount/); assert.match(set, /Mutual fund: monthly amount/); assert.match(set, /EMI: monthly amount/);
  assert.doesNotMatch(set, /Salary: monthly amount/); // income is not a planning area
  assert.match(set, /Loan repayments/); assert.match(set, /Carry unused money and overspending/);
  { const h = (await go('owner', '/budgets/settings')).text; assert.ok(h.includes('alert(1)') && !h.includes('<script>alert(1)')); } // names are escaped
});

test('review writes nothing; save writes the plan, the audit and the period in one go', async () => {
  const before = await money();
  const vals = { [`amt_${cat.Rent}`]: '10,000', [`carry_${cat.Rent}`]: 'unused', [`amt_${cat.Fuel}`]: '0', [`amt_${cat['Mutual fund']}`]: '5000', [`amt_${cat.EMI}`]: '3000.50' };
  const r = await go('owner', '/budgets/settings', form(vals));
  assert.equal(r.status, 200);
  const t = txt(r.text);
  for (const s of ['Review budget', 'Rent', '₹10,000.00', 'Carry unused money forward', 'Fuel', '₹0.00', 'Mutual fund', '₹5,000.00', 'EMI', '₹3,000.50', '₹18,000.50']) assert.ok(t.includes(s), s);
  assert.deepEqual(await counts(), { a: 0, u: 0, p: 0 }); // review is only a preview
  const bad = await go('owner', '/budgets/settings', form(vals, 'save', 'stale'));
  assert.equal(bad.status, 400); assert.match(txt(bad.text), /changed by someone else/);
  assert.match(bad.text, /value="10,000"/); // what was typed is kept
  assert.deepEqual(await counts(), { a: 0, u: 0, p: 0 });
  const ok = await go('owner', '/budgets/settings', form(vals, 'save'));
  assert.equal(ok.status, 302); assert.equal(ok.loc, '/budgets');
  assert.deepEqual(await counts(), { a: 4, u: 5, p: 1 }); // 4 amounts, enable + 4 changes
  assert.equal(Number((await one(`select base_paise from budget_allocations where category_id = $1`, [cat.EMI])).base_paise), 300050);
  assert.equal((await one(`select carry_mode from budget_allocations where category_id = $1`, [cat.Rent])).carry_mode, 'unused');
  assert.equal((await one(`select count(*)::int n from budget_audit where old_value::text like '%Secret%' or new_value::text like '%XYZ%'`)).n, 0);
  assert.equal(await money(), before); // setup never touches money
  // opening the form again shows what is saved; saving it unchanged changes nothing
  const again = (await go('owner', '/budgets/settings')).text;
  assert.match(again, /name="amt_[0-9a-f-]+" inputmode="decimal" autocomplete="off" value="10000"/);
  const rev = (/name="rev" value="([^"]*)"/.exec(again) ?? [])[1] ?? '';
  const same = await go('owner', '/budgets/settings', form({ [`amt_${cat.Rent}`]: '10000', [`carry_${cat.Rent}`]: 'unused', [`amt_${cat.Fuel}`]: '0', [`amt_${cat['Mutual fund']}`]: '5000', [`amt_${cat.EMI}`]: '3000.50' }, 'save', rev.replace(/&amp;/g, '&')));
  assert.equal(same.status, 302); assert.deepEqual(await counts(), { a: 4, u: 5, p: 1 });
});

test('the Budget page: figures, coverage, over budget, no percentage at zero, not budgeted', async () => {
  await spend('Rent', 7000); await spend('Fuel', 10); await spend('Utilities', 250); await spend('<script>alert(1)</script>', 5);
  await addEntry(db, o(), { type: 'income', amountPaise: 3600000, accountId: bank, categoryId: cat.Salary!, date: T, clientId: randomUUID() });
  const pageText = async (who: string) => txt((await go(who, '/budgets')).text);
  for (const who of ['owner', 'asha']) {
    const t = await pageText(who);
    assert.match(t, /₹36,000\.00 received of ₹18,000\.50 needed/);
    assert.match(t, /200% covered/); assert.match(t, /₹17,999\.50 more than needed \(100%\)/); // 36,000 against 18,000.50
    assert.match(t, /Rent ₹7,000\.00 of ₹10,000\.00 Left ₹3,000\.00 · 70% used/);
    assert.match(t, /Fuel ₹10\.00 of ₹0\.00 Over by ₹10\.00/); // a zero budget with spending: over, and no percent
    assert.match(t, /Over by ₹10\.00 (?:Selected accounts [^%]{0,400}?)?Rent/); // no percentage shown for Fuel (V1.1: a person who may analyze accounts also sees the selected-accounts line under the row, never a percentage of the zero budget)
    assert.match(t, /Utilities ₹250\.00 Not budgeted/); assert.match(t, /Includes ₹255\.00 in categories without a budget/);
    assert.match(t, /Monthly amounts ₹18,000\.50/); assert.match(t, /Total commitments used ₹7,265\.00/); assert.match(t, /It is not household spending/);
    assert.match(t, /Left ₹10,735\.50/);
    assert.match(t, /Mutual fund ₹0\.00 of ₹5,000\.00 Left ₹5,000\.00 · 0% used/);
    assert.match(t, /EMI ₹0\.00 of ₹3,000\.50/);
  }
  const mem = (await go('asha', '/budgets')).text;
  assert.doesNotMatch(mem, /Manage budget|Secret Savings|private note XYZ|owner@x/i); // sums only, nothing private, no edit control
  assert.match((await go('owner', '/budgets')).text, /Manage budget/);
  { const h = (await go('owner', '/budgets')).text; assert.ok(h.includes('alert(1)') && !h.includes('<script>alert(1)')); } // escaped (shown as not budgeted)
  assert.doesNotMatch(await pageText('owner'), /Over by[^]{0,5}-/);
  assert.match(await pageText('owner'), /Counts income only, not account balances or borrowed money/);
});

test('months outside the budget, bad months and future starts say what they are; nothing is back-filled', async () => {
  const prev = `${Number(CUR.slice(0, 4)) - 1}-${CUR.slice(5)}`;
  assert.match(txt((await go('owner', `/budgets?month=${prev}`)).text), /No budget in this month|The budget starts in/);
  assert.match(txt((await go('owner', '/budgets?month=nonsense')).text), /Monthly amounts/); // falls back to this month
  assert.equal(Number((await one(`select count(*)::int n from budget_allocations where effective_month < $1`, [`${CUR}-01`])).n), 0);
});

test('bad input shows the form again with the message and what was typed; nothing is saved', async () => {
  const c = await counts();
  for (const [v, msg] of [['-5', /cannot be negative/], ['abc', /Enter amounts like/], ['1,00,00,00,00,00,000', /Enter amounts like/]] as const) {
    const r = await go('owner', '/budgets/settings', form({ [`amt_${cat.Rent}`]: v }, 'save', await rev()));
    assert.equal(r.status, 400, v); assert.match(txt(r.text), msg); assert.ok(r.text.includes(`value="${v}"`), v);
  }
  const foreign = await go('owner', '/budgets/settings', form({ [`amt_${randomUUID()}`]: '5', [`carry_${randomUUID()}`]: 'reset' }, 'save', await rev()));
  assert.equal(foreign.status, 400);
  const hostile = randomUUID();
  const h = await go('owner', '/budgets/settings', form({ [`amt_${hostile}`]: '5', [`carry_${hostile}`]: 'reset' }, 'save', await rev()));
  assert.equal(h.status, 400); assert.match(txt(h.text), /Choose a category/);
  const x = await go('owner', '/budgets/settings', form({ [`carry_${cat.Rent}`]: 'weird' }, 'save', await rev()));
  assert.equal(x.status, 400);
  assert.deepEqual(await counts(), c);
});

test('loans: the category field on the new-loan form, shown on the loan, owner can change it, a member cannot', async () => {
  const f = (await go('asha', '/loans/new')).text;
  assert.match(f, /name="category"/); assert.match(txt(f), /Budget category/); assert.match(f, /<option value="">No category<\/option>/);
  const mk = async (extra: Record<string, string>) => go('asha', '/loans', { direction: 'taken', who: 'Bank X', total: '1,00,000', start: T, end: '2099-01-01', ...extra });
  const bad = await mk({ category: cat.Rent! });
  assert.match(bad.loc ?? '', /\/loans\/new/); assert.equal((await one(`select count(*)::int n from loans`)).n, 0); // an expense category is refused
  const ok = await mk({ category: cat.EMI! });
  const id = (ok.loc ?? '').split('/').pop()!;
  assert.equal((await one(`select category_id from loans where id = $1`, [id])).category_id, cat.EMI);
  assert.match(txt((await go('asha', ok.loc!)).text), /Budget category EMI/);
  assert.doesNotMatch((await go('asha', ok.loc!)).text, /href="\/loans\/[^"]+\/edit"/); // no edit link for a member
  const ver = async () => (await one(`select updated_at::text v from loans where id = $1`, [id])).v as string; // the form carries the loan's version
  await go('asha', `/loans/${id}/category`, { reason: "Test", category: '', v: await ver() }); // a member's attempt does nothing
  assert.equal((await one(`select category_id from loans where id = $1`, [id])).category_id, cat.EMI);
  assert.match((await go('owner', ok.loc!)).text, /href="\/loans\/[^"]+\/edit"/); // the owner changes the category from Edit loan
  await go('owner', `/loans/${id}/category`, { reason: "Test", category: '' }); // no version in the post: refused as stale
  assert.equal((await one(`select category_id from loans where id = $1`, [id])).category_id, cat.EMI);
  await go('owner', `/loans/${id}/category`, { reason: "Test", category: '', v: await ver() });
  assert.equal((await one(`select category_id from loans where id = $1`, [id])).category_id, null);
  assert.match(txt((await go('owner', ok.loc!)).text), /Budget category None/);
  await go('owner', `/loans/${id}/category`, { reason: "Test", category: cat.EMI!, v: await ver() });
  // the repayment now counts in the loan area
  await addEntry(db, o(), { type: 'loan', loanId: id, subtype: 'disburse', amountPaise: 10000000, accountId: bank, date: T, clientId: randomUUID() });
  await addEntry(db, o(), { type: 'loan', loanId: id, subtype: 'repayment', amountPaise: 150000, accountId: bank, date: T, clientId: randomUUID() });
  assert.match(txt((await go('asha', '/budgets')).text), /EMI ₹1,500\.00 of ₹3,000\.50 Left ₹1,500\.50/);
  const given = await createLoan(db, o(), { direction: 'given', who: 'Cousin', total: 500000, paidBefore: 0, start: T, end: '2099-01-01', note: '', categoryId: cat.EMI });
  await addEntry(db, o(), { type: 'loan', loanId: given, subtype: 'repayment', amountPaise: 100000, accountId: bank, date: T, clientId: randomUUID() }); // paid back to us
  assert.match(txt((await go('asha', '/budgets')).text), /EMI ₹1,500\.00 of/); // unchanged: loans given never count
  assert.doesNotMatch((await go('owner', `/loans/${given}`)).text, /Budget category/); // only loans taken have one
});

test('switching off: a confirmation first, then off after this month; the page says so and history stays', async () => {
  const c = await counts();
  const conf = txt((await go('owner', '/budgets/disable')).text);
  assert.match(conf, /stop after/); assert.match(conf, /nothing carried over/);
  assert.deepEqual(await counts(), c);
  assert.equal((await go('asha', '/budgets/disable', {})).status, 403);
  const stale = await go('owner', '/budgets/disable', { rev: 'old' });
  assert.equal(stale.status, 302); assert.equal((await one(`select count(*)::int n from budget_periods where end_month is null`)).n, 1); // stale form: not switched off
  const rev = (/name="rev" value="([^"]*)"/.exec((await go('owner', '/budgets/disable')).text) ?? [])[1]!.replace(/&amp;/g, '&');
  await go('owner', '/budgets/disable', { rev });
  assert.equal((await one(`select count(*)::int n from budget_periods where end_month is null`)).n, 0);
  assert.match(txt((await go('owner', '/budgets')).text), /Monthly amounts/); // this month is still there
  const next = `${CUR.slice(5) === '12' ? Number(CUR.slice(0, 4)) + 1 : CUR.slice(0, 4)}-${String(CUR.slice(5) === '12' ? 1 : Number(CUR.slice(5)) + 1).padStart(2, '0')}`;
  assert.match(txt((await go('owner', `/budgets?month=${next}`)).text), /No budget in this month/);
  assert.match(txt((await go('owner', '/budgets/settings')).text), /First budget month/); // can be set up again
  assert.equal((await go('owner', '/budgets/disable')).status, 302); // nothing to switch off
});

test('the menu: Budget for everyone, Budget settings for the owner only; the bottom bar still has five tabs', async () => {
  const own = (await go('owner', '/summary')).text, mem = (await go('asha', '/summary')).text;
  assert.match(own, /href="\/budgets"/); assert.match(own, /href="\/budgets\/settings"/);
  assert.match(mem, /href="\/budgets"/); assert.doesNotMatch(mem, /href="\/budgets\/settings"/);
  assert.equal((/<nav class="tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(own)?.[1].match(/<a /g) ?? []).length, 5);
});
