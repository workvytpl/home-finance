import { createHash, randomUUID } from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { change } from './budgets.ts';
import type { Q } from './budgets.ts';
import { balances, UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { createReminder, ReminderError } from './reminders.ts';
import { parsePct, showPct } from './investments.ts';
import { cleanNote, editHistory, historyBlock, recordEdit, STALE, UUID_RE, validDate } from './record_edit.ts';
import { banner, chip, empty, field, group, html, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

// Phase 2b: Cash Credit / Overdraft facilities. The facility is an account of kind 'credit'. Its balance is derived like every other:
// a negative balance is the amount used (utilized). Interest is ESTIMATED here and only posted when the owner confirms what the bank charged.

// ---------- dates (plain YYYY-MM-DD text, UTC arithmetic, no time zones involved) ----------
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number) => new Date(ms(d) + n * 86400000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / 86400000);
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); // m is 1-based; day 0 of the next month
const pad = (n: number) => String(n).padStart(2, '0');

export type Cycle = { settlement: 'monthly' | 'quarterly' | 'custom'; cycleDays: number | null; anchor: string };
export type Period = { start: string; end: string };

/** The settlement period that contains `date`: calendar month, calendar quarter, or N days counted from the anchor date. */
export function periodFor(c: Cycle, date: string): Period {
  const [y, m] = date.split('-').map(Number) as [number, number];
  if (c.settlement === 'monthly') return { start: `${y}-${pad(m)}-01`, end: monthEnd(y, m) };
  if (c.settlement === 'quarterly') { const q = Math.floor((m - 1) / 3) * 3 + 1; return { start: `${y}-${pad(q)}-01`, end: monthEnd(y, q + 2) }; }
  const n = c.cycleDays!, k = Math.floor(daysBetween(c.anchor, date) / n), start = addDays(c.anchor, k * n);
  return { start, end: addDays(start, n - 1) };
}

// ---------- interest: integers and rationals only ----------
export type Day = { util: number; rateBp: number; year: number }; // utilized paise at the end of that day, annual rate in basis points
/**
 * Estimated interest in paise: sum over days of (utilized x annual rate / day-count basis), computed exactly with BigInt and rounded half up ONCE at the end.
 * Basis '365' and '360' use that fixed number of days; 'actual' uses 365, or 366 in a leap year.
 */
export function estimateInterest(days: Day[], basis: '365' | '360' | 'actual'): number {
  const L = basis === 'actual' ? 133590n : BigInt(basis); // 133590 = lcm(365, 366)
  let num = 0n;
  for (const d of days) {
    if (d.util <= 0) continue; // a credit balance earns nothing here
    const denom = basis === 'actual' ? ((d.year % 4 === 0 && d.year % 100 !== 0) || d.year % 400 === 0 ? 366n : 365n) : L;
    num += BigInt(d.util) * BigInt(d.rateBp) * (L / denom);
  }
  const den = 10000n * L;
  return Number((num * 2n + den) / (2n * den)); // round half up
}

type Fac = { id: string; account_id: string; bank: string; limit_paise: number; basis: '365' | '360' | 'actual'; settlement: Cycle['settlement']; cycle_days: number | null;
  anchor_date: string; due_days: number; start_date: string; expiry_date: string | null; note: string | null; category_id: string | null; opening: number; name: string; ver: string; status: string };
const cycle = (f: Fac): Cycle => ({ settlement: f.settlement, cycleDays: f.cycle_days, anchor: f.anchor_date });

const FAC_SQL = `select f.*, f.updated_at::text ver, f.start_date::text start_date, f.anchor_date::text anchor_date, f.expiry_date::text expiry_date, a.name, a.status, a.opening_balance_paise opening
  from credit_facilities f join accounts a on a.id = f.account_id`;

/** Estimated interest for [start, end] from the ledger as it is now (voids and backdated entries included). Days before the facility starts count nothing. */
export async function estimate(q: Q, f: Fac, start: string, end: string): Promise<number> {
  return estimateInterest(await dailyBalances(q, f, start, end), f.basis);
}

/** One row per day of [start, end] (not before the facility starts): the amount used at the end of that day and the annual rate in force. Read-only, from the ledger as it is now. */
export async function dailyBalances(q: Q, f: Fac, start: string, end: string): Promise<(Day & { date: string })[]> {
  const s = start < f.start_date ? f.start_date : start;
  if (s > end) return [];
  const before = Number((await q(`select coalesce(sum(e.amount_paise), 0) s from ledger_entries e join transactions t on t.id = e.transaction_id
    where e.account_id = $1 and t.voided_at is null and t.txn_date < $2`, [f.account_id, s])).rows[0].s);
  const delta = new Map<string, number>((await q(`select t.txn_date::text d, sum(e.amount_paise) s from ledger_entries e join transactions t on t.id = e.transaction_id
    where e.account_id = $1 and t.voided_at is null and t.txn_date >= $2 and t.txn_date <= $3 group by 1`, [f.account_id, s, end])).rows.map((r: { d: string; s: string }) => [r.d, Number(r.s)]));
  const rates = (await q('select effective_from::text d, rate_bp from credit_facility_rates where facility_id = $1 order by effective_from', [f.id])).rows as { d: string; rate_bp: number }[];
  let bal = f.opening + before;
  const days: (Day & { date: string })[] = [];
  for (let d = s; d <= end; d = addDays(d, 1)) {
    bal += delta.get(d) ?? 0;
    const r = [...rates].reverse().find((x) => x.d <= d);
    days.push({ date: d, util: -bal, rateBp: r?.rate_bp ?? 0, year: Number(d.slice(0, 4)) });
  }
  return days;
}

