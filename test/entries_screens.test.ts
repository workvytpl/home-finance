// UI redesign phase 3: Entries and Add entry screens still do the money the same way (through the real pages).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { balances } from '../src/ledger.ts';
import { createMember, today } from '../src/people.ts';

let db: TestDb, server: Server, base: string, bank: string, cash: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {};
const T = today();
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  return { status: r.status, loc: r.headers.get('location'), text: await r.text(), flash: decodeURIComponent(r.headers.getSetCookie().find((c) => c.startsWith('flash='))?.split(';')[0]!.slice(6) ?? '') };
};
const bal = async (id: string) => (await balances(db, [id])).get(id)!;
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const expense = (who: string, amount: string, extra: Record<string, string> = {}) =>
  go(who, '/add', { type: 'expense', client_id: randomUUID(), amount, account: bank, category: catId, date: T, ...extra });
let catId: string;

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha', 'ben']) ids[n] = await createMember(db, n, n === 'owner');
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 10000000, '2026-01-01') returning id`)).id;
  cash = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Cash', 'cash', 0, '2026-01-01') returning id`)).id;
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add'), ($3, $2, 'add_own_edit')`, [ids.asha, bank, ids.ben]);
  catId = (await one(`select id from categories where name = 'Fuel'`)).id;
  server = createApp({ pool: db.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  for (const n of ['owner', 'asha', 'ben']) {
    const u = (await db.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${n}@x.test`, db.familyId])).rows[0].id;
    await db.owner.query('update members set user_id = $1 where id = $2', [u, ids[n]]);
    sid[n] = newToken();
    await db.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[n]!), u, db.familyId]);
  }
});
after(async () => { server.close(); await db.end(); });

test('expense lowers the balance, void restores it, a second tap with the same form saves once; transfer nets to zero', async () => {
  const start = await bal(bank);
  const cid = randomUUID();
  const r1 = await expense('owner', '1,250.50', { client_id: cid });
  assert.equal(r1.status, 302);
  await expense('owner', '1,250.50', { client_id: cid }); // double tap
  assert.equal(await bal(bank), start - 125050);
  const id = (await one(`select id from transactions where client_id = $1`, [cid])).id;
  const list = await go('owner', '/entries');
  assert.match(list.text, /Void entry/);
  assert.match(list.text, /-₹1,250\.50/);
  assert.doesNotMatch(list.text, /class="fab"/);
  const v = await go('owner', `/entries/${id}/void`, { month: T.slice(0, 7) });
  assert.equal(v.status, 302);
  assert.equal(await bal(bank), start);
  assert.match((await go('owner', '/entries')).text, /Voided/);
  const t0 = (await bal(bank)) + (await bal(cash));
  await go('owner', '/add', { type: 'transfer', client_id: randomUUID(), amount: '500', account: bank, to: cash, date: T });
  assert.equal((await bal(bank)) + (await bal(cash)), t0);
  assert.equal(await bal(cash), 50000);
});

test('Void entry shows only to people who may void; the add form keeps every field name and the receipt hint', async () => {
  await expense('asha', '100'); await expense('ben', '200');
  const a = (await go('asha', '/entries')).text, b = (await go('ben', '/entries')).text;
  assert.doesNotMatch(a, /Void entry/, 'add-only role cannot void');
  assert.equal((b.match(/Void entry/g) ?? []).length, 1, 'add-and-edit-own can void only their own');
  const f = (await go('owner', '/add')).text;
  for (const n of ['amount', 'account', 'category', 'date', 'note', 'receipt', 'member', 'type', 'client_id']) assert.match(f, new RegExp(`name="${n}"`), n);
  assert.match(f, /up to 2 MB/);
  assert.match(f, /action="\/add" enctype="multipart\/form-data"/);
  assert.match((await go('owner', '/add?type=transfer')).text, /name="to"/);
});

test('empty states say which kind of empty it is; bad amount goes back with a message', async () => {
  assert.match((await go('owner', '/entries?month=2020-01')).text, /No entries this month\./);
  assert.match((await go('owner', `/entries?month=2020-01&account=${bank}`)).text, /No entries match this filter/);
  const bad = await expense('owner', 'abc');
  assert.equal(bad.status, 302); assert.match(bad.flash, /^err:Enter an amount/);
  assert.match((await go('owner', '/add?type=investment')).text, /No investment yet/);
});
