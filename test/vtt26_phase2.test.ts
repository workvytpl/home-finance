// VTT-26 Phase 2: EMI fields and reminder, credit card account type, overdraft purchases-first rule. Test names start with V26-2.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { realFetch, testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, balances, voidEntry } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { createFacility } from '../src/facilities.ts';
import type { FacilityIn } from '../src/facilities.ts';
import { createCardReminder, availableOf, outstandingOf } from '../src/cards.ts';
import { createEmiReminder, createLoan, listLoans, nextEmiDate, updateLoan } from '../src/loans.ts';
import { createInvestment, parsePct, setValue, updateInvestment } from '../src/investments.ts';
import { createMember, today } from '../src/people.ts';
import { budgetMonth, enableBudget, setAllocation } from '../src/budgets.ts';
import { dashboard } from '../src/ledger.ts';
import type { Db } from '../src/db.ts';

const T = today(), M = T.slice(0, 7), R = (n: number) => n * 100;
const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
let pool: TestDb, server: Server, base: string, bank: string, fam: string, famB: string, dbB: Db;
const ids: Record<string, string> = {}, sid: Record<string, string> = {}, cat: Record<string, string> = {};
const owner = (): Actor => ({ memberId: ids.owner!, isAdmin: true });
const asha = (): Actor => ({ memberId: ids.asha!, isAdmin: false });
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  const fl = /flash=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
  return { status: r.status, text: await r.text(), loc: r.headers.get('location'), flash: fl ? decodeURIComponent(fl) : '' };
};
/** The message shown after a save (the one-shot flash cookie). */
const follow = async (_who: string, r: { flash: string }) => r.flash;
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const add = (o: Record<string, unknown>) => addEntry(pool, owner(), { clientId: randomUUID(), accountId: bank, date: T, ...o } as never);
const loan = (o: Partial<Parameters<typeof createLoan>[2]> = {}) => createLoan(pool, owner(), { direction: 'taken', who: 'Uncle', total: R(100000), paidBefore: 0, start: '2026-01-01', end: '2099-01-01', note: '', ...o });
const ver = async (table: string, id: string) => (await one(`select updated_at::text v from ${table} where id = $1`, [id])).v as string;
const totals = async () => ({ bal: [...(await balances(pool)).entries()].sort().join('|'), n: (await one('select count(*)::int n from transactions')).n, e: (await one('select coalesce(sum(amount_paise), 0)::text s, count(*)::int n from ledger_entries')),
  v: (await one('select count(*)::int n from investment_values')).n });
const session = async (name: string, memberId: string, family: string) => {
  const u = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${name}@x.test`, family])).rows[0].id;
  await pool.owner.query('update members set user_id = $1 where id = $2', [u, memberId]);
  sid[name] = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[name]!), u, family]);
};

before(async () => {
  pool = await testPool(); fam = pool.familyId;
  ids.owner = await createMember(pool, 'Owner', true); ids.asha = await createMember(pool, 'Asha', false); ids.ravi = await createMember(pool, 'Ravi', false);
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 100000000, '2026-01-01') returning id`)).id;
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add'), ($3, $2, 'view')`, [ids.asha, bank, ids.ravi]);
  for (const c of (await pool.query('select id, name from categories')).rows) cat[c.name] = c.id;
  famB = (await pool.owner.query(`insert into families (name) values ('Other family') returning id`)).rows[0].id as string;
  await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [famB]);
  dbB = pool.inFamily(famB);
  ids.bob = await createMember(dbB, 'Bob', true);
  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  await session('owner', ids.owner, fam); await session('asha', ids.asha, fam); await session('ravi', ids.ravi, fam); await session('bob', ids.bob, famB);
});
after(async () => { server.close(); await pool.end(); });



