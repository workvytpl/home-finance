import type { Db } from './db.ts';
import { addMonths, canSee, FLOWS, myAccounts, UserError } from './ledger.ts';
import type { Actor, Role } from './ledger.ts';
import { MAX_PAISE } from './money.ts';
import { today } from './people.ts';

// Budget module, phase 1: the calculations and the owner-only changes. No screens yet.
// Nothing here writes a transaction or a ledger row, and nothing about actuals or carry is stored: it is worked out
// from the monthly amounts and the transactions every time, so a backdated entry or a void corrects itself.

export class NotAllowed extends UserError {}

export const AREAS = ['expense', 'investment', 'loan'] as const;
export type Area = (typeof AREAS)[number];
export const CARRY = ['reset', 'unused', 'unused_overspend'] as const;
export type Carry = (typeof CARRY)[number];

// ---------- pure money rules (integer paise) ----------

/** Keeps every figure an exact integer: a sum past the safe range fails loudly instead of rounding. */
export function safe(n: number): number {
  if (!Number.isSafeInteger(n)) throw new Error('Amount too large to add up safely.');
  return n;
}

/** Carry into next month from this month's remaining R. */
export const carryOut = (mode: Carry, remaining: number): number => (mode === 'reset' ? 0 : mode === 'unused' ? Math.max(remaining, 0) : remaining);

/** Percent in hundredths (5000 = 50.00%), rounded half away from zero. null when there is nothing to divide by (E <= 0). Display only. */
export function pctBp(actual: number, effective: number): number | null {
  if (effective <= 0) return null;
  const a = BigInt(actual), e = BigInt(effective);
  const mag = (2n * (a < 0n ? -a : a) * 10000n + e) / (2n * e);
  return Number(a < 0n ? -mag : mag);
}

export type Coverage =
  | { kind: 'none' } // no target: say "No budget allocated", show no percentage
  | { kind: 'ok'; target: number; income: number; coverageBp: number; shortfall: number; surplus: number; shortfallBp: number; surplusBp: number };

/** Monthly Budget Coverage: actual income against the money the plan needs. */
export function coverage(target: number, income: number): Coverage {
  if (target <= 0) return { kind: 'none' };
  const shortfall = Math.max(target - income, 0), surplus = Math.max(income - target, 0);
  return { kind: 'ok', target, income, coverageBp: pctBp(income, target)!, shortfall, surplus, shortfallBp: pctBp(shortfall, target)!, surplusBp: pctBp(surplus, target)! };
}

// ---------- reading ----------

type Version = { month: string; base: number; mode: Carry; active: boolean };
type Period = { start: string; end: string | null };
export type Line = { categoryId: string; name: string; icon: string | null; area: Area; base: number; carry: number; effective: number; actual: number; remaining: number; mode: Carry; pctBp: number | null };
export type Unbudgeted = { categoryId: string | null; name: string; actual: number };
export type Totals = { base: number; carry: number; effective: number; budgetedActual: number; unbudgetedActual: number; totalActual: number; remaining: number };
export type AreaView = { area: Area; lines: Line[]; unbudgeted: Unbudgeted[]; totals: Totals };
export type BudgetMonth =
  | { state: 'off'; month: string }
  | { state: 'on'; month: string; areas: AreaView[]; totals: Totals; target: number };

/**
 * The one rule for what the budget counts (aliases: t = transactions, l = loans joined on t.loan_id): non-voided expenses, investment put-ins and
 * repayments of loans taken. Budget V1, the per-account analysis and the Entries drill-down all use this same text.
 */
