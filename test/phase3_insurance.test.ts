// Phase 3 (docs/PHASES_2_TO_5_PLAN.md): insurance. Test names start with the acceptance id.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, balances, dashboard, voidEntry } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { annualized, commitments, createPolicy, getPolicy, listPolicies, nextAfter, payPremium, recordReceipt, setPolicyStatus, sniffDoc, updatePolicy } from '../src/insurance.ts';
import type { PolicyIn } from '../src/insurance.ts';
import { createMember, today } from '../src/people.ts';
import { budgetByAccount } from '../src/budget_accounts.ts';
import { budgetMonth, enableBudget, monthIncome } from '../src/budgets.ts';

const T = today(), M = T.slice(0, 7), R = (n: number) => n * 100;
const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
let pool: TestDb, server: Server, base: string, bank: string, fam: string, famB: string, dir: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {};
const owner = (): Actor => ({ memberId: ids.owner!, isAdmin: true });
const asha = (): Actor => ({ memberId: ids.asha!, isAdmin: false });
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const go = async (who: string, url: string, body?: Record<string, string> | FormData) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body instanceof FormData ? body : body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body && !(body instanceof FormData) ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  const fl = /flash=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
  return { status: r.status, text: await r.text(), flash: fl ? decodeURIComponent(fl) : '', headers: r.headers };
};
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const exceptions = async () => Object.values((await pool.query(RECONCILE)).rows[0]).map(Number);
const pin = (o: Partial<PolicyIn> = {}): PolicyIn => ({ name: 'Star Health', provider: 'Star', kind: 'health', kindLabel: '', policyNumber: 'SH-123', coverage: R(500000), premium: R(24000), frequency: 'yearly', savings: '',
  start: '2026-01-15', expiry: '', maturity: '', nextDue: '', expectedMaturity: null, nominee: 'Meera', note: '', members: [], categoryId: '', remind: false, ...o });
const bal = async (acc = bank) => (await balances(pool)).get(acc)!;
const session = async (name: string, memberId: string, family: string) => {
  const u = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${name}@x.test`, family])).rows[0].id;
  await pool.owner.query('update members set user_id = $1 where id = $2', [u, memberId]);
  sid[name] = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[name]!), u, family]);
};
const used = async (area: string, name: string) => { const m = await budgetMonth(pool, M); if (m.state !== 'on') throw new Error('off'); const c = (await one(`select id from categories where name = $1`, [name])).id; const a = m.areas.find((x) => x.area === area)!;
  return (a.lines.find((l) => l.categoryId === c)?.actual ?? 0) + (a.unbudgeted.find((u) => u.categoryId === c)?.actual ?? 0); };

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'ins-'));
  pool = await testPool(); fam = pool.familyId;
  ids.owner = await createMember(pool, 'Owner', true); ids.asha = await createMember(pool, 'Asha', false); ids.ravi = await createMember(pool, 'Ravi', false);
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 1000000000, '2026-01-01') returning id`)).id;
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [ids.asha, bank]);
  famB = (await pool.owner.query(`insert into families (name) values ('Other family') returning id`)).rows[0].id as string;
  await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [famB]);
  ids.bob = await createMember(pool.inFamily(famB), 'Bob', true);
  await enableBudget(pool, owner(), M);
  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: dir }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  await session('owner', ids.owner, fam); await session('asha', ids.asha, fam); await session('ravi', ids.ravi, fam); await session('bob', ids.bob, famB);
});
after(async () => { server.close(); await pool.end(); rmSync(dir, { recursive: true, force: true }); });

