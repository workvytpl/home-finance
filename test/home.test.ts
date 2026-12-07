// UI redesign phase 2: the Home screen shows exactly the figures the ledger gives, for every kind of viewer.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, balances, dashboard } from '../src/ledger.ts';
import { formatPaise } from '../src/money.ts';
import { createMember, today } from '../src/people.ts';
import { createLoan, listLoans, outstanding } from '../src/loans.ts';
import { createInvestment, listInvestments, setValue, totalReturns } from '../src/investments.ts';

let db: TestDb, server: Server, base: string;
const ids: Record<string, string> = {};
const sid: Record<string, string> = {};
const T = today(), month = T.slice(0, 7);
const get = async (who: string, q = '') => (await fetch(`${base}/${q}`, { redirect: 'manual', headers: { cookie: `sid=${sid[who]}` } })).text();
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const text = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/\s+/g, ' ');

before(async () => {
  db = await testPool();
  ids.owner = await createMember(db, 'Owner', true);
  ids.asha = await createMember(db, 'Asha', false);
  ids.lone = await createMember(db, 'Lone', false);
  const bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 10000000, '2026-01-01') returning id`)).id;
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [ids.asha, bank]);
  const cat = async (n: string) => (await one(`select id from categories where name = $1`, [n])).id;
  const o = { memberId: ids.owner!, isAdmin: true };
  const add = (e: object) => addEntry(db, o, { clientId: randomUUID(), accountId: bank, date: T, ...e } as never);
  await add({ type: 'income', amountPaise: 9999999999, categoryId: await cat('Salary') });
  await add({ type: 'expense', amountPaise: 150050, categoryId: await cat('Fuel') });
  const inv = await createInvestment(db, o, 'LIC', 'insurance', '');
  await add({ type: 'investment', investmentId: inv, subtype: 'put_in', amountPaise: 250000, categoryId: await cat('Insurance policy (maturity)') });
  await setValue(db, o, inv, 262500, T);
  const ln = await createLoan(db, o, { direction: 'taken', who: 'Uncle', total: 10000000, paidBefore: 2000000, start: '2026-01-01', end: '2099-01-01', note: '' });
  await add({ type: 'loan', loanId: ln, subtype: 'disburse', amountPaise: 10000000 });
  server = createApp({ pool: db.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  const fam = db.familyId;
  for (const n of ['owner', 'asha', 'lone']) {
    const u = (await db.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${n}@x.test`, fam])).rows[0].id;
    await db.owner.query('update members set user_id = $1 where id = $2', [u, ids[n]]);
    sid[n] = newToken();
    await db.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[n]!), u, fam]);
  }
});
after(async () => { server.close(); await db.end(); });

test('Home shows the same figures the ledger gives: month totals, investment value, both loan directions, balances', async () => {
  const o = { memberId: ids.owner!, isAdmin: true };
  const d = await dashboard(db, o, month), loans = outstanding(await listLoans(db, o)), inv = totalReturns(await listInvestments(db, o));
  const t = text(await get('owner'));
  for (const [label, v] of [['Income', d.income], ['Expense', d.expense], ['Investment', d.investment]] as const) assert.match(t, new RegExp(`${label} ${formatPaise(v).replace(/[₹.]/g, '\\$&')}`), label);
  assert.ok(t.includes(`Loan ${formatPaise(loans.taken)}`) && t.includes(`Owed to you ${formatPaise(loans.given)}`) && t.includes(`Value now ${formatPaise(inv.current)}`));
  assert.ok(t.includes('₹9,99,99,999.99'));
  const bank = [...(await balances(db)).entries()].map(([, v]) => formatPaise(v));
  for (const b of bank) assert.ok(t.includes(b), b);
  assert.match(t, /Transfers are not counted/);
});

test('month filter changes only the month figures; the old month is empty and says so', async () => {
  const t = text(await get('owner', '?month=2020-01'));
  assert.match(t, /Income ₹0\.00 Expense ₹0\.00 Investment ₹0\.00/);
  assert.match(t, /No entries in this month\./);
  assert.ok(t.includes('Value now ₹2,625.00')); // investment value and loans are not month figures
});

test('a view-only member sees the bank balance, a member with no access sees no bank account; Add entry and the reminders strip are there, no floating plus', async () => {
  const a = await get('asha');
  const bankBal = formatPaise([...(await balances(db)).values()].sort((x, y) => y - x)[0]!);
  assert.ok(text(a).includes(bankBal), 'view role sees the bank balance');
  assert.match(a, /<a class="btn " href="\/add">/);
  assert.match(a, /href="\/notifications\?tab=overdue"[^>]*>.*?<b>0<\/b>/s);
  assert.doesNotMatch(a, /class="fab"/);
  const bankBal2 = bankBal; const l = text(await get('lone'));
  assert.ok(!l.includes('HDFC') && !l.includes(bankBal2), 'no access: no bank account shown');
  assert.match(l, /Lone wallet/);
});
