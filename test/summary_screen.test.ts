// UI redesign phase 9: Summary screen show the same maths and keep the same rules.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { createMember } from '../src/people.ts';
import { addEntry } from '../src/ledger.ts';
import { summary } from '../src/summary.ts';
import { today } from '../src/people.ts';
import { formatPaise } from '../src/money.ts';

let db: TestDb, server: Server, base: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {};
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  return { status: r.status, text: await r.text() };
};
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/\s+/g, ' ');
let bank = '';
before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha']) ids[n] = await createMember(db, n, n === 'owner');
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 100000000, '2026-01-01') returning id`)).id;
  const o = { memberId: ids.owner!, isAdmin: true }, T = today();
  await addEntry(db, o, { type: 'income', accountId: bank, amountPaise: 5000000, categoryId: (await one(`select id from categories where type = 'income' limit 1`)).id, date: T, clientId: randomUUID() });
  await addEntry(db, o, { type: 'expense', accountId: bank, amountPaise: 123456, categoryId: (await one(`select id from categories where type = 'expense' limit 1`)).id, date: T, clientId: randomUUID() });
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

test('the page shows exactly the derived month figures; an account the member cannot see is not counted for them', async () => {
  const m = today().slice(0, 7), s = await summary(db, { memberId: ids.owner!, isAdmin: true }, m);
  const t = txt((await go('owner', `/summary?month=${m}`)).text);
  for (const v of [s.income, s.expense, s.savings]) assert.ok(t.includes(formatPaise(v)), String(v));
  assert.equal(s.expense, 123456); assert.equal(s.income, 5000000);
  assert.match(t, /Not expenses/); assert.match(t, /By category/); assert.match(t, /By member/); assert.match(t, /By account/);
  const mt = txt((await go('asha', `/summary?month=${m}`)).text);
  assert.ok(!mt.includes('₹1,234.56'), 'no access to the account, so no figures');
  assert.match(mt, /No expenses in this month/);
});

test('a bad month falls back to this month and an empty month says so', async () => {
  assert.match(txt((await go('owner', '/summary?month=junk')).text), /Monthly summary/);
  assert.match(txt((await go('owner', '/summary?month=2020-01')).text), /No expenses in this month/);
});
