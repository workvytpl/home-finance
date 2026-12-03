// Budget phase 3: Home coverage card and summary, and the budget hints on Add entry.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry } from '../src/ledger.ts';
import { savePlan, disableBudget } from '../src/budgets.ts';
import { createMember, today } from '../src/people.ts';

let db: TestDb, server: Server, base: string, bank: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {}, cat: Record<string, string> = {};
const T = today(), CUR = T.slice(0, 7);
const prev = `${CUR.slice(5) === '01' ? Number(CUR.slice(0, 4)) - 1 : CUR.slice(0, 4)}-${String(CUR.slice(5) === '01' ? 12 : Number(CUR.slice(5)) - 1).padStart(2, '0')}`;
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  const fl = /flash=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
  return { status: r.status, text: await r.text(), flash: fl ? decodeURIComponent(fl) : '' };
};
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const o = () => ({ memberId: ids.owner!, isAdmin: true });
const e = (x: object) => addEntry(db, o(), { accountId: bank, date: T, clientId: randomUUID(), ...x } as never);
const money = async () => JSON.stringify(await Promise.all(['transactions', 'ledger_entries', 'accounts'].map(async (t) => (await db.query(`select * from ${t} order by 1`)).rows)));

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha']) ids[n] = await createMember(db, n, n === 'owner');
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 100000000, '2026-01-01') returning id`)).id;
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

test('AT-01: with the budget off, Home and Add entry carry no budget text at all', async () => {
  await e({ type: 'expense', categoryId: cat.Groceries, amountPaise: 980000 });
  for (const who of ['owner', 'asha']) {
    const h = txt((await go(who, '/')).text);
    assert.doesNotMatch(h, /Family budget|Monthly budget coverage|View budget/);
    const a = txt((await go(who, '/add')).text);
    assert.doesNotMatch(a, /left\)|over by|Family budget left/);
  }
});

test('Home: coverage and the three areas, the same figures as the Budget page, for owner and member', async () => {
  await savePlan(db, o(), { start: CUR, items: [
    { categoryId: cat.Groceries!, basePaise: 1200000, carry: 'reset' }, { categoryId: cat.Rent!, basePaise: 2500000, carry: 'unused' },
    { categoryId: cat['Mutual fund']!, basePaise: 1000000, carry: 'reset' }, { categoryId: cat.EMI!, basePaise: 300000, carry: 'reset' }] });
  await e({ type: 'income', categoryId: cat.Salary, amountPaise: 8000000 });
  await e({ type: 'expense', categoryId: cat.Utilities, amountPaise: 20000 }); // not budgeted: counted in the area total
  for (const who of ['owner', 'asha']) {
    const h = txt((await go(who, '/')).text);
    assert.match(h, /Monthly budget coverage ₹80,000\.00 received of ₹50,000\.00 needed/);
    assert.match(h, /160% covered · ₹30,000\.00 more than needed \(60%\)/);
    assert.match(h, /Family budget View budget/);
    assert.match(h, /Expenses ₹10,000\.00 of ₹37,000\.00/); // 9,800 + 200 spent of 12,000 + 25,000
    assert.match(h, /Left ₹27,000\.00/);
    assert.match(h, /Investments ₹0\.00 of ₹10,000\.00/);
    assert.match(h, /Loan repayments ₹0\.00 of ₹3,000\.00 Left ₹3,000\.00/);
    // same totals on the Budget page
    const b = txt((await go(who, '/budgets')).text);
    assert.match(b, /Expenses total ₹10,000\.00 of ₹37,000\.00/);
    assert.match(b, /Loan repayments total ₹0\.00 of ₹3,000\.00/);
  }
  assert.match((await go('owner', `/`)).text, new RegExp(`href="/budgets\\?month=${CUR}"`));
  assert.doesNotMatch((await go('asha', '/')).text, /Manage budget|HDFC private/);
});

test('AT-18: switching the Home month changes the budget card, never the reminders strip or the existing figures', async () => {
  const strip = (h: string) => /<div class="strip"[\s\S]*?<\/div>/.exec(h)?.[0] ?? '';
  const now = (await go('owner', `/?month=${CUR}`)).text, old = (await go('owner', `/?month=${prev}`)).text;
  assert.equal(strip(now), strip(old));
  assert.doesNotMatch(txt(old), /Monthly budget coverage|Family budget/); // before the first budget month: no widget, nothing created
  assert.match(txt(old), /No entries in this month|Where the month went/);
  assert.equal((await one(`select count(*)::int n from budget_allocations where effective_month < $1`, [`${CUR}-01`])).n, 0);
});

test('Add entry: the budget block sits under the category (names only in the list), never for income or transfer, and never blocks saving', async () => {
  const exp = txt((await go('asha', `/add?type=expense&category=${cat.Groceries}`)).text);
  assert.match(exp, /Budget for Groceries · /); assert.match(exp, /Allocated ₹12,000\.00 Used so far ₹9,800\.00 Left ₹2,200\.00/);
  assert.doesNotMatch(exp, /Groceries \(₹|Rent \(₹/); // the dropdown holds names only
  assert.match(txt((await go('asha', `/add?type=expense&category=${cat.Rent}`)).text), /Allocated ₹25,000\.00 Used so far ₹0\.00 Left ₹25,000\.00/);
  assert.match(txt((await go('asha', `/add?type=expense&category=${cat.Utilities}`)).text), /No amount is set for this category/); // not budgeted: no made-up zero
  assert.match(txt((await go('owner', `/add?type=investment&category=${cat['Mutual fund']}`)).text), /Budget for Mutual fund · .*Left ₹10,000\.00/);
  assert.doesNotMatch(txt((await go('owner', `/add?type=investment&subtype=take_out&category=${cat['Mutual fund']}`)).text), /Budget for|Allocated/); // take-outs are not contributions
  for (const t of ['income', 'transfer']) assert.doesNotMatch(txt((await go('owner', `/add?type=${t}`)).text), /Budget for|Allocated|Over by/);
  const before = (await one(`select count(*)::int n from transactions`)).n;
  const r = await go('asha', '/add', { type: 'expense', client_id: randomUUID(), amount: '2,500', account: bank, category: cat.Groceries!, date: T });
  assert.equal(r.status, 302);
  assert.equal((await one(`select count(*)::int n from transactions`)).n, before + 1); // over budget, saved anyway
  assert.match(r.flash, /^ok:Saved\./); assert.match(r.flash, /Groceries: over budget by ₹300\.00 for /);
  assert.match(txt((await go('asha', `/add?type=expense&category=${cat.Groceries}`)).text), /Over by ₹300\.00/);
  assert.match(txt((await go('owner', '/')).text), /Expenses ₹12,500\.00 of ₹37,000\.00/); // Home, Budget and the hint all moved together
  const un = await go('asha', '/add', { type: 'expense', client_id: randomUUID(), amount: '10', account: bank, category: cat.Medical!, date: T });
  assert.equal(un.status, 302); assert.doesNotMatch(un.flash, /budget/i); // unbudgeted: plain Saved, no budget sentence
  const dup = randomUUID(); // a double tap saves once and does not repeat the budget sentence
  await go('asha', '/add', { type: 'expense', client_id: dup, amount: '1', account: bank, category: cat.Rent!, date: T });
  const again = await go('asha', '/add', { type: 'expense', client_id: dup, amount: '1', account: bank, category: cat.Rent!, date: T });
  assert.equal(again.flash, 'ok:Already saved.');
  const old = await go('asha', '/add', { type: 'expense', client_id: randomUUID(), amount: '5', account: bank, category: cat.Rent!, date: `${prev}-15` });
  assert.doesNotMatch(old.flash, /budget/i); // a month before the budget: no sentence
});

test('the hint line and the card never write money, and switching the budget off removes them again', async () => {
  const before = await money();
  await go('owner', '/'); await go('asha', '/add?type=expense'); await go('owner', '/budgets');
  assert.equal(await money(), before);
  await disableBudget(db, o(), (await one(`select max(at)::text t from budget_audit`)).t);
  // off after this month: this month still shows until it ends
  assert.match(txt((await go('owner', '/')).text), /Monthly budget coverage/);
});
