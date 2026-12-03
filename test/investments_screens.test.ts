// UI redesign phase 5: Investments screens show the same maths and keep the same rules.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry } from '../src/ledger.ts';
import { createInvestment, formatPct, listInvestments, setValue, totalReturns } from '../src/investments.ts';
import { formatPaise } from '../src/money.ts';
import { createMember, today } from '../src/people.ts';

let db: TestDb, server: Server, base: string, bank: string, cat: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {}, inv: Record<string, string> = {};
const T = today();
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  return { status: r.status, text: await r.text() };
};
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/\s+/g, ' ');
const o = () => ({ memberId: ids.owner!, isAdmin: true });
const put = (id: string, amt: number, sub: 'put_in' | 'take_out' = 'put_in') =>
  addEntry(db, o(), { type: 'investment', investmentId: id, subtype: sub, amountPaise: amt, accountId: bank, categoryId: cat, date: T, clientId: randomUUID() });

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha']) ids[n] = await createMember(db, n, n === 'owner');
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 100000000, '2026-01-01') returning id`)).id;
  cat = (await one(`select id from categories where name = 'Insurance policy (maturity)'`)).id;
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [ids.asha, bank]);
  inv.lic = await createInvestment(db, o(), 'LIC', 'insurance', ''); await put(inv.lic, 750000); await setValue(db, o(), inv.lic, 800000, T);
  inv.fd = await createInvestment(db, o(), 'SBI FD', 'fd', ''); await put(inv.fd, 2000000); // never valued
  inv.sip = await createInvestment(db, o(), 'SIP', 'mutual_fund', ''); await put(inv.sip, 3000000); await setValue(db, o(), inv.sip, 2750000, T); // a loss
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

test('list and detail show the exact derived figures; "not updated" is told apart from a real value', async () => {
  const list = await listInvestments(db, o()), t = totalReturns(list);
  const page = txt((await go('owner', '/investments')).text);
  for (const v of [t.invested, t.current, t.gain]) assert.ok(page.includes(formatPaise(v)), String(v));
  assert.ok(page.includes(formatPct(t.pctBp)));
  for (const i of list) for (const v of [i.invested, i.current]) assert.ok(page.includes(formatPaise(v)), `${i.name} ${v}`);
  assert.equal((page.match(/Value not updated/g) ?? []).length, 1, 'only the FD has no value');
  const sip = txt((await go('owner', `/investments/${inv.sip}`)).text);
  assert.ok(sip.includes('-₹2,500.00 (-8.33%)'), sip);
  assert.match(txt((await go('owner', `/investments/${inv.fd}`)).text), /not updated/);
  assert.doesNotMatch(txt((await go('owner', `/investments/${inv.lic}`)).text), /not updated/);
});

test('value update replaces the same day; closing hides Put in and keeps Take out; a view-only member sees figures but no forms', async () => {
  await go('owner', `/investments/${inv.lic}/value`, { value: '9,00,000', date: T });
  assert.equal((await one(`select count(*)::int n from investment_values where investment_id = $1`, [inv.lic])).n, 1);
  assert.equal((await listInvestments(db, o())).find((i) => i.id === inv.lic)!.current, 90000000);
  let d = (await go('owner', `/investments/${inv.lic}`)).text;
  assert.match(d, /sub=put_in/); assert.match(d, /Mark as closed/);
  await go('owner', `/investments/${inv.lic}/status`, { status: 'closed' });
  d = (await go('owner', `/investments/${inv.lic}`)).text;
  assert.doesNotMatch(d, /sub=put_in/); assert.match(d, /sub=take_out/); assert.match(d, /Reopen/);
  const m = (await go('asha', `/investments/${inv.sip}`)).text;
  assert.ok(txt(m).includes('₹27,500.00'));
  assert.doesNotMatch(m, /Mark as closed|Save value|sub=put_in/);
  assert.doesNotMatch((await go('owner', '/investments')).text, /class="fab"/);
});