export type Charge = { id: string; periodStart: string; periodEnd: string; estimate: number; actual: number; variance: number; chargeDate: string; reference: string | null };
export type PeriodRow = Period & { estimate: number; charge: Charge | null; ended: boolean; due: string };
export type FacilityView = {
  id: string; accountId: string; name: string; bank: string; ver: string; closed: boolean; limit: number; basis: Fac['basis']; settlement: Fac['settlement']; cycleDays: number | null; anchor: string;
  dueDays: number; start: string; expiry: string | null; note: string | null; categoryId: string | null;
  balance: number; utilized: number; available: number; creditBalance: number; pctBp: number; over: boolean; expired: boolean;
  rateBp: number | null; rates: { from: string; rateBp: number }[]; periods: PeriodRow[]; current: PeriodRow | null; recorded: number; nextDue: { date: string; period: Period } | null;
};

const MAX_PERIODS = 60;
export async function facilityView(pool: Db, id: string, now = today()): Promise<FacilityView | null> {
  if (!UUID_RE.test(id)) return null;
  const f = (await pool.query(`${FAC_SQL} where f.id = $1`, [id])).rows[0] as Fac | undefined;
  if (!f) return null;
  const q: Q = (sql, p) => pool.query(sql, p);
  const bal = (await balances(pool, [f.account_id])).get(f.account_id) ?? 0;
  const charges = (await pool.query(`select id, period_start::text ps, period_end::text pe, estimate_paise, actual_paise, variance_paise, charge_date::text cd, reference
    from credit_facility_charges where facility_id = $1 and voided_at is null`, [id])).rows;
  const cmap = new Map<string, Charge>(charges.map((c) => [`${c.ps}|${c.pe}`, { id: c.id, periodStart: c.ps, periodEnd: c.pe, estimate: Number(c.estimate_paise), actual: Number(c.actual_paise), variance: Number(c.variance_paise), chargeDate: c.cd, reference: c.reference }]));
  const rates = (await pool.query('select effective_from::text d, rate_bp from credit_facility_rates where facility_id = $1 order by effective_from desc', [id])).rows.map((r) => ({ from: r.d as string, rateBp: Number(r.rate_bp) }));
  const periods: PeriodRow[] = [];
  let p = periodFor(cycle(f), f.start_date > now ? now : f.start_date);
  for (let i = 0; i < MAX_PERIODS && p.start <= now; i++) {
    const c = cmap.get(`${p.start}|${p.end}`) ?? null, ended = p.end < now;
    periods.push({ ...p, estimate: c ? c.estimate : await estimate(q, f, p.start, ended ? p.end : now), charge: c, ended, due: addDays(p.end, f.due_days) });
    p = periodFor(cycle(f), addDays(p.end, 1));
  }
  const current = periods.find((x) => !x.ended) ?? null;
  const nd = periods.find((x) => !x.charge && x.due >= now) ?? null;
  const utilized = Math.max(0, -bal);
  return {
    id: f.id, accountId: f.account_id, name: f.name, bank: f.bank, ver: f.ver, closed: f.status !== 'active', limit: Number(f.limit_paise), basis: f.basis, settlement: f.settlement, cycleDays: f.cycle_days,
    anchor: f.anchor_date, dueDays: f.due_days, start: f.start_date, expiry: f.expiry_date, note: f.note, categoryId: f.category_id,
    balance: bal, utilized, available: Number(f.limit_paise) - utilized, creditBalance: Math.max(0, bal), pctBp: Math.round((utilized * 10000) / Number(f.limit_paise)),
    over: utilized > Number(f.limit_paise), expired: !!f.expiry_date && f.expiry_date < now,
    rateBp: rates.find((r) => r.from <= now)?.rateBp ?? null, rates, periods: periods.reverse(), current, recorded: [...cmap.values()].reduce((s, c) => s + c.actual, 0),
    nextDue: nd ? { date: nd.due, period: { start: nd.start, end: nd.end } } : null,
  };
}

/** Facilities this person may see: the owner all. Others see none here (their account balances show on Home). */
export async function facilityList(pool: Db, a: Actor): Promise<{ id: string; name: string; bank: string; limit: number; utilized: number; closed: boolean }[]> {
  if (!a.isAdmin) return [];
  const rows = (await pool.query(`${FAC_SQL} order by a.name`)).rows as Fac[];
  const bal = await balances(pool, rows.map((r) => r.account_id));
  return rows.map((r) => ({ id: r.id, name: r.name, bank: r.bank, limit: Number(r.limit_paise), utilized: Math.max(0, -(bal.get(r.account_id) ?? 0)), closed: r.status !== 'active' }));
}