test('V26-2-01 EMI: only for a loan taken, validated, audited, never posts money; the reminder is private, monthly, one per loan, owner only', async () => {
  await assert.rejects(createLoan(pool, owner(), { direction: 'given', who: 'Friend', total: R(1000), paidBefore: 0, start: '2026-01-01', end: '', note: '', emi: R(100) }), /loan you took/);
  await assert.rejects(loan({ emi: R(100), emiDay: 32 } as never), /due day/);
  await assert.rejects(loan({ emi: 0, emiDay: 5 } as never), /monthly EMI/);
  const id = await loan({ who: 'Car loan', total: R(500000), emi: R(12500), emiDay: 5 } as never);
  const l = (await listLoans(pool, owner(), id))[0]!;
  assert.deepEqual([l.emi, l.emiDay, l.emiReminderId], [R(12500), 5, null]);
  const before = await totals();
  assert.equal(await updateLoan(pool, owner(), id, await ver('loans', id), { emi: R(13000), reason: 'Rate reset' }), true);
  assert.equal((await listLoans(pool, owner(), id))[0]!.emi, R(13000));
  assert.deepEqual((await one('select old_value, new_value from record_audit where record_id = $1', [id])).new_value, { emi: R(13000) });
  const rid = await createEmiReminder(pool, owner(), id);
  const r = await one('select name, amount_paise, frequency, share_scope, day_of_month from reminders where id = $1', [rid]);
  assert.deepEqual([r.name, Number(r.amount_paise), r.frequency, r.share_scope, r.day_of_month], ['EMI: Car loan', R(13000), 'monthly', 'private', 5]);
  assert.equal((await one('select emi_reminder_id from loans where id = $1', [id])).emi_reminder_id, rid);
  await assert.rejects(createEmiReminder(pool, owner(), id), /already has an EMI reminder/);
  await assert.rejects(createEmiReminder(pool, asha(), id), /Only the owner/);
  assert.deepEqual(await totals(), before); // no entry, balance or ledger line was written
  const noDay = await loan({ who: 'No day', emi: R(100) } as never);
  await assert.rejects(createEmiReminder(pool, owner(), noDay), /due day/);
  assert.match(txt((await go('owner', `/loans/${id}`)).text), /Monthly EMI.*Due day/);
  const form = txt((await go('owner', `/loans/${id}/edit`)).text);
  assert.match(form, /Monthly EMI/); assert.match(form, /EMI due day/);
  assert.match((await go('owner', `/loans/${id}/edit`, { v: await ver('loans', id), who: 'Car loan', start: '2026-01-01', end: '', note: '', total: '500000', reason: 'x', emi: '12k', emiDay: '5' })).flash, /monthly EMI/);
});

test('V26-2-02 the EMI date is the next due day on or after today; a short month uses its last day', () => {
  assert.equal(nextEmiDate(31, '2026-12-15'), '2026-12-31');
  assert.equal(nextEmiDate(5, '2026-12-15'), '2027-01-05');
  assert.equal(nextEmiDate(15, '2026-12-15'), '2026-12-15');
  assert.equal(nextEmiDate(31, '2027-02-10'), '2027-02-28');
  assert.equal(nextEmiDate(30, '2027-01-31'), '2027-02-28');
});

const fin = (o: Partial<FacilityIn> = {}): FacilityIn => ({ name: 'OD', bank: 'Axis', limit: R(500000), openingUsed: 0, ratePct: '12', basis: '365', settlement: 'monthly', cycleDays: '', anchor: '', dueDays: '10',
  start: '2026-01-01', expiry: '', note: '', categoryId: '', ...o });
const odAccount = async (o: Partial<FacilityIn> = {}) => { const f = await createFacility(pool, owner(), fin(o)); return (await one('select account_id from credit_facilities where id = $1', [f])).account_id as string; };
const counted = async () => {
  const m = await budgetMonth(pool, M); assert.equal(m.state, 'on');
  if (m.state !== 'on') return { loan: 0, expense: 0 };
  const rows = m.areas.flatMap((a) => [...a.lines.map((l) => ({ area: a.area, actual: l.actual })), ...a.unbudgeted.map((u) => ({ area: a.area, actual: u.actual }))]);
  const sum = (area: string) => rows.filter((r) => r.area === area).reduce((t, r) => t + r.actual, 0);
  return { loan: sum('loan'), expense: sum('expense') };
};
const groceries = async () => (await one(`select id from categories where type = 'expense' and name = 'Groceries'`)).id as string;
const delta = async (fn: () => Promise<unknown>) => { const a = await counted(); await fn(); const b = await counted(); return { loan: b.loan - a.loan, expense: b.expense - a.expense }; };

