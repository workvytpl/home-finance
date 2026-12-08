import type { Db } from './db.ts';
import { addMonths, canSee, myAccounts, UserError } from './ledger.ts';
import type { Actor, Role } from './ledger.ts';
import { COUNTED, LINES, safe } from './budgets.ts';
import type { Area } from './budgets.ts';

// Budget V1.1: account-wise analysis. A filter on top of the V1 rules: it reads the same counted entries (COUNTED) and never changes a family figure.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export type AccountUse = { accountId: string; area: Area; categoryId: string | null; paise: number };

/**
 * What the given accounts paid, for one month, per area and category, using the same counting rule as budgetMonth.
 * Callers pass only accounts the person may analyze, so nothing else is read. A counted entry has exactly one ledger line (the account paid from).
 */
export async function budgetByAccount(pool: Db, month: string, accountIds: string[]): Promise<AccountUse[]> {
  if (!MONTH.test(month)) throw new UserError('Enter a valid month.');
  if (!accountIds.length) return [];
  return (await pool.query(
    `select e.account_id acc, x.area, x.cat, sum(x.amt)::text s
       from transactions t left join loans l on l.id = t.loan_id left join investments iv on iv.id = t.investment_id join ledger_entries e on e.transaction_id = t.id cross join lateral ${LINES} x
      where ${COUNTED} and x.amt > 0 and e.amount_paise < 0 and t.txn_date >= $1 and t.txn_date < $2 and e.account_id = any($3::uuid[])
      group by 1, 2, 3`, [`${month}-01`, `${addMonths(month, 1)}-01`, accountIds])).rows
    .map((r) => ({ accountId: r.acc, area: r.area as Area, categoryId: (r.cat as string | null) ?? null, paise: safe(Number(r.s)) }));
}

export type Choice = { id: string; name: string; kind: string; closed: boolean };
export type Mode = 'all' | 'mine' | 'custom';
export type Saved = { mode: Mode; ids: string[] };
export const MAX_PICK = 200;

/**
 * Accounts this person may analyze: the owner every account; a member their own wallet and accounts they have View on.
 * Add / add-own-edit access is for entering entries and does not allow analysis. A closed account is offered only if it has counted spending in the given month (any month when none is given).
 */
export async function analyzable(pool: Db, actor: Actor, month?: string): Promise<Choice[]> {
  if (month !== undefined && !MONTH.test(month)) throw new UserError('Enter a valid month.');
  const seen = (await myAccounts(pool, actor)).filter((a) => canSee(a.role as Role));
  const closed = seen.filter((a) => a.status !== 'active').map((a) => a.id);
  const used = new Set<string>();
  if (closed.length)
    for (const r of (await pool.query(
      `select distinct e.account_id id from transactions t left join loans l on l.id = t.loan_id left join investments iv on iv.id = t.investment_id join ledger_entries e on e.transaction_id = t.id
        where ${COUNTED} and e.amount_paise < 0 and e.account_id = any($1::uuid[]) and ($2::date is null or (t.txn_date >= $2::date and t.txn_date < $3::date))`,
      [closed, month ? `${month}-01` : null, month ? `${addMonths(month, 1)}-01` : null])).rows) used.add(r.id);
  return seen.filter((a) => a.status === 'active' || used.has(a.id)).map((a) => ({ id: a.id, name: a.name, kind: a.kind, closed: a.status !== 'active' }));
}

/** "My accounts": the person's own wallet, plus allowed accounts they have recorded at least one counted entry on. Worked out live. */
export async function myOwn(pool: Db, actor: Actor, allowed: Choice[]): Promise<Set<string>> {
  const out = new Set<string>();
  const wallet = (await pool.query(`select id from accounts where kind = 'wallet' and member_id = $1`, [actor.memberId])).rows[0]?.id;
  if (wallet && allowed.some((a) => a.id === wallet)) out.add(wallet);
  if (allowed.length)
    for (const r of (await pool.query(
      `select distinct e.account_id id from transactions t left join loans l on l.id = t.loan_id left join investments iv on iv.id = t.investment_id join ledger_entries e on e.transaction_id = t.id
        where ${COUNTED} and e.amount_paise < 0 and t.created_by = $1 and e.account_id = any($2::uuid[])`, [actor.memberId, allowed.map((a) => a.id)])).rows) out.add(r.id);
  return out;
}

/** Reads what is stored, trusting nothing: anything malformed counts as "not saved". */
export function parseSaved(raw: unknown): Saved | null {
  if (!raw || typeof raw !== 'object') return null;
  const { mode, accounts } = raw as { mode?: unknown; accounts?: unknown };
  if (mode === 'all' || mode === 'mine') return { mode, ids: [] };
  if (mode === 'custom' && Array.isArray(accounts)) return { mode, ids: accounts.filter((x): x is string => typeof x === 'string' && UUID.test(x)).slice(0, MAX_PICK) };
  return null;
}

export type Selection = { mode: Mode; ids: string[]; pruned: boolean };
/** What is selected right now: the saved choice checked against the current allowed set. Never wider than the allowed set. */
export function resolveSelection(saved: Saved | null, allowed: Choice[], mine: Set<string>): Selection {
  const ok = new Set(allowed.map((a) => a.id));
  if (!saved || saved.mode === 'all') return { mode: 'all', ids: [...ok], pruned: false };
  if (saved.mode === 'mine') return { mode: 'mine', ids: [...ok].filter((id) => mine.has(id)), pruned: false };
  const ids = saved.ids.filter((id) => ok.has(id));
  if (!ids.length) return { mode: 'all', ids: [...ok], pruned: true };
  return { mode: 'custom', ids, pruned: ids.length !== saved.ids.length };
}

export async function loadSaved(pool: Db, memberId: string): Promise<Saved | null> {
  return parseSaved((await pool.query('select budget_view v from members where id = $1', [memberId])).rows[0]?.v);
}

/** Forgets the saved choice: the page goes back to the default, All accounts. */
export async function clearSelection(pool: Db, actor: Actor): Promise<void> {
  await pool.query('update members set budget_view = null where id = $1', [actor.memberId]);
}

/** Saves the person's own choice. Every id must be one they may analyze now; nothing else is stored. */
export async function saveSelection(pool: Db, actor: Actor, input: { mode: string; ids: string[] }, allowed: Choice[]): Promise<void> {
  const ok = new Set(allowed.map((a) => a.id));
  let value: { mode: Mode; accounts?: string[] };
  if (input.mode === 'all' || input.mode === 'mine') value = { mode: input.mode };
  else if (input.mode === 'custom') {
    const ids = [...new Set(input.ids)];
    if (!ids.length) throw new UserError('Choose at least one account.');
    if (ids.length > MAX_PICK || ids.some((id) => !UUID.test(id) || !ok.has(id))) throw new UserError('Choose from the accounts you can see.');
    value = { mode: 'custom', accounts: ids };
  } else throw new UserError('Choose All accounts, My accounts or Custom.');
  await pool.query('update members set budget_view = $2 where id = $1', [actor.memberId, JSON.stringify(value)]);
}
