// VTT-26 Phase 3: LIC whole premium, maturity as income, insurance claims, reimbursements, conversion of old income entries, medical report. Test names start with V26-3.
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
import { createLoan } from '../src/loans.ts';
import { createInvestment, parsePct, setValue, updateInvestment } from '../src/investments.ts';
import { createMember, today } from '../src/people.ts';
import { budgetMonth, enableBudget, monthIncome } from '../src/budgets.ts';
import { addDocument, createPolicy, getPolicy, payPremium, recordReceipt } from '../src/insurance.ts';
import type { PolicyIn } from '../src/insurance.ts';
import { convertIncomeToReimbursement, createClaim, getClaim, linkExpense, listClaims, medicalReport, recordReimbursement, updateClaim } from '../src/claims.ts';
import { dashboard } from '../src/ledger.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Db } from '../src/db.ts';

const T = today(), M = T.slice(0, 7), R = (n: number) => n * 100;
const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
let pool: TestDb, server: Server, base: string, bank: string, fam: string, famB: string, dbB: Db;
const ids: Record<string, string> = {}, sid: Record<string, string> = {}, cat: Record<string, string> = {};
const owner = (): Actor => ({ memberId: ids.owner!, isAdmin: true });
const asha = (): Actor => ({ memberId: ids.asha!, isAdmin: false });
const NEXT = (() => { const [y, m] = M.split('-').map(Number) as [number, number]; return `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}`; })();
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
const _unusedLoan = (o: Partial<Parameters<typeof createLoan>[2]> = {}) => createLoan(pool, owner(), { direction: 'taken', who: 'Uncle', total: R(100000), paidBefore: 0, start: '2026-01-01', end: '2099-01-01', note: '', ...o });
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



const pin = (o: Partial<PolicyIn> = {}): PolicyIn => ({ name: 'Star Health', provider: 'Star', kind: 'health', kindLabel: '', policyNumber: 'SH-1', coverage: R(500000), premium: R(12000), frequency: 'yearly', savings: '',
  start: '2026-01-15', expiry: '', maturity: '', nextDue: T, expectedMaturity: null, nominee: '', note: '', members: [], categoryId: '', remind: false, ...o });
const bal = async () => (await balances(pool)).get(bank)!;
const counted = async () => {
  const m = await budgetMonth(pool, M); assert.equal(m.state, 'on');
  if (m.state !== 'on') return { expense: 0, investment: 0 };
  const rows = m.areas.flatMap((a) => [...a.lines.map((l) => ({ area: a.area, actual: l.actual })), ...a.unbudgeted.map((u) => ({ area: a.area, actual: u.actual }))]);
  const sum = (area: string) => rows.filter((r) => r.area === area).reduce((t, r) => t + r.actual, 0);
  return { expense: sum('expense'), investment: sum('investment') };
};
const medical = async () => (await one(`select id from categories where type = 'expense' and name = 'Groceries'`)).id as string; // stands in for a medical category

test('V26-3-01 LIC monthly premium 5,000: the whole premium is an investment put-in; health premium 12,000 is an expense', async () => {
  await enableBudget(pool, owner(), M);
  const lic = await createPolicy(pool, owner(), pin({ name: 'LIC Jeevan', provider: 'LIC', kind: 'endowment', premium: R(5000), frequency: 'monthly', savings: '1,000', coverage: R(1000000), expectedMaturity: R(100000) }));
  assert.equal((await getPolicy(pool, owner(), lic))!.savings, R(5000)); // a typed-in split is ignored for a maturity-bearing policy
  const c0 = await counted(), b0 = await bal();
  await payPremium(pool, owner(), lic, { accountId: bank, paidDate: T });
  const c1 = await counted();
  assert.deepEqual([b0 - await bal(), c1.investment - c0.investment, c1.expense - c0.expense], [R(5000), R(5000), 0]);
  assert.equal((await one('select expense_txn_id e from insurance_payments where policy_id = $1', [lic])).e, null);
  const health = await createPolicy(pool, owner(), pin({ name: 'Star Family', premium: R(12000) }));
  const c2 = await counted(), b1 = await bal();
  await payPremium(pool, owner(), health, { accountId: bank, paidDate: T });
  const c3 = await counted();
  assert.deepEqual([b1 - await bal(), c3.expense - c2.expense, c3.investment - c2.investment], [R(12000), R(12000), 0]);
});