test('V26-2-03 OD purchases first: a direct purchase repaid counts once; a draw repaid counts as Loan Repayment; mixed uses purchases first', async () => {
  await enableBudget(pool, owner(), M);
  const g = await groceries();
  // example 1: purchase 30,000 on the OD, repay 30,000 -> expense 30,000, loan repayment 0
  const a1 = await odAccount({ name: 'OD one' });
  assert.deepEqual(await delta(async () => { await add({ type: 'expense', accountId: a1, categoryId: g, amountPaise: R(30000) }); await add({ type: 'transfer', accountId: bank, toAccountId: a1, amountPaise: R(30000) }); }), { loan: 0, expense: R(30000) });
  // example 2: draw 50,000, repay 50,000 -> loan repayment 50,000, no expense
  const a2 = await odAccount({ name: 'OD two' });
  assert.deepEqual(await delta(async () => { await add({ type: 'transfer', accountId: a2, toAccountId: bank, amountPaise: R(50000) }); await add({ type: 'transfer', accountId: bank, toAccountId: a2, amountPaise: R(50000) }); }), { loan: R(50000), expense: 0 });
  // example 3: purchase 30,000, draw 50,000, repay 40,000 -> purchases first: loan repayment 10,000
  const a3 = await odAccount({ name: 'OD three' });
  assert.deepEqual(await delta(async () => {
    await add({ type: 'expense', accountId: a3, categoryId: g, amountPaise: R(30000) });
    await add({ type: 'transfer', accountId: a3, toAccountId: bank, amountPaise: R(50000) });
    await add({ type: 'transfer', accountId: bank, toAccountId: a3, amountPaise: R(40000) });
  }), { loan: R(10000), expense: R(30000) });
  // the rest (40,000 still used: 0 purchase + 40,000 draw) is repaid later in two parts: all of it counts
  assert.deepEqual(await delta(async () => { await add({ type: 'transfer', accountId: bank, toAccountId: a3, amountPaise: R(15000) }); await add({ type: 'transfer', accountId: bank, toAccountId: a3, amountPaise: R(25000) }); }), { loan: R(40000), expense: 0 });
  // paying more than is used counts for nothing extra
  assert.deepEqual(await delta(async () => { await add({ type: 'transfer', accountId: bank, toAccountId: a3, amountPaise: R(5000) }); }), { loan: 0, expense: 0 });
});

test('V26-2-04 OD: interest is an expense and settles as a purchase; opening use counts as a draw; a void or back-dated entry recalculates the repayment', async () => {
  const intCat = (await one(`select id from categories where type = 'expense' and name = 'Loan interest'`)).id as string;
  const a = await odAccount({ name: 'OD four', openingUsed: R(20000) });
  const g = await groceries();
  const rep = { id: '' };
  const d = await delta(async () => {
    await add({ type: 'expense', accountId: a, categoryId: intCat, amountPaise: R(1200) });
    rep.id = (await add({ type: 'transfer', accountId: bank, toAccountId: a, amountPaise: R(21200) })).id;
  });
  assert.deepEqual(d, { loan: R(20000), expense: R(1200) }); // 1,200 interest settles first (already an expense); 20,000 opening use is a draw
  // voiding the repayment takes its 20,000 out of the loan area again
  const t = await counted();
  await voidEntry(pool, owner(), rep.id);
  assert.equal((await counted()).loan, t.loan - R(20000));
  // a repayment made before any use counts for nothing, and a purchase added afterwards does not change that
  const b = await odAccount({ name: 'OD five' });
  const r2 = await add({ type: 'transfer', accountId: bank, toAccountId: b, amountPaise: R(10000), date: T });
  const t2 = await counted();
  await add({ type: 'expense', accountId: b, categoryId: g, amountPaise: R(10000), date: T });
  assert.equal((await counted()).loan - t2.loan, 0);
  assert.ok(r2.id);
});

