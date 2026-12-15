// VTT-26 Phase 1: loan amount revision, void of a repayment, required reason with history, investment target amount. Test names start with V26.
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
import { createLoan, listLoans, outstanding, updateLoan } from '../src/loans.ts';
import { createInvestment, parsePct, setValue, updateInvestment } from '../src/investments.ts';
import { createMember, today } from '../src/people.ts';
import { budgetMonth, enableBudget, setAllocation } from '../src/budgets.ts';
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


const repaymentWithInterest = (id: string, principal: number, interest: number) =>
  add({ type: 'loan', loanId: id, subtype: 'repayment', amountPaise: principal + interest, interestPaise: interest });
const counted = async () => {
  const m = await budgetMonth(pool, M); assert.equal(m.state, 'on');
  if (m.state !== 'on') return { loan: 0, expense: 0 };
  const rows = [...m.areas.flatMap((a) => a.lines.map((l) => ({ area: l.area, actual: l.actual }))), ...m.areas.flatMap((a) => a.unbudgeted.map((u) => ({ area: a.area, actual: u.actual })))];
  const sum = (area: string) => rows.filter((r) => r.area === area).reduce((s, r) => s + r.actual, 0);
  return { loan: sum('loan'), expense: sum('expense') };
};

test('V26-01 revising the original amount: allowed above principal repaid, refused below it, ledger and balances untouched, reason in history', async () => {
  const id = await loan({ who: 'Bank car loan', total: R(100000), paidBefore: R(1000) });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(100000) });
  await add({ type: 'loan', loanId: id, subtype: 'repayment', amountPaise: R(10000) });
  const before = await totals();
  // below principal repaid (1,000 before the app + 10,000 now = 11,000): refused, nothing written
  await assert.rejects(updateLoan(pool, owner(), id, await ver('loans', id), { total: R(10999), reason: 'typo' }), /less than the principal already repaid/);
  assert.equal(Number((await one('select total_paise from loans where id = $1', [id])).total_paise), R(100000));
  assert.equal((await one('select count(*)::int n from record_audit where record_id = $1', [id])).n, 0);
  // below the loan money already recorded: refused
  await assert.rejects(updateLoan(pool, owner(), id, await ver('loans', id), { total: R(50000), reason: 'x' }), /loan money already recorded/);
  // exactly the principal repaid is allowed only when the disbursement does not exceed it, so raise instead
  assert.equal(await updateLoan(pool, owner(), id, await ver('loans', id), { total: R(120000), reason: 'Lender added a top-up' }), true);
  const l = (await listLoans(pool, owner(), id))[0]!;
  assert.deepEqual([l.total, l.paid, l.remaining], [R(120000), R(11000), R(109000)]);
  assert.deepEqual(await totals(), before);
  const a = await one('select reason, old_value, new_value from record_audit where record_id = $1', [id]);
  assert.equal(a.reason, 'Lender added a top-up'); assert.deepEqual([a.old_value, a.new_value], [{ total: R(100000) }, { total: R(120000) }]);
  const page = txt((await go('owner', `/loans/${id}`)).text);
  assert.match(page, /Reason: Lender added a top-up/); assert.match(page, /original amount/);
});

test('V26-02 a reason is required on loan and investment edits, also through the form; nothing changes without it', async () => {
  const id = await loan({ who: 'Needs reason' });
  await assert.rejects(updateLoan(pool, owner(), id, await ver('loans', id), { who: 'Changed' }), /Enter the reason/);
  await assert.rejects(updateLoan(pool, owner(), id, await ver('loans', id), { who: 'Changed', reason: '   ' }), /Enter the reason/);
  assert.equal((await one('select counterparty from loans where id = $1', [id])).counterparty, 'Needs reason');
  const r = await go('owner', `/loans/${id}/edit`, { v: await ver('loans', id), who: 'Changed', start: '2026-01-01', end: '', note: '', total: '100000' });
  assert.match(r.flash, /Enter the reason/);
  assert.equal((await one('select counterparty from loans where id = $1', [id])).counterparty, 'Needs reason');
  const r2 = await go('owner', `/loans/${id}/edit`, { v: await ver('loans', id), who: 'Changed', start: '2026-01-01', end: '', note: '', total: '100000', reason: 'Name was misspelt' });
  assert.match(r2.flash, /Saved/);
  assert.equal((await one('select reason from record_audit where record_id = $1', [id])).reason, 'Name was misspelt');
  const inv = await createInvestment(pool, owner(), 'Gold', 'gold', '');
  await assert.rejects(updateInvestment(pool, owner(), inv, await ver('investments', inv), { name: 'Gold 2' }), /Enter the reason/);
  assert.equal(await updateInvestment(pool, owner(), inv, await ver('investments', inv), { name: 'Gold 2', reason: 'Renamed' }), true);
  // a no-op save needs no reason
  assert.equal(await updateInvestment(pool, owner(), inv, await ver('investments', inv), { name: 'Gold 2' }), false);
  // a member cannot edit, with or without a reason
  await assert.rejects(updateLoan(pool, asha(), id, await ver('loans', id), { who: 'x', reason: 'y' }), /Only the owner/);
});