test('V26-3-02 maturity receipt 100,000: income linked to the policy, bank credited once, policy closes, investment closed at zero, never twice, a void reopens', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Maturing LIC', provider: 'LIC', kind: 'money_back', premium: R(20000), nextDue: T, maturity: '2026-12-31' }));
  await payPremium(pool, owner(), id, { accountId: bank, paidDate: T });
  const inv = (await getPolicy(pool, owner(), id))!.investmentId!;
  const [b0, i0, cov0] = [await bal(), (await dashboard(pool, owner(), M)).income, await monthIncome(pool, M)];
  const tx = await recordReceipt(pool, owner(), id, { kind: 'maturity', amount: R(100000), date: T, accountId: bank, note: '', confirm: true, close: false });
  assert.equal(await bal(), b0 + R(100000));
  assert.equal((await dashboard(pool, owner(), M)).income - i0, R(100000));
  assert.equal(await monthIncome(pool, M) - cov0, 0); // not regular income coverage (assumption flagged to the owner)
  assert.deepEqual([(await getPolicy(pool, owner(), id))!.status, (await one('select status from investments where id = $1', [inv])).status], ['matured', 'closed']);
  assert.equal((await one('select value_paise::int v from investment_values where investment_id = $1 order by as_of desc limit 1', [inv])).v, 0);
  await assert.rejects(recordReceipt(pool, owner(), id, { kind: 'maturity', amount: R(100000), date: T, accountId: bank, note: '', confirm: true, close: false }), /already recorded|matured|Reopen/);
  assert.equal(await bal(), b0 + R(100000)); // credited once
  // an investment list shows the receipt as taken out, so the asset is not counted twice
  const r = (await pool.query(`select coalesce(sum(t.amount_paise) filter (where t.subtype = 'put_in'), 0)::int inv from transactions t where t.investment_id = $1 and t.voided_at is null`, [inv])).rows[0];
  assert.equal(r.inv, R(20000));
  // voiding the receipt puts everything back
  await voidEntry(pool, owner(), tx);
  assert.equal(await bal(), b0);
  assert.deepEqual([(await getPolicy(pool, owner(), id))!.status, (await one('select status from investments where id = $1', [inv])).status], ['active', 'active']);
  assert.equal((await one('select count(*)::int n from investment_values where investment_id = $1 and value_paise = 0', [inv])).n, 0);
});

test('V26-3-03 claims: many per policy, validated, member must be insured, status rules, cashless moves no money, owner only', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Claims policy', members: [ids.asha!, ids.ravi!] }));
  const base = { ref: 'CLM-1', kind: 'reimbursement', memberId: ids.asha!, submitted: T, claimed: R(100000), note: 'knee surgery' };
  await assert.rejects(createClaim(pool, asha(), id, base), /Only the owner/);
  await assert.rejects(createClaim(pool, owner(), id, { ...base, claimed: 0 }), /claimed amount/);
  await assert.rejects(createClaim(pool, owner(), id, { ...base, kind: 'x' }), /cashless or reimbursement/);
  await assert.rejects(createClaim(pool, owner(), id, { ...base, memberId: ids.owner! }), /insured under this policy/);
  const c1 = await createClaim(pool, owner(), id, base);
  await assert.rejects(createClaim(pool, owner(), id, base), /already has a claim with that reference/);
  const c2 = await createClaim(pool, owner(), id, { ...base, ref: 'CLM-2', kind: 'cashless', memberId: ids.ravi!, claimed: R(60000) });
  assert.equal((await listClaims(pool, id)).length, 2);
  const b0 = await bal(), t0 = await one('select count(*)::int n from transactions');
  // cashless: approve, settle to the hospital; no bank or ledger movement
  let v = (await getClaim(pool, c2))!.ver;
  await assert.rejects(updateClaim(pool, owner(), c2, v, { status: 'approved' }), /approved amount/);
  await assert.rejects(updateClaim(pool, owner(), c2, v, { approved: R(70000) }), /more than the claimed/);
  await assert.rejects(updateClaim(pool, owner(), c2, v, { status: 'settled' }), /settled amount and date/);
  assert.equal(await updateClaim(pool, owner(), c2, v, { status: 'partially_approved', approved: R(50000), reason: 'insurer cut' }), true);
  v = (await getClaim(pool, c2))!.ver;
  await assert.rejects(updateClaim(pool, owner(), c2, v, { settled: R(55000), settlementDate: T }), /cannot be more than/);
  await assert.rejects(updateClaim(pool, owner(), c2, v, { status: 'rejected' }), /cannot be rejected/);
  await updateClaim(pool, owner(), c2, v, { status: 'settled', settled: R(50000), settlementDate: T });
  assert.deepEqual([(await getClaim(pool, c2))!.status, (await getClaim(pool, c2))!.settled], ['settled', R(50000)]);
  assert.equal(await bal(), b0); assert.equal((await one('select count(*)::int n from transactions')).n, t0.n); // the insurer paying the hospital never touches a family account
  await assert.rejects(recordReimbursement(pool, owner(), c2, { amount: R(1), date: T, accountId: bank }), /cashless claim is paid by the insurer/);
  await assert.rejects(updateClaim(pool, owner(), c2, v, { note: 'stale' }), /changed by someone else/);
  // a reimbursement claim cannot have a settled amount, and rejecting works without money
  await assert.rejects(updateClaim(pool, owner(), c1, (await getClaim(pool, c1))!.ver, { settled: R(1), settlementDate: T }), /Only a cashless claim/);
  assert.equal(await updateClaim(pool, owner(), c1, (await getClaim(pool, c1))!.ver, { status: 'rejected', reason: 'insurer refused' }), true);
  assert.match((await one('select reason from record_audit where record_id = $1 order by at desc limit 1', [c1])).reason, /insurer refused/);
});

