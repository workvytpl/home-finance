import { randomUUID } from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import type { Q } from './budgets.ts';
import { addMonths, UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { cleanNote, editHistory, hidden, historyBlock, recordEdit, UUID_RE, validDate } from './record_edit.ts';
import { chip, empty, field, group, html, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

// VTT-26 Phase 3: insurance claims. A claim is a record about a request to the insurer. It never moves money by itself:
//  - what the family paid for the treatment is an ordinary expense entry (it keeps its own category and budget use) that is LINKED to the claim;
//  - a reimbursement the insurer pays back is ONE income entry in "Insurance claim" linked to the claim (never regular income coverage, never a reversal
//    of the earlier medical budget use);
//  - a cashless claim is the insurer paying the hospital directly: only the settled amount is noted, the family's bank balance does not move.
// Everything here is owner-only: claims hold health information.

export const CLAIM_STATUS = { submitted: 'Submitted', pending: 'Pending', approved: 'Approved', partially_approved: 'Partially approved', rejected: 'Rejected', settled: 'Settled' } as const;
export type ClaimStatus = keyof typeof CLAIM_STATUS;
export const CLAIM_KIND = { reimbursement: 'Reimbursement (the family pays first)', cashless: 'Cashless (the insurer pays the hospital)' } as const;
export type ClaimKind = keyof typeof CLAIM_KIND;

const onlyOwner = (a: Actor) => { if (!a.isAdmin) throw new UserError('Only the owner can manage insurance claims.'); };
const money = (v: number | null, what: string) => { if (v !== null && (!Number.isInteger(v) || v < 0 || v > MAX_PAISE)) throw new UserError(`Enter ${what} as an amount like 45,000.`); };
const text = (s: string | undefined, max: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;

export type ClaimIn = { ref: string; kind: string; memberId: string; submitted: string; claimed: number | null; note: string };
export type ClaimRow = { id: string; policyId: string; ref: string | null; kind: ClaimKind; memberId: string; member: string; submitted: string; claimed: number; approved: number | null; settled: number | null; settlementDate: string | null;
  status: ClaimStatus; note: string | null; ver: string; received: number; familyPaid: number };

const SELECT = `select c.*, c.submitted_date::text sd, c.settlement_date::text std, c.updated_at::text ver, m.name member,
    coalesce((select sum(r.amount_paise) from insurance_receipts r join transactions t on t.id = r.transaction_id where r.claim_id = c.id and t.voided_at is null), 0) received,
    coalesce((select sum(t.amount_paise) from insurance_claim_expenses x join transactions t on t.id = x.transaction_id where x.claim_id = c.id and t.voided_at is null), 0) paid
  from insurance_claims c join members m on m.id = c.member_id`;
const rowOf = (r: any): ClaimRow => ({ id: r.id, policyId: r.policy_id, ref: r.claim_ref, kind: r.kind, memberId: r.member_id, member: r.member, submitted: r.sd, claimed: Number(r.claimed_paise),
  approved: r.approved_paise === null ? null : Number(r.approved_paise), settled: r.settled_paise === null ? null : Number(r.settled_paise), settlementDate: r.std, status: r.status, note: r.note, ver: r.ver,
  received: Number(r.received), familyPaid: Number(r.paid) });

export async function listClaims(pool: Db, policyId: string): Promise<ClaimRow[]> {
  if (!UUID_RE.test(policyId)) return [];
  return (await pool.query(`${SELECT} where c.policy_id = $1 order by c.submitted_date desc, c.created_at desc`, [policyId])).rows.map(rowOf);
}
export async function getClaim(pool: Db, id: string): Promise<ClaimRow | null> {
  if (!UUID_RE.test(id)) return null;
  const r = (await pool.query(`${SELECT} where c.id = $1`, [id])).rows[0];
  return r ? rowOf(r) : null;
}

/** What the insurer can still be asked to pay on this claim: the approved amount, or the claimed amount until it is approved. */
const cap = (c: { approved: number | null; claimed: number }) => c.approved ?? c.claimed;

export async function createClaim(pool: Db, a: Actor, policyId: string, f: ClaimIn): Promise<string> {
  onlyOwner(a);
  if (!UUID_RE.test(policyId)) throw new UserError('Policy not found.');
  if (!(f.kind in CLAIM_KIND)) throw new UserError('Choose cashless or reimbursement.');
  if (!validDate(f.submitted)) throw new UserError('Enter the date the claim was submitted.');
  if (f.claimed === null || f.claimed <= 0 || f.claimed > MAX_PAISE) throw new UserError('Enter the claimed amount, like 1,00,000.');
  if (!UUID_RE.test(f.memberId)) throw new UserError('Choose the insured family member.');
  const ref = text(f.ref, 60);
  if (!(await pool.query('select 1 from insurance_policies where id = $1', [policyId])).rowCount) throw new UserError('Policy not found.');
  const insured = (await pool.query('select member_id from insurance_policy_members where policy_id = $1', [policyId])).rows.map((r) => r.member_id);
  if (insured.length ? !insured.includes(f.memberId) : !(await pool.query('select 1 from members where id = $1 and active', [f.memberId])).rowCount) throw new UserError('Choose a member insured under this policy.');
  try {
    return (await pool.query(`insert into insurance_claims (policy_id, claim_ref, kind, member_id, submitted_date, claimed_paise, note, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [policyId, ref, f.kind, f.memberId, f.submitted, f.claimed, cleanNote(f.note), a.memberId])).rows[0].id;
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new UserError('This policy already has a claim with that reference.');
    throw e;
  }
}

export type ClaimEdit = { ref?: string; status?: string; approved?: number | null; settled?: number | null; settlementDate?: string; note?: string; reason?: string };
export async function updateClaim(pool: Db, a: Actor, id: string, ver: string, f: ClaimEdit): Promise<boolean> {
  onlyOwner(a);
  if (!UUID_RE.test(id)) throw new UserError('Claim not found.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    const q: Q = (sql, p) => c.query(sql, p);
    const row = (await q(`${SELECT} where c.id = $1 for update of c`, [id])).rows[0];
    if (!row) throw new UserError('Claim not found.');
    const cur = rowOf(row);
    if (cur.ver !== ver) throw new UserError('This was changed by someone else while you were editing. Reload the page and try again.');
    const ref = f.ref === undefined ? cur.ref : text(f.ref, 60);
    const status = (f.status ?? cur.status) as ClaimStatus;
    if (!(status in CLAIM_STATUS)) throw new UserError('Choose a status.');
    const approved = f.approved === undefined ? cur.approved : f.approved, settled = f.settled === undefined ? cur.settled : f.settled;
    const sdate = f.settlementDate === undefined ? cur.settlementDate : f.settlementDate || null;
    money(approved, 'the approved amount'); money(settled, 'the settled amount');
    if (approved !== null && approved > cur.claimed) throw new UserError(`The approved amount cannot be more than the claimed amount (${formatPaise(cur.claimed)}).`);
    if (settled !== null && cur.kind !== 'cashless') throw new UserError('Only a cashless claim has a settled amount here. A reimbursement is settled by recording the money received.');
    if (settled !== null && settled > cap({ approved, claimed: cur.claimed })) throw new UserError(`The settled amount cannot be more than ${formatPaise(cap({ approved, claimed: cur.claimed }))}.`);
    if (cur.kind === 'reimbursement' && approved !== null && approved < cur.received) throw new UserError(`${formatPaise(cur.received)} has already been received on this claim, so the approved amount cannot be lower.`);
    if (sdate && !validDate(sdate)) throw new UserError('Enter a valid settlement date.');
    if (settled !== null && settled > 0 && !sdate) throw new UserError('Enter the settlement date.');
    if (status === 'approved' && (approved === null || approved !== cur.claimed)) throw new UserError('Enter the approved amount (all of the claim) first, or choose Partially approved.');
    if (status === 'partially_approved' && (approved === null || approved >= cur.claimed)) throw new UserError('Partially approved needs an approved amount below the claimed amount.');
    if (status === 'rejected' && ((approved ?? 0) > 0 || cur.received > 0 || (settled ?? 0) > 0)) throw new UserError('A claim with an approved or settled amount cannot be rejected.');
    if (status === 'settled' && (cur.kind === 'cashless' ? (settled ?? 0) <= 0 : cur.received <= 0)) throw new UserError(cur.kind === 'cashless' ? 'Enter the settled amount and date first.' : 'Record the money received first.');
    const changed = await recordEdit(q, a, 'insurance', id, { ref: cur.ref, status: cur.status, approved: cur.approved, settled: cur.settled, settled_on: cur.settlementDate, note: cur.note },
      { ref, status, approved, settled, settled_on: sdate, note: f.note === undefined ? cur.note : cleanNote(f.note) }, f.reason);
    if (changed) await q(`update insurance_claims set claim_ref = $2, status = $3, approved_paise = $4, settled_paise = $5, settlement_date = $6, note = $7, updated_at = clock_timestamp() where id = $1`,
      [id, ref, status, approved, settled, sdate, f.note === undefined ? cur.note : cleanNote(f.note)]);
    await c.query('commit');
    return changed;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    if ((e as { code?: string }).code === '23505') throw new UserError('This policy already has a claim with that reference.');
    throw e;
  } finally { c.release(); }
}

/** Links an expense the family paid (it stays in its own category and budget use) to a claim. One expense belongs to one claim. */
export async function linkExpense(pool: Db, a: Actor, claimId: string, txnId: string): Promise<void> {
  onlyOwner(a);
  if (!UUID_RE.test(claimId) || !UUID_RE.test(txnId)) throw new UserError('Choose an expense.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    if (!(await c.query('select 1 from insurance_claims where id = $1 for update', [claimId])).rowCount) throw new UserError('Claim not found.');
    const t = (await c.query('select type, voided_at from transactions where id = $1', [txnId])).rows[0];
    if (!t || t.type !== 'expense' || t.voided_at) throw new UserError('Choose an expense that has not been voided.');
    await c.query('insert into insurance_claim_expenses (claim_id, transaction_id, created_by) values ($1, $2, $3)', [claimId, txnId, a.memberId]);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback').catch(() => {});
    if ((e as { code?: string }).code === '23505') throw new UserError('That expense is already linked to a claim.');
    throw e;
  } finally { c.release(); }
}

/**
 * The insurer paid the family back. One income entry in "Insurance claim" credits the chosen account once; it is linked to the claim and the policy.
 * The total received on a claim can never exceed what the insurer approved (or what was claimed until then), so a settlement cannot be recorded twice.
 */
export async function recordReimbursement(pool: Db, a: Actor, claimId: string, f: { amount: number | null; date: string; accountId: string; note?: string }): Promise<string> {
  onlyOwner(a);
  if (f.amount === null || f.amount <= 0 || f.amount > MAX_PAISE) throw new UserError('Enter the amount received, like 80,000.');
  if (!validDate(f.date)) throw new UserError('Enter a valid date.');
  if (!UUID_RE.test(claimId)) throw new UserError('Claim not found.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    const q: Q = (sql, p) => c.query(sql, p);
    if (!(await q('select 1 from insurance_claims where id = $1 for update', [claimId])).rowCount) throw new UserError('Claim not found.');
    const cl = rowOf((await q(`${SELECT} where c.id = $1`, [claimId])).rows[0]);
    const pol = (await q('select name from insurance_policies where id = $1', [cl.policyId])).rows[0];
    if (cl.kind !== 'reimbursement') throw new UserError('A cashless claim is paid by the insurer to the hospital. Note it as settled instead; no money comes to your account.');
    if (cl.status === 'rejected') throw new UserError('This claim was rejected.');
    if (cl.received + f.amount > cap(cl)) throw new UserError(`That is more than the insurer owes on this claim. ${formatPaise(Math.max(0, cap(cl) - cl.received))} is still due of ${formatPaise(cap(cl))}.`);
    const acc = UUID_RE.test(f.accountId) ? (await q('select id, kind, status from accounts where id = $1', [f.accountId])).rows[0] : null;
    if (!acc || !['bank', 'cash'].includes(acc.kind) || acc.status !== 'active') throw new UserError('Choose the bank or cash account the money went into.');
    const cat = (await q(`select id from categories where type = 'income' and active and name = 'Insurance claim'`)).rows[0]?.id;
    if (!cat) throw new UserError('Add an income category called Insurance claim first.');
    const note = `Insurance reimbursement: ${pol.name}${cl.ref ? ` (${cl.ref})` : ''}`.slice(0, 200);
    const tx = (await q(`insert into transactions (type, txn_date, amount_paise, category_id, member_id, note, client_id, created_by) values ('income', $1, $2, $3, $4, $5, $6, $4) returning id`,
      [f.date, f.amount, cat, a.memberId, note, randomUUID()])).rows[0].id;
    await q('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, $3)', [tx, acc.id, f.amount]);
    await q(`insert into insurance_receipts (policy_id, kind, received_date, amount_paise, transaction_id, note, created_by, claim_id) values ($1, 'claim', $2, $3, $4, $5, $6, $7)`,
      [cl.policyId, f.date, f.amount, tx, text(f.note, 200), a.memberId, claimId]);
    await q(`update insurance_claims set settlement_date = $2, status = case when $3 >= $4 then 'settled' else status end, updated_at = clock_timestamp() where id = $1`, [claimId, f.date, cl.received + f.amount, cap(cl)]);
    await c.query('commit');
    return tx;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}

/**
 * Existing income entries recorded before claims existed: the owner may reclassify one as an insurance reimbursement. This writes a link and an audit row only.
 * The entry, its date, amount, account and the bank balance are not touched; only regular income coverage changes (it no longer includes this entry).
 */
export async function convertIncomeToReimbursement(pool: Db, a: Actor, f: { transactionId: string; policyId: string; claimId: string; reason: string }): Promise<void> {
  onlyOwner(a);
  if (!UUID_RE.test(f.transactionId) || !UUID_RE.test(f.policyId)) throw new UserError('Choose an income entry and a policy.');
  const reason = text(f.reason, 300);
  if (!reason) throw new UserError('Enter the reason for this change.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    const q: Q = (sql, p) => c.query(sql, p);
    if (!(await q('select 1 from insurance_policies where id = $1 for update', [f.policyId])).rowCount) throw new UserError('Policy not found.');
    const t = (await q('select type, voided_at, amount_paise, txn_date::text d from transactions where id = $1 for update', [f.transactionId])).rows[0];
    if (!t || t.type !== 'income' || t.voided_at) throw new UserError('Choose an income entry that has not been voided.');
    if ((await q('select 1 from insurance_receipts where transaction_id = $1', [f.transactionId])).rowCount) throw new UserError('That entry is already recorded against a policy.');
    let claim: string | null = null;
    if (f.claimId) {
      if (!UUID_RE.test(f.claimId)) throw new UserError('Choose a claim.');
      const cl = (await q(`${SELECT} where c.id = $1 and c.policy_id = $2 for update of c`, [f.claimId, f.policyId])).rows[0];
      if (!cl) throw new UserError('Choose a claim of this policy.');
      const r = rowOf(cl);
      if (r.kind !== 'reimbursement') throw new UserError('Only a reimbursement claim can be paid back into your account.');
      if (r.received + Number(t.amount_paise) > cap(r)) throw new UserError(`That is more than the insurer owes on this claim (${formatPaise(Math.max(0, cap(r) - r.received))} still due).`);
      claim = f.claimId;
    }
    await q(`insert into insurance_receipts (policy_id, kind, received_date, amount_paise, transaction_id, note, created_by, claim_id) values ($1, 'claim', $2, $3, $4, 'Reclassified from income', $5, $6)`,
      [f.policyId, t.d, t.amount_paise, f.transactionId, a.memberId, claim]);
    await q('insert into record_audit (actor_id, kind, record_id, old_value, new_value, reason) values ($1, $2, $3, $4, $5, $6)',
      [a.memberId, 'insurance', f.policyId, JSON.stringify({ income_entry: f.transactionId, classification: 'income' }), JSON.stringify({ income_entry: f.transactionId, classification: 'insurance reimbursement', amount: Number(t.amount_paise) }), reason]);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback').catch(() => {});
    if ((e as { code?: string }).code === '23505') throw new UserError('That entry is already recorded against a policy.');
    throw e;
  } finally { c.release(); }
}

export type MedicalReport = { month: string; gross: number; reimbursed: number; net: number; cashless: number;
  claims: { id: string; policyId: string; policy: string; ref: string | null; member: string; kind: ClaimKind; status: ClaimStatus; familyPaid: number; reimbursed: number; netOutOfPocket: number; cashlessSettled: number }[] };

/**
 * Month figures: gross medical expenses the family paid (expenses linked to a claim, by the date they were paid), reimbursements received that month
 * (any date of the claim, so a receipt in a later month shows in that month), the net of the two, and cashless settlements (insurer to hospital) shown apart
 * because they never touched a family account. The per-claim table is for all time, so a claim paid back later shows its true net out-of-pocket.
 */
export async function medicalReport(pool: Db, month: string): Promise<MedicalReport> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new UserError('Enter a valid month.');
  const [from, to] = [`${month}-01`, `${addMonths(month, 1)}-01`];
  const n = async (sql: string) => Number((await pool.query(sql, [from, to])).rows[0].s);
  const gross = await n(`select coalesce(sum(t.amount_paise), 0)::text s from insurance_claim_expenses x join transactions t on t.id = x.transaction_id where t.voided_at is null and t.txn_date >= $1 and t.txn_date < $2`);
  const reimbursed = await n(`select coalesce(sum(r.amount_paise), 0)::text s from insurance_receipts r join transactions t on t.id = r.transaction_id where r.kind = 'claim' and t.voided_at is null and r.received_date >= $1 and r.received_date < $2`);
  const cashless = await n(`select coalesce(sum(settled_paise), 0)::text s from insurance_claims where kind = 'cashless' and settlement_date >= $1 and settlement_date < $2`);
  const rows = (await pool.query(`${SELECT.replace('select c.*,', 'select c.*, p.name policy_name,').replace('from insurance_claims c', 'from insurance_claims c join insurance_policies p on p.id = c.policy_id')} order by c.submitted_date desc, c.created_at desc limit 200`)).rows;
  return { month, gross, reimbursed, net: gross - reimbursed, cashless, claims: rows.map((r) => { const c = rowOf(r);
    return { id: c.id, policyId: c.policyId, policy: r.policy_name, ref: c.ref, member: c.member, kind: c.kind, status: c.status, familyPaid: c.familyPaid, reimbursed: c.received, netOutOfPocket: c.familyPaid - c.received,
      cashlessSettled: c.kind === 'cashless' ? c.settled ?? 0 : 0 }; }) };
}

// ---------- screens ----------
type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  needAdmin: RequestHandler;
};
const tone = (s: ClaimStatus) => (s === 'settled' || s === 'approved' ? 'g' : s === 'rejected' ? 'red' : 'warn') as 'g' | 'red' | 'warn';
const rupees = (v: unknown): number | null | undefined => { const s = String(v ?? '').trim(); if (!s) return null; const n = parseRupees(s); return n === null ? undefined : n; };

/** The claims part of a policy page (owner only). */
export async function claimsBlock(pool: Db, policyId: string): Promise<Raw> {
  const list = await listClaims(pool, policyId);
  return html`<h2>Claims</h2>${list.length ? group(list.map((c) => html`<a class="lrow" href="/insurance/${policyId}/claims/${c.id}"><div class="top"><span class="t1">${c.ref ?? 'No reference'} · ${c.member}</span><span class="num">${formatPaise(c.claimed)}</span></div>
<div class="t2">${c.kind === 'cashless' ? 'Cashless' : 'Reimbursement'} · submitted ${formatDate(c.submitted)}</div><div class="tags">${chip(CLAIM_STATUS[c.status], tone(c.status))}</div></a>`)) : html`<p class="muted plain">No claims yet.</p>`}
<div class="acts2"><a class="btn sec" href="/insurance/${policyId}/claims/new">New claim</a><a class="btn sec" href="/insurance/medical">Medical expense report</a></div>`;
}

export function registerClaims(app: Express, { pool, page, flash, needAdmin }: Ctx) {
  const missing = (res: Response) => { res.status(404); return void page(res, 'Not found', empty('We could not find this claim.', undefined, { href: '/insurance', label: 'Insurance' })); };
  const sel = (b: boolean) => new Raw(b ? 'selected' : '');
  const back = (id: string) => ({ back: { href: `/insurance/${id}`, label: 'Policy' } });
  const bad = (e: unknown, res: Response, to: string) => { if (!(e instanceof UserError)) throw e; flash(res, 'err', e.message); res.redirect(to); };
  const people = async (policyId: string) => {
    const ins = (await pool.query('select m.id, m.name from insurance_policy_members x join members m on m.id = x.member_id where x.policy_id = $1 order by m.name', [policyId])).rows;
    return ins.length ? ins : (await pool.query('select id, name from members where active order by name')).rows;
  };
  const policyOf = async (id: string) => (UUID_RE.test(id) ? (await pool.query('select id, name from insurance_policies where id = $1', [id])).rows[0] : undefined);

  // The report and the conversion screen come before the :id routes so that "medical" and "convert" are not read as a policy id.
  app.get('/insurance/medical', needAdmin, async (req, res) => {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month ?? '')) ? String(req.query.month) : today().slice(0, 7);
    const r = await medicalReport(pool, month);
    page(res, 'Medical expenses', html`<form method="get" action="/insurance/medical"><section class="sect">${field({ id: 'month', label: 'Month' }, html`<input id="month" name="month" type="month" value="${month}">`)}<button class="btn sec">Show</button></section></form>
<section class="sect hero"><small>Net out-of-pocket</small><b class="big num">${formatPaise(r.net)}</b></section>
${group([html`<div class="kv"><span>Medical expenses the family paid</span><b class="num">${formatPaise(r.gross)}</b></div>`, html`<div class="kv"><span>Reimbursements received</span><b class="num">${formatPaise(r.reimbursed)}</b></div>`,
  html`<div class="kv"><span>Net out-of-pocket</span><b class="num">${formatPaise(r.net)}</b></div>`, html`<div class="kv"><span>Cashless settlements (insurer to hospital, no family money)</span><b class="num">${formatPaise(r.cashless)}</b></div>`])}
<p class="hint2">Expenses are those linked to a claim, by the date they were paid. Reimbursements count in the month they were received, so a reimbursement for last month's bill can make this month's net negative. The table below shows each claim over all time.</p>
<h2>By claim</h2>${r.claims.length ? group(r.claims.map((c) => html`<a class="lrow" href="/insurance/${c.policyId}/claims/${c.id}"><div class="top"><span class="t1">${c.policy} · ${c.ref ?? 'No reference'}</span><span class="num">${formatPaise(c.netOutOfPocket)}</span></div>
<div class="t2">${c.member} · ${c.kind === 'cashless' ? `Cashless, settled ${formatPaise(c.cashlessSettled)}` : `Paid ${formatPaise(c.familyPaid)}, reimbursed ${formatPaise(c.reimbursed)}`}</div><div class="tags">${chip(CLAIM_STATUS[c.status], tone(c.status))}</div></a>`)) : html`<p class="muted plain">No claims yet.</p>`}`,
    { back: { href: '/insurance', label: 'Insurance' } });
  });

  app.get('/insurance/convert', needAdmin, async (_req, res) => {
    const policies = (await pool.query(`select id, name from insurance_policies order by name`)).rows;
    const incomes = (await pool.query(`select t.id, t.txn_date::text d, t.amount_paise a, coalesce(c.name, '') cat, coalesce(t.note, '') note, (select a.name from ledger_entries e join accounts a on a.id = e.account_id where e.transaction_id = t.id limit 1) acc
      from transactions t left join categories c on c.id = t.category_id where t.type = 'income' and t.voided_at is null and not exists (select 1 from insurance_receipts r where r.transaction_id = t.id) order by t.txn_date desc, t.created_at desc limit 200`)).rows;
    page(res, 'Convert income to reimbursement', html`<p class="hint2">Use this for money the insurer paid back that was recorded as ordinary income. Only the classification changes: the entry, its date, amount and account, and the bank balance stay exactly as they are. It stops counting toward regular income coverage.</p>
${!policies.length || !incomes.length ? empty('Nothing to convert', policies.length ? 'There are no income entries that can be converted.' : 'Add the policy first.') : html`<form method="post" action="/insurance/convert"><section class="sect">
${field({ id: 'transaction', label: 'Income entry' }, html`<select id="transaction" name="transaction" required>${incomes.map((t) => html`<option value="${t.id}">${formatDate(t.d)} · ${formatPaise(Number(t.a))} · ${t.cat}${t.acc ? ` · ${t.acc}` : ''}${t.note ? ` · ${String(t.note).slice(0, 40)}` : ''}</option>`)}</select>`)}
${field({ id: 'policy', label: 'Policy' }, html`<select id="policy" name="policy" required>${policies.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select>`)}
${field({ id: 'claim', label: 'Claim reference (optional)', optional: true, help: 'The claim id from the policy page, if you want it linked to one claim. Leave blank to link to the policy only.' }, html`<input id="claim" name="claim" maxlength="36" autocomplete="off">`)}
${field({ id: 'reason', label: 'Reason for this change', help: 'Kept in the history. Up to 300 characters.' }, html`<input id="reason" name="reason" maxlength="300" required>`)}
<button class="btn">Convert</button></section></form>`}`, { back: { href: '/insurance', label: 'Insurance' }, form: true });
  });

  app.post('/insurance/convert', needAdmin, async (req, res) => {
    try {
      await convertIncomeToReimbursement(pool, res.locals.me, { transactionId: String(req.body.transaction ?? ''), policyId: String(req.body.policy ?? ''), claimId: String(req.body.claim ?? '').trim(), reason: String(req.body.reason ?? '') });
      flash(res, 'ok', 'Converted. The bank balance did not change.');
      res.redirect(`/insurance/${String(req.body.policy)}`);
    } catch (e) { bad(e, res, '/insurance/convert'); }
  });

  const claimForm = (policyId: string, people_: { id: string; name: string }[], v: Partial<Record<string, string>> = {}) => html`<form method="post" action="/insurance/${policyId}/claims"><section class="sect">
${field({ id: 'ref', label: 'Claim reference', optional: true, help: 'The insurer\'s claim number.' }, html`<input id="ref" name="ref" maxlength="60" value="${v.ref ?? ''}">`)}
${field({ id: 'kind', label: 'Type' }, html`<select id="kind" name="kind">${Object.entries(CLAIM_KIND).map(([k, l]) => html`<option value="${k}" ${sel(v.kind === k)}>${l}</option>`)}</select>`)}
${field({ id: 'member', label: 'Insured member' }, html`<select id="member" name="member" required>${people_.map((m) => html`<option value="${m.id}" ${sel(v.member === m.id)}>${m.name}</option>`)}</select>`)}
${field({ id: 'submitted', label: 'Submitted on' }, html`<input id="submitted" name="submitted" type="date" required value="${v.submitted ?? today()}">`)}
${field({ id: 'claimed', label: 'Claimed amount (₹)' }, html`<input id="claimed" name="claimed" inputmode="decimal" required autocomplete="off" value="${v.claimed ?? ''}">`)}
${field({ id: 'note', label: 'Notes', optional: true, help: 'Up to 1,000 characters.' }, html`<textarea id="note" name="note" maxlength="1000" rows="3">${v.note ?? ''}</textarea>`)}
</section><div class="actions"><a class="btn sec" href="/insurance/${policyId}">Cancel</a><button class="btn">Save claim</button></div></form>`;

  app.get('/insurance/:id/claims/new', needAdmin, async (req, res) => {
    const p = await policyOf(String(req.params.id));
    if (!p) return void (res.status(404), page(res, 'Not found', empty('We could not find this policy.', undefined, { href: '/insurance', label: 'All policies' })));
    page(res, 'New claim', claimForm(p.id, await people(p.id)), { ...back(p.id), form: true });
  });

  app.post('/insurance/:id/claims', needAdmin, async (req, res) => {
    const id = String(req.params.id), b = req.body;
    try {
      const claimed = rupees(b.claimed);
      if (claimed === undefined) throw new UserError('Enter the claimed amount like 1,00,000.');
      const cid = await createClaim(pool, res.locals.me, id, { ref: String(b.ref ?? ''), kind: String(b.kind ?? ''), memberId: String(b.member ?? ''), submitted: String(b.submitted ?? ''), claimed, note: String(b.note ?? '') });
      flash(res, 'ok', 'Claim saved.');
      res.redirect(`/insurance/${id}/claims/${cid}`);
    } catch (e) { bad(e, res, `/insurance/${id}/claims/new`); }
  });

  app.get('/insurance/:id/claims/:cid', needAdmin, async (req, res) => {
    const pid = String(req.params.id), c = await getClaim(pool, String(req.params.cid));
    if (!c || c.policyId !== pid) return missing(res);
    const expenses = (await pool.query(`select t.id, t.txn_date::text d, t.amount_paise a, coalesce(k.name, '') cat, t.voided_at from insurance_claim_expenses x join transactions t on t.id = x.transaction_id left join categories k on k.id = t.category_id where x.claim_id = $1 order by t.txn_date desc`, [c.id])).rows;
    const recs = (await pool.query(`select r.received_date::text d, r.amount_paise a from insurance_receipts r join transactions t on t.id = r.transaction_id where r.claim_id = $1 and t.voided_at is null order by r.received_date desc`, [c.id])).rows;
    const open = (await pool.query(`select t.id, t.txn_date::text d, t.amount_paise a, coalesce(k.name, '') cat, coalesce(t.note, '') note from transactions t left join categories k on k.id = t.category_id
      where t.type = 'expense' and t.voided_at is null and t.txn_date >= $1 and not exists (select 1 from insurance_claim_expenses x where x.transaction_id = t.id) order by t.txn_date desc, t.created_at desc limit 100`, [addMonths(today().slice(0, 7), -12) + '-01'])).rows;
    const accs = (await pool.query(`select id, name from accounts where kind in ('bank', 'cash') and status = 'active' order by name`)).rows;
    const docs = (await pool.query('select id, original_name, size_bytes from insurance_documents where claim_id = $1 order by created_at', [c.id])).rows;
    const hist = await editHistory(pool, c.id);
    const m = (n: number | null) => (n === null ? '' : (n / 100).toFixed(2));
    const due = Math.max(0, cap(c) - c.received);
    page(res, `Claim ${c.ref ?? ''}`.trim(), html`<div class="tags plain">${chip(c.kind === 'cashless' ? 'Cashless' : 'Reimbursement', 'navy')}${chip(CLAIM_STATUS[c.status], tone(c.status))}</div>
${group([html`<div class="kv"><span>Insured member</span><b>${c.member}</b></div>`, html`<div class="kv"><span>Submitted</span><b>${formatDate(c.submitted)}</b></div>`, html`<div class="kv"><span>Claimed</span><b class="num">${formatPaise(c.claimed)}</b></div>`,
  html`<div class="kv"><span>Approved</span><b class="num">${c.approved === null ? 'Not yet' : formatPaise(c.approved)}</b></div>`,
  c.kind === 'cashless' ? html`<div class="kv"><span>Settled by the insurer to the hospital</span><b class="num">${c.settled === null ? 'Not yet' : formatPaise(c.settled)}${c.settlementDate ? ` on ${formatDate(c.settlementDate)}` : ''}</b></div>`
    : html`<div class="kv"><span>Reimbursed to you so far</span><b class="num">${formatPaise(c.received)}</b></div><div class="kv"><span>Still due from the insurer</span><b class="num">${formatPaise(due)}</b></div>`,
  html`<div class="kv"><span>Family paid for this treatment</span><b class="num">${formatPaise(c.familyPaid)}</b></div>`,
  ...(c.kind === 'reimbursement' ? [html`<div class="kv"><span>Net out-of-pocket</span><b class="num">${formatPaise(c.familyPaid - c.received)}</b></div>`] : [])])}
${c.note ? html`<h2>Notes</h2><div class="sect"><p class="note">${c.note}</p></div>` : ''}
${c.kind === 'cashless' ? html`<p class="hint2">A cashless claim does not move money in your accounts. Record what you paid yourself (for example the part the insurer did not cover) as an ordinary expense and link it below.</p>` : ''}
<h2>Update the claim</h2><form method="post" action="/insurance/${pid}/claims/${c.id}/update">${hidden({ v: c.ver })}<section class="sect">
${field({ id: 'ref', label: 'Claim reference', optional: true }, html`<input id="ref" name="ref" maxlength="60" value="${c.ref ?? ''}">`)}
${field({ id: 'status', label: 'Status' }, html`<select id="status" name="status">${Object.entries(CLAIM_STATUS).map(([k, l]) => html`<option value="${k}" ${sel(c.status === k)}>${l}</option>`)}</select>`)}
${field({ id: 'approved', label: 'Approved amount (₹)', optional: true }, html`<input id="approved" name="approved" inputmode="decimal" autocomplete="off" value="${m(c.approved)}">`)}
${c.kind === 'cashless' ? html`${field({ id: 'settled', label: 'Settled amount (₹)', optional: true }, html`<input id="settled" name="settled" inputmode="decimal" autocomplete="off" value="${m(c.settled)}">`)}${field({ id: 'sdate', label: 'Settlement date', optional: true }, html`<input id="sdate" name="settlementDate" type="date" value="${c.settlementDate ?? ''}">`)}` : ''}
${field({ id: 'note', label: 'Notes', optional: true }, html`<textarea id="note" name="note" maxlength="1000" rows="3">${c.note ?? ''}</textarea>`)}
${field({ id: 'reason', label: 'Reason for this change', optional: true }, html`<input id="reason" name="reason" maxlength="300">`)}
<button class="btn">Save</button></section></form>
<h2>What the family paid</h2>${expenses.length ? group(expenses.map((x) => html`<div class="lrow"><div class="top"><span class="t1">${formatDate(x.d)} · ${x.cat}</span><span class="num">${formatPaise(Number(x.a))}</span></div>${x.voided_at ? html`<div class="tags">${chip('Voided')}</div>` : ''}</div>`)) : html`<p class="muted plain">No expenses linked yet.</p>`}
${open.length ? html`<form method="post" action="/insurance/${pid}/claims/${c.id}/expense"><section class="sect">${field({ id: 'txn', label: 'Link an expense', help: 'It stays in its own category and budget; this only ties it to the claim.' }, html`<select id="txn" name="transaction" required>${open.map((t) => html`<option value="${t.id}">${formatDate(t.d)} · ${formatPaise(Number(t.a))} · ${t.cat}${t.note ? ` · ${String(t.note).slice(0, 40)}` : ''}</option>`)}</select>`)}<button class="btn sec">Link</button></section></form>` : ''}
${c.kind === 'reimbursement' ? html`<h2>Money received</h2>${recs.length ? group(recs.map((r) => html`<div class="lrow"><div class="top"><span class="t1">Received ${formatDate(r.d)}</span><span class="num">${formatPaise(Number(r.a))}</span></div></div>`)) : html`<p class="muted plain">Nothing received yet.</p>`}
${c.status !== 'rejected' && due > 0 ? html`<form method="post" action="/insurance/${pid}/claims/${c.id}/receive"><section class="sect">
${field({ id: 'ramt', label: 'Amount received (₹)', help: `Up to ${formatPaise(due)}. It is recorded once as income in Insurance claim, not counted as regular income.` }, html`<input id="ramt" name="amount" inputmode="decimal" required autocomplete="off" value="${(due / 100).toFixed(2)}">`)}
${field({ id: 'rdate', label: 'Received on' }, html`<input id="rdate" name="date" type="date" required value="${today()}">`)}
${field({ id: 'racc', label: 'Into account' }, html`<select id="racc" name="account">${accs.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select>`)}
<button class="btn">Record money received</button></section></form>` : ''}` : ''}
<h2>Documents</h2>${docs.length ? group(docs.map((d) => html`<div class="lrow"><div class="top"><a class="t1" href="/insurance/${pid}/docs/${d.id}">${d.original_name}</a><span class="num">${Math.max(1, Math.round(d.size_bytes / 1024))} KB</span></div></div>`)) : html`<p class="muted plain">No documents.</p>`}
<form method="post" action="/insurance/${pid}/docs?claim=${c.id}" enctype="multipart/form-data"><section class="sect">${field({ id: 'doc', label: 'Add a document', help: 'PDF, JPEG or PNG, up to 5 MB. Only the owner can open it.' }, html`<input id="doc" name="doc" type="file" accept="application/pdf,image/jpeg,image/png" required>`)}<button class="btn sec">Upload</button></section></form>
${historyBlock(hist, { ref: 'reference', status: 'status', approved: 'approved amount', settled: 'settled amount', settled_on: 'settlement date', note: 'notes' })}`, back(pid));
  });

  const claimAct = (path: string, fn: (pid: string, cid: string, b: Record<string, unknown>, me: Actor) => Promise<string>) =>
    app.post(`/insurance/:id/claims/:cid/${path}`, needAdmin, async (req, res) => {
      const pid = String(req.params.id), cid = String(req.params.cid);
      try {
        const c = await getClaim(pool, cid);
        if (!c || c.policyId !== pid) return missing(res);
        flash(res, 'ok', await fn(pid, cid, req.body, res.locals.me));
      } catch (e) { if (!(e instanceof UserError)) throw e; flash(res, 'err', e.message); }
      res.redirect(`/insurance/${pid}/claims/${cid}`);
    });
  const amt = (v: unknown) => { const r = rupees(v); if (r === undefined) throw new UserError('Enter amounts like 45,000 or 1,250.50.'); return r; };
  claimAct('update', async (_p, cid, b, me) => {
    const edit: ClaimEdit = { ref: String(b.ref ?? ''), status: String(b.status ?? ''), approved: amt(b.approved), note: String(b.note ?? ''), reason: String(b.reason ?? '') };
    if (b.settled !== undefined) { edit.settled = amt(b.settled); edit.settlementDate = String(b.settlementDate ?? ''); }
    return (await updateClaim(pool, me, cid, String(b.v ?? ''), edit)) ? 'Saved.' : 'Nothing changed.';
  });
  claimAct('expense', async (_p, cid, b, me) => { await linkExpense(pool, me, cid, String(b.transaction ?? '')); return 'Expense linked.'; });
  claimAct('receive', async (_p, cid, b, me) => {
    await recordReimbursement(pool, me, cid, { amount: amt(b.amount), date: String(b.date ?? ''), accountId: String(b.account ?? '') });
    return 'Recorded. The money was added to the account once.';
  });
}
