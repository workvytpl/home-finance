// UI redesign phase 4: Wallets screens show the same numbers and keep the same actions and destinations.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, balances } from '../src/ledger.ts';
import { formatPaise } from '../src/money.ts';
import { createMember, today } from '../src/people.ts';
import { addCashCount, saveAllowance, walletSummary } from '../src/wallets.ts';

let db: TestDb, server: Server, base: string, bank: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {}, wal: Record<string, string> = {};
const T = today();
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  return { status: r.status, text: await r.text() };
};
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/\s+/g, ' ');

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha', 'ben']) ids[n] = await createMember(db, n, n === 'owner');
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 10000000, '2026-01-01') returning id`)).id;
  for (const n of ['asha', 'ben']) wal[n] = (await one(`select id from accounts where member_id = $1 and kind = 'wallet'`, [ids[n]])).id;
  const o = { memberId: ids.owner!, isAdmin: true }, a = { memberId: ids.asha!, isAdmin: false }, b = { memberId: ids.ben!, isAdmin: false };
  await addEntry(db, o, { type: 'transfer', accountId: bank, toAccountId: wal.asha!, amountPaise: 500000, date: T, clientId: randomUUID() });
  await addEntry(db, a, { type: 'expense', accountId: wal.asha!, amountPaise: 150050, categoryId: (await one(`select id from categories where name = 'Fuel'`)).id, date: T, clientId: randomUUID() });
  await addEntry(db, b, { type: 'expense', accountId: wal.ben!, amountPaise: 20000, categoryId: (await one(`select id from categories where name = 'Fuel'`)).id, date: T, clientId: randomUUID() });
  await addCashCount(db, a, 300000, T);
  await saveAllowance(db, o, ids.asha!, 500000, 1, bank, true); // day 1: due every month once paid is absent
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

test('every figure on the page is the derived one; negative wallet warns without blocking; count does not move the balance', async () => {
  const o = { memberId: ids.owner!, isAdmin: true };
  const ws = await walletSummary(db, o);
  const t = txt((await go('owner', '/wallets')).text);
  for (const w of ws) for (const v of [w.balance, w.given, w.logged, w.returned]) assert.ok(t.includes(formatPaise(v)), `${w.name} ${v}`);
  assert.match(t, /Overspent: more logged than given\./); // ben: logged 200 with nothing given
  assert.match(t, /Leakage ₹499\.50/); // asha: expected 3,499.50, counted 3,000.00
  const before = ws.find((w) => w.name === 'asha')!.balance;
  await go('asha', '/wallets/count', { amount: '1,111' });
  assert.equal((await walletSummary(db, o)).find((w) => w.name === 'asha')!.balance, before);
});

test('who sees what: owner every wallet with actions; a member only their own wallet, count form only on their own', async () => {
  const own = (await go('asha', '/wallets')).text;
  assert.match(own, /action="\/wallets\/count"/);
  assert.doesNotMatch(own, /Monthly allowance|Give money|owner<|ben</);
  const all = (await go('owner', '/wallets')).text;
  assert.equal((all.match(/action="\/wallets\/count"/g) ?? []).length, 1, 'the owner counts only their own wallet');
  assert.ok(all.includes(`href="/add?type=transfer&amp;to=${wal.asha}"`) || all.includes(`href="/add?type=transfer&to=${wal.asha}"`));
  assert.ok(all.includes(`href="/wallets/${ids.asha}/allowance"`));
  assert.equal((await go('asha', `/wallets/${ids.asha}/allowance`)).status, 403, 'only the owner opens the allowance page');
  assert.doesNotMatch(all, /class="fab"/);
});

test('Pay allowance is one tap: tapping twice pays once, as a transfer, and the button disappears', async () => {
  assert.match((await go('owner', '/wallets')).text, /Pay ₹5,000\.00 allowance for this month/);
  const start = (await balances(db, [bank])).get(bank)!;
  await go('owner', `/wallets/${ids.asha}/confirm`, {}); await go('owner', `/wallets/${ids.asha}/confirm`, {});
  assert.equal((await balances(db, [bank])).get(bank)!, start - 500000);
  assert.equal((await one(`select count(*)::int n from allowance_confirmations where member_id = $1`, [ids.asha])).n, 1);
  assert.doesNotMatch((await go('owner', '/wallets')).text, /Pay ₹5,000\.00 allowance/);
});
