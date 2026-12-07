// Budget phase 4 hardening: escaping on every budget surface, double submit, no-JS pages, long history speed, largest amounts.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry } from '../src/ledger.ts';
import { createMember, today } from '../src/people.ts';
import { budgetMonth, enableBudget, setAllocation } from '../src/budgets.ts';

let db: TestDb, server: Server, base: string, bank: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {};
const T = today(), CUR = T.slice(0, 7), EVIL = '<img src=x onerror=alert(7)>';
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  return { status: r.status, text: await r.text() };
};
const o = () => ({ memberId: ids.owner!, isAdmin: true });
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha']) ids[n] = await createMember(db, n, n === 'owner');
  bank = (await db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Main', 'bank', 90000000000000, '2020-01-01') returning id`)).rows[0].id;
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [ids.asha, bank]);
  await db.query(`insert into categories (type, name) values ('expense', $1)`, [EVIL]);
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

test('a hostile category name is escaped on every budget surface for owner and member; budget pages need no script', async () => {
  const evil = (await db.query('select id from categories where name = $1', [EVIL])).rows[0].id;
  await enableBudget(db, o(), CUR);
  await setAllocation(db, o(), { categoryId: evil, effectiveMonth: CUR, basePaise: 100000 });
  await addEntry(db, o(), { type: 'expense', amountPaise: 150000, accountId: bank, categoryId: evil, date: T, clientId: randomUUID() });
  for (const who of ['owner', 'asha']) for (const url of ['/budgets', '/', '/add?type=expense', ...(who === 'owner' ? ['/budgets/settings'] : [])]) {
    const r = await go(who, url);
    assert.equal(r.status, 200, `${who} ${url}`);
    assert.ok(!r.text.includes(EVIL), `${who} ${url} leaks raw markup`);
    if (url !== '/') assert.ok(r.text.includes('&#60;img') || r.text.includes('&lt;img'), `${who} ${url} shows the name escaped`); // Home shows totals only
  }
  // No-JS fallback: budget pages add no script of their own beyond the shell's, and only the month picker's progressive onchange (with a no-script button); every action is a plain form post (exercised in budget_screens.test.ts).
  const shell = (await go('owner', '/accounts')).text.match(/<script/g)?.length ?? 0;
  for (const url of ['/budgets', '/budgets/settings', '/budgets/disable']) {
    const h = (await go('owner', url)).text;
    assert.equal(h.match(/<script/g)?.length ?? 0, shell, `${url} adds no script`);
    if (/\sonchange=/.test(h)) assert.match(h, /<noscript><button/, `${url}: the month picker keeps a button when scripts are off`);
    assert.doesNotMatch(h, /\son(click|submit|input)=/i, `${url} has no other inline handler`);
  }
});

test('double submit of the same save: the second is refused as out of date and nothing is written twice', async () => {
  const page = (await go('owner', '/budgets/settings')).text;
  const rev = (/name="rev" value="([^"]*)"/.exec(page) ?? [])[1]!.replace(/&amp;/g, '&');
  const amt = [...page.matchAll(/name="(amt_[0-9a-f-]{36})"/g)].map((m) => m[1]!);
  const carry = [...page.matchAll(/name="(carry_[0-9a-f-]{36})"/g)].map((m) => m[1]!);
  const body: Record<string, string> = { step: 'save', rev, start: CUR };
  amt.forEach((k) => (body[k] = '')); carry.forEach((k) => (body[k] = 'reset'));
  body[amt[0]!] = '1234';
  const n = async () => (await db.query('select count(*)::int c from budget_audit')).rows[0].c;
  const before = await n();
  const [a, b] = await Promise.all([go('owner', '/budgets/settings', body), go('owner', '/budgets/settings', body)]);
  const after = await n();
  assert.equal(after - before, 1, 'exactly one save audited');
  assert.ok([a, b].some((r) => /changed by someone else/.test(txt(r.text)) || r.status === 302 || r.status === 303), 'one succeeds');
});