/** Total used across facilities this person can see, for the Home loan section. Owner: all; a member: credit accounts they may view. */
export async function facilityUsed(pool: Db, a: Actor): Promise<number> {
  const rows = (await pool.query(
    `select a.id from accounts a left join account_access ac on ac.account_id = a.id and ac.member_id = $2
      where a.kind = 'credit' and a.status = 'active' and ($1 or ac.role = 'view')`, [a.isAdmin, a.memberId])).rows;
  const bal = await balances(pool, rows.map((r) => r.id));
  return [...bal.values()].reduce((s, b) => s + Math.max(0, -b), 0);
}

// ---------- changes (owner only) ----------
const onlyOwner = (a: Actor) => { if (!a.isAdmin) throw new UserError('Only the owner can change a credit facility.'); };
export type FacilityIn = { name: string; bank: string; limit: number | null; openingUsed: number | null; ratePct: string; basis: string; settlement: string; cycleDays: string; anchor: string;
  dueDays: string; start: string; expiry: string; note: string; categoryId: string };

function check(f: FacilityIn, creating: boolean) {
  if (creating && !f.name.trim()) throw new UserError('Enter a name for the account.');
  if (!f.bank.trim()) throw new UserError('Enter the bank.');
  if (f.limit === null || f.limit <= 0 || f.limit > MAX_PAISE) throw new UserError('Enter the sanctioned limit, like 5,00,000.');
  if (creating && (f.openingUsed === null || f.openingUsed < 0 || f.openingUsed > MAX_PAISE)) throw new UserError('Enter the amount already used, or 0.');
  if (!['365', '360', 'actual'].includes(f.basis)) throw new UserError('Choose the day-count basis.');
  if (!['monthly', 'quarterly', 'custom'].includes(f.settlement)) throw new UserError('Choose how interest is settled.');
  const cd = f.settlement === 'custom' ? Number(f.cycleDays) : null;
  if (f.settlement === 'custom' && !(Number.isInteger(cd) && cd! >= 1 && cd! <= 366)) throw new UserError('Enter the cycle length in days (1 to 366).');
  const due = Number(f.dueDays || 0);
  if (!Number.isInteger(due) || due < 0 || due > 90) throw new UserError('Enter the due date as days after the period ends (0 to 90).');
  if (!validDate(f.start)) throw new UserError('Enter a valid start date.');
  if (f.expiry && (!validDate(f.expiry) || f.expiry < f.start)) throw new UserError('The expiry date must be a valid date on or after the start date, or blank.');
  const anchor = f.settlement === 'custom' ? f.anchor || f.start : f.start;
  if (!validDate(anchor)) throw new UserError('Enter a valid first cycle date.');
  return { cd, due, anchor };
}

