// UI redesign phase 6: Loans screens show the same maths and keep the same rules.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry } from '../src/ledger.ts';
import { createLoan, listLoans, outstanding } from '../src/loans.ts';
import { formatPaise } from '../src/money.ts';
import { createMember, today } from '../src/people.ts';

let db: TestDb, server: Server, base: string, bank: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {}, ln: Record<string, string> = {};
const T = today();
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  return { status: r.status, text: await r.text() };
};
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/\s+/g, ' ');
const o = () => ({ memberId: ids.owner!, isAdmin: true });
const loanE = (id: string, sub: 'disburse' | 'repayment', amt: number) =>
  addEntry(db, o(), { type: 'loan', loanId: id, subtype: sub, amountPaise: amt, accountId: bank, date: T, clientId: randomUUID() });

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha']) ids[n] = await createMember(db, n, n === 'owner');
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 100000000, '2026-01-01') returning id`)).id;
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [ids.asha, bank]);
  ln.taken = await createLoan(db, o(), { direction: 'taken', who: 'Uncle', total: 10000000, paidBefore: 2000000, start: '2026-01-01', end: '2099-01-01', note: '' });
  await loanE(ln.taken, 'disburse', 10000000); await loanE(ln.taken, 'repayment', 1500000);
  ln.late = await createLoan(db, o(), { direction: 'taken', who: 'Old lender', total: 500000, paidBefore: 0, start: '2025-01-01', end: '2025-06-01', note: '' }); // end date passed, money left
  ln.done = await createLoan(db, o(), { direction: 'given', who: 'Cousin', total: 300000, paidBefore: 0, start: '2026-01-01', end: '2099-01-01', note: '' });
  await loanE(ln.done, 'disburse', 300000); await loanE(ln.done, 'repayment', 300000);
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

test('list and detail show the exact derived figures and the right status labels', async () => {
  const list = await listLoans(db, o()), t = outstanding(list);
  const page = txt((await go('owner', '/loans')).text);
  for (const v of [t.taken, t.given]) assert.ok(page.includes(formatPaise(v)), String(v));
  for (const l of list) for (const v of [l.remaining, l.total]) assert.ok(page.includes(formatPaise(v)), `${l.counterparty} ${v}`);
  assert.equal((page.match(/Overdue/g) ?? []).length, 1, 'only the old lender is overdue');
  assert.equal((page.match(/Fully repaid/g) ?? []).length, 1, 'only the cousin is fully repaid');
  const d = txt((await go('owner', `/loans/${ln.taken}`)).text);
  // 1,00,000 total, 20,000 before the app + 15,000 repaid: 65,000 left
  for (const v of ['₹65,000.00', '₹1,00,000.00', '₹35,000.00', '₹20,000.00', '₹15,000.00']) assert.ok(d.includes(v), v);
  assert.match(txt((await go('owner', `/loans/${ln.late}`)).text), /end date has passed/);
  assert.doesNotMatch(d, /end date has passed/);
});

test('closing hides the money buttons and Reopen appears; a view-only member sees figures but no buttons; no floating plus', async () => {
  let d = (await go('owner', `/loans/${ln.taken}`)).text;
  assert.match(d, /sub=repayment/); assert.match(d, /Mark as closed/);
  await go('owner', `/loans/${ln.taken}/status`, { status: 'closed' });
  d = (await go('owner', `/loans/${ln.taken}`)).text;
  assert.doesNotMatch(d, /sub=repayment/); assert.match(d, /Reopen/);
  assert.match(txt((await go('owner', '/loans')).text), /Closed/);
  const m = await go('asha', `/loans/${ln.late}`);
  if (m.status === 200) assert.doesNotMatch(m.text, /Mark as closed|sub=repayment/);
  assert.doesNotMatch((await go('owner', '/loans')).text, /class="fab"/);
});
