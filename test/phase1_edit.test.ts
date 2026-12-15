// Phase 1 (docs/PHASE_1_PLAN.md): editing loans and investments, optional loan end date, loan list filter, notes. Test names start with the acceptance id.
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

test('P1-01 and P1-10 the owner edits the allowed loan fields; balances, entries and history stay exactly as they were', async () => {
  const id = await loan({ who: 'Old name', note: 'old' });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(100000), date: '2026-03-01' });
  const rep = await add({ type: 'loan', loanId: id, subtype: 'repayment', amountPaise: R(5000) });
  const gone = await add({ type: 'loan', loanId: id, subtype: 'repayment', amountPaise: R(700) }); await voidEntry(pool, owner(), gone.id);
  const before = await totals();
  const r = await go('owner', `/loans/${id}/edit`, { reason: "Test", v: await ver('loans', id), who: 'New name', start: '2026-02-01', end: '2098-12-31', note: 'line one\nline two' });
  assert.match(await follow('owner', r), /Saved\./);
  const row = await one('select * from loans where id = $1', [id]);
  assert.deepEqual([row.counterparty, row.start_date, row.end_date, row.note], ['New name', '2026-02-01', '2098-12-31', 'line one\nline two']);
  assert.deepEqual(await totals(), before); // no balance, entry, ledger line or void changed
  assert.equal((await one('select voided_at is not null v from transactions where id = $1', [gone.id])).v, true);
  assert.ok(rep.id);
  const d = txt((await go('owner', `/loans/${id}`)).text);
  assert.match(d, /New name/); assert.match(d, /End date 31\/12\/2098/); assert.match(d, /Start date 01\/02\/2026/);
});

test('P1-02 a member, a view-only member and another family are all refused, on the form and on the post', async () => {
  const id = await loan({ who: 'Guarded' }), v = await ver('loans', id);
  for (const who of ['asha', 'ravi']) {
    assert.match((await go(who, `/loans/${id}/edit`)).flash, /Only the owner can edit a loan/);
    assert.match(await follow(who, await go(who, `/loans/${id}/edit`, { reason: "Test", v, who: 'Hacked', start: '2026-01-01', end: '', note: '' })), /Only the owner can edit a loan/);
    assert.match(await follow(who, await go(who, `/loans/${id}/category`, { reason: "Test", v, category: cat.EMI! })), /Only the owner/);
  }
  assert.equal((await go('bob', `/loans/${id}/edit`)).status, 404); // an id from another family does not exist for Bob
  assert.equal((await go('bob', `/loans/${id}/edit`, { reason: "Test", v, who: 'Hacked', start: '2026-01-01', end: '', note: '' })).status, 404);
  const row = await one('select counterparty, end_date, category_id from loans where id = $1', [id]);
  assert.deepEqual([row.counterparty, row.end_date, row.category_id], ['Guarded', '2099-01-01', null]);
  await assert.rejects(updateLoan(pool, asha(), id, v, { reason: 'Test', who: 'x' }), /Only the owner/); // the function refuses too, not just the screen
  assert.equal((await go('owner', `/loans/${id}`)).text.includes('Edit loan'), true);
  assert.equal((await go('asha', `/loans/${id}`)).text.includes('Edit loan'), false);
});

test('P1-03 crafted posts cannot change total, direction, amount repaid before, status or entries', async () => {
  const id = await loan({ who: 'Fixed', total: R(50000), paidBefore: R(1000) });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(50000) });
  const before = await totals();
  await go('owner', `/loans/${id}/edit`, { reason: "Test", v: await ver('loans', id), who: 'Fixed 2', start: '2026-01-01', end: '', note: '', total: '1', direction: 'given', before: '0', status: 'closed', total_paise: '1', paid_before_paise: '0', amount: '1', account: 'x', created_by: ids.asha! });
  const row = await one('select * from loans where id = $1', [id]);
  assert.deepEqual([row.counterparty, Number(row.total_paise), row.direction, Number(row.paid_before_paise), row.status, row.created_by], ['Fixed', R(50000), 'taken', R(1000), 'active', ids.owner]);
  assert.deepEqual(await totals(), before);
  assert.equal(txt((await go('owner', `/loans/${id}/edit`)).text).includes('Cannot be changed here'), true);
});