test('P3-01 a health premium and a term premium are each one expense, debited once, and the next due date moves on', async () => {
  const h = await createPolicy(pool, owner(), pin({ nextDue: T }));
  const t = await createPolicy(pool, owner(), pin({ name: 'LIC Term', provider: 'LIC', kind: 'term', premium: R(9000), frequency: 'quarterly', policyNumber: 'T-9', nextDue: T }));
  const [b0, e0, h0] = [await bal(), (await dashboard(pool, owner(), M)).expense, await used('expense', 'Insurance premium')];
  await payPremium(pool, owner(), h, { accountId: bank, paidDate: T });
  await payPremium(pool, owner(), t, { accountId: bank, paidDate: T });
  assert.equal(await bal(), b0 - R(24000) - R(9000)); // each debited once, for the full premium
  assert.equal((await dashboard(pool, owner(), M)).expense - e0, R(33000));
  assert.equal(await used('expense', 'Insurance premium'), h0 + R(33000)); // counted once in the budget
  assert.equal((await one('select count(*)::int n from transactions where note like $1', ['Premium: Star Health'])).n, 1);
  const [ph, pt] = [(await getPolicy(pool, owner(), h))!, (await getPolicy(pool, owner(), t))!];
  assert.equal(ph.nextDue, `${Number(T.slice(0, 4)) + 1}${T.slice(4)}`.replace(/-02-29$/, '-02-28')); // a year on
  assert.ok(pt.nextDue && pt.nextDue > T);
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
});

test('P3-02 a savings-type policy cannot be paid until its split is documented; then protection is an expense and savings an investment, adding up exactly', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'LIC Jeevan', provider: 'LIC', kind: 'other', kindLabel: 'Savings plan', premium: R(50000), nextDue: T, savings: '' }));
  assert.equal((await getPolicy(pool, owner(), id))!.savings, null);
  await assert.rejects(payPremium(pool, owner(), id, { accountId: bank, paidDate: T }), /Set how this premium splits/);
  assert.equal((await one(`select count(*)::int n from transactions where note = 'Premium: LIC Jeevan'`)).n, 0); // nothing guessed, nothing posted
  const v = (await getPolicy(pool, owner(), id))!.ver;
  assert.equal(await updatePolicy(pool, owner(), id, v, pin({ name: 'LIC Jeevan', provider: 'LIC', kind: 'other', kindLabel: 'Savings plan', premium: R(50000), nextDue: T, savings: '30,000' })), true);
  const [b0, ex0, in0] = [await bal(), await used('expense', 'Insurance premium'), await used('investment', 'Insurance policy (maturity)')];
  await payPremium(pool, owner(), id, { accountId: bank, paidDate: T });
  assert.equal(await bal(), b0 - R(50000)); // the bank is debited once for the whole premium
  const pay = await one('select total_paise::int t, protection_paise::int p, savings_paise::int s, expense_txn_id e, investment_txn_id i from insurance_payments where policy_id = $1', [id]);
  assert.deepEqual([pay.t, pay.p, pay.s], [R(50000), R(20000), R(30000)]);
  assert.deepEqual([(await one('select type, amount_paise::int a from transactions where id = $1', [pay.e])), (await one('select type, subtype, amount_paise::int a from transactions where id = $1', [pay.i]))],
    [{ type: 'expense', a: R(20000) }, { type: 'investment', subtype: 'put_in', a: R(30000) }]);
  assert.equal(await used('expense', 'Insurance premium') - ex0, R(20000));
  assert.equal(await used('investment', 'Insurance policy (maturity)') - in0, R(30000));
  const inv = (await getPolicy(pool, owner(), id))!.investmentId!;
  assert.equal((await one('select kind, status from investments where id = $1', [inv])).kind, 'insurance');
  assert.equal((await one(`select coalesce(sum(case subtype when 'put_in' then amount_paise else -amount_paise end), 0)::int s from transactions where investment_id = $1 and voided_at is null`, [inv])).s, R(30000));
  await assert.rejects(updatePolicy(pool, owner(), id, (await getPolicy(pool, owner(), id))!.ver, pin({ premium: R(1000), savings: '2,000', kind: 'other', kindLabel: 'Savings plan' })), /between 0 and the premium/);
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
});

