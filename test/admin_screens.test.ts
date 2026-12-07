// UI redesign phase 8: Families, Members, Accounts, Categories screens show the same maths and keep the same rules.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { createMember } from '../src/people.ts';
import { balances } from '../src/ledger.ts';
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
before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha']) ids[n] = await createMember(db, n, n === 'owner');
  await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 12345600, '2026-01-01') returning id`);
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

test('owner-only pages stay owner-only; accounts list shows the derived balances grouped by kind', async () => {
  for (const u of ['/members', '/accounts', '/accounts/new', '/categories', '/categories/new']) assert.equal((await go('asha', u)).status, 403, u);
  const bal = await balances(db), list = txt((await go('owner', '/accounts')).text);
  const acc = await one(`select id from accounts where name = 'HDFC'`);
  assert.ok(list.includes(formatPaise(bal.get(acc.id)!)), list);
  assert.match(list, /Bank accounts/); assert.match(list, /Member wallets/);
});

test('account access saves, closing and reopening works, wallets have no edit forms', async () => {
  const acc = await one(`select id from accounts where name = 'HDFC'`);
  await go('owner', `/accounts/${acc.id}/access`, { [`role_${ids.asha}`]: 'add' });
  assert.equal((await one(`select role from account_access where member_id = $1 and account_id = $2`, [ids.asha, acc.id])).role, 'add');
  await go('owner', `/accounts/${acc.id}/status`, { status: 'closed' });
  assert.match((await go('owner', `/accounts/${acc.id}`)).text, /Reopen account/);
  await go('owner', `/accounts/${acc.id}/status`, { status: 'active' });
  const w = await one(`select id from accounts where kind = 'wallet' limit 1`);
  assert.doesNotMatch((await go('owner', `/accounts/${w.id}`)).text, /\/edit|\/access|\/status/);
});

test('categories: hide keeps the row and labels it Hidden, show brings it back; members list shows owner and active', async () => {
  const c = await one(`select id, name from categories where type = 'expense' limit 1`);
  await go('owner', `/categories/${c.id}/toggle`, {});
  let t = txt((await go('owner', '/categories')).text);
  assert.ok(t.includes(c.name) && t.includes('Hidden') && t.includes('Show'), 'hidden category is still listed');
  await go('owner', `/categories/${c.id}/toggle`, {});
  assert.doesNotMatch(txt((await go('owner', '/categories')).text), /Hidden/);
  t = txt((await go('owner', '/members')).text);
  assert.ok(t.includes('Owner') && t.includes('Active') && t.includes('owner@x.test'));
});