test('P1-04 a blank end date is saved as empty, shows Not specified, is never overdue, sorts last, and round-trips', async () => {
  const a = await createLoan(pool, owner(), { direction: 'taken', who: 'No end', total: R(1000), paidBefore: 0, start: '2020-01-01', end: '', note: '' });
  assert.equal((await one('select end_date from loans where id = $1', [a])).end_date, null);
  const l = (await listLoans(pool, owner(), a))[0]!;
  assert.deepEqual([l.endDate, l.overdue], [null, false]); // started in 2020, nothing repaid, still not overdue
  const d = txt((await go('owner', `/loans/${a}`)).text);
  assert.match(d, /End date Not specified/); assert.doesNotMatch(d, /overdue/i);
  assert.match(txt((await go('owner', '/loans')).text), /No end[^]*End date Not specified/);
  const names = (await listLoans(pool, owner())).filter((x) => x.status === 'active').map((x) => x.counterparty);
  assert.ok(names.indexOf('No end') > names.indexOf('Guarded') && names.indexOf('Guarded') >= 0); // dated loans first
  // set a date, then blank again, through the screen
  await go('owner', `/loans/${a}/edit`, { reason: "Test", v: await ver('loans', a), who: 'No end', start: '2020-01-01', end: '2030-05-05', note: '' });
  assert.equal((await one('select end_date from loans where id = $1', [a])).end_date, '2030-05-05');
  await go('owner', `/loans/${a}/edit`, { reason: "Test", v: await ver('loans', a), who: 'No end', start: '2020-01-01', end: '', note: '' });
  assert.equal((await one('select end_date from loans where id = $1', [a])).end_date, null);
  const dated = await loan({ who: 'Dated' }); await go('owner', `/loans/${dated}/edit`, { reason: "Test", v: await ver('loans', dated), who: 'Dated', start: '2026-01-01', end: '2099-01-01', note: 'x' });
  assert.equal((await one('select end_date from loans where id = $1', [dated])).end_date, '2099-01-01'); // an existing date is kept
  // the new-loan form also accepts a blank
  const r = await go('owner', '/loans', { direction: 'given', who: 'Friend', total: '5,000', start: T, end: '' });
  assert.match(r.loc ?? '', /\/loans\/[0-9a-f-]{36}/); assert.equal((await one(`select end_date from loans where counterparty = 'Friend'`)).end_date, null);
});

test('P1-05 invalid dates are refused with a message that says what to do, and nothing changes', async () => {
  const id = await loan({ who: 'Dates', start: '2026-01-01' });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(1000), date: '2026-03-10' });
  const v = await ver('loans', id), base = { who: 'Dates', start: '2026-01-01', end: '2099-01-01', note: '' };
  const bad = async (over: Record<string, string>, msg: RegExp) => {
    assert.match(await follow('owner', await go('owner', `/loans/${id}/edit`, { reason: "Test", v, ...base, ...over })), msg);
    const row = await one('select start_date, end_date from loans where id = $1', [id]); assert.deepEqual([row.start_date, row.end_date], ['2026-01-01', '2099-01-01']);
  };
  await bad({ end: '2025-12-31' }, /end date cannot be before the start date/);
  await bad({ start: '2026-03-11' }, /cannot be after the first entry on this loan \(10\/03\/2026\)/);
  await bad({ start: '2026-02-30' }, /valid start date/);
  await bad({ end: 'soon' }, /valid end date, or leave it blank/);
  await bad({ who: '  ' }, /Enter who the loan is with/);
  await assert.rejects(createLoan(pool, owner(), { direction: 'taken', who: 'X', total: 100, paidBefore: 0, start: '2026-05-01', end: '2026-04-01', note: '' }), /end date cannot be before/);
  await go('owner', `/loans/${id}/edit`, { reason: "Test", v, ...base, start: '2026-03-10' }); // exactly the first entry date is fine
  assert.equal((await one('select start_date from loans where id = $1', [id])).start_date, '2026-03-10');
  const v2 = await ver('loans', id); const r = await add({ type: 'loan', loanId: id, subtype: 'repayment', amountPaise: R(10), date: '2026-03-01' }); await voidEntry(pool, owner(), r.id);
  await updateLoan(pool, owner(), id, v2, { reason: 'Test', start: '2026-03-10' }); // a voided entry does not hold the date back
});