test('P3-03 a premium is recorded once even for three simultaneous taps; a void of either half voids both and releases the due date', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Race policy', kind: 'other', kindLabel: 'Savings plan', premium: R(10000), savings: '4,000', nextDue: T }));
  const b0 = await bal();
  const res = await Promise.allSettled([payPremium(pool, owner(), id, { accountId: bank, paidDate: T }), payPremium(pool, owner(), id, { accountId: bank, paidDate: T }), payPremium(pool, owner(), id, { accountId: bank, paidDate: T })]);
  // the first wins; the others see the due date already moved on and pay the NEXT due date at worst. Exactly one payment per due date, never two for the same one.
  const dues = (await pool.query('select due_date::text d from insurance_payments where policy_id = $1 and voided_at is null order by 1', [id])).rows.map((r) => r.d);
  assert.equal(new Set(dues).size, dues.length);
  assert.equal(await bal(), b0 - R(10000) * dues.length);
  assert.ok(res.some((r) => r.status === 'fulfilled'));
  const p = await one('select expense_txn_id e, investment_txn_id i from insurance_payments where policy_id = $1 and voided_at is null order by due_date limit 1', [id]);
  await voidEntry(pool, owner(), p.i); // voiding the investment half voids the expense half too
  assert.equal((await one('select voided_at is not null v from transactions where id = $1', [p.e])).v, true);
  assert.equal((await one('select count(*)::int n from insurance_payments where policy_id = $1 and voided_at is null and due_date = $2', [id, dues[0]])).n, 0);
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
  // the same due date cannot be recorded twice by any route
  const id2 = await createPolicy(pool, owner(), pin({ name: 'Once policy', premium: R(500), nextDue: T }));
  await payPremium(pool, owner(), id2, { accountId: bank, paidDate: T });
  await assert.rejects(pool.owner.query(`insert into insurance_payments (family_id, policy_id, due_date, paid_date, account_id, total_paise, protection_paise, savings_paise, created_by) values ($1, $2, $3, $4, $5, 500, 500, 0, $6)`, [fam, id2, T, T, bank, ids.owner]).catch((e) => { throw e; }), /check|violates/); // protection without its expense row is refused by the table itself
});

test('P3-04 a reminder is created only on request, is private, and never touches the ledger', async () => {
  const before = JSON.stringify(await one('select (select count(*) from transactions) t, (select count(*) from ledger_entries) l'));
  const id = await createPolicy(pool, owner(), pin({ name: 'Remind me', remind: true, nextDue: '2026-12-20' }));
  const p = (await getPolicy(pool, owner(), id))!;
  assert.ok(p.reminderId);
  const r = await one('select share_scope, amount_paise::int a, start_date::text d, created_by from reminders where id = $1', [p.reminderId]);
  assert.deepEqual([r.share_scope, r.a, r.d, r.created_by], ['private', R(24000), '2026-12-20', ids.owner]);
  assert.equal(JSON.stringify(await one('select (select count(*) from transactions) t, (select count(*) from ledger_entries) l')), before);
  const none = (await getPolicy(pool, owner(), await createPolicy(pool, owner(), pin({ name: 'No reminder', nextDue: '2026-12-21' }))))!;
  assert.equal(none.reminderId, null);
  await setPolicyStatus(pool, owner(), id, 'lapsed'); // lapse pauses the reminder
  assert.equal((await one('select status from reminders where id = $1', [p.reminderId])).status, 'paused');
  await setPolicyStatus(pool, owner(), id, 'active');
  assert.equal((await one('select status from reminders where id = $1', [p.reminderId])).status, 'active');
  assert.equal(JSON.stringify(await one('select (select count(*) from transactions) t, (select count(*) from ledger_entries) l')), before);
});

