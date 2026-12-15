import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import type { Express, RequestHandler, Response } from 'express';
import { checkToken } from './csrf.ts';
import { inFamily } from './db.ts';
import type { Db } from './db.ts';
import { change } from './budgets.ts';
import type { Q } from './budgets.ts';
import { UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { cleanNote, editHistory, historyBlock, recordEdit, STALE, UUID_RE, validDate } from './record_edit.ts';
import { addMonths } from './recurrence.ts';
import { createReminder, setStatus } from './reminders.ts';
import { claimsBlock } from './claims.ts';
import { banner, chip, empty, field, group, html, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

// Phase 3: insurance. A policy is a record plus the ordinary transactions its payments create. Nothing is posted by reminders, and a premium is only
// posted when the owner pays it, split as the policy documents (never guessed).

export const KINDS = { health: 'Health', term: 'Term life', endowment: 'Endowment', money_back: 'Money-back', ulip: 'ULIP', pension: 'Pension', vehicle: 'Vehicle', other: 'Other' } as const;
export type Kind = keyof typeof KINDS;
export const FREQ = { monthly: 'Monthly', quarterly: 'Quarterly', half_yearly: 'Half-yearly', yearly: 'Yearly', single: 'Single premium' } as const;
export type Freq = keyof typeof FREQ;
const MONTHS: Record<Exclude<Freq, 'single'>, number> = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
const PER_YEAR: Record<Exclude<Freq, 'single'>, number> = { monthly: 12, quarterly: 4, half_yearly: 2, yearly: 1 };
const PURE: Kind[] = ['health', 'term', 'vehicle']; // protection only: the whole premium is an expense
const WHOLE: Kind[] = ['endowment', 'money_back', 'ulip', 'pension']; // maturity-bearing (LIC type): the whole premium is an investment put-in (owner decision, VTT-26)
const STATUS = { active: 'Active', lapsed: 'Lapsed', cancelled: 'Cancelled', matured: 'Matured' } as const;

/** What a recurring premium costs over a year. Single premiums have no annual figure. */
export const annualized = (premium: number, f: Freq): number | null => (f === 'single' ? null : premium * PER_YEAR[f]);
/** The due date after `due` is paid (null for a single premium, or past the expiry or maturity). */
export function nextAfter(due: string, f: Freq, end: { expiry: string | null; maturity: string | null }): string | null {
  if (f === 'single') return null;
  const n = addMonths(due, MONTHS[f]);
  return (end.expiry && n > end.expiry) || (end.maturity && n > end.maturity) ? null : n;
}

const onlyOwner = (a: Actor) => { if (!a.isAdmin) throw new UserError('Only the owner can manage insurance.'); };

export type PolicyIn = { name: string; provider: string; kind: string; kindLabel: string; policyNumber: string; coverage: number | null; premium: number | null; frequency: string; savings: string;
  start: string; expiry: string; maturity: string; nextDue: string; expectedMaturity: number | null; nominee: string; note: string; members: string[]; categoryId: string; remind: boolean };

const opt = (s: string, max: number) => s.trim().slice(0, max) || null;

function parseSavings(f: PolicyIn, premium: number): number | null {
  if (WHOLE.includes(f.kind as Kind)) return premium; // the whole premium counts in the Investment budget; any split typed in is ignored
  const s = f.savings.trim();
  if (!s) return PURE.includes(f.kind as Kind) ? 0 : null; // not documented yet: payment is refused until it is
  const v = parseRupees(s);
  if (v === null || v < 0 || v > premium) throw new UserError('The savings part must be between 0 and the premium.');
  return v;
}

function check(f: PolicyIn, creating: boolean) {
  if (!f.name.trim()) throw new UserError('Enter a name for the policy.');
  if (!f.provider.trim()) throw new UserError('Enter the insurer.');
  if (!(f.kind in KINDS)) throw new UserError('Choose the policy type.');
  if (f.kind === 'other' && !f.kindLabel.trim()) throw new UserError('Say what kind of policy this is.');
  if (f.premium === null || f.premium <= 0 || f.premium > MAX_PAISE) throw new UserError('Enter the premium amount, like 12,000.');
  if (creating && !(f.frequency in FREQ)) throw new UserError('Choose how often the premium is paid.');
  if (f.coverage !== null && (f.coverage <= 0 || f.coverage > MAX_PAISE * 10)) throw new UserError('Enter the cover amount, or leave it empty.');
  if (f.expectedMaturity !== null && (f.expectedMaturity <= 0 || f.expectedMaturity > MAX_PAISE * 10)) throw new UserError('Enter the expected maturity amount, or leave it empty.');
  if (!validDate(f.start)) throw new UserError('Enter a valid start date.');
  for (const [d, label] of [[f.expiry, 'expiry'], [f.maturity, 'maturity'], [f.nextDue, 'next due']] as const)
    if (d && !validDate(d)) throw new UserError(`Enter a valid ${label} date, or leave it empty.`);
  if (f.expiry && f.expiry < f.start) throw new UserError('The expiry date cannot be before the start date.');
  if (f.maturity && f.maturity < f.start) throw new UserError('The maturity date cannot be before the start date.');
  if (f.nextDue && f.nextDue < f.start) throw new UserError('The next due date cannot be before the start date.');
}

async function members(q: Q, ids: string[]): Promise<string[]> {
  const clean = [...new Set(ids.filter((i) => UUID_RE.test(i)))];
  if (!clean.length) return [];
  const ok = (await q('select id from members where id = any($1::uuid[]) and active', [clean])).rows.map((r: { id: string }) => r.id);
  if (ok.length !== clean.length) throw new UserError('Choose members of this family.');
  return ok;
}

export async function createPolicy(pool: Db, a: Actor, f: PolicyIn, now = today()): Promise<string> {
  onlyOwner(a);
  check(f, true);
  const premium = f.premium!, savings = parseSavings(f, premium);
  const nextDue = f.nextDue || (f.frequency === 'single' ? null : f.start);
  const cat = f.categoryId || null;
  if (cat && !(await pool.query(`select 1 from categories where id = $1 and type = 'expense' and active`, [cat])).rowCount) throw new UserError('Choose an expense category.');
  const c = await pool.connect();
  let id: string;
  try {
    await c.query('begin');
    const q: Q = (sql, p) => c.query(sql, p);
    const mem = await members(q, f.members);
    id = (await q(
      `insert into insurance_policies (name, provider, kind, kind_label, policy_number, coverage_paise, premium_paise, frequency, savings_paise, start_date, expiry_date, maturity_date, next_due, expected_maturity_paise, nominee, note, category_id, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) returning id`,
      [f.name.trim().slice(0, 80), f.provider.trim().slice(0, 80), f.kind, f.kind === 'other' ? opt(f.kindLabel, 40) : null, opt(f.policyNumber, 60), f.coverage, premium, f.frequency, savings, f.start,
        f.expiry || null, f.maturity || null, nextDue, f.expectedMaturity, opt(f.nominee, 80), cleanNote(f.note), cat, a.memberId])).rows[0].id;
    for (const m of mem) await q('insert into insurance_policy_members (policy_id, member_id) values ($1, $2)', [id, m]);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
  if (f.remind && nextDue) { // an ordinary private reminder; it never posts money
    const rid = await createReminder(pool, { memberId: a.memberId }, { name: `Premium: ${f.name.trim().slice(0, 60)}`, amountPaise: premium, frequency: f.frequency === 'single' ? 'once' : f.frequency as 'monthly',
      start: nextDue, scope: 'private', clientId: randomUUID() }, now).catch(() => null);
    if (rid) await pool.query('update insurance_policies set reminder_id = $2 where id = $1', [id, rid]);
  }
  return id;
}

export type PolicyRow = { id: string; name: string; provider: string; kind: Kind; kindLabel: string; premium: number; frequency: Freq; nextDue: string | null; status: keyof typeof STATUS };
export type Policy = PolicyRow & { ver: string; policyNumber: string | null; coverage: number | null; savings: number | null; start: string; expiry: string | null; maturity: string | null;
  expectedMaturity: number | null; nominee: string | null; note: string | null; investmentId: string | null; categoryId: string | null; reminderId: string | null; insured: { id: string; name: string }[] };

const label = (r: { kind: Kind; kind_label: string | null }) => (r.kind === 'other' && r.kind_label ? r.kind_label : KINDS[r.kind]);
const rowOf = (r: any): PolicyRow => ({ id: r.id, name: r.name, provider: r.provider, kind: r.kind, kindLabel: label(r), premium: Number(r.premium_paise), frequency: r.frequency, nextDue: r.next_due, status: r.status });

/** The owner: every policy. A member: only policies they are insured under, and only the summary row (no number, nominee, cover, notes, payments or documents). */
export async function listPolicies(pool: Db, a: Actor): Promise<PolicyRow[]> {
  const rows = (await pool.query(
    `select p.*, p.next_due::text next_due from insurance_policies p
      where $1 or exists (select 1 from insurance_policy_members m where m.policy_id = p.id and m.member_id = $2) order by (p.status <> 'active'), p.next_due nulls last, p.name`, [a.isAdmin, a.memberId])).rows;
  return rows.map(rowOf);
}

export async function getPolicy(pool: Db, a: Actor, id: string): Promise<Policy | null> {
  if (!UUID_RE.test(id)) return null;
  const r = (await pool.query(
    `select p.*, p.updated_at::text ver, p.start_date::text start_date, p.expiry_date::text expiry_date, p.maturity_date::text maturity_date, p.next_due::text next_due from insurance_policies p
      where p.id = $1 and ($2 or exists (select 1 from insurance_policy_members m where m.policy_id = p.id and m.member_id = $3))`, [id, a.isAdmin, a.memberId])).rows[0];
  if (!r) return null;
  const insured = (await pool.query('select m.id, m.name from insurance_policy_members x join members m on m.id = x.member_id where x.policy_id = $1 order by m.name', [id])).rows;
  return { ...rowOf(r), ver: r.ver, policyNumber: r.policy_number, coverage: r.coverage_paise === null ? null : Number(r.coverage_paise), savings: r.savings_paise === null ? null : Number(r.savings_paise), start: r.start_date,
    expiry: r.expiry_date, maturity: r.maturity_date, expectedMaturity: r.expected_maturity_paise === null ? null : Number(r.expected_maturity_paise), nominee: r.nominee, note: r.note,
    investmentId: r.investment_id, categoryId: r.category_id, reminderId: r.reminder_id, insured };
}

/** Annualized recurring commitment of active policies, and single premiums listed apart. */
export function commitments(list: PolicyRow[]): { annual: number; single: number } {
  let annual = 0, single = 0;
  for (const p of list) { if (p.status !== 'active') continue; if (p.frequency === 'single') single += p.premium; else annual += annualized(p.premium, p.frequency)!; }
  return { annual, single };
}

/** Terms the owner may change. Type, frequency, start date and the linked investment are fixed once the policy exists. */
export async function updatePolicy(pool: Db, a: Actor, id: string, ver: string, f: PolicyIn): Promise<boolean> {
  onlyOwner(a);
  if (!UUID_RE.test(id)) throw new UserError('Policy not found.');
  return change(pool, undefined, async (q) => {
    const cur = (await q('select *, updated_at::text ver, start_date::text sd, expiry_date::text ed, maturity_date::text md, next_due::text nd from insurance_policies where id = $1 for update', [id])).rows[0];
    if (!cur) throw new UserError('Policy not found.');
    if (cur.ver !== ver) throw new UserError(STALE);
    const nf = { ...f, kind: cur.kind, frequency: cur.frequency, start: cur.sd };
    check(nf, false);
    const premium = f.premium!, savings = parseSavings(nf, premium);
    const mem = await members(q, f.members);
    const cat = f.categoryId || null;
    if (cat && cat !== cur.category_id && !(await q(`select 1 from categories where id = $1 and type = 'expense' and active`, [cat])).rowCount) throw new UserError('Choose an expense category.');
    const before = (await q('select member_id from insurance_policy_members where policy_id = $1 order by member_id', [id])).rows.map((r: { member_id: string }) => r.member_id).join(',');
    const next = f.nextDue || null;
    const changed = await recordEdit(q, a, 'insurance', id,
      { name: cur.name, provider: cur.provider, kind_label: cur.kind_label, policy_number: cur.policy_number, coverage: cur.coverage_paise === null ? null : Number(cur.coverage_paise), premium: Number(cur.premium_paise),
        savings: cur.savings_paise === null ? null : Number(cur.savings_paise), expiry: cur.ed, maturity: cur.md, next_due: cur.nd, expected_maturity: cur.expected_maturity_paise === null ? null : Number(cur.expected_maturity_paise),
        nominee: cur.nominee, note: cur.note, category: cur.category_id, insured: before },
      { name: f.name.trim().slice(0, 80), provider: f.provider.trim().slice(0, 80), kind_label: cur.kind === 'other' ? opt(f.kindLabel, 40) : null, policy_number: opt(f.policyNumber, 60), coverage: f.coverage, premium, savings,
        expiry: f.expiry || null, maturity: f.maturity || null, next_due: next, expected_maturity: f.expectedMaturity, nominee: opt(f.nominee, 80), note: cleanNote(f.note), category: cat, insured: [...mem].sort().join(',') });
    if (!changed) return false;
    await q(`update insurance_policies set name = $2, provider = $3, kind_label = $4, policy_number = $5, coverage_paise = $6, premium_paise = $7, savings_paise = $8, expiry_date = $9, maturity_date = $10, next_due = $11,
      expected_maturity_paise = $12, nominee = $13, note = $14, category_id = $15, updated_at = clock_timestamp() where id = $1`,
    [id, f.name.trim().slice(0, 80), f.provider.trim().slice(0, 80), cur.kind === 'other' ? opt(f.kindLabel, 40) : null, opt(f.policyNumber, 60), f.coverage, premium, savings, f.expiry || null, f.maturity || null, next,
      f.expectedMaturity, opt(f.nominee, 80), cleanNote(f.note), cat]);
    await q('delete from insurance_policy_members where policy_id = $1', [id]);
    for (const m of mem) await q('insert into insurance_policy_members (policy_id, member_id) values ($1, $2)', [id, m]);
    return true;
  });
}

/** Lapse, cancel, mature or reopen a policy. History stays; the premium reminder is paused while it is not active. */
export async function setPolicyStatus(pool: Db, a: Actor, id: string, to: string): Promise<void> {
  onlyOwner(a);
  if (!(to in STATUS)) throw new UserError('Choose a status.');
  const p = (await pool.query('select reminder_id, status from insurance_policies where id = $1', [UUID_RE.test(id) ? id : null])).rows[0];
  if (!p) throw new UserError('Policy not found.');
  await pool.query('update insurance_policies set status = $2, updated_at = clock_timestamp() where id = $1', [id, to]);
  if (p.reminder_id) await setStatus(pool, { memberId: a.memberId }, p.reminder_id, to === 'active' ? 'resume' : 'pause', today()).catch(() => {});
}

const ACCOUNT_KINDS = ['bank', 'cash', 'credit', 'card'];

/**
 * Pays the policy's next premium from a chosen account, exactly as documented: the protection part is an expense, the savings part an investment put-in on the
 * policy's investment (created at the first savings premium). One premium per due date; two taps or two people at once pay it once. A void of either
 * transaction voids both and releases the due date. Partial payments do not exist: a premium is paid in full.
 */
export async function payPremium(pool: Db, a: Actor, id: string, f: { accountId: string; paidDate: string }): Promise<string> {
  onlyOwner(a);
  if (!UUID_RE.test(id)) throw new UserError('Policy not found.');
  if (!validDate(f.paidDate)) throw new UserError('Enter a valid date.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    const q: Q = (sql, p) => c.query(sql, p);
    const p = (await q('select *, next_due::text nd, expiry_date::text ed, maturity_date::text md from insurance_policies where id = $1 for update', [id])).rows[0];
    if (!p) throw new UserError('Policy not found.');
    if (p.status !== 'active') throw new UserError(`This policy is ${p.status}. Reopen it before recording a premium.`);
    if (!p.nd) throw new UserError('No premium is due on this policy.');
    if (p.savings_paise === null) throw new UserError('Set how this premium splits (savings and protection) from the policy document first.');
    const acc = UUID_RE.test(f.accountId) ? (await q('select id, kind, status from accounts where id = $1', [f.accountId])).rows[0] : null;
    if (!acc || !ACCOUNT_KINDS.includes(acc.kind) || acc.status !== 'active') throw new UserError('Choose a bank, cash or credit account to pay from.');
    if ((await q('select 1 from insurance_payments where policy_id = $1 and due_date = $2 and voided_at is null', [id, p.nd])).rowCount) throw new UserError('This premium is already recorded.');
    const total = Number(p.premium_paise), savings = Number(p.savings_paise), protection = total - savings;
    let expense: string | null = null, invest: string | null = null;
    const note = `Premium: ${p.name}`.slice(0, 200);
    if (protection > 0) {
      const cat = p.category_id ?? (await q(`select id from categories where type = 'expense' and active and name = 'Insurance premium'`)).rows[0]?.id;
      if (!cat) throw new UserError('Add an expense category called Insurance premium first.');
      expense = (await q(`insert into transactions (type, txn_date, amount_paise, category_id, member_id, note, client_id, created_by) values ('expense', $1, $2, $3, $4, $5, $6, $4) returning id`,
        [f.paidDate, protection, cat, a.memberId, note, randomUUID()])).rows[0].id;
      await q('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, $3)', [expense, acc.id, -protection]);
    }
    if (savings > 0) {
      let inv = p.investment_id as string | null;
      if (!inv) {
        inv = (await q(`insert into investments (name, kind, note, created_by) values ($1, 'insurance', $2, $3) returning id`, [p.name.slice(0, 80), `Savings part of policy ${p.name}`.slice(0, 200), a.memberId])).rows[0].id;
        await q('update insurance_policies set investment_id = $2 where id = $1', [id, inv]);
      }
      const iv = (await q('select status, category_id from investments where id = $1', [inv])).rows[0];
      if (iv.status !== 'active') throw new UserError('The linked investment is closed.');
      const cat = iv.category_id ?? (await q(`select id from categories where type = 'investment' and active order by (name = 'Insurance policy (maturity)') desc, name limit 1`)).rows[0]?.id;
      if (!cat) throw new UserError('Add an investment category first.');
      invest = (await q(`insert into transactions (type, txn_date, amount_paise, category_id, member_id, note, client_id, created_by, subtype, investment_id) values ('investment', $1, $2, $3, $4, $5, $6, $4, 'put_in', $7) returning id`,
        [f.paidDate, savings, cat, a.memberId, note, randomUUID(), inv])).rows[0].id;
      await q('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, $3)', [invest, acc.id, -savings]);
    }
    const pay = (await q(`insert into insurance_payments (policy_id, due_date, paid_date, account_id, total_paise, protection_paise, savings_paise, expense_txn_id, investment_txn_id, created_by)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`, [id, p.nd, f.paidDate, acc.id, total, protection, savings, expense, invest, a.memberId])).rows[0].id;
    await q('update insurance_policies set next_due = $2, updated_at = clock_timestamp() where id = $1', [id, nextAfter(p.nd, p.frequency, { expiry: p.ed, maturity: p.md })]);
    await c.query('commit');
    return pay;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    if ((e as { code?: string }).code === '23505') throw new UserError('This premium is already recorded.');
    throw e;
  } finally { c.release(); }
}

/**
 * A claim or maturity receipt. The kind is chosen explicitly (no default) and confirmed: a claim reimbursement is income in "Insurance claim" (never counted as
 * income coverage or budget use); a maturity receipt is income in "Insurance maturity" linked to the policy: it matures the policy, closes its investment at zero value, and can be recorded once. Nothing is assumed.
 */
export async function recordReceipt(pool: Db, a: Actor, id: string, f: { kind: string; amount: number | null; date: string; accountId: string; note: string; confirm: boolean; close: boolean }): Promise<string> {
  onlyOwner(a);
  if (f.kind !== 'claim' && f.kind !== 'maturity') throw new UserError('Choose whether this is a claim reimbursement or a maturity or surrender receipt.');
  if (!f.confirm) throw new UserError('Tick the box to confirm how this money is recorded.');
  if (f.amount === null || f.amount <= 0 || f.amount > MAX_PAISE) throw new UserError('Enter the amount received, like 45,000.');
  if (!validDate(f.date)) throw new UserError('Enter a valid date.');
  if (!UUID_RE.test(id)) throw new UserError('Policy not found.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    const q: Q = (sql, p) => c.query(sql, p);
    const p = (await q('select * from insurance_policies where id = $1 for update', [id])).rows[0];
    if (!p) throw new UserError('Policy not found.');
    const acc = UUID_RE.test(f.accountId) ? (await q('select id, kind, status from accounts where id = $1', [f.accountId])).rows[0] : null;
    if (!acc || !['bank', 'cash'].includes(acc.kind) || acc.status !== 'active') throw new UserError('Choose the bank or cash account the money went into.');
    const note = `${f.kind === 'claim' ? 'Insurance claim' : 'Insurance maturity'}: ${p.name}`.slice(0, 200);
    let tx: string;
    if (f.kind === 'claim') {
      const cat = (await q(`select id from categories where type = 'income' and active and name = 'Insurance claim'`)).rows[0]?.id;
      if (!cat) throw new UserError('Add an income category called Insurance claim first.');
      tx = (await q(`insert into transactions (type, txn_date, amount_paise, category_id, member_id, note, client_id, created_by) values ('income', $1, $2, $3, $4, $5, $6, $4) returning id`, [f.date, f.amount, cat, a.memberId, note, randomUUID()])).rows[0].id;
    } else {
      if (!p.investment_id) throw new UserError('This policy has no linked investment, so a maturity receipt cannot be recorded. Pay a premium first, or record the money as a claim if it is a reimbursement.');
      if ((await q(`select 1 from insurance_receipts r join transactions t on t.id = r.transaction_id where r.policy_id = $1 and r.kind = 'maturity' and t.voided_at is null`, [id])).rowCount) throw new UserError('The maturity receipt for this policy is already recorded. Void it first if it was a mistake.');
      const cat = (await q(`select id from categories where type = 'income' and active and name = 'Insurance maturity'`)).rows[0]?.id;
      if (!cat) throw new UserError('Add an income category called Insurance maturity first.');
      tx = (await q(`insert into transactions (type, txn_date, amount_paise, category_id, member_id, note, client_id, created_by) values ('income', $1, $2, $3, $4, $5, $6, $4) returning id`, [f.date, f.amount, cat, a.memberId, note, randomUUID()])).rows[0].id;
    }
    await q('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, $3)', [tx, acc.id, f.amount]);
    await q('insert into insurance_receipts (policy_id, kind, received_date, amount_paise, transaction_id, note, created_by, zeroed_value) values ($1, $2, $3, $4, $5, $6, $7, $8)', [id, f.kind, f.date, f.amount, tx, opt(f.note, 200), a.memberId, f.kind === 'maturity']);
    if (f.kind === 'maturity') { // the receipt is the one place the money is recognised: the policy matures, its investment closes and is valued at zero, so the asset is not counted again
      await q(`update insurance_policies set status = 'matured', next_due = null, updated_at = clock_timestamp() where id = $1`, [id]);
      await q(`update investments set status = 'closed' where id = $1`, [p.investment_id]);
      await q(`insert into investment_values (investment_id, as_of, value_paise, created_by) values ($1, $2, 0, $3) on conflict (investment_id, as_of) do update set value_paise = 0, created_by = $3, created_at = now()`, [p.investment_id, f.date, a.memberId]);
    }
    await c.query('commit');
    return tx;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}

// ---------- documents ----------
const DOC_TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png' } as const;
const MAX_DOC = 5 * 1024 * 1024, MAX_DOCS = 10;
/** Real type from the first bytes, never from the name or type the browser claims. */
export function sniffDoc(b: Buffer): keyof typeof DOC_TYPES | null {
  if (b.subarray(0, 5).toString() === '%PDF-') return 'pdf';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  return null;
}
const safeName = (n: string) => n.replace(/[\u0000-\u001f\u007f/\\]/g, '').replace(/[^\p{L}\p{N} ._()-]/gu, '_').trim().slice(0, 100) || 'document';

export async function addDocument(pool: Db, a: Actor, dir: string, id: string, file: { buffer: Buffer; originalname: string }, claimId: string | null = null): Promise<void> {
  onlyOwner(a);
  if (claimId !== null && (!UUID_RE.test(claimId) || !(await pool.query('select 1 from insurance_claims where id = $1 and policy_id = $2', [claimId, id])).rowCount)) throw new UserError('Claim not found.');
  if (!UUID_RE.test(id) || !(await pool.query('select 1 from insurance_policies where id = $1', [id])).rowCount) throw new UserError('Policy not found.');
  const kind = sniffDoc(file.buffer);
  if (!kind) throw new UserError('The document must be a PDF, JPEG or PNG file.');
  if (file.buffer.length > MAX_DOC) throw new UserError('The document is too large (max 5 MB).');
  if (Number((await pool.query('select count(*) n from insurance_documents where policy_id = $1', [id])).rows[0].n) >= MAX_DOCS) throw new UserError(`A policy can hold ${MAX_DOCS} documents.`);
  const stored = `${randomUUID()}.${kind}`;
  await mkdir(path.join(dir, 'policy'), { recursive: true });
  await writeFile(path.join(dir, 'policy', stored), file.buffer);
  await pool.query('insert into insurance_documents (policy_id, stored_name, original_name, content_type, size_bytes, created_by, claim_id) values ($1, $2, $3, $4, $5, $6, $7)',
    [id, stored, safeName(file.originalname), DOC_TYPES[kind], file.buffer.length, a.memberId, claimId]);
}

// ---------- screens ----------
type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  needLogin: RequestHandler;
  needAdmin: RequestHandler;
  receiptsDir: string;
};
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_DOC, files: 1 } }).single('doc');
const tone = (s: keyof typeof STATUS) => (s === 'active' ? 'g' : s === 'matured' ? 'navy' : 'warn') as 'g' | 'navy' | 'warn';