test('P1-06 the list filters by direction, the two totals are separate and equal the open loans per direction, empty states say which filter', async () => {
  const t1 = await loan({ who: 'Filter taken', total: R(10000), paidBefore: R(1000) }), g1 = await loan({ direction: 'given', who: 'Filter given', total: R(4000) });
  await add({ type: 'loan', loanId: t1, subtype: 'disburse', amountPaise: R(10000) }); await add({ type: 'loan', loanId: g1, subtype: 'disburse', amountPaise: R(4000) });
  await add({ type: 'loan', loanId: t1, subtype: 'repayment', amountPaise: R(2000) });
  const closed = await loan({ who: 'Filter closed', total: R(300) }); await pool.query(`update loans set status = 'closed' where id = $1`, [closed]);
  const all = await listLoans(pool, owner());
  const want = { taken: all.filter((l) => l.direction === 'taken' && l.status === 'active').reduce((s, l) => s + (l.total - l.paidBefore - Number((l as never as { repaid: number }).repaid)), 0), given: 0 };
  const sql = (await one(`select coalesce(sum(l.total_paise - l.paid_before_paise - coalesce((select sum(t.amount_paise) from transactions t where t.loan_id = l.id and t.subtype = 'repayment' and t.voided_at is null), 0)) filter (where l.direction = 'taken'), 0)::text tk,
    coalesce(sum(l.total_paise - l.paid_before_paise - coalesce((select sum(t.amount_paise) from transactions t where t.loan_id = l.id and t.subtype = 'repayment' and t.voided_at is null), 0)) filter (where l.direction = 'given'), 0)::text gv from loans l where l.status = 'active'`));
  assert.deepEqual([outstanding(all).taken, outstanding(all).given], [Number(sql.tk), Number(sql.gv)]); // independent SQL sum agrees, never netted
  assert.equal(want.taken, outstanding(all).taken); assert.ok(outstanding(all).given > 0);
  const page = async (q: string) => txt((await go('owner', `/loans${q}`)).text);
  const [pa, po, pw] = [await page(''), await page('?show=owe'), await page('?show=owed')];
  for (const p of [pa, po, pw]) { assert.ok(p.includes(`You still owe ${'₹'}`) || /You still owe/.test(p)); assert.match(p, /Still owed to you/); } // totals stay on every filter
  const total = (p: string, label: string) => p.match(new RegExp(`${label} (₹[\\d,]+\\.\\d\\d)`))![1];
  assert.equal(total(pa, 'You still owe'), total(po, 'You still owe')); assert.equal(total(pa, 'Still owed to you'), total(pw, 'Still owed to you'));
  assert.match(pa, /Filter taken/); assert.match(pa, /Filter given/); assert.match(po, /Filter taken/); assert.doesNotMatch(po, /Filter given/); assert.match(pw, /Filter given/); assert.doesNotMatch(pw, /Filter taken/);
  assert.match(po, /You owe · End date/); assert.match(pw, /Owed to you · End date/); assert.match(pa, /Filter closed[^]*Closed/); // closed stays listed, with its label
  assert.equal((await one('select count(*)::int n from loans where id = $1', [closed])).n, 1);
  // empty states: Bob has one loan he owes, nothing owed to him
  const b = await createLoan(dbB, { memberId: ids.bob!, isAdmin: true }, { direction: 'taken', who: 'Bob loan', total: 100, paidBefore: 0, start: '2026-01-01', end: '', note: '' });
  assert.ok(b);
  assert.match(txt((await go('bob', '/loans?show=owed')).text), /No loans owed to you/); assert.match(txt((await go('bob', '/loans?show=owe')).text), /Bob loan/);
  assert.match(txt((await go('bob', '/loans?show=owed')).text), /You still owe/); // totals still shown beside an empty filter
  assert.doesNotMatch(await page('?show=owed'), /Bob loan/);
});