export async function createFacility(pool: Db, a: Actor, f: FacilityIn): Promise<string> {
  onlyOwner(a);
  const { cd, due, anchor } = check(f, true);
  const bp = parsePct(f.ratePct);
  if (bp === null || bp > 100000) throw new UserError('Enter the annual interest rate, like 10.5.');
  const cat = f.categoryId || null;
  if (cat && !(await pool.query(`select 1 from categories where id = $1 and type = 'loan' and active`, [cat])).rowCount) throw new UserError('Choose a loan category.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    const acc = (await c.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, 'credit', $2, $3) returning id`, [f.name.trim().slice(0, 80), -f.openingUsed!, f.start])).rows[0].id;
    const id = (await c.query(
      `insert into credit_facilities (account_id, bank, limit_paise, basis, settlement, cycle_days, anchor_date, due_days, start_date, expiry_date, note, category_id, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
      [acc, f.bank.trim().slice(0, 80), f.limit, f.basis, f.settlement, cd, anchor, due, f.start, f.expiry || null, cleanNote(f.note), cat, a.memberId])).rows[0].id;
    await c.query('insert into credit_facility_rates (facility_id, effective_from, rate_bp, created_by) values ($1, $2, $3, $4)', [id, f.start, bp, a.memberId]);
    await c.query('commit');
    return id;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}

/** Terms of the facility. The account, opening utilization, start date and every confirmed charge are never touched here. */
export async function updateFacility(pool: Db, a: Actor, id: string, ver: string, f: FacilityIn): Promise<boolean> {
  onlyOwner(a);
  if (!UUID_RE.test(id)) throw new UserError('Facility not found.');
  return change(pool, undefined, async (q) => {
    const cur = (await q(`${FAC_SQL} where f.id = $1 for update of f`, [id])).rows[0] as Fac | undefined;
    if (!cur) throw new UserError('Facility not found.');
    if (cur.ver !== ver) throw new UserError(STALE);
    const { cd, due, anchor } = check({ ...f, start: cur.start_date }, false);
    const cat = f.categoryId || null;
    if (cat && cat !== cur.category_id && !(await q(`select 1 from categories where id = $1 and type = 'loan' and active`, [cat])).rowCount) throw new UserError('Choose a loan category.');
    const note = cleanNote(f.note), bank = f.bank.trim().slice(0, 80);
    const changed = await recordEdit(q, a, 'facility', id,
      { bank: cur.bank, limit: Number(cur.limit_paise), basis: cur.basis, settlement: cur.settlement, cycle_days: cur.cycle_days, anchor: cur.anchor_date, due_days: cur.due_days, expiry: cur.expiry_date, note: cur.note, category: cur.category_id },
      { bank, limit: f.limit, basis: f.basis, settlement: f.settlement, cycle_days: cd, anchor, due_days: due, expiry: f.expiry || null, note, category: cat });
    if (!changed) return false;
    await q('update credit_facilities set bank = $2, limit_paise = $3, basis = $4, settlement = $5, cycle_days = $6, anchor_date = $7, due_days = $8, expiry_date = $9, note = $10, category_id = $11, updated_at = clock_timestamp() where id = $1',
      [id, bank, f.limit, f.basis, f.settlement, cd, anchor, due, f.expiry || null, note, cat]);
    return true;
  });
}

/** A new rate from a date. Earlier rates stay, so earlier estimates can always be reproduced. */
export async function addRate(pool: Db, a: Actor, id: string, from: string, pct: string): Promise<void> {
  onlyOwner(a);
  const bp = parsePct(pct);
  if (bp === null || bp > 100000) throw new UserError('Enter the annual interest rate, like 10.5.');
  if (!validDate(from)) throw new UserError('Enter a valid date.');
  const f = (await pool.query('select start_date::text d from credit_facilities where id = $1', [UUID_RE.test(id) ? id : null])).rows[0];
  if (!f) throw new UserError('Facility not found.');
  if (from < f.d) throw new UserError('A rate cannot start before the facility does.');
  try {
    await pool.query('insert into credit_facility_rates (facility_id, effective_from, rate_bp, created_by) values ($1, $2, $3, $4)', [id, from, bp, a.memberId]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new UserError('There is already a rate from that date.');
    throw e;
  }
}

/**
 * Posts what the bank actually charged for an ended period. The estimate is frozen on the record; nothing is posted until this is called, and a period can
 * be confirmed once (two people confirming at the same moment: one succeeds, the other is told it is already confirmed). `postTo` is 'facility'
 * (the charge is added to the amount used) or the id of a bank or cash account (paid from there). Either way it is an expense, so settling it later is a plain transfer.
 */
export async function confirmCharge(pool: Db, a: Actor, id: string, f: { periodStart: string; actual: number | null; chargeDate: string; reference: string; postTo: string }, now = today()): Promise<string> {
  onlyOwner(a);
  if (!UUID_RE.test(id)) throw new UserError('Facility not found.');
  if (f.actual === null || f.actual <= 0 || f.actual > MAX_PAISE) throw new UserError('Enter the amount the bank charged, like 3,287.67.');
  if (!validDate(f.chargeDate) || !validDate(f.periodStart)) throw new UserError('Enter a valid date.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    const q: Q = (sql, p) => c.query(sql, p);
    const fac = (await q(`${FAC_SQL} where f.id = $1 for update of f`, [id])).rows[0] as Fac | undefined;
    if (!fac) throw new UserError('Facility not found.');
    const per = periodFor(cycle(fac), f.periodStart);
    if (per.start !== f.periodStart || per.start < periodFor(cycle(fac), fac.start_date).start) throw new UserError('That is not a period of this facility.');
    if (per.end >= now) throw new UserError('That period has not ended yet.');
    if (f.chargeDate < per.start) throw new UserError('The charge date cannot be before the period starts.');
    if ((await q('select 1 from credit_facility_charges where facility_id = $1 and period_start = $2 and period_end = $3 and voided_at is null', [id, per.start, per.end])).rowCount)
      throw new UserError('This period is already confirmed.');
    let account = fac.account_id;
    if (f.postTo !== 'facility') {
      const acc = UUID_RE.test(f.postTo) ? (await q(`select id, kind, status from accounts where id = $1`, [f.postTo])).rows[0] : null;
      if (!acc || !['bank', 'cash'].includes(acc.kind) || acc.status !== 'active') throw new UserError('Choose a bank or cash account to pay from.');
      account = acc.id;
    }
    const cat = (await q(`select id from categories where type = 'expense' and active and name = 'Loan interest'`)).rows[0]?.id;
    if (!cat) throw new UserError('Add an expense category called Loan interest first.');
    const est = await estimate(q, fac, per.start, per.end);
    const note = `Interest ${formatDate(per.start)} to ${formatDate(per.end)}${f.reference.trim() ? `, ref ${f.reference.trim().slice(0, 40)}` : ''}`.slice(0, 200);
    const tx = (await q(`insert into transactions (type, txn_date, amount_paise, category_id, member_id, note, client_id, created_by) values ('expense', $1, $2, $3, $4, $5, $6, $4) returning id`,
      [f.chargeDate, f.actual, cat, a.memberId, note, randomUUID()])).rows[0].id;
    await q('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, $3)', [tx, account, -f.actual]);
    await q(`insert into credit_facility_charges (facility_id, period_start, period_end, estimate_paise, actual_paise, charge_date, reference, transaction_id, confirmed_by)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [id, per.start, per.end, est, f.actual, f.chargeDate, f.reference.trim().slice(0, 80) || null, tx, a.memberId]);
    await c.query('commit');
    return tx;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    if ((e as { code?: string }).code === '23505') throw new UserError('This period is already confirmed.');
    throw e;
  } finally { c.release(); }
}

// ---------- screens ----------
type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  needAdmin: RequestHandler;
};