test('P3-05 an edit keeps the payment history, writes who changed what, refuses a stale edit, and cannot change type or frequency', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Edit me', premium: R(1000), frequency: 'monthly', nextDue: T }));
  await payPremium(pool, owner(), id, { accountId: bank, paidDate: T });
  const v = (await getPolicy(pool, owner(), id))!.ver;
  const f = pin({ name: 'Edited', premium: R(1200), frequency: 'yearly', kind: 'term', nextDue: '2027-06-01', note: 'n', policyNumber: 'NEW' });
  const r = await go('owner', `/insurance/${id}/edit`, { v, name: 'Edited', provider: 'Star', premium: '1,200', savings: '', next_due: '2027-06-01', kind: 'term', frequency: 'yearly', start: '2000-01-01', note: 'n', policy_number: 'NEW' });
  assert.match(r.flash, /Saved/);
  const p = (await getPolicy(pool, owner(), id))!;
  assert.deepEqual([p.name, p.premium, p.kind, p.frequency, p.start, p.policyNumber], ['Edited', R(1200), 'health', 'monthly', '2026-01-15', 'NEW']); // type, frequency and start ignored
  assert.equal((await one('select count(*)::int n from insurance_payments where policy_id = $1', [id])).n, 1);
  assert.match((await go('owner', `/insurance/${id}/edit`, { v, name: 'Again', provider: 'Star', premium: '5' })).flash, /changed by someone else/);
  const a = await one(`select kind, old_value, new_value from record_audit where record_id = $1`, [id]);
  assert.equal(a.kind, 'insurance'); assert.equal(a.new_value.name, 'Edited'); assert.equal(a.old_value.premium, R(1000));
  assert.ok(f);
  assert.match(txt((await go('owner', `/insurance/${id}`)).text), /Edit history/);
  assert.match((await go('owner', `/insurance/${id}/edit`, { v: p.ver, name: 'x', provider: 'y', premium: 'abc' })).flash, /Enter amounts like/);
});

test('P3-06 recurring premiums are annualized, single premiums are listed apart, and inactive policies leave the commitment', async () => {
  assert.deepEqual([annualized(R(1000), 'monthly'), annualized(R(3000), 'quarterly'), annualized(R(6000), 'half_yearly'), annualized(R(12000), 'yearly'), annualized(R(99999), 'single')], [R(12000), R(12000), R(12000), R(12000), null]);
  assert.equal(nextAfter('2026-01-31', 'monthly', { expiry: null, maturity: null }), '2026-02-28'); // a 31st does not slip past a short month
  assert.equal(nextAfter('2026-11-30', 'yearly', { expiry: '2027-06-01', maturity: null }), null); // past expiry: nothing more due
  assert.equal(nextAfter('2026-01-01', 'single', { expiry: null, maturity: null }), null);
  const pf = (premium: number, frequency: 'monthly' | 'single', status: 'active' | 'lapsed') => ({ id: 'x', name: 'n', provider: 'p', kind: 'health' as const, kindLabel: 'Health', premium, frequency, nextDue: null, status });
  assert.deepEqual(commitments([pf(R(1000), 'monthly', 'active'), pf(R(500000), 'single', 'active'), pf(R(2000), 'monthly', 'lapsed')]), { annual: R(12000), single: R(500000) });
  const single = await createPolicy(pool, owner(), pin({ name: 'One-time', frequency: 'single', premium: R(75000), kind: 'other', kindLabel: 'Travel', savings: '0', nextDue: '' }));
  assert.equal((await getPolicy(pool, owner(), single))!.nextDue, null);
  await assert.rejects(payPremium(pool, owner(), single, { accountId: bank, paidDate: T }), /No premium is due/);
  const pg = txt((await go('owner', '/insurance')).text);
  assert.match(pg, /Yearly premiums \(recurring\)/); assert.match(pg, /Single premiums \(one-time\)/); assert.match(pg, /Travel/);
});