test('V26-3-04 hospital 100,000 paid by family, reimbursement 80,000 next month: expense unchanged, bank credited once, no income coverage, net out-of-pocket 20,000; cannot settle twice', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Reimb policy', members: [ids.asha!] }));
  const claim = await createClaim(pool, owner(), id, { ref: 'R-1', kind: 'reimbursement', memberId: ids.asha!, submitted: `${M}-05`, claimed: R(100000), note: '' });
  const exp = await add({ type: 'expense', categoryId: await medical(), amountPaise: R(100000), date: `${M}-05`, note: 'Hospital bill' });
  const [c0, b0, cov0, dash0] = [await counted(), await bal(), await monthIncome(pool, NEXT), (await dashboard(pool, owner(), M)).expense];
  await linkExpense(pool, owner(), claim, exp.id);
  await assert.rejects(linkExpense(pool, owner(), claim, exp.id), /already linked/);
  await updateClaim(pool, owner(), claim, (await getClaim(pool, claim))!.ver, { status: 'partially_approved', approved: R(80000) });
  await assert.rejects(recordReimbursement(pool, owner(), claim, { amount: R(80001), date: `${NEXT}-03`, accountId: bank }), /more than the insurer owes/);
  await assert.rejects(recordReimbursement(pool, owner(), claim, { amount: R(80000), date: `${NEXT}-03`, accountId: ids.owner! }), /bank or cash/);
  await recordReimbursement(pool, owner(), claim, { amount: R(80000), date: `${NEXT}-03`, accountId: bank });
  assert.equal(await bal(), b0 + R(80000)); // credited once
  await assert.rejects(recordReimbursement(pool, owner(), claim, { amount: R(1), date: `${NEXT}-04`, accountId: bank }), /more than the insurer owes/); // the settlement cannot be recorded twice
  assert.equal(await bal(), b0 + R(80000));
  assert.deepEqual(await counted(), c0); // medical budget use is neither reversed nor changed
  assert.equal((await dashboard(pool, owner(), M)).expense, dash0); // the original expense is unchanged
  assert.equal(await monthIncome(pool, NEXT) - cov0, 0); // not regular income coverage
  const cl = (await getClaim(pool, claim))!;
  assert.deepEqual([cl.familyPaid, cl.received, cl.status], [R(100000), R(80000), 'settled']);
  const thisMonth = await medicalReport(pool, M), later = await medicalReport(pool, NEXT);
  assert.deepEqual([thisMonth.gross, thisMonth.reimbursed, thisMonth.net], [R(100000), 0, R(100000)]);
  assert.deepEqual([later.gross, later.reimbursed, later.net], [0, R(80000), -R(80000)]); // received in a later month shows in that month
  const row = later.claims.find((x) => x.id === claim)!;
  assert.deepEqual([row.familyPaid, row.reimbursed, row.netOutOfPocket], [R(100000), R(80000), R(20000)]); // net out-of-pocket 20,000 over the claim's life
  // voiding the reimbursement entry frees the amount again
  const rec = await one(`select transaction_id t from insurance_receipts where claim_id = $1`, [claim]);
  await voidEntry(pool, owner(), rec.t);
  assert.equal(await bal(), b0);
  assert.equal((await getClaim(pool, claim))!.received, 0);
  const page = txt((await go('owner', '/insurance/medical')).text);
  assert.match(page, /Net out-of-pocket/);
});

