import type { Pool } from './db.ts';
import { formatPaise, MAX_PAISE } from './money.ts';

export class UserError extends Error {}

export type Actor = { memberId: string; isAdmin: boolean };
/** admin = owner; own = the member's own wallet; the rest come from account_access. */
export type Role = 'admin' | 'own' | 'view' | 'add' | 'add_own_edit' | null;
type Acc = { id: string; name: string; kind: string; member_id: string | null; status: string };

export const canAdd = (r: Role): boolean => r === 'admin' || r === 'own' || r === 'add' || r === 'add_own_edit';
export const canSee = (r: Role): boolean => r === 'admin' || r === 'own' || r === 'view';
const canVoidOwn = (r: Role): boolean => r === 'admin' || r === 'own' || r === 'add_own_edit';

/** Every account the actor has any role on, with that role. Admin gets all. */
export async function myAccounts(pool: Pool, a: Actor): Promise<(Acc & { role: Role })[]> {
  const rows = (await pool.query(
    `select a.id, a.name, a.kind, a.member_id, a.status, ac.role
       from accounts a left join account_access ac on ac.account_id = a.id and ac.member_id = $1
      where $2 or a.member_id = $1 or ac.member_id is not null
      order by a.kind, a.name`,
    [a.memberId, a.isAdmin],
  )).rows;
  return rows.map((r) => ({ ...r, role: a.isAdmin ? 'admin' : r.member_id === a.memberId ? 'own' : r.role }));
}

/** Balance = opening balance + non-voided ledger entries. Never stored. */
export async function balances(pool: Pool, ids?: string[]): Promise<Map<string, number>> {
  const rows = (await pool.query(
    `select a.id, a.opening_balance_paise + coalesce(sum(e.amount_paise) filter (where t.voided_at is null), 0) as bal
       from accounts a left join ledger_entries e on e.account_id = a.id left join transactions t on t.id = e.transaction_id
      where ($1::uuid[] is null or a.id = any($1)) group by a.id`,
    [ids ?? null],
  )).rows;
  return new Map(rows.map((r) => [r.id, Number(r.bal)]));
}