/** A transfer that pays money into a credit (CC/OD) account: a principal repayment of the facility (decision 17: counted as a loan commitment, never as an expense). Only the part that reduces cash draws counts, not the part that reduces direct purchases (VTT-26 decision B, od_repay_counted). A credit CARD (kind 'card') is never counted here. */
export const CC_REPAY = `(t.type = 'transfer' and exists (select 1 from ledger_entries ce join accounts ca on ca.id = ce.account_id where ce.transaction_id = t.id and ca.kind = 'credit' and ce.amount_paise > 0))`;
export const COUNTED = `t.voided_at is null and (t.type = 'expense' or (t.type = 'investment' and t.subtype = 'put_in') or (t.type = 'loan' and t.subtype = 'repayment' and l.direction = 'taken') or ${CC_REPAY})`;
/** The budget category an entry counts under: its own; for a loan repayment the loan's category; for a credit-account repayment the facility's category; for an investment put-in the investment's category when one is set (aliases: l = loans, iv = investments). */
export const CAT_EXPR = `case t.type when 'loan' then l.category_id when 'transfer' then (select f.category_id from credit_facilities f join ledger_entries ce on ce.account_id = f.account_id where ce.transaction_id = t.id and ce.amount_paise > 0 limit 1) when 'investment' then coalesce(iv.category_id, t.category_id) else t.category_id end`;
/**
 * What a counted entry contributes, as (area, category, paise) lines: one line, except a loan repayment with interest, whose principal counts in
 * the loan area and whose interest counts as an expense (never both for the same paise). Correlated to t, l, iv. Use as `cross join lateral ${LINES} x`
 * and add `x.amt > 0`; or as `exists (select 1 from ${LINES} x where ...)`.
 */
export const LINES = `(select case when t.type = 'transfer' then 'loan' else t.type end area, ${CAT_EXPR} cat, case when t.type = 'loan' then t.amount_paise - t.interest_paise when t.type = 'transfer' then od_repay_counted(t.id) else t.amount_paise end amt
  union all select 'expense', t.category_id, t.interest_paise where t.type = 'loan' and l.direction = 'taken' and t.interest_paise > 0)`;

const ym = (d: string) => d.slice(0, 7);
const sum = (xs: number[]) => xs.reduce((s, x) => safe(s + x), 0);
const totals = (lines: Line[], unb: Unbudgeted[]): Totals => {
  const effective = sum(lines.map((l) => l.effective)), budgetedActual = sum(lines.map((l) => l.actual)), unbudgetedActual = sum(unb.map((u) => u.actual));
  return { base: sum(lines.map((l) => l.base)), carry: sum(lines.map((l) => l.carry)), effective, budgetedActual, unbudgetedActual,
    totalActual: safe(budgetedActual + unbudgetedActual), remaining: safe(effective - budgetedActual - unbudgetedActual) };
};

/**
 * One family month, for everyone in the family: sums only, no transaction, account or member. It deliberately ignores which
 * accounts the viewer may see (the whole family's plan is shared); the caller decides who may open it.
 * Counted, once per business event, from non-voided rows by transaction date: expenses (by category), investment put-ins
 * (by category), repayments of loans taken (by the loan's category). Income, transfers, take-outs, loan money in and
 * everything about loans given never count.
 */