test('V26-3-05 existing income entries can be converted to reimbursements without changing the bank balance; audited, reasoned, once, owner only', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Convert policy', members: [ids.asha!] }));
  const claim = await createClaim(pool, owner(), id, { ref: 'C-9', kind: 'reimbursement', memberId: ids.asha!, submitted: T, claimed: R(30000), note: '' });
  const salary = (await one(`select id from categories where type = 'income' limit 1`)).id as string;
  const inc = await add({ type: 'income', categoryId: salary, amountPaise: R(25000), note: 'Insurer paid back' });
  const [b0, cov0, d0, n0] = [await bal(), await monthIncome(pool, M), (await dashboard(pool, owner(), M)).income, (await one('select count(*)::int n from transactions')).n];
  await assert.rejects(convertIncomeToReimbursement(pool, asha(), { transactionId: inc.id, policyId: id, claimId: '', reason: 'x' }), /Only the owner/);
  await assert.rejects(convertIncomeToReimbursement(pool, owner(), { transactionId: inc.id, policyId: id, claimId: '', reason: '  ' }), /reason/);
  await assert.rejects(convertIncomeToReimbursement(pool, owner(), { transactionId: inc.id, policyId: id, claimId: claim, reason: 'x' }).then(() => convertIncomeToReimbursement(pool, owner(), { transactionId: inc.id, policyId: id, claimId: '', reason: 'again' })), /already recorded/);
  assert.equal(await bal(), b0); // the bank balance did not move
  assert.equal((await one('select count(*)::int n from transactions')).n, n0); // no entry was created or rewritten
  assert.equal(await monthIncome(pool, M), cov0 - R(25000)); // it stops counting toward regular income coverage
  assert.equal((await dashboard(pool, owner(), M)).income, d0); // and the income entry itself is unchanged
  assert.equal((await getClaim(pool, claim))!.received, R(25000));
  const a = await one(`select reason, old_value, new_value from record_audit where record_id = $1 and kind = 'insurance' order by at desc limit 1`, [id]);
  assert.deepEqual([a.reason, a.new_value.classification], ['x', 'insurance reimbursement']);
  // the claim cannot be over-paid by a second conversion
  const inc2 = await add({ type: 'income', categoryId: salary, amountPaise: R(6000) });
  await assert.rejects(convertIncomeToReimbursement(pool, owner(), { transactionId: inc2.id, policyId: id, claimId: claim, reason: 'y' }), /more than the insurer owes/);
  // screens: owner opens them, a member is refused
  assert.match(txt((await go('owner', '/insurance/convert')).text), /Convert income to reimbursement/);
  assert.equal((await go('asha', '/insurance/convert')).status, 403);
  assert.equal((await go('asha', `/insurance/${id}/claims/${claim}`)).status, 403);
  assert.equal((await go('asha', '/insurance/medical')).status, 403);
  assert.equal((await go('bob', `/insurance/${id}/claims/${claim}`)).status, 404); // another family's owner sees nothing
});

test('V26-3-06 claim screens: create, update, link, receive through the forms; documents attach to a claim; other families see nothing', async () => {
  const id = await createPolicy(pool, owner(), pin({ name: 'Screen policy', members: [ids.asha!] }));
  const r = await go('owner', `/insurance/${id}/claims`, { ref: 'S-1', kind: 'reimbursement', member: ids.asha!, submitted: T, claimed: '10,000', note: 'x' });
  assert.equal(r.status, 302);
  const claim = (await one('select id from insurance_claims where policy_id = $1', [id])).id as string;
  assert.match(txt((await go('owner', `/insurance/${id}`)).text), /Claims.*S-1/);
  const page = txt((await go('owner', `/insurance/${id}/claims/${claim}`)).text);
  assert.match(page, /Still due from the insurer/); assert.match(page, /Update the claim/);
  const exp = await add({ type: 'expense', categoryId: await medical(), amountPaise: R(10000) });
  assert.match((await go('owner', `/insurance/${id}/claims/${claim}/expense`, { transaction: exp.id })).flash, /linked/);
  assert.match((await go('owner', `/insurance/${id}/claims/${claim}/receive`, { amount: '10,000', date: T, account: bank })).flash, /Recorded/);
  assert.match((await go('owner', `/insurance/${id}/claims/${claim}/receive`, { amount: '1', date: T, account: bank })).flash, /more than the insurer owes|rejected/);
  assert.equal((await go('bob', `/insurance/${id}/claims/${claim}`)).status, 404);
  // a claim document is stored against the claim and listed there, not on the policy
  const dir = mkdtempSync(path.join(tmpdir(), 'vtt26-'));
  await addDocument(pool, owner(), dir, id, { buffer: Buffer.from('%PDF-1.4 test'), originalname: 'bill.pdf' }, claim);
  assert.match(txt((await go('owner', `/insurance/${id}/claims/${claim}`)).text), /bill\.pdf/);
  assert.doesNotMatch(txt((await go('owner', `/insurance/${id}`)).text), /bill\.pdf/);
  await assert.rejects(addDocument(pool, owner(), dir, id, { buffer: Buffer.from('%PDF-1.4 test'), originalname: 'x.pdf' }, randomUUID()), /Claim not found/);
  // wrong claim id in the URL is a 404
  assert.equal((await go('owner', `/insurance/${randomUUID()}/claims/${claim}`)).status, 404);
});