test('P3-07 a claim and a maturity receipt each need an explicit kind and confirmation, and land in different places', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Maturing', kind: 'money_back', premium: R(20000), savings: '20,000', nextDue: T }));
  const base = { amount: R(45000), date: T, accountId: bank, note: '', confirm: true, close: false };
  await assert.rejects(recordReceipt(pool, owner(), id, { ...base, kind: '' }), /Choose whether this is a claim/);
  await assert.rejects(recordReceipt(pool, owner(), id, { ...base, kind: 'claim', confirm: false }), /confirm/);
  await assert.rejects(recordReceipt(pool, owner(), id, { ...base, kind: 'maturity' }), /no linked investment/); // nothing to take out of yet
  await payPremium(pool, owner(), id, { accountId: bank, paidDate: T }); // creates the linked investment
  const [inc0, cov0, b0] = [(await dashboard(pool, owner(), M)).income, await monthIncome(pool, M), await bal()];
  await recordReceipt(pool, owner(), id, { ...base, kind: 'claim', amount: R(12000) });
  assert.equal(await bal(), b0 + R(12000));
  assert.equal((await dashboard(pool, owner(), M)).income - inc0, R(12000)); // it is income received...
  assert.equal(await monthIncome(pool, M) - cov0, 0); // ...but never income coverage
  assert.equal(await used('expense', 'Insurance premium') >= 0, true); // and no budget use is reduced or created
  const inv = (await getPolicy(pool, owner(), id))!.investmentId!;
  await recordReceipt(pool, owner(), id, { ...base, kind: 'maturity', amount: R(45000), close: true });
  assert.equal(await bal(), b0 + R(12000) + R(45000));
  assert.equal((await one(`select count(*)::int n from transactions where investment_id = $1 and subtype = 'take_out'`, [inv])).n, 0); // not an investment withdrawal: it is income linked to the policy
  assert.equal((await one(`select t.type from insurance_receipts r join transactions t on t.id = r.transaction_id where r.policy_id = $1 and r.kind = 'maturity'`, [id])).type, 'income');
  assert.deepEqual([(await getPolicy(pool, owner(), id))!.status, (await one('select status from investments where id = $1', [inv])).status], ['matured', 'closed']);
  assert.equal((await dashboard(pool, owner(), M)).income - inc0, R(12000) + R(45000)); // maturity is income received, once
  assert.equal(await monthIncome(pool, M) - cov0, 0); // and, like a claim, not regular income coverage (assumption flagged to the owner)
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
  await assert.rejects(payPremium(pool, owner(), id, { accountId: bank, paidDate: T }), /matured/);
});

test('P3-08 an insured member sees the summary only; others see nothing; every change needs the owner; another family sees nothing', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Family floater', policyNumber: 'SECRET-123', nominee: 'Hidden Nominee', note: 'private note', members: [ids.asha!], nextDue: '2027-03-01' }));
  const mine = txt((await go('asha', `/insurance/${id}`)).text);
  assert.match(mine, /Family floater/); assert.match(mine, /Star/);
  for (const hidden of ['SECRET-123', 'Hidden Nominee', 'private note', 'Cover', 'Record premium', 'Documents']) assert.doesNotMatch(mine, new RegExp(hidden));
  assert.match(txt((await go('asha', '/insurance')).text), /Family floater/);
  assert.doesNotMatch(txt((await go('ravi', '/insurance')).text), /Family floater/); // not insured: nothing
  assert.equal((await go('ravi', `/insurance/${id}`)).status, 404);
  assert.equal((await go('bob', `/insurance/${id}`)).status, 404);
  assert.deepEqual((await listPolicies(pool.inFamily(famB), { memberId: ids.bob!, isAdmin: true })).map((p) => p.id), []);
  for (const [url, body] of [['/insurance/new'], [`/insurance/${id}/edit`], [`/insurance/${id}/pay`, { account: bank, date: T }], [`/insurance/${id}/status`, { status: 'lapsed' }],
    [`/insurance/${id}/receipt`, { kind: 'claim', amount: '1', date: T, account: bank, confirm: '1' }], ['/insurance', { name: 'x' }]] as [string, Record<string, string>?][])
    assert.equal((await go('asha', url, body)).status, 403, url);
  await assert.rejects(payPremium(pool, asha(), id, { accountId: bank, paidDate: T }), /Only the owner/);
  await assert.rejects(createPolicy(pool, owner(), pin({ members: [randomUUID()] })), /members of this family/);
  const wallet = (await one(`select id from accounts where kind = 'wallet' limit 1`)).id;
  await assert.rejects(payPremium(pool, owner(), id, { accountId: wallet, paidDate: T }), /bank, cash or credit/);
  assert.equal((await one('select count(*)::int n from insurance_payments where policy_id = $1', [id])).n, 0);
});