export async function budgetMonth(pool: Db, month: string): Promise<BudgetMonth> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new UserError('Enter a valid month.');
  const periods: Period[] = (await pool.query('select start_month::text s, end_month::text e from budget_periods where cancelled_at is null order by start_month')).rows.map((r) => ({ start: ym(r.s), end: r.e ? ym(r.e) : null }));
  const inPeriod = (m: string) => periods.findIndex((p) => p.start <= m && (p.end === null || m <= p.end));
  if (!periods.length || inPeriod(month) < 0) return { state: 'off', month };

  const first = periods[0]!.start;
  const vers = new Map<string, Version[]>();
  for (const r of (await pool.query('select category_id, effective_month::text m, base_paise, carry_mode, active from budget_allocations order by category_id, effective_month')).rows)
    (vers.get(r.category_id) ?? vers.set(r.category_id, []).get(r.category_id)!).push({ month: ym(r.m), base: Number(r.base_paise), mode: r.carry_mode, active: r.active });

  const cats = new Map((await pool.query(`select id, name, icon, type from categories where type in ('expense', 'investment', 'loan')`)).rows.map((c) => [c.id, c]));
  const actual = new Map<string, number>(); // "month|area|category" -> paise
  for (const r of (await pool.query(
    `select to_char(t.txn_date, 'YYYY-MM') m, x.area, x.cat, sum(x.amt)::text s
       from transactions t left join loans l on l.id = t.loan_id left join investments iv on iv.id = t.investment_id cross join lateral ${LINES} x
      where ${COUNTED} and x.amt > 0 and t.txn_date >= $1 and t.txn_date < $2
      group by 1, 2, 3`, [`${first}-01`, `${addMonths(month, 1)}-01`])).rows)
    actual.set(`${r.m}|${r.area}|${r.cat ?? ''}`, safe(Number(r.s)));

  // Walk each category month by month; carry only flows between two budgeted months of the same period.
  const lines: Line[] = [];
  const budgeted = new Set<string>();
  for (const [cid, list] of vers) {
    const cat = cats.get(cid);
    if (!cat) continue;
    let prev: { period: number; mode: Carry; remaining: number } | null = null;
    for (let m = first; m <= month; m = addMonths(m, 1)) {
      const p = inPeriod(m), v = [...list].reverse().find((x) => x.month <= m);
      if (p < 0 || !v?.active) { prev = null; continue; }
      const carry = prev && prev.period === p ? carryOut(prev.mode, prev.remaining) : 0;
      const A = actual.get(`${m}|${cat.type}|${cid}`) ?? 0, effective = safe(v.base + carry), remaining = safe(effective - A);
      prev = { period: p, mode: v.mode, remaining };
      if (m === month) {
        budgeted.add(cid);
        lines.push({ categoryId: cid, name: cat.name, icon: cat.icon, area: cat.type, base: v.base, carry, effective, actual: A, remaining, mode: v.mode, pctBp: pctBp(A, effective) });
      }
    }
  }
  const unb = new Map<Area, Unbudgeted[]>(AREAS.map((a) => [a, []]));
  for (const [k, v] of actual) {
    const [m, area, cid] = k.split('|') as [string, Area, string];
    if (m !== month || v === 0 || (cid && budgeted.has(cid))) continue;
    unb.get(area)!.push({ categoryId: cid || null, name: cid ? (cats.get(cid)?.name ?? 'Category') : 'Loan repayments (no category)', actual: v });
  }
  const areas = AREAS.map((area): AreaView => {
    const ls = lines.filter((l) => l.area === area).sort((a, b) => a.name.localeCompare(b.name));
    const u = unb.get(area)!.sort((a, b) => a.name.localeCompare(b.name));
    return { area, lines: ls, unbudgeted: u, totals: totals(ls, u) };
  });
  return { state: 'on', month, areas, totals: totals(lines, areas.flatMap((a) => a.unbudgeted)), target: sum(lines.map((l) => Math.max(l.effective, 0))) };
}

/** Actual income of the month (non-voided income only): the only input coverage needs besides the target. */
export async function monthIncome(pool: Db, month: string): Promise<number> {
  return safe(Number((await pool.query(
    `${FLOWS} select coalesce(sum(amount_paise), 0)::text s from flows where type = 'income' and voided_at is null and txn_date >= $1 and txn_date < $2
       and not exists (select 1 from insurance_receipts r where r.transaction_id = flows.id and r.kind in ('claim', 'maturity'))`,
    [`${month}-01`, `${addMonths(month, 1)}-01`])).rows[0].s));
}

// ---------- owner-only changes ----------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const owner = (a: Actor) => { if (!a.isAdmin) throw new NotAllowed('Only the owner can change the budget.'); };
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** When the budget was last changed, as text. A form carries it; a save with an older one is refused (someone else changed it). */
export async function lastChange(pool: Db): Promise<string | null> {
  return (await pool.query('select max(at)::text t from budget_audit')).rows[0].t;
}