export type NewEntry = {
  type: 'income' | 'expense' | 'transfer';
  date: string;
  amountPaise: number;
  accountId: string; // income/expense: the account; transfer: the "from" account
  toAccountId?: string;
  categoryId?: string;
  memberId?: string; // expense: who spent (admin only, bank/cash accounts)
  note?: string;
  receiptPath?: string; // file name only, already saved by the caller
  clientId: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function addEntry(pool: Pool, actor: Actor, e: NewEntry): Promise<{ id: string; duplicate: boolean; warnings: string[] }> {
  if (!Number.isInteger(e.amountPaise) || e.amountPaise <= 0 || e.amountPaise > MAX_PAISE) throw new UserError('Enter an amount above zero.');
  if (!/^\d{4}-\d\d-\d\d$/.test(e.date) || Number.isNaN(Date.parse(e.date))) throw new UserError('Enter a valid date.');
  if (!UUID.test(e.clientId)) throw new UserError('Please try again.');

  const accs = new Map((await myAccounts(pool, actor)).map((a) => [a.id, a]));
  const use = (id: string | undefined) => {
    const a = id ? accs.get(id) : undefined;
    if (!a || !canAdd(a.role)) throw new UserError('You cannot add entries to that account.');
    if (a.status !== 'active') throw new UserError(`${a.name} is closed.`);
    return a;
  };
  const from = use(e.accountId);
  let memberId = actor.memberId;
  let categoryId: string | null = null;
  const lines: [string, number][] = [];

  if (e.type === 'transfer') {
    const to = use(e.toAccountId);
    if (to.id === from.id) throw new UserError('Choose two different accounts.');
    lines.push([from.id, -e.amountPaise], [to.id, e.amountPaise]);
  } else {
    if (e.type === 'income' && from.kind === 'wallet') throw new UserError('Income cannot go into a wallet. Transfer it there instead.');
    const cat = (await pool.query('select type, active from categories where id = $1', [e.categoryId ?? null]).catch(() => null))?.rows[0];
    if (!cat || cat.type !== e.type || !cat.active) throw new UserError('Choose a category.');
    categoryId = e.categoryId!;
    if (e.type === 'expense') {
      if (from.kind === 'wallet') memberId = from.member_id!; // a wallet is spent by its owner
      else if (actor.isAdmin && e.memberId) {
        if (!(await pool.query('select 1 from members where id = $1 and active', [e.memberId]).catch(() => null))?.rowCount) throw new UserError('Unknown member.');
        memberId = e.memberId;
      }
    }
    lines.push([from.id, e.type === 'income' ? e.amountPaise : -e.amountPaise]);
  }

  const c = await pool.connect();
  let id: string;
  try {
    await c.query('begin');
    const r = await c.query(
      `insert into transactions (type, txn_date, amount_paise, category_id, member_id, note, client_id, created_by, receipt_path)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (client_id) do nothing returning id`,
      [e.type, e.date, e.amountPaise, categoryId, memberId, e.note?.trim().slice(0, 200) || null, e.clientId, actor.memberId, e.receiptPath ?? null],
    );
    if (!r.rowCount) { // same client_id again: a double tap or retry. Nothing new is written.
      await c.query('rollback');
      return { id: (await pool.query('select id from transactions where client_id = $1', [e.clientId])).rows[0].id, duplicate: true, warnings: [] };
    }
    id = r.rows[0].id;
    for (const [acc, amt] of lines) await c.query('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, $3)', [id, acc, amt]);
    await c.query('commit');
  } catch (err) {
    await c.query('rollback').catch(() => {});
    throw err;
  } finally {
    c.release();
  }

  const out = lines.filter(([, amt]) => amt < 0).map(([acc]) => acc);
  const bal = await balances(pool, out);
  const warnings = out.filter((a) => (bal.get(a) ?? 0) < 0).map((a) => `${accs.get(a)!.name} balance is now ${formatPaise(bal.get(a)!)}.`);
  return { id, duplicate: false, warnings };
}

/** Nothing is deleted: a void keeps the entry but removes it from every balance and report. */
export async function voidEntry(pool: Pool, actor: Actor, id: string, reason?: string): Promise<void> {
  const t = (await pool.query('select created_by, voided_at from transactions where id = $1', [id]).catch(() => null))?.rows[0];
  if (!t) throw new UserError('Entry not found.');
  if (t.voided_at) throw new UserError('Already voided.');
  if (!actor.isAdmin) {
    const accIds = (await pool.query('select account_id from ledger_entries where transaction_id = $1', [id])).rows.map((r) => r.account_id);
    const mine = new Map((await myAccounts(pool, actor)).map((a) => [a.id, a.role]));
    if (t.created_by !== actor.memberId || !accIds.every((a) => canVoidOwn(mine.get(a) ?? null))) throw new UserError('You cannot void this entry.');
  }
  await pool.query('update transactions set voided_at = now(), voided_by = $2, void_reason = $3 where id = $1', [id, actor.memberId, reason?.slice(0, 200) || null]);
}

/** Who may see an entry (and its receipt): owner, its creator, or someone with view access to / own wallet among its accounts. */
export async function canViewEntry(pool: Pool, a: Actor, id: string): Promise<boolean> {
  return !!(await pool.query(
    `select 1 from transactions t where t.id = $1 and ($2 or (t.voided_at is null and (t.created_by = $3 or exists (
       select 1 from ledger_entries e join accounts ac on ac.id = e.account_id
         left join account_access x on x.account_id = ac.id and x.member_id = $3
        where e.transaction_id = t.id and (ac.member_id = $3 or x.role = 'view')))))`,
    [id, a.isAdmin, a.memberId],
  ).catch(() => null))?.rowCount;
}