test('P1-07 and P1-10 the owner edits every investment detail; values and money entries are untouched', async () => {
  const id = await createInvestment(pool, owner(), 'Old FD', 'fd', 'n');
  await add({ type: 'investment', subtype: 'put_in', investmentId: id, amountPaise: R(50000), categoryId: cat['Fixed deposit'] });
  await setValue(pool, owner(), id, R(52000), T);
  const before = await totals();
  const r = await go('owner', `/investments/${id}/edit`, { reason: "Test", v: await ver('investments', id), name: 'SBI FD', kind: 'fd', institution: 'SBI', start: '2026-02-01', maturity: '2029-02-01', ret: '7.25', maturityAmt: '62,000', reference: 'FD-123', note: 'Renew in Feb\nask for receipt' });
  assert.match(await follow('owner', r), /Saved\./);
  const row = await one('select * from investments where id = $1', [id]);
  assert.deepEqual([row.name, row.institution, row.start_date, row.maturity_date, row.expected_return_bp, Number(row.maturity_paise), row.reference, row.note],
    ['SBI FD', 'SBI', '2026-02-01', '2029-02-01', 725, R(62000), 'FD-123', 'Renew in Feb\nask for receipt']);
  assert.deepEqual(await totals(), before);
  const d = txt((await go('owner', `/investments/${id}`)).text);
  for (const s of [/Institution SBI/, /Reference FD-123/, /Start date 01\/02\/2026/, /Maturity date 01\/02\/2029/, /Expected return 7\.25%/, /Maturity amount ₹62,000\.00/]) assert.match(d, s);
  assert.equal(parsePct('7.5'), 750); assert.equal(parsePct('12'), 1200); assert.equal(parsePct('7.256'), null); assert.equal(parsePct('abc'), null);
  const v = await ver('investments', id);
  for (const [over, msg] of [[{ maturity: '2026-01-01' }, /maturity date cannot be before the start date/], [{ ret: '-1' }, /expected return/], [{ maturityAmt: 'x' }, /maturity amount/], [{ kind: 'stock' }, /Maturity details apply/]] as const)
    assert.match(await follow('owner', await go('owner', `/investments/${id}/edit`, { reason: "Test", v, name: 'SBI FD', kind: 'fd', institution: 'SBI', start: '2026-02-01', maturity: '2029-02-01', ret: '7.25', maturityAmt: '62,000', reference: 'FD-123', note: '', ...over })), msg);
  assert.equal((await one('select name from investments where id = $1', [id])).name, 'SBI FD');
  // creating with details, and a member's create ignores the budget category
  const mc = await createInvestment(pool, asha(), 'Asha RD', 'ppf', '', { institution: 'Post office', ret: '6.5', categoryId: cat['Fixed deposit'] });
  assert.deepEqual(Object.values(await one('select institution, expected_return_bp, category_id from investments where id = $1', [mc])), ['Post office', 650, null]);
});

test('P1-08 the invested amount, status, accounts and entries cannot be changed from the investment edit; others are refused', async () => {
  const id = await createInvestment(pool, owner(), 'Locked', 'mutual_fund', '');
  const e = await add({ type: 'investment', subtype: 'put_in', investmentId: id, amountPaise: R(2000), categoryId: cat['Mutual fund'] });
  const before = await totals(), v = await ver('investments', id);
  await go('owner', `/investments/${id}/edit`, { reason: "Test", v, name: 'Locked 2', kind: 'mutual_fund', note: '', invested: '1', status: 'closed', account: 'x', amount: '1', value: '1', created_by: ids.asha! });
  const row = await one('select name, status, created_by from investments where id = $1', [id]);
  assert.deepEqual([row.name, row.status, row.created_by], ['Locked 2', 'active', ids.owner]);
  assert.deepEqual(await totals(), before);
  assert.equal(Number((await one('select amount_paise from transactions where id = $1', [e.id])).amount_paise), R(2000));
  const v2 = await ver('investments', id);
  assert.match((await go('asha', `/investments/${id}/edit`, { reason: "Test", v: v2, name: 'Hacked', kind: 'fd' })).flash, /Only the owner can edit an investment/);
  assert.match((await go('ravi', `/investments/${id}/edit`)).flash, /Only the owner/);
  assert.equal((await go('bob', `/investments/${id}/edit`)).status, 404); assert.equal((await go('bob', `/investments/${id}/edit`, { v: v2, name: 'Hacked', kind: 'fd' })).status, 404);
  await assert.rejects(updateInvestment(pool, asha(), id, v2, { reason: 'Test', name: 'x' }), /Only the owner/);
  assert.equal((await one('select name from investments where id = $1', [id])).name, 'Locked 2');
  await pool.query(`update investments set status = 'closed' where id = $1`, [id]);
  await assert.rejects(updateInvestment(pool, owner(), id, await ver('investments', id), { reason: 'Test', kind: 'gold' }), /closed investment keeps its type/);
  assert.equal(txt((await go('owner', `/investments/${id}/edit`)).text).includes('A closed investment keeps its type'), true);
});