test('V26-03 loan 100,000, principal 10,000 plus interest 2,000: outstanding 90,000, loan budget 10,000, expense 2,000, bank out 12,000; void restores all and keeps the record', async () => {
  const cats = await pool.query(`select id, name from categories where type = 'loan' limit 1`);
  const lc = cats.rows[0]?.id ?? (await one(`insert into categories (type, name, icon) values ('loan', 'EMI', 'bank') returning id`)).id;
  const id = await loan({ who: 'Void test', total: R(100000), categoryId: lc });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(100000) });
  const bal0 = (await balances(pool)).get(bank)!;
  await enableBudget(pool, owner(), M);
  const c0 = await counted();
  const rep = await repaymentWithInterest(id, R(10000), R(2000));
  const c1 = await counted();
  assert.deepEqual([c1.loan - c0.loan, c1.expense - c0.expense], [R(10000), R(2000)]);
  assert.equal((await balances(pool)).get(bank), bal0 - R(12000));
  assert.equal((await listLoans(pool, owner(), id))[0]!.remaining, R(90000));
  await voidEntry(pool, owner(), rep.id, 'entered twice');
  assert.equal((await balances(pool)).get(bank), bal0);
  assert.equal((await listLoans(pool, owner(), id))[0]!.remaining, R(100000));
  assert.deepEqual(await counted(), c0);
  const t = await one('select voided_at is not null v, void_reason from transactions where id = $1', [rep.id]);
  assert.deepEqual([t.v, t.void_reason], [true, 'entered twice']);
  assert.equal((await one('select count(*)::int n from transactions where id = $1', [rep.id])).n, 1); // record kept
});

test('V26-04 investment target amount: saved, shown, validated, in history, and nothing else is rewritten', async () => {
  const inv = await createInvestment(pool, owner(), 'Child fund', 'mutual_fund', '');
  const before = await totals();
  assert.equal(await updateInvestment(pool, owner(), inv, await ver('investments', inv), { target: '5,00,000', reason: 'Set a goal' }), true);
  assert.equal(Number((await one('select target_paise from investments where id = $1', [inv])).target_paise), R(500000));
  assert.deepEqual(await totals(), before);
  await assert.rejects(updateInvestment(pool, owner(), inv, await ver('investments', inv), { target: '0', reason: 'x' }), /target amount/);
  await assert.rejects(updateInvestment(pool, owner(), inv, await ver('investments', inv), { target: 'abc', reason: 'x' }), /target amount/);
  const page = txt((await go('owner', `/investments/${inv}`)).text);
  assert.match(page, /Target amount/); assert.match(page, /5,00,000/); assert.match(page, /Reason: Set a goal/);
  assert.equal(await updateInvestment(pool, owner(), inv, await ver('investments', inv), { target: '', reason: 'Goal dropped' }), true);
  assert.equal((await one('select target_paise from investments where id = $1', [inv])).target_paise, null);
});

test('V26-05 the history rows are insert-only for the app role', async () => {
  const id = await loan({ who: 'Immutable' });
  await updateLoan(pool, owner(), id, await ver('loans', id), { who: 'Immutable 2', reason: 'r' });
  await assert.rejects(pool.query(`update record_audit set reason = 'edited' where record_id = $1`, [id]));
  await assert.rejects(pool.query('delete from record_audit where record_id = $1', [id]));
});