export function registerInsurance(app: Express, { pool, page, flash, needLogin, needAdmin, receiptsDir }: Ctx) {
  const missing = (res: Response) => { res.status(404); return void page(res, 'Not found', empty('We could not find this policy.', undefined, { href: '/insurance', label: 'All policies' })); };
  const sel = (b: boolean) => new Raw(b ? 'selected' : '');
  const cats = async () => (await pool.query(`select id, name from categories where type = 'expense' and active order by name`)).rows;
  const dueTxt = (p: { nextDue: string | null; frequency: Freq }) => (p.nextDue ? `Next due ${formatDate(p.nextDue)}` : p.frequency === 'single' ? 'Single premium' : 'Nothing due');

  app.get('/insurance', needLogin, async (_req, res) => {
    const me: Actor = res.locals.me;
    const list = await listPolicies(pool, me);
    const cm = commitments(list);
    const rows = group(list.map((p) => html`<a class="lrow" href="/insurance/${p.id}"><div class="top"><span class="t1">${p.name}</span><span class="num">${formatPaise(p.premium)}</span></div>
<div class="t2">${p.provider} · ${p.kindLabel} · ${FREQ[p.frequency]}</div><div class="t2">${dueTxt(p)}</div>${p.status !== 'active' ? html`<div class="tags">${chip(STATUS[p.status], tone(p.status))}</div>` : ''}</a>`));
    page(res, 'Insurance', list.length ? html`${me.isAdmin ? html`<section class="sect hero"><div class="trio two"><div><small>Yearly premiums (recurring)</small><b>${formatPaise(cm.annual)}</b></div><div><small>Single premiums (one-time)</small><b>${formatPaise(cm.single)}</b></div></div></section>
<p class="hint2">Yearly is each active recurring premium times the payments in a year. Single premiums are not annualized.</p>` : ''}${rows}`
      : empty('No policies yet', me.isAdmin ? 'Add a policy to track premiums, cover and due dates.' : 'Policies you are insured under show here.', me.isAdmin ? { href: '/insurance/new', label: 'New policy' } : undefined),
    me.isAdmin && list.length ? { action: { href: '/insurance/new', label: 'New policy' } } : {});
  });

  const form = async (v: Record<string, string | undefined>, creating: boolean, action: string, ver = '', kind = '', insured: string[] = []) => {
    const all = (await pool.query('select id, name from members where active order by name')).rows;
    return html`<form method="post" action="${action}">${ver ? html`<input type="hidden" name="v" value="${ver}">` : ''}<section class="sect">
${field({ id: 'name', label: 'Policy name' }, html`<input id="name" name="name" maxlength="80" required autofocus value="${v.name ?? ''}">`)}
${field({ id: 'provider', label: 'Insurer' }, html`<input id="provider" name="provider" maxlength="80" required value="${v.provider ?? ''}">`)}
${creating ? field({ id: 'kind', label: 'Type' }, html`<select id="kind" name="kind">${Object.entries(KINDS).map(([k, l]) => html`<option value="${k}" ${sel(v.kind === k)}>${l}</option>`)}</select>`) : ''}
${creating || kind === 'other' ? field({ id: 'kindlabel', label: 'Name of the type', optional: true, help: 'Only for type Other, like Travel or Personal accident.' }, html`<input id="kindlabel" name="kind_label" maxlength="40" value="${v.kind_label ?? ''}">`) : ''}
${field({ id: 'number', label: 'Policy number', optional: true, help: 'Only the owner sees this.' }, html`<input id="number" name="policy_number" maxlength="60" autocomplete="off" value="${v.policy_number ?? ''}">`)}
${field({ id: 'coverage', label: 'Cover / sum assured (₹)', optional: true }, html`<input id="coverage" name="coverage" inputmode="decimal" autocomplete="off" value="${v.coverage ?? ''}">`)}
${field({ id: 'premium', label: 'Premium (₹)' }, html`<input id="premium" name="premium" inputmode="decimal" required autocomplete="off" value="${v.premium ?? ''}">`)}
${creating ? field({ id: 'frequency', label: 'Paid' }, html`<select id="frequency" name="frequency">${Object.entries(FREQ).map(([k, l]) => html`<option value="${k}" ${sel(v.frequency === k)}>${l}</option>`)}</select>`) : ''}
${field({ id: 'savings', label: 'Savings part of each premium (₹)', optional: true, help: 'From the policy document. Health, term and vehicle policies are all protection, so leave it blank. For endowment, money-back, ULIP, pension or other policies it must be filled in (0 if none) before a premium can be paid. The rest is treated as an expense.' }, html`<input id="savings" name="savings" inputmode="decimal" autocomplete="off" value="${v.savings ?? ''}">`)}
${creating ? field({ id: 'start', label: 'Start date' }, html`<input id="start" name="start" type="date" required value="${v.start ?? today()}">`) : ''}
${field({ id: 'nextdue', label: 'Next premium due', optional: true, help: 'Leave blank if nothing is due (for example a single premium already paid). Defaults to the start date for recurring policies.' }, html`<input id="nextdue" name="next_due" type="date" value="${v.next_due ?? ''}">`)}
${field({ id: 'expiry', label: 'Expiry date', optional: true }, html`<input id="expiry" name="expiry" type="date" value="${v.expiry ?? ''}">`)}
${field({ id: 'maturity', label: 'Maturity date', optional: true }, html`<input id="maturity" name="maturity" type="date" value="${v.maturity ?? ''}">`)}
${field({ id: 'expmat', label: 'Expected maturity amount (₹)', optional: true }, html`<input id="expmat" name="expected_maturity" inputmode="decimal" autocomplete="off" value="${v.expected_maturity ?? ''}">`)}
${field({ id: 'nominee', label: 'Nominee', optional: true, help: 'Only the owner sees this.' }, html`<input id="nominee" name="nominee" maxlength="80" value="${v.nominee ?? ''}">`)}
<fieldset class="chk"><legend>Insured members</legend>${all.map((m) => html`<label class="ck"><input type="checkbox" name="member" value="${m.id}" ${new Raw(insured.includes(m.id) ? 'checked' : '')}> ${m.name}</label>`)}<p class="help">Insured members can see the policy name, insurer, type, premium and due date. Nothing else.</p></fieldset>
${(await cats()).length ? field({ id: 'category', label: 'Expense category of the protection part', optional: true, help: 'Defaults to Insurance premium.' }, html`<select id="category" name="category"><option value="">Insurance premium</option>${(await cats()).map((c) => html`<option value="${c.id}" ${sel(c.id === v.category)}>${c.name}</option>`)}</select>`) : ''}
${field({ id: 'note', label: 'Notes', optional: true }, html`<textarea id="note" name="note" maxlength="1000" rows="3">${v.note ?? ''}</textarea>`)}
${creating ? html`<label class="ck"><input type="checkbox" name="remind" value="1" checked> Remind me before each premium (a private reminder; it never posts money)</label>` : ''}</section>
<div class="actions"><a class="btn sec" href="${creating ? '/insurance' : action.replace('/edit', '')}">Cancel</a><button class="btn">Save</button></div></form>`;
  };

  const rupees = (s: unknown) => (String(s ?? '').trim() ? parseRupees(String(s)) : null);
  const parse = (b: Record<string, unknown>): PolicyIn => {
    const s = (k: string) => String(b[k] ?? '').trim();
    const m = b.member;
    return { name: s('name'), provider: s('provider'), kind: s('kind'), kindLabel: s('kind_label'), policyNumber: s('policy_number'), coverage: rupees(b.coverage), premium: rupees(b.premium), frequency: s('frequency'), savings: s('savings'),
      start: s('start'), expiry: s('expiry'), maturity: s('maturity'), nextDue: s('next_due'), expectedMaturity: rupees(b.expected_maturity), nominee: s('nominee'), note: String(b.note ?? ''),
      members: m === undefined ? [] : Array.isArray(m) ? m.map(String) : [String(m)], categoryId: s('category'), remind: b.remind === '1' };
  };
  /** Unparseable money must be an error, never silently empty. */
  const moneyOk = (b: Record<string, unknown>) => {
    for (const k of ['coverage', 'premium', 'expected_maturity', 'savings']) if (String(b[k] ?? '').trim() && parseRupees(String(b[k])) === null) throw new UserError('Enter amounts like 12,000 or 1,250.50.');
  };

  app.get('/insurance/new', needAdmin, async (_req, res) => page(res, 'New policy', await form({ kind: 'health', frequency: 'yearly' }, true, '/insurance'), { back: { href: '/insurance', label: 'Insurance' }, form: true }));

  app.post('/insurance', needAdmin, async (req, res) => {
    try {
      moneyOk(req.body);
      const id = await createPolicy(pool, res.locals.me, parse(req.body));
      flash(res, 'ok', 'Policy added.');
      res.redirect(`/insurance/${id}`);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      res.redirect('/insurance/new');
    }
  });

  app.get('/insurance/:id', needLogin, async (req, res) => {
    const me: Actor = res.locals.me;
    const p = await getPolicy(pool, me, String(req.params.id));
    if (!p) return missing(res);
    const kv = (k: string, val: unknown) => html`<div class="kv"><span>${k}</span><b class="num">${val}</b></div>`;
    if (!me.isAdmin) // an insured member: the summary only
      return void page(res, p.name, html`<div class="tags plain">${chip(p.kindLabel, 'navy')}${chip(STATUS[p.status], tone(p.status))}</div>${group([kv('Insurer', p.provider), kv('Premium', `${formatPaise(p.premium)} · ${FREQ[p.frequency]}`), kv('Next due', p.nextDue ? formatDate(p.nextDue) : 'Nothing due')])}
<p class="hint2">Other details are visible to the owner only.</p>`, { back: { href: '/insurance', label: 'Insurance' } });
    const pays = (await pool.query(`select i.paid_date::text d, i.due_date::text due, i.total_paise t, i.protection_paise pr, i.savings_paise sv, a.name acc from insurance_payments i join accounts a on a.id = i.account_id where i.policy_id = $1 and i.voided_at is null order by i.paid_date desc, i.created_at desc`, [p.id])).rows;
    const recs = (await pool.query(`select r.kind, r.received_date::text d, r.amount_paise a from insurance_receipts r join transactions t on t.id = r.transaction_id where r.policy_id = $1 and t.voided_at is null order by r.received_date desc`, [p.id])).rows;
    const docs = (await pool.query('select id, original_name, size_bytes from insurance_documents where policy_id = $1 and claim_id is null order by created_at', [p.id])).rows;
    const accs = (await pool.query(`select id, name from accounts where kind in ('bank', 'cash') and status = 'active' order by name`)).rows;
    const cc = (await pool.query(`select id, name from accounts where kind = 'credit' and status = 'active' order by name`)).rows;
    const hist = await editHistory(pool, p.id);
    const split = p.savings === null ? 'Not set: set it before paying' : p.savings === 0 ? 'All protection (expense)' : `${formatPaise(p.premium - p.savings)} protection (expense) + ${formatPaise(p.savings)} savings (investment)`;
    const annual = annualized(p.premium, p.frequency);
    page(res, p.name, html`<div class="tags plain">${chip(p.kindLabel, 'navy')}${chip(STATUS[p.status], tone(p.status))}</div>
${p.savings === null ? banner('warn', 'The premium split is not set. A premium cannot be paid until you enter the savings part (0 if none) from the policy document.') : ''}
${group([kv('Insurer', p.provider), kv('Premium', `${formatPaise(p.premium)} · ${FREQ[p.frequency]}`), kv('Yearly cost', annual === null ? 'Single premium (not annualized)' : formatPaise(annual)), kv('Next due', p.nextDue ? formatDate(p.nextDue) : 'Nothing due'),
  kv('How each premium is recorded', split), kv('Cover', p.coverage === null ? 'Not specified' : formatPaise(p.coverage)), kv('Policy number', p.policyNumber ?? 'Not specified'), kv('Nominee', p.nominee ?? 'Not specified'),
  kv('Started', formatDate(p.start)), kv('Expires', p.expiry ? formatDate(p.expiry) : 'Not specified'), kv('Maturity', p.maturity ? formatDate(p.maturity) : 'Not specified'),
  kv('Expected maturity amount', p.expectedMaturity === null ? 'Not specified' : formatPaise(p.expectedMaturity)), kv('Insured', p.insured.length ? p.insured.map((m) => m.name).join(', ') : 'Not set')])}
${p.investmentId ? html`<div class="acts2"><a class="btn sec" href="/investments/${p.investmentId}">Linked investment</a></div>` : ''}
${p.status === 'active' && p.nextDue ? html`<h2>Pay premium due ${formatDate(p.nextDue)}</h2><form method="post" action="/insurance/${p.id}/pay"><section class="sect">
${field({ id: 'payacc', label: 'Paid from' }, html`<select id="payacc" name="account">${accs.map((a) => html`<option value="${a.id}">${a.name}</option>`)}${cc.map((a) => html`<option value="${a.id}">${a.name} (CC / OD)</option>`)}</select>`)}
${field({ id: 'paydate', label: 'Paid on' }, html`<input id="paydate" name="date" type="date" required value="${today()}">`)}
<p class="hint2">${formatPaise(p.premium)} in full, recorded as: ${split}. Two taps record it once.</p><button class="btn">Record premium</button></section></form>` : ''}
${pays.length ? html`<h2>Payment history</h2>${group(pays.map((x) => html`<div class="lrow"><div class="top"><span class="t1">Due ${formatDate(x.due)}</span><span class="num">${formatPaise(x.t)}</span></div><div class="t2">Paid ${formatDate(x.d)} from ${x.acc}${x.sv > 0 ? ` · ${formatPaise(x.pr)} expense, ${formatPaise(x.sv)} investment` : ' · expense'}</div></div>`))}` : ''}
${await claimsBlock(pool, p.id)}
<h2>Money received</h2>${recs.length ? group(recs.map((r) => html`<div class="lrow"><div class="top"><span class="t1">${r.kind === 'claim' ? 'Claim reimbursement' : 'Maturity'}</span><span class="num">${formatPaise(r.a)}</span></div><div class="t2">${formatDate(r.d)}</div></div>`)) : html`<p class="muted plain">Nothing received yet.</p>`}
<details class="acc"><summary>Record money received</summary><form method="post" action="/insurance/${p.id}/receipt"><section class="sect">
<fieldset class="chk"><legend>What is this money?</legend><label class="ck"><input type="radio" name="kind" value="claim" required> A claim reimbursement (income; not counted as income coverage or budget use)</label>
<label class="ck"><input type="radio" name="kind" value="maturity"> A maturity payment (income linked to this policy; the policy matures and its investment closes)</label></fieldset>
${field({ id: 'ramt', label: 'Amount received (₹)' }, html`<input id="ramt" name="amount" inputmode="decimal" required autocomplete="off">`)}
${field({ id: 'rdate', label: 'Received on' }, html`<input id="rdate" name="date" type="date" required value="${today()}">`)}
${field({ id: 'racc', label: 'Into account' }, html`<select id="racc" name="account">${accs.map((a) => html`<option value="${a.id}">${a.name}</option>`)}</select>`)}
${field({ id: 'rnote', label: 'Note', optional: true }, html`<input id="rnote" name="note" maxlength="200">`)}
<label class="ck"><input type="checkbox" name="confirm" value="1" required> I confirm this is how the money should be recorded</label><button class="btn">Record</button></section></form></details>
<h2>Documents</h2>${docs.length ? group(docs.map((d) => html`<div class="lrow"><div class="top"><a class="t1" href="/insurance/${p.id}/docs/${d.id}">${d.original_name}</a><span class="num">${Math.max(1, Math.round(d.size_bytes / 1024))} KB</span></div></div>`)) : html`<p class="muted plain">No documents.</p>`}
<form method="post" action="/insurance/${p.id}/docs" enctype="multipart/form-data"><section class="sect">${field({ id: 'doc', label: 'Add a document', help: 'PDF, JPEG or PNG, up to 5 MB. Only the owner can open it.' }, html`<input id="doc" name="doc" type="file" accept="application/pdf,image/jpeg,image/png" required>`)}<button class="btn sec">Upload</button></section></form>
${p.note ? html`<h2>Notes</h2><div class="sect"><p class="note">${p.note}</p></div>` : ''}
<div class="acts2"><a class="btn sec" href="/insurance/${p.id}/edit">Edit policy</a></div>
<h2>Status</h2><form method="post" action="/insurance/${p.id}/status"><section class="sect">${field({ id: 'status', label: 'Policy status', help: 'Lapsed, cancelled and matured policies leave your commitments and pause the reminder. History stays.' }, html`<select id="status" name="status">${Object.entries(STATUS).map(([k, l]) => html`<option value="${k}" ${sel(p.status === k)}>${l}</option>`)}</select>`)}<button class="btn sec">Change status</button></section></form>
${historyBlock(hist, { name: 'name', provider: 'insurer', kind_label: 'type name', policy_number: 'policy number', coverage: 'cover', premium: 'premium', savings: 'savings part', expiry: 'expiry', maturity: 'maturity', next_due: 'next due', expected_maturity: 'expected maturity', nominee: 'nominee', note: 'notes', category: 'category', insured: 'insured members' })}`, { back: { href: '/insurance', label: 'Insurance' } });
  });

  app.get('/insurance/:id/edit', needAdmin, async (req, res) => {
    const p = await getPolicy(pool, res.locals.me, String(req.params.id));
    if (!p) return missing(res);
    const m = (n: number | null) => (n === null ? '' : (n / 100).toFixed(2));
    page(res, 'Edit policy', html`${await form({ name: p.name, provider: p.provider, kind_label: p.kind === 'other' ? p.kindLabel : '', policy_number: p.policyNumber ?? '', coverage: m(p.coverage), premium: m(p.premium), savings: m(p.savings), next_due: p.nextDue ?? '',
      expiry: p.expiry ?? '', maturity: p.maturity ?? '', expected_maturity: m(p.expectedMaturity), nominee: p.nominee ?? '', note: p.note ?? '', category: p.categoryId ?? '' }, false, `/insurance/${p.id}/edit`, p.ver, p.kind, p.insured.map((x) => x.id))}
<p class="hint2">Type, how often it is paid, start date and payments already recorded cannot be changed here. A new premium or split applies to payments from now on.</p>`, { back: { href: `/insurance/${p.id}`, label: p.name }, form: true });
  });

  app.post('/insurance/:id/edit', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    try {
      moneyOk(req.body);
      flash(res, 'ok', (await updatePolicy(pool, res.locals.me, id, String(req.body.v ?? ''), parse(req.body))) ? 'Saved.' : 'Nothing changed.');
      res.redirect(`/insurance/${id}`);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      res.redirect(`/insurance/${id}/edit`);
    }
  });

  const act = (path: string, fn: (id: string, b: Record<string, unknown>, me: Actor) => Promise<string>) =>
    app.post(`/insurance/:id/${path}`, needAdmin, async (req, res) => {
      const id = String(req.params.id);
      try { flash(res, 'ok', await fn(id, req.body, res.locals.me)); } catch (e) { if (!(e instanceof UserError)) throw e; flash(res, 'err', e.message); }
      res.redirect(`/insurance/${id}`);
    });
  act('pay', async (id, b, me) => { await payPremium(pool, me, id, { accountId: String(b.account ?? ''), paidDate: String(b.date ?? '') }); return 'Premium recorded.'; });
  act('status', async (id, b, me) => { await setPolicyStatus(pool, me, id, String(b.status ?? '')); return 'Status changed.'; });
  act('receipt', async (id, b, me) => {
    moneyOk({ amount: b.amount });
    await recordReceipt(pool, me, id, { kind: String(b.kind ?? ''), amount: rupees(b.amount), date: String(b.date ?? ''), accountId: String(b.account ?? ''), note: String(b.note ?? ''), confirm: b.confirm === '1', close: b.close === '1' });
    return 'Recorded.';
  });

  app.post('/insurance/:id/docs', needAdmin, (req, res, next) =>
    upload(req, res, (err) => { // the upload stream drops the request's family, so set it again after the token check
      if (err) { flash(res, 'err', err.code === 'LIMIT_FILE_SIZE' ? 'The document is too large (max 5 MB).' : 'Could not read the upload.'); return res.redirect(`/insurance/${String(req.params.id)}`); }
      checkToken(req, res, () => inFamily(res.locals.me.familyId, next));
    }),
  async (req, res) => {
    const id = String(req.params.id);
    try {
      if (!req.file) throw new UserError('Choose a file.');
      const claim = typeof req.query.claim === 'string' && req.query.claim ? req.query.claim : null;
      await addDocument(pool, res.locals.me, receiptsDir, id, req.file, claim);
      flash(res, 'ok', 'Document added.');
      if (claim) return void res.redirect(`/insurance/${id}/claims/${claim}`);
    } catch (e) { if (!(e instanceof UserError)) throw e; flash(res, 'err', e.message); }
    res.redirect(`/insurance/${id}`);
  });

  app.get('/insurance/:id/docs/:doc', needAdmin, async (req, res) => {
    const d = UUID_RE.test(String(req.params.doc)) && UUID_RE.test(String(req.params.id))
      ? (await pool.query('select stored_name, original_name, content_type from insurance_documents where id = $1 and policy_id = $2', [String(req.params.doc), String(req.params.id)])).rows[0] : null;
    if (!d) return void res.status(404).send('Not found');
    res.set({ 'Content-Type': d.content_type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "sandbox; default-src 'none'", 'Content-Disposition': `attachment; filename="${d.original_name.replace(/[^\w. -]/g, '_')}"` });
    res.sendFile(path.resolve(receiptsDir, 'policy', path.basename(d.stored_name)));
  });
}