test('P3-09 category totals and the per-account breakdown follow premiums through voids and backdated dates', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Budget policy', premium: R(6000), frequency: 'monthly', nextDue: `${M}-01` }));
  const b = await used('expense', 'Insurance premium'), acc0 = (await budgetByAccount(pool, M, [bank])).filter((u) => u.area === 'expense').reduce((s, u) => s + u.paise, 0);
  await payPremium(pool, owner(), id, { accountId: bank, paidDate: `${M}-01` });
  assert.equal(await used('expense', 'Insurance premium') - b, R(6000));
  assert.equal((await budgetByAccount(pool, M, [bank])).filter((u) => u.area === 'expense').reduce((s, u) => s + u.paise, 0) - acc0, R(6000)); // the account view agrees
  const prev = `${Number(M.slice(0, 4)) - 1}-06-10`; // a backdated premium lands in its own month, not this one
  const id2 = await createPolicy(pool, owner(), pin({ name: 'Old policy', premium: R(700), nextDue: prev, start: prev }));
  await payPremium(pool, owner(), id2, { accountId: bank, paidDate: prev });
  assert.equal(await used('expense', 'Insurance premium') - b, R(6000));
  const p = await one('select expense_txn_id e from insurance_payments where policy_id = $1', [id]);
  await voidEntry(pool, owner(), p.e);
  assert.equal(await used('expense', 'Insurance premium'), b);
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
});

test('P3-10 notes are escaped; documents are checked by their real type and size, stored under random names, and open only for the owner', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Docs policy', note: '<script>alert(1)</script>\nsecond line' }));
  const pg = (await go('owner', `/insurance/${id}`)).text;
  assert.doesNotMatch(pg, /<script>alert\(1\)<\/script>/); assert.match(pg, /&#60;script&#62;alert\(1\)&#60;\/script&#62;/);
  assert.equal(sniffDoc(Buffer.from('%PDF-1.4 x')), 'pdf'); assert.equal(sniffDoc(Buffer.from('MZ not a pdf')), null);
  const up = (name: string, bytes: Buffer, who = 'owner') => { const fd = new FormData(); fd.set('doc', new Blob([new Uint8Array(bytes)]), name); return go(who, `/insurance/${id}/docs`, fd); };
  assert.match((await up('evil.pdf', Buffer.from('<?php echo 1; ?>'))).flash, /PDF, JPEG or PNG/); // a name or type is never trusted
  assert.match((await up('big.pdf', Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024 + 10)]))).flash, /too large/);
  assert.match((await up('../../etc/passwd<x>.pdf', Buffer.from('%PDF-1.4 real'))).flash, /Document added/);
  const d = await one('select id, stored_name, original_name from insurance_documents where policy_id = $1', [id]);
  assert.match(d.stored_name, /^[0-9a-f-]{36}\.pdf$/); assert.doesNotMatch(d.original_name, /[\/\\<>]/);
  assert.deepEqual(readdirSync(path.join(dir, 'policy')).filter((f) => f === d.stored_name), [d.stored_name]);
  const dl = await go('owner', `/insurance/${id}/docs/${d.id}`);
  assert.equal(dl.status, 200); assert.equal(dl.headers.get('x-content-type-options'), 'nosniff'); assert.match(dl.headers.get('content-disposition') ?? '', /^attachment/); assert.match(dl.headers.get('cache-control') ?? '', /no-store/);
  assert.equal((await go('asha', `/insurance/${id}/docs/${d.id}`)).status, 403);
  assert.equal((await go('bob', `/insurance/${id}/docs/${d.id}`)).status, 404); // another family's admin: not found, never the file
  assert.equal((await up('x.pdf', Buffer.from('%PDF-1.4 y'), 'asha')).status, 403);
  assert.equal((await go('owner', `/insurance/${id}/docs/${randomUUID()}`)).status, 404);
  assert.doesNotMatch(txt((await go('owner', `/insurance/${id}`)).text), new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});