/** Runs fn in one transaction holding this family's budget lock, so two saves never interleave. `basedOn` = value of lastChange the form was built from. */
export type Q = (sql: string, p?: unknown[]) => Promise<any>;
export async function change<T>(pool: Db, basedOn: string | null | undefined, fn: (q: Q) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select pg_advisory_xact_lock(hashtext('budget:' || current_family()::text))`);
    if (basedOn !== undefined && (await c.query('select max(at)::text t from budget_audit')).rows[0].t !== basedOn)
      throw new UserError('The budget was changed by someone else. Reload and try again.');
    const r = await fn((sql, p) => c.query(sql, p));
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
export const audit = (q: Q, actor: Actor, action: string, categoryId: string | null, effective: string | null, oldV: unknown, newV: unknown) =>
  q(`insert into budget_audit (actor_id, action, category_id, effective_month, old_value, new_value) values ($1, $2, $3, $4, $5, $6)`,
    [actor.memberId, action, categoryId, effective, oldV === null ? null : JSON.stringify(oldV), newV === null ? null : JSON.stringify(newV)]);

/** Where the budget stands: on or off, its first month, and the month a change made now takes effect (this month only in the very first month). */
export async function budgetStatus(pool: Db, now = today()): Promise<{ on: boolean; start: string | null; cur: string; eff: string }> {
  const cur = now.slice(0, 7);
  const p = (await pool.query('select start_month::text s from budget_periods where end_month is null and cancelled_at is null')).rows[0];
  const start = p ? ym(p.s) : null;
  return { on: !!p, start, cur, eff: start === cur ? cur : addMonths(cur, 1) };
}

/** What applies from a month on: the latest amount at or before it, per category. */
export async function planAsOf(pool: Db, month: string): Promise<Map<string, { base: number; mode: Carry; active: boolean }>> {
  const rows = (await pool.query(
    `select distinct on (category_id) category_id, base_paise, carry_mode, active from budget_allocations where effective_month <= $1 order by category_id, effective_month desc`, [`${month}-01`])).rows;
  return new Map(rows.map((r) => [r.category_id, { base: Number(r.base_paise), mode: r.carry_mode, active: r.active }]));
}

async function enableIn(q: Q, actor: Actor, startMonth: string, now: string): Promise<void> {
  const cur = now.slice(0, 7);
  if (!MONTH.test(startMonth) || (startMonth !== cur && startMonth !== addMonths(cur, 1))) throw new UserError('Start this month or next month.');
  if ((await q('select 1 from budget_periods where end_month is null and cancelled_at is null')).rowCount) throw new UserError('The budget is already on.');
  if ((await q('select 1 from budget_periods where cancelled_at is null and end_month >= $1', [`${startMonth}-01`])).rowCount) throw new UserError('Choose a month after the last time the budget was on.');
  await q('insert into budget_periods (start_month, created_by) values ($1, $2)', [`${startMonth}-01`, actor.memberId]);
  await audit(q, actor, 'enable', null, `${startMonth}-01`, null, { start: startMonth });
}

/** Switch budgeting on from this month or next. Earlier months are never created; this month counts entries already made in it. */
export async function enableBudget(pool: Db, actor: Actor, startMonth: string, basedOn?: string | null, now = today()): Promise<void> {
  owner(actor);
  await change(pool, basedOn, (q) => enableIn(q, actor, startMonth, now));
}

/** Switch off after this month. History stays; there is no back-fill and no carry across the gap if it is switched on again. */
export async function disableBudget(pool: Db, actor: Actor, basedOn?: string | null, now = today()): Promise<void> {
  owner(actor);
  const cur = now.slice(0, 7);
  await change(pool, basedOn, async (q) => {
    const p = (await q('select id, start_month::text s from budget_periods where end_month is null and cancelled_at is null')).rows[0];
    if (!p) throw new UserError('The budget is already off.');
    if (ym(p.s) > cur) throw new UserError('The budget has not started yet. You can switch it off from its first month.');
    await q('update budget_periods set end_month = $2 where id = $1', [p.id, `${cur}-01`]);
    await audit(q, actor, 'disable', null, `${cur}-01`, { start: ym(p.s) }, { end: cur });
  });
}

/** Cancel a scheduled budget that has not started. Nothing is deleted: the period is marked cancelled and its future amounts are set inactive; money, past months and started budgets are untouched. */
export async function cancelScheduledBudget(pool: Db, actor: Actor, basedOn?: string | null, now = today()): Promise<void> {
  owner(actor);
  await change(pool, basedOn, async (q) => {
    const p = (await q('select id, start_month::text s from budget_periods where end_month is null and cancelled_at is null')).rows[0];
    if (!p) throw new UserError('There is no scheduled budget to cancel.');
    if (ym(p.s) <= now.slice(0, 7)) throw new UserError('The budget has already started. Switch it off instead.');
    const n = (await q('update budget_allocations set active = false where effective_month >= $1 and active', [p.s])).rowCount;
    await q('update budget_periods set cancelled_at = now() where id = $1', [p.id]);
    await audit(q, actor, 'cancel', null, p.s, { start: ym(p.s), amounts: n }, null);
  });
}

type Alloc = { categoryId: string; effectiveMonth?: string; basePaise: number; carry?: Carry };

/**
 * Sets a category's monthly amount from a month on. Default: next month. This month is only allowed in the first month of
 * budgeting (to fix a typo). An amount may be 0 on purpose; "not budgeted" is simply no amount.
 */
export async function setAllocation(pool: Db, actor: Actor, a: Alloc, basedOn?: string | null, now = today()): Promise<void> {
  owner(actor);
  await change(pool, basedOn, (q) => allocIn(q, actor, a, true, now));
}

/** Stops a category's budget from a month on (default next month). Earlier months keep their amounts; nothing carries on from it. */
export async function deactivateAllocation(pool: Db, actor: Actor, categoryId: string, effectiveMonth?: string, basedOn?: string | null, now = today()): Promise<void> {
  owner(actor);
  await change(pool, basedOn, (q) => allocIn(q, actor, { categoryId, effectiveMonth, basePaise: -1 }, false, now));
}

/**
 * The setup form in one save: optionally switches the budget on, then sets or stops each category, all or nothing.
 * basePaise null = no budget for the category (stops it if it had one). Unchanged categories are skipped, so the audit shows real changes only.
 * Returns the month the changes take effect and how many categories changed.
 */
export async function savePlan(pool: Db, actor: Actor, p: { start?: string; items: { categoryId: string; basePaise: number | null; carry: Carry }[] }, basedOn?: string | null, now = today()): Promise<{ effective: string; changed: number }> {
  owner(actor);
  return change(pool, basedOn, async (q) => {
    if (p.start) await enableIn(q, actor, p.start, now);
    const per = (await q('select start_month::text s from budget_periods where end_month is null and cancelled_at is null')).rows[0];
    if (!per) throw new UserError('Switch the budget on first.');
    const eff = ym(per.s) === now.slice(0, 7) ? now.slice(0, 7) : addMonths(now.slice(0, 7), 1);
    const cur = new Map((await q(`select distinct on (category_id) category_id, base_paise, carry_mode, active from budget_allocations where effective_month <= $1 order by category_id, effective_month desc`, [`${eff}-01`])).rows.map((r: any) => [r.category_id, r]));
    let changed = 0;
    for (const it of p.items) {
      const c: any = cur.get(it.categoryId);
      if (it.basePaise === null) { if (c?.active) { await allocIn(q, actor, { categoryId: it.categoryId, effectiveMonth: eff, basePaise: -1 }, false, now); changed++; } continue; }
      if (c?.active && Number(c.base_paise) === it.basePaise && c.carry_mode === it.carry) continue;
      await allocIn(q, actor, { categoryId: it.categoryId, effectiveMonth: eff, basePaise: it.basePaise, carry: it.carry }, true, now);
      changed++;
    }
    return { effective: eff, changed };
  });
}

async function allocIn(q: Q, actor: Actor, a: Alloc, active: boolean, now: string): Promise<void> {
  const cur = now.slice(0, 7);
  const eff = a.effectiveMonth ?? addMonths(cur, 1);
  if (!MONTH.test(eff) || eff < cur) throw new UserError('Choose this month or a later month.');
  if (active && (!Number.isInteger(a.basePaise) || a.basePaise < 0 || a.basePaise > MAX_PAISE)) throw new UserError('Enter an amount of zero or more.');
  const mode = a.carry ?? 'reset';
  if (!(CARRY as readonly string[]).includes(mode)) throw new UserError('Choose how leftovers carry forward.');
  if (!UUID.test(a.categoryId)) throw new UserError('Choose a category.');
  const cat = (await q(`select type, active from categories where id = $1`, [a.categoryId])).rows[0]; // other families' ids are invisible here
  if (!cat || !AREAS.includes(cat.type) || (active && !cat.active)) throw new UserError('Choose a category.');
  const per = (await q('select start_month::text s from budget_periods where end_month is null and cancelled_at is null')).rows[0];
  if (!per) throw new UserError('Switch the budget on first.');
  if (eff < ym(per.s)) throw new UserError('That is before the budget started.');
  if (eff === cur && ym(per.s) !== cur) throw new UserError('A change to this month is not allowed. It takes effect from next month.');
  const old = (await q('select effective_month::text m, base_paise, carry_mode, active from budget_allocations where category_id = $1 and effective_month <= $2 order by effective_month desc limit 1', [a.categoryId, `${eff}-01`])).rows[0];
  const base = active ? a.basePaise : old ? Number(old.base_paise) : 0;
  const carry = active ? mode : old?.carry_mode ?? 'reset';
  if (!active && !(old?.active)) throw new UserError('That category has no budget to stop.');
  await q(
    `insert into budget_allocations (category_id, area, effective_month, base_paise, carry_mode, active, created_by) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (family_id, category_id, effective_month) do update set base_paise = excluded.base_paise, carry_mode = excluded.carry_mode, active = excluded.active, created_by = excluded.created_by`,
    [a.categoryId, cat.type, `${eff}-01`, base, carry, active, actor.memberId]);
  await audit(q, actor, active ? 'set_allocation' : 'deactivate', a.categoryId, `${eff}-01`,
    old ? { base: Number(old.base_paise), carry: old.carry_mode, active: old.active, from: ym(old.m) } : null, { base, carry, active });
}

/** Which loan category a loan's repayments count under. Owner only; null clears it. */
export async function setLoanCategory(pool: Db, actor: Actor, loanId: string, categoryId: string | null, basedOn?: string | null): Promise<void> {
  owner(actor);
  if (!UUID.test(loanId) || (categoryId !== null && !UUID.test(categoryId))) throw new UserError('Choose a loan and a category.');
  await change(pool, basedOn, async (q) => {
    const loan = (await q('select category_id from loans where id = $1', [loanId])).rows[0];
    if (!loan) throw new UserError('Loan not found.');
    if (categoryId) {
      const c = (await q('select type, active from categories where id = $1', [categoryId])).rows[0];
      if (!c || c.type !== 'loan' || !c.active) throw new UserError('Choose a loan category.');
    }
    await q('update loans set category_id = $2 where id = $1', [loanId, categoryId]);
    await audit(q, actor, 'set_loan_category', categoryId ?? loan.category_id, null, { loanId, category: loan.category_id }, { loanId, category: categoryId });
  });
}