test('five years of history and ~1,800 entries: a month still computes in under 2 seconds, and the largest amounts add exactly', async () => {
  const id = (await db.owner.query(`insert into families (name) values ('Long') returning id`)).rows[0].id;
  await db.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [id]);
  const f = db.inFamily(id), ow = { memberId: await createMember(f, 'Own', true), isAdmin: true };
  const acct = (await f.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Big', 'bank', 90000000000000, '2020-01-01') returning id`)).rows[0].id;
  const cats = (await f.query(`select id from categories where type = 'expense' order by name limit 10`)).rows.map((r) => r.id as string);

  await db.owner.query('insert into budget_periods (family_id, start_month, created_by) values ($1, $2, $3)', [id, '2090-01-01', ow.memberId]);
  for (const c of cats) await db.owner.query(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, carry_mode, created_by) values ($1, $2, 'expense', '2090-01-01', 100000, 'unused_overspend', $3)`, [id, c, ow.memberId]);
  const jobs: Promise<unknown>[] = [];
  for (let m = 0; m < 60; m++) for (let k = 0; k < 30; k++) {
    const d = `${2090 + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}-${String((k % 27) + 1).padStart(2, '0')}`;
    jobs.push(addEntry(f, ow, { type: 'expense', amountPaise: 9_999_999_999 + k, accountId: acct, categoryId: cats[k % cats.length]!, date: d, clientId: randomUUID() }));
    if (jobs.length === 25) await Promise.all(jobs.splice(0));
  }
  await Promise.all(jobs);
  const t0 = Date.now();
  const m = await budgetMonth(f, '2094-12');
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  assert.equal(m.state, 'on');
  if (m.state === 'on') assert.equal(m.areas.find((x) => x.area === 'expense')!.totals.budgetedActual, 30 * 9_999_999_999 + 435); // exact integer paise, no float drift
});

test('AT-03/AT-05/AT-22: three planning areas only, a base edit leaves earlier months as they were, and no notification is ever written', async () => {
  const id = (await db.owner.query(`insert into families (name) values ('Edit') returning id`)).rows[0].id;
  await db.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [id]);
  const f = db.inFamily(id), ow = { memberId: await createMember(f, 'Own', true), isAdmin: true };
  const cat = async (t: string) => (await f.query('select id from categories where type = $1 order by name limit 1', [t])).rows[0].id as string;
  const rent = (await f.query(`select id from categories where name = 'Rent'`)).rows[0].id as string;
  const notes = async () => (await db.owner.query('select (select count(*) from reminder_notifications) + (select count(*) from reminders) n')).rows[0].n;
  const n0 = await notes();
  await enableBudget(f, ow, '2090-12', undefined, '2090-12-15');
  await setAllocation(f, ow, { categoryId: rent, effectiveMonth: '2090-12', basePaise: 1_000_000 }, undefined, '2090-12-15');
  await assert.rejects(setAllocation(f, ow, { categoryId: await cat('income'), effectiveMonth: '2090-12', basePaise: 1 }, undefined, '2090-12-15')); // no income budget
  const dec = await budgetMonth(f, '2090-12');
  assert.deepEqual(dec.state === 'on' && dec.areas.map((a) => a.area), ['expense', 'investment', 'loan']); // exactly three areas
  await assert.rejects(setAllocation(f, ow, { categoryId: rent, effectiveMonth: '2091-01', basePaise: 1_200_000 }, undefined, '2091-01-10'), /next month|current month|take effect/i); // this month is not edited after it has begun
  await setAllocation(f, ow, { categoryId: rent, effectiveMonth: '2091-02', basePaise: 1_200_000 }, undefined, '2091-01-10');
  const base = async (m: string) => { const b = await budgetMonth(f, m); return b.state === 'on' ? b.areas[0]!.lines.find((l) => l.name === 'Rent')!.base : null; };
  assert.deepEqual([await base('2090-12'), await base('2091-01'), await base('2091-02')], [1_000_000, 1_000_000, 1_200_000]); // earlier months keep their amount
  assert.equal(await notes(), n0, 'no reminder or notification rows created by any budget action');
});