test('P1-09 notes show on the investment and loan, escaped, with line breaks kept; empty state; only people who manage it see them', async () => {
  const nasty = 'Line one\n<script>alert(1)</script> & "quoted"\nLine three';
  const inv = await createInvestment(pool, owner(), 'Noted', 'other', nasty), empty = await createInvestment(pool, owner(), 'No note', 'other', '');
  const ln = await loan({ who: 'Noted loan', note: nasty });
  await add({ type: 'investment', subtype: 'put_in', investmentId: inv, amountPaise: R(100), categoryId: cat['Gold'] }); // paid from the bank Ravi can view
  await add({ type: 'loan', loanId: ln, subtype: 'disburse', amountPaise: R(100) });
  for (const url of [`/investments/${inv}`, `/loans/${ln}`]) {
    const html = (await go('owner', url)).text;
    assert.equal(html.includes('<script>alert(1)</script>'), false); assert.match(html, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
    assert.match(html, /<p class="note">Line one\n.*\nLine three<\/p>/); // the line breaks are in the page; the note class keeps them on screen
    assert.match(txt(html), /Notes Line one/);
  }
  assert.match(txt((await go('owner', `/investments/${empty}`)).text), /Notes No notes added\./);
  // Ravi has View on the paying account, so he sees the investment and loan, but not their notes
  for (const url of [`/investments/${inv}`, `/loans/${ln}`]) { const r = await go('ravi', url); assert.equal(r.status, 200); assert.doesNotMatch(txt(r.text), /Line one|Notes/); }
  assert.equal((await go('bob', `/investments/${inv}`)).status, 404);
});

test('P1-11 a loan category change shows what moves, needs Confirm, and moves budget totals and carry by exactly that amount', async () => {
  await enableBudget(pool, owner(), M);
  const [A, B] = [(await one(`insert into categories (type, name) values ('loan', 'Home EMI') returning id`)).id as string, (await one(`insert into categories (type, name) values ('loan', 'Car EMI') returning id`)).id as string];
  await setAllocation(pool, owner(), { categoryId: A, effectiveMonth: M, basePaise: R(10000), carry: 'unused' });
  await setAllocation(pool, owner(), { categoryId: B, effectiveMonth: M, basePaise: R(8000), carry: 'unused' });
  const id = await loan({ who: 'Budgeted', total: R(50000), categoryId: A });
  await add({ type: 'loan', loanId: id, subtype: 'disburse', amountPaise: R(50000) });
  await add({ type: 'loan', loanId: id, subtype: 'repayment', amountPaise: R(3000) }); await add({ type: 'loan', loanId: id, subtype: 'repayment', amountPaise: R(1200) });
  const gone = await add({ type: 'loan', loanId: id, subtype: 'repayment', amountPaise: R(999) }); await voidEntry(pool, owner(), gone.id);
  const nx = (() => { const [y, m] = M.split('-').map(Number); const d = new Date(Date.UTC(y!, m!, 1)); return d.toISOString().slice(0, 7); })();
  const line = async (month: string, c: string) => { const m = await budgetMonth(pool, month); if (m.state !== 'on') throw new Error('off'); const l = m.areas.flatMap((a) => a.lines).find((x) => x.categoryId === c)!; return { used: l.actual, carry: l.carry }; };
  const [a0, b0, a1, b1] = [await line(M, A), await line(M, B), await line(nx, A), await line(nx, B)];
  assert.equal(a0.used, R(4200)); assert.equal(a1.carry, R(10000) - R(4200)); assert.equal(b1.carry, R(8000));
  const exceptions = async () => { const r = (await pool.query(RECONCILE)).rows[0]; return Object.values(r).map(Number); };
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
  // without Confirm: the preview, and nothing changes
  const v = await ver('loans', id);
  const pv = await go('owner', `/loans/${id}/edit`, { reason: "Test", v, who: 'Budgeted', start: '2026-01-01', end: '2099-01-01', note: '', category: B });
  assert.equal(pv.status, 200); assert.match(txt(pv.text), /2 repayments \(₹4,200\.00\)/); assert.match(txt(pv.text), /Confirm change/);
  assert.equal((await one('select category_id from loans where id = $1', [id])).category_id, A);
  await assert.rejects(updateLoan(pool, owner(), id, v, { reason: 'Test', categoryId: B }), /Confirm the budget category change first/); // the server also refuses a crafted post
  // with Confirm
  await go('owner', `/loans/${id}/edit`, { reason: "Test", v, who: 'Budgeted', start: '2026-01-01', end: '2099-01-01', note: '', category: B, confirm: '1' });
  assert.equal((await one('select category_id from loans where id = $1', [id])).category_id, B);
  const [a2, b2, a3, b3] = [await line(M, A), await line(M, B), await line(nx, A), await line(nx, B)];
  assert.deepEqual([a2.used, b2.used], [a0.used - R(4200), b0.used + R(4200)]); // exactly the previewed amount moves
  assert.deepEqual([a3.carry, b3.carry], [a1.carry + R(4200), b1.carry - R(4200)]); // carry follows
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
  assert.equal(Number((await one(`select count(*) n from budget_audit where action = 'set_loan_category'`)).n) >= 1, true);
  const a = await one(`select kind, old_value, new_value from record_audit where record_id = $1 order by at desc limit 1`, [id]);
  assert.deepEqual([a.kind, a.old_value, a.new_value], ['loan', { category: A }, { category: B }]);
});

test('P1-11 an investment category overrides the entry category only when set; unset leaves every number as before; the change is previewed, confirmed and reversible', async () => {
  const inv = await createInvestment(pool, owner(), 'Budget inv', 'mutual_fund', '');
  await add({ type: 'investment', subtype: 'put_in', investmentId: inv, amountPaise: R(2500), categoryId: cat['Mutual fund'] });
  await add({ type: 'investment', subtype: 'put_in', investmentId: inv, amountPaise: R(500), categoryId: cat['Gold'] });
  await add({ type: 'investment', subtype: 'take_out', investmentId: inv, amountPaise: R(100), categoryId: cat['Gold'] }); // take-outs never count
  const used = async (c: string) => { const m = await budgetMonth(pool, M); if (m.state !== 'on') throw new Error('off'); const ar = m.areas.find((x) => x.area === 'investment')!; return (ar.lines.find((l) => l.categoryId === c)?.actual ?? 0) + (ar.unbudgeted.find((u) => u.categoryId === c)?.actual ?? 0); };
  const [mf0, gold0, fd0] = [await used(cat['Mutual fund']!), await used(cat.Gold!), await used(cat['Fixed deposit']!)];
  const v = await ver('investments', inv), f = { v, name: 'Budget inv', kind: 'mutual_fund', note: '' };
  const pv = await go('owner', `/investments/${inv}/edit`, { reason: "Test", ...f, category: cat['Fixed deposit']! });
  assert.match(txt(pv.text), /2 amounts put in \(₹3,000\.00\)/); assert.equal((await one('select category_id from investments where id = $1', [inv])).category_id, null);
  await assert.rejects(updateInvestment(pool, owner(), inv, v, { reason: 'Test', categoryId: cat['Fixed deposit']! }), /Confirm the budget category change first/);
  await go('owner', `/investments/${inv}/edit`, { reason: "Test", ...f, category: cat['Fixed deposit']!, confirm: '1' });
  assert.deepEqual([await used(cat['Mutual fund']!), await used(cat.Gold!), await used(cat['Fixed deposit']!)], [mf0 - R(2500), gold0 - R(500), fd0 + R(3000)]);
  assert.deepEqual(Object.values((await pool.query(RECONCILE)).rows[0]).map(Number), [0, 0, 0, 0]);
  await go('owner', `/investments/${inv}/edit`, { reason: "Test", ...f, v: await ver('investments', inv), category: '', confirm: '1' }); // back to each entry's own category
  assert.deepEqual([await used(cat['Mutual fund']!), await used(cat.Gold!), await used(cat['Fixed deposit']!)], [mf0, gold0, fd0]);
  // setting a category on an investment with no put-ins needs no confirmation
  const empty = await createInvestment(pool, owner(), 'Empty inv', 'gold', '');
  assert.equal(await updateInvestment(pool, owner(), empty, await ver('investments', empty), { reason: 'Test', categoryId: cat.Gold! }), true);
  assert.match(txt((await go('owner', `/investments/${inv}`)).text), /Edit history[^]*Owner/);
});

test('P1-12 every edit is in the history with actor, time and only the changed fields; a stale or simultaneous save is refused', async () => {
  const id = await loan({ who: 'Audited', note: 'a' });
  const v = await ver('loans', id);
  assert.equal(await updateLoan(pool, owner(), id, v, { reason: 'Test', who: 'Audited', note: 'a' }), false); // nothing changed: no history, no new version
  assert.equal((await one('select count(*)::int n from record_audit where record_id = $1', [id])).n, 0);
  assert.equal(await updateLoan(pool, owner(), id, v, { reason: 'Test', who: 'Audited 2', note: 'b' }), true);
  const a = await one('select actor_id, kind, old_value, new_value, at from record_audit where record_id = $1', [id]);
  assert.deepEqual([a.actor_id, a.kind, a.old_value, a.new_value], [ids.owner, 'loan', { who: 'Audited', note: 'a' }, { who: 'Audited 2', note: 'b' }]);
  assert.ok(a.at instanceof Date);
  // a page loaded before the save is stale
  await assert.rejects(updateLoan(pool, owner(), id, v, { reason: 'Test', who: 'Late save' }), /changed by someone else/);
  assert.equal((await one('select counterparty from loans where id = $1', [id])).counterparty, 'Audited 2');
  assert.match(await follow('owner', await go('owner', `/loans/${id}/edit`, { reason: "Test", v, who: 'Late save', start: '2026-01-01', end: '', note: '' })), /changed by someone else/);
  assert.match(await follow('owner', await go('owner', `/loans/${id}/edit`, { reason: "Test", who: 'No version', start: '2026-01-01', end: '', note: '' })), /changed by someone else/); // a post with no version is refused too
  // two saves from the same page at the same moment: exactly one wins
  const cur = await ver('loans', id);
  const rs = await Promise.allSettled([updateLoan(pool, owner(), id, cur, { reason: 'Test', who: 'Race A' }), updateLoan(pool, owner(), id, cur, { reason: 'Test', who: 'Race B' })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  const inv = await createInvestment(pool, owner(), 'Race inv', 'other', ''), iv = await ver('investments', inv);
  const rs2 = await Promise.allSettled([updateInvestment(pool, owner(), inv, iv, { reason: 'Test', name: 'A' }), updateInvestment(pool, owner(), inv, iv, { reason: 'Test', name: 'B' })]);
  assert.deepEqual(rs2.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((await one(`select count(*)::int n from record_audit where record_id = $1`, [inv])).n, 1);
  // the history cannot be rewritten by the app role, and another family cannot read it
  await assert.rejects(pool.query(`update record_audit set kind = 'investment'`), /permission denied/); await assert.rejects(pool.query('delete from record_audit'), /permission denied/);
  assert.equal((await dbB.query('select count(*)::int n from record_audit')).rows[0].n, 0);
  assert.match(txt((await go('owner', `/loans/${id}`)).text), /Edit history[^]*Changed: who with/);
  assert.doesNotMatch(txt((await go('asha', `/loans/${id}`)).text), /Edit history/); // members do not see the history
});

test('P1-02 a post without the form token is refused (CSRF), so a forged page cannot edit', async () => {
  const id = await loan({ who: 'Csrf' });
  const r = await realFetch(`${base}/loans/${id}/edit`, { method: 'POST', redirect: 'manual', headers: { cookie: `sid=${sid.owner}`, 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.test' }, body: new URLSearchParams({ v: await ver('loans', id), who: 'Forged', start: '2026-01-01', end: '', note: '' }) });
  assert.equal(r.status, 403); assert.equal((await one('select counterparty from loans where id = $1', [id])).counterparty, 'Csrf');
  const r2 = await realFetch(`${base}/investments/${id}/edit`, { method: 'POST', redirect: 'manual', headers: { cookie: `sid=${sid.owner}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'x' }) });
  assert.equal(r2.status, 403);
});