const status = (v: FacilityView) => v.over ? ['Over limit', 'red'] as const : v.pctBp >= 9000 ? ['Near limit', 'warn'] as const : ['Within limit', 'g'] as const;
const pct = (bp: number) => `${(bp / 100).toFixed(1)}%`;

// ---------- reminder for the next interest due date: an ordinary private reminder, never touches the ledger ----------
/** One reminder per facility and due date: the client id is derived from both, so a second press (or a double tap) finds the first instead of adding another. */
const reminderKey = (facilityId: string, due: string) => { const h = createHash('sha256').update(`facility-due:${facilityId}:${due}`).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
export async function dueReminder(pool: Db, a: Actor, id: string): Promise<{ due: string; id: string | null }> {
  const v = await facilityView(pool, id);
  if (!v || !v.nextDue || v.closed) throw new UserError('This facility has no interest due date to remind you about.');
  const r = (await pool.query(`select id from reminders where client_id = $1 and created_by = $2 and status <> 'archived'`, [reminderKey(v.id, v.nextDue.date), a.memberId])).rows[0];
  return { due: v.nextDue.date, id: r?.id ?? null };
}
export async function remindDue(pool: Db, a: Actor, id: string): Promise<string> {
  if (!a.isAdmin) throw new UserError('Only the owner can set this reminder.');
  const v = await facilityView(pool, id);
  if (!v || !v.nextDue || v.closed) throw new UserError('This facility has no interest due date to remind you about.');
  return createReminder(pool, { memberId: a.memberId }, { name: `Interest due: ${v.name.slice(0, 60)}`, frequency: 'once', start: v.nextDue.date, scope: 'private', clientId: reminderKey(v.id, v.nextDue.date) }, today());
}

export function registerFacilities(app: Express, { pool, page, flash, needAdmin }: Ctx) {
  const missing = (res: Response) => { res.status(404); return void page(res, 'Not found', empty('We could not find this facility.', undefined, { href: '/facilities', label: 'All facilities' })); };
  const cats = async () => (await pool.query(`select id, name from categories where type = 'loan' and active order by name`)).rows;
  const sel = (b: boolean) => new Raw(b ? 'selected' : '');

  app.get('/facilities', needAdmin, async (_req, res) => {
    const list = await facilityList(pool, res.locals.me);
    page(res, 'CC / OD facilities', list.length ? group(list.map((f) => html`<a class="lrow" href="/facilities/${f.id}"><div class="top"><span class="t1">${f.name}</span><span class="num">${formatPaise(f.utilized)}</span></div>
<div class="t2">${f.bank} · Limit ${formatPaise(f.limit)} · Available ${formatPaise(f.limit - f.utilized)}</div><div class="tags">${f.closed ? chip('Closed') : f.utilized > f.limit ? chip('Over limit', 'red') : f.utilized * 10 >= f.limit * 9 ? chip('Near limit', 'warn') : chip('Within limit')}</div></a>`))
      : empty('No CC/OD facility yet', 'Add a cash credit or overdraft account to track the limit, the amount used and the interest.', { href: '/facilities/new', label: 'New facility' }),
    list.length ? { action: { href: '/facilities/new', label: 'New facility' } } : {});
  });

  const form = async (v: Record<string, string | undefined>, creating: boolean, action: string, ver = '') => html`<form method="post" action="${action}">${ver ? html`<input type="hidden" name="v" value="${ver}">` : ''}<section class="sect">
${creating ? html`${field({ id: 'name', label: 'Account name' }, html`<input id="name" name="name" maxlength="80" required autofocus value="${v.name ?? ''}">`)}` : ''}
${field({ id: 'bank', label: 'Bank' }, html`<input id="bank" name="bank" maxlength="80" required value="${v.bank ?? ''}">`)}
${field({ id: 'limit', label: 'Sanctioned limit (₹)' }, html`<input id="limit" name="limit" inputmode="decimal" required autocomplete="off" value="${v.limit ?? ''}">`)}
${creating ? html`${field({ id: 'used', label: 'Amount already used (₹)', optional: true, help: 'Opening utilization. It is a liability you already owe, not income.' }, html`<input id="used" name="used" inputmode="decimal" autocomplete="off" value="${v.used ?? ''}">`)}
${field({ id: 'rate', label: 'Annual interest rate (%)', help: 'Later changes are added with a date and never overwrite this one.' }, html`<input id="rate" name="rate" inputmode="decimal" required autocomplete="off" value="${v.rate ?? ''}">`)}
${field({ id: 'start', label: 'Start date' }, html`<input id="start" name="start" type="date" required value="${v.start ?? today()}">`)}` : ''}
${field({ id: 'basis', label: 'Day-count basis', help: 'Interest = daily amount used × rate ÷ this many days. Use what your bank states.' }, html`<select id="basis" name="basis"><option value="365" ${sel(v.basis === '365')}>365 days</option><option value="360" ${sel(v.basis === '360')}>360 days</option><option value="actual" ${sel(v.basis === 'actual')}>Actual days in the year</option></select>`)}
${field({ id: 'settlement', label: 'Interest is charged' }, html`<select id="settlement" name="settlement"><option value="monthly" ${sel(v.settlement === 'monthly')}>Monthly (calendar months)</option><option value="quarterly" ${sel(v.settlement === 'quarterly')}>Quarterly (calendar quarters)</option><option value="custom" ${sel(v.settlement === 'custom')}>Custom number of days</option></select>`)}
${field({ id: 'cycle', label: 'Custom cycle length (days)', optional: true, help: 'Only for a custom cycle.' }, html`<input id="cycle" name="cycle" inputmode="numeric" value="${v.cycle ?? ''}">`)}
${field({ id: 'anchor', label: 'First cycle starts on', optional: true, help: 'Only for a custom cycle. Defaults to the start date.' }, html`<input id="anchor" name="anchor" type="date" value="${v.anchor ?? ''}">`)}
${field({ id: 'due', label: 'Due date: days after a period ends', optional: true }, html`<input id="due" name="due" inputmode="numeric" value="${v.due ?? '0'}">`)}
${field({ id: 'expiry', label: 'Facility expiry', optional: true }, html`<input id="expiry" name="expiry" type="date" value="${v.expiry ?? ''}">`)}
${(await cats()).length ? field({ id: 'category', label: 'Budget category', optional: true, help: 'Money you pay back into this facility counts under this loan category in the family budget.' },
  html`<select id="category" name="category"><option value="">No category</option>${(await cats()).map((c) => html`<option value="${c.id}" ${sel(c.id === v.categoryId)}>${c.name}</option>`)}</select>`) : ''}
${field({ id: 'note', label: 'Notes', optional: true }, html`<textarea id="note" name="note" maxlength="1000" rows="3">${v.note ?? ''}</textarea>`)}</section>
<div class="actions"><a class="btn sec" href="${creating ? '/facilities' : action.replace('/edit', '')}">Cancel</a><button class="btn">Save</button></div></form>`;

  const parse = (b: Record<string, unknown>): FacilityIn => {
    const s = (k: string) => String(b[k] ?? '').trim();
    return { name: s('name'), bank: s('bank'), limit: s('limit') ? parseRupees(s('limit')) : null, openingUsed: s('used') ? parseRupees(s('used')) : 0, ratePct: s('rate'), basis: s('basis'), settlement: s('settlement'),
      cycleDays: s('cycle'), anchor: s('anchor'), dueDays: s('due'), start: s('start'), expiry: s('expiry'), note: String(b.note ?? ''), categoryId: s('category') };
  };

  app.get('/facilities/new', needAdmin, async (_req, res) =>
    page(res, 'New CC / OD facility', await form({ basis: '365', settlement: 'monthly', due: '0' }, true, '/facilities'), { back: { href: '/facilities', label: 'Facilities' }, form: true }));

  app.post('/facilities', needAdmin, async (req, res) => {
    try {
      const id = await createFacility(pool, res.locals.me, parse(req.body));
      flash(res, 'ok', 'Facility added.');
      res.redirect(`/facilities/${id}`);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      res.redirect('/facilities/new');
    }
  });

  app.get('/facilities/:id', needAdmin, async (req, res) => {
    const v = await facilityView(pool, String(req.params.id));
    if (!v) return missing(res);
    const [st, tone] = status(v);
    const hist = await editHistory(pool, v.id);
    const due = v.nextDue && !v.closed ? await dueReminder(pool, res.locals.me, v.id) : null;
    const reminder = due ? html`<h2>Reminder</h2>${due.id ? html`<p class="hint2">A private reminder is set for ${formatDate(due.due)}. <a href="/reminders/${due.id}">Open it</a>.</p>`
      : html`<form method="post" action="/facilities/${v.id}/remind"><section class="sect"><p class="hint2">Adds a private reminder for the interest due on ${formatDate(due.due)}. It shows in your Reminders about two weeks before. It only reminds you: nothing is posted.</p><button class="btn sec">Remind me before the due date</button></section></form>`}` : '';
    const kv = (k: string, val: unknown) => html`<div class="kv"><span>${k}</span><b class="num">${val}</b></div>`;
    const accs = (await pool.query(`select id, name from accounts where kind in ('bank', 'cash') and status = 'active' order by name`)).rows;
    const confirmForm = (p: PeriodRow) => html`<details class="acc"><summary>Confirm what the bank charged for ${formatDate(p.start)} to ${formatDate(p.end)}</summary>
<form method="post" action="/facilities/${v.id}/charge"><input type="hidden" name="period" value="${p.start}"><section class="sect">
<p class="hint2">Estimated ${formatPaise(p.estimate)} (not posted). Enter the amount on the bank statement. Nothing is posted until you save.</p>
${field({ id: `a${p.start}`, label: 'Amount charged by the bank (₹)' }, html`<input id="a${p.start}" name="actual" inputmode="decimal" required autocomplete="off">`)}
${field({ id: `d${p.start}`, label: 'Date charged' }, html`<input id="d${p.start}" name="date" type="date" required value="${p.end}">`)}
${field({ id: `r${p.start}`, label: 'Bank reference', optional: true }, html`<input id="r${p.start}" name="reference" maxlength="80">`)}
${field({ id: `t${p.start}`, label: 'It was', help: 'Added to the facility raises the amount used. Paid from an account takes the money from that account.' }, html`<select id="t${p.start}" name="post"><option value="facility">Added to the facility (amount used goes up)</option>${accs.map((a) => html`<option value="${a.id}">Paid from ${a.name}</option>`)}</select>`)}
<button class="btn">Confirm and post</button></section></form></details>`;
    page(res, v.name, html`<div class="tags plain">${chip('CC / OD', 'navy')}${chip(st, tone)}${v.closed ? chip('Closed') : ''}${v.expired ? chip('Expired', 'warn') : ''}</div>
<section class="sect hero"><small>Amount used</small><b class="big num ${v.over ? 'neg' : ''}">${formatPaise(v.utilized)}</b></section>
${v.over ? banner('bad', `Over the limit by ${formatPaise(v.utilized - v.limit)}.`) : ''}${v.creditBalance ? banner('good', `This account has a credit balance of ${formatPaise(v.creditBalance)}. No interest is estimated on it.`) : ''}
${group([kv('Sanctioned limit', formatPaise(v.limit)), kv('Available', v.over ? `${formatPaise(0)} (over by ${formatPaise(-v.available)})` : formatPaise(v.available)), kv('Used of limit', `${pct(Math.min(v.pctBp, 99999))} · ${st}`),
  kv('Interest rate now', v.rateBp === null ? 'Not set' : showPct(v.rateBp)), kv('Bank', v.bank), kv('Day count', v.basis === 'actual' ? 'Actual days' : `${v.basis} days`),
  kv('Interest charged', v.settlement === 'custom' ? `Every ${v.cycleDays} days from ${formatDate(v.anchor)}` : v.settlement === 'monthly' ? 'Monthly' : 'Quarterly'),
  kv('Next due', v.nextDue ? `${formatDate(v.nextDue.date)} (for ${formatDate(v.nextDue.period.start)} to ${formatDate(v.nextDue.period.end)})` : 'Nothing due'),
  kv('Started', formatDate(v.start)), kv('Expires', v.expiry ? formatDate(v.expiry) : 'Not specified')])}
<h2>Interest</h2>${group([kv('Estimated this period so far (not posted)', v.current ? formatPaise(v.current.estimate) : formatPaise(0)), kv('Actual interest recorded', formatPaise(v.recorded))])}
<p class="hint2">Estimates are worked out from each day's amount used and the rate. They change if an earlier entry is added or voided, and are never posted by themselves. Only the bank's actual charge that you confirm is recorded.</p>
${v.periods.length ? group(v.periods.map((p) => html`<a class="lrow" href="/facilities/${v.id}/days?period=${p.start}"><div class="top"><span class="t1">${formatDate(p.start)} to ${formatDate(p.end)}</span><span class="num">${formatPaise(p.charge ? p.charge.actual : p.estimate)}</span></div>
<div class="t2">${p.charge ? `Confirmed ${formatDate(p.charge.chargeDate)}: estimate was ${formatPaise(p.charge.estimate)}, difference ${p.charge.variance >= 0 ? '+' : '-'}${formatPaise(Math.abs(p.charge.variance))}${p.charge.reference ? `, ref ${p.charge.reference}` : ''}` : p.ended ? `Estimated, not posted. Due ${formatDate(p.due)}.` : `Estimated so far, period not finished. Due ${formatDate(p.due)}.`} Day by day ›</div></a>${!p.charge && p.ended ? confirmForm(p) : ''}`)) : html`<p class="muted plain">No periods yet.</p>`}
<div class="acts2"><a class="btn sec" href="/add?type=expense&account=${v.accountId}">Spend from facility</a><a class="btn sec" href="/add?type=transfer&account=${v.accountId}">Draw or repay</a><a class="btn sec" href="/entries?account=${v.accountId}">Entries</a><a class="btn sec" href="/accounts/${v.accountId}/statement">Statement</a></div>
<p class="hint2">Draw: a transfer from this facility to a bank account. Repay: a transfer from a bank account to this facility. Neither is income or an expense. A purchase paid from the facility is an expense in its own category; the later repayment counts as a loan repayment in the budget.</p>
<h2>Interest rates</h2>${group(v.rates.map((r) => kv(`From ${formatDate(r.from)}`, showPct(r.rateBp))))}
<form method="post" action="/facilities/${v.id}/rate"><section class="sect">${field({ id: 'rfrom', label: 'New rate from' }, html`<input id="rfrom" name="from" type="date" required value="${today()}">`)}
${field({ id: 'rpct', label: 'Annual rate (%)' }, html`<input id="rpct" name="rate" inputmode="decimal" required autocomplete="off">`)}<button class="btn">Add rate</button></section></form>
${v.note ? html`<h2>Notes</h2><div class="sect"><p class="note">${v.note}</p></div>` : ''}
${reminder}<div class="acts2"><a class="btn sec" href="/facilities/${v.id}/edit">Edit terms</a></div>
${historyBlock(hist, { bank: 'bank', limit: 'limit', basis: 'day count', settlement: 'settlement', cycle_days: 'cycle length', anchor: 'cycle start', due_days: 'due days', expiry: 'expiry', note: 'notes', category: 'budget category' })}`, { back: { href: '/facilities', label: 'Facilities' } });
  });

  app.get('/facilities/:id/days', needAdmin, async (req, res) => {
    const id = String(req.params.id), v = await facilityView(pool, id);
    if (!v) return missing(res);
    const f = (await pool.query(`${FAC_SQL} where f.id = $1`, [id])).rows[0] as Fac, now = today();
    const per = periodFor(cycle(f), validDate(String(req.query.period ?? '')) ? String(req.query.period) : now), end = per.end > now ? now : per.end;
    const days = await dailyBalances((sql, p) => pool.query(sql, p), f, per.start, end);
    page(res, `Day by day: ${formatDate(per.start)} to ${formatDate(per.end)}`, html`<div class="sect"><p class="hint2">${v.name}. The amount used at the end of each day and the annual rate that applied. The estimate adds up each day's amount used × rate ÷ the day count and is not posted. ${per.end > now ? 'The period has not finished, so days after today are not shown. ' : ''}${per.start < f.start_date ? `The facility started on ${formatDate(f.start_date)}; earlier days count nothing. ` : ''}A credit balance counts as nothing used.</p></div>
${days.length ? group([...days.map((d) => html`<div class="kv"><span>${formatDate(d.date)}</span><b class="num ${d.util < 0 ? 'pos' : ''}">${d.util < 0 ? `${formatPaise(-d.util)} credit` : formatPaise(d.util)} · ${showPct(d.rateBp)}</b></div>`),
      html`<div class="kv"><span>Estimated interest for these ${days.length} days</span><b class="num">${formatPaise(estimateInterest(days, f.basis))}</b></div>`]) : html`<p class="muted plain">No days to show yet.</p>`}`,
      { back: { href: `/facilities/${id}`, label: v.name } });
  });

  app.get('/facilities/:id/edit', needAdmin, async (req, res) => {
    const v = await facilityView(pool, String(req.params.id));
    if (!v) return missing(res);
    page(res, 'Edit facility', html`${await form({ bank: v.bank, limit: (v.limit / 100).toFixed(2), basis: v.basis, settlement: v.settlement, cycle: v.cycleDays ? String(v.cycleDays) : '', anchor: v.settlement === 'custom' ? v.anchor : '', due: String(v.dueDays), expiry: v.expiry ?? '', note: v.note ?? '', categoryId: v.categoryId ?? '' }, false, `/facilities/${v.id}/edit`, v.ver)}
<p class="hint2">The account, amount already used, start date and every confirmed charge cannot be changed here. Changing the day count or cycle changes the estimates for periods not yet confirmed; confirmed charges stay as recorded.</p>`, { back: { href: `/facilities/${v.id}`, label: v.name }, form: true });
  });

  app.post('/facilities/:id/edit', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    try {
      const changed = await updateFacility(pool, res.locals.me, id, String(req.body.v ?? ''), parse(req.body));
      flash(res, 'ok', changed ? 'Saved.' : 'Nothing changed.');
      res.redirect(`/facilities/${id}`);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      res.redirect(`/facilities/${id}/edit`);
    }
  });

  app.post('/facilities/:id/remind', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    try { const due = (await dueReminder(pool, res.locals.me, id)).due; await remindDue(pool, res.locals.me, id); flash(res, 'ok', `Reminder set for ${formatDate(due)}.`); }
    catch (e) { if (!(e instanceof UserError) && !(e instanceof ReminderError)) throw e; flash(res, 'err', e.message); }
    res.redirect(`/facilities/${id}`);
  });

  app.post('/facilities/:id/rate', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    try { await addRate(pool, res.locals.me, id, String(req.body.from ?? ''), String(req.body.rate ?? '')); flash(res, 'ok', 'Rate added.'); }
    catch (e) { if (!(e instanceof UserError)) throw e; flash(res, 'err', e.message); }
    res.redirect(`/facilities/${id}`);
  });

  app.post('/facilities/:id/charge', needAdmin, async (req, res) => {
    const id = String(req.params.id), b = req.body;
    try {
      await confirmCharge(pool, res.locals.me, id, { periodStart: String(b.period ?? ''), actual: String(b.actual ?? '').trim() ? parseRupees(String(b.actual)) : null, chargeDate: String(b.date ?? ''), reference: String(b.reference ?? ''), postTo: String(b.post ?? 'facility') });
      flash(res, 'ok', 'Interest confirmed and posted.');
    } catch (e) { if (!(e instanceof UserError)) throw e; flash(res, 'err', e.message); }
    res.redirect(`/facilities/${id}`);
  });
}