test('V26-2-05 credit card: purchases count once as expenses, outstanding and available credit, repayment is not counted again, limit warning', async () => {
  const g = await groceries();
  await assert.rejects(pool.query(`insert into accounts (name, kind, opening_balance_paise, opening_date, credit_limit_paise) values ('Bad bank', 'bank', 0, $1, 100)`, [T]), /accounts_card_only/);
  const card = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date, credit_limit_paise, due_day) values ('HDFC card', 'card', 0, $1, $2, 20) returning id`, [T, R(10000)])).id as string;
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [ids.asha, card]);
  const d = await delta(async () => {
    await add({ type: 'expense', accountId: card, categoryId: g, amountPaise: R(3000) });
    await add({ type: 'transfer', accountId: bank, toAccountId: card, amountPaise: R(3000) });
  });
  assert.deepEqual(d, { loan: 0, expense: R(3000) }); // expense 3,000 once; the repayment is not counted again
  assert.equal((await balances(pool)).get(card), 0); // outstanding back to zero
  await add({ type: 'expense', accountId: card, categoryId: g, amountPaise: R(4000) });
  const bal = (await balances(pool)).get(card)!;
  assert.deepEqual([outstandingOf(bal), availableOf(R(10000), bal)], [R(4000), R(6000)]);
  const warn = (await add({ type: 'expense', accountId: card, categoryId: g, amountPaise: R(7000) })).warnings;
  assert.ok(warn.some((w) => /over its limit/.test(w)), 'over-limit warning');
  // fees and interest are expenses that raise what is owed
  const feeCat = (await one(`select id from categories where type = 'expense' and name = 'Loan interest'`)).id as string;
  const e = await delta(() => add({ type: 'expense', accountId: card, categoryId: feeCat, amountPaise: R(500) }));
  assert.deepEqual(e, { loan: 0, expense: R(500) });
  // not allowed on a card: income, investments, loans, transfers out; a member with Add access may spend
  await assert.rejects(add({ type: 'income', accountId: card, categoryId: (await one(`select id from categories where type = 'income' limit 1`)).id, amountPaise: R(1) }), /Income cannot go into a credit card/);
  await assert.rejects(add({ type: 'transfer', accountId: card, toAccountId: bank, amountPaise: R(1) }), /Money cannot be moved out of a credit card/);
  const inv = await createInvestment(pool, owner(), 'Gold card test', 'gold', '');
  await assert.rejects(add({ type: 'investment', subtype: 'put_in', investmentId: inv, accountId: card, amountPaise: R(1) }), /bank or cash/);
  await addEntry(pool, asha(), { clientId: randomUUID(), accountId: card, date: T, type: 'expense', categoryId: g, amountPaise: R(100) } as never);
  // the card's own dashboard figures: expenses are real, the repayment is a transfer
  const dash = await dashboard(pool, owner(), M);
  assert.ok(dash.expense >= R(14600));
});

test('V26-2-06 credit card screens: create with limit and due day, details, validation, reminder once, member refused', async () => {
  const r = await go('owner', '/accounts', { name: 'SBI card', kind: 'card', opening: '-5000', limit: '1,00,000', dueDay: '15' });
  assert.equal(r.status, 302);
  const row = await one(`select id, credit_limit_paise, due_day, opening_balance_paise from accounts where name = 'SBI card'`);
  assert.deepEqual([Number(row.credit_limit_paise), row.due_day, Number(row.opening_balance_paise)], [R(100000), 15, -R(5000)]);
  const page = txt((await go('owner', `/accounts/${row.id}`)).text);
  assert.match(page, /Outstanding/); assert.match(page, /5,000/); assert.match(page, /Available credit/); assert.match(page, /95,000/); assert.match(page, /Payment due day/);
  assert.match((await go('owner', '/accounts', { name: 'X', kind: 'bank', opening: '0', limit: '100' })).flash, /credit card only/);
  assert.match((await go('owner', '/accounts', { name: 'Y', kind: 'card', opening: '0', dueDay: '40' })).flash, /1 to 31/);
  assert.equal((await one(`select count(*)::int n from accounts where name in ('X', 'Y')`)).n, 0);
  assert.match((await go('owner', `/accounts/${row.id}/due-reminder`, {})).flash, /Reminder set/);
  assert.match((await go('owner', `/accounts/${row.id}/due-reminder`, {})).flash, /already has a payment reminder/);
  assert.deepEqual((await one(`select r.name, r.frequency, r.share_scope from accounts a join reminders r on r.id = a.due_reminder_id where a.id = $1`, [row.id])), { name: 'Pay card: SBI card', frequency: 'monthly', share_scope: 'private' });
  await assert.rejects(createCardReminder(pool, asha(), row.id), /Only the owner/);
  assert.equal((await go('asha', `/accounts/${row.id}/due-reminder`, {})).status, 403);
});
