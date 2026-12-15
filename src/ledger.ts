import type { Db } from './db.ts';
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
export async function myAccounts(pool: Db, a: Actor): Promise<(Acc & { role: Role })[]> {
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
export async function balances(pool: Db, ids?: string[]): Promise<Map<string, number>> {
  const rows = (await pool.query(
    `select a.id, a.opening_balance_paise + coalesce(sum(e.amount_paise) filter (where t.voided_at is null), 0) as bal
       from accounts a left join ledger_entries e on e.account_id = a.id left join transactions t on t.id = e.transaction_id
      where ($1::uuid[] is null or a.id = any($1)) group by a.id`,
    [ids ?? null],
  )).rows;
  return new Map(rows.map((r) => [r.id, Number(r.bal)]));
}

/**
 * Income and expense flows in one place: real income and expense entries, plus the interest part of loan repayments
 * (interest paid on a loan taken is an expense, interest received on a loan given is income). Used as `${FLOWS} select ... from flows t`.
 */
export const FLOWS = `with flows as (
  select id, type, txn_date, amount_paise, category_id, member_id, created_by, voided_at from transactions where type in ('income', 'expense')
  union all
  select t.id, case when l.direction = 'taken' then 'expense' else 'income' end, t.txn_date, t.interest_paise, t.category_id, t.member_id, t.created_by, t.voided_at
    from transactions t join loans l on l.id = t.loan_id where t.type = 'loan' and t.interest_paise > 0)`;

// Investments: $2 = actor is owner, $3 = actor's member id. Owner sees all; a member sees ones they made or put money in, or paid from an account they have View on.
export const INV_MINE = `($2 or i.created_by = $3 or exists (select 1 from transactions x where x.investment_id = i.id and x.created_by = $3 and x.voided_at is null))`;
export const INV_SEE = `(${INV_MINE} or exists (select 1 from transactions x join ledger_entries e on e.transaction_id = x.id
  join account_access ac on ac.account_id = e.account_id and ac.member_id = $3 and ac.role = 'view' where x.investment_id = i.id and x.voided_at is null))`;

// Loans: same idea as investments (alias l).
export const LOAN_MINE = `($2 or l.created_by = $3 or exists (select 1 from transactions x where x.loan_id = l.id and x.created_by = $3 and x.voided_at is null))`;
export const LOAN_SEE = `(${LOAN_MINE} or exists (select 1 from transactions x join ledger_entries e on e.transaction_id = x.id
  join account_access ac on ac.account_id = e.account_id and ac.member_id = $3 and ac.role = 'view' where x.loan_id = l.id and x.voided_at is null))`;

export type NewEntry = {
  type: 'income' | 'expense' | 'transfer' | 'investment' | 'loan';
  investmentId?: string;
  loanId?: string;
  subtype?: 'put_in' | 'take_out' | 'disburse' | 'repayment';
  date: string;
  amountPaise: number;
  accountId: string; // income/expense: the account; transfer: the "from" account
  toAccountId?: string;
  categoryId?: string;
  memberId?: string; // expense: who spent (admin only, bank/cash accounts)
  note?: string;
  receiptPath?: string; // file name only, already saved by the caller
  clientId: string;
  interestPaise?: number; // loan repayment only: the part of the amount that is interest; the rest reduces the loan
  importBatchId?: string; // set by the importer only
  sourceRef?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function addEntry(pool: Db, actor: Actor, e: NewEntry): Promise<{ id: string; duplicate: boolean; warnings: string[] }> {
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
  let plus = e.type === 'income' || e.subtype === 'take_out';
  const interest = e.interestPaise ?? 0;
  if (!Number.isInteger(interest) || interest < 0 || interest > e.amountPaise) throw new UserError('Interest cannot be more than the amount paid.');
  if (interest > 0 && !(e.type === 'loan' && e.subtype === 'repayment')) throw new UserError('Interest can only be part of a loan repayment.');
  const lines: [string, number][] = [];

  if (e.type === 'transfer') {
    const to = use(e.toAccountId);
    if (to.id === from.id) throw new UserError('Choose two different accounts.');
    if (from.kind === 'card') throw new UserError('Money cannot be moved out of a credit card. Record a cash advance or fee as an expense on the card.');
    if (to.kind === 'card' && (from.kind === 'credit' || from.kind === 'wallet')) throw new UserError('A credit card is repaid from a bank or cash account.');
    lines.push([from.id, -e.amountPaise], [to.id, e.amountPaise]);
  } else {
    if (e.type === 'income' && from.kind === 'wallet') throw new UserError('Income cannot go into a wallet. Transfer it there instead.');
    if (e.type === 'income' && from.kind === 'credit') throw new UserError('Income cannot go into a credit facility. Transfer money in to repay it.');
    if (e.type === 'income' && from.kind === 'card') throw new UserError('Income cannot go into a credit card. Transfer money in to repay it.');
    if (e.type === 'investment') {
      if (from.kind === 'wallet' || from.kind === 'credit' || from.kind === 'card') throw new UserError('Investments are paid from a bank or cash account.');
      if (e.subtype !== 'put_in' && e.subtype !== 'take_out') throw new UserError('Choose put in or take out.');
      const inv = (await pool.query(`select i.status from investments i where i.id = $1 and ${INV_MINE}`, [e.investmentId ?? null, actor.isAdmin, actor.memberId]).catch(() => null))?.rows[0];
      if (!inv) throw new UserError('Choose an investment.');
      if (inv.status !== 'active' && e.subtype === 'put_in') throw new UserError('That investment is closed.');
    }
    if (e.type === 'loan') {
      if (from.kind === 'wallet' || from.kind === 'credit' || from.kind === 'card') throw new UserError('Loan money goes through a bank or cash account.');
      if (e.subtype !== 'disburse' && e.subtype !== 'repayment') throw new UserError('Choose loan money or repayment.');
      const l = (await pool.query(
        `select l.direction, l.status, l.total_paise - l.paid_before_paise as open,
                coalesce(sum(t.amount_paise - t.interest_paise) filter (where t.subtype = 'repayment'), 0) repaid, coalesce(sum(t.amount_paise) filter (where t.subtype = 'disburse'), 0) moved
           from loans l left join transactions t on t.loan_id = l.id and t.voided_at is null where l.id = $1 and ${LOAN_MINE} group by l.id`,
        [e.loanId ?? null, actor.isAdmin, actor.memberId]).catch(() => null))?.rows[0];
      if (!l) throw new UserError('Choose a loan.');
      if (l.status !== 'active') throw new UserError('That loan is closed.');
      if (e.subtype === 'repayment' && Number(l.repaid) + e.amountPaise - interest > Number(l.open)) throw new UserError(`The loan part is more than is left to repay (${formatPaise(Number(l.open) - Number(l.repaid))}).`);
      plus = (l.direction === 'taken') === (e.subtype === 'disburse');
      if (interest > 0) { // the interest part carries a category: expense for a loan taken, income for a loan given
        const want = l.direction === 'taken' ? 'expense' : 'income';
        const named = l.direction === 'taken' ? 'Loan interest' : 'Interest';
        const cat = (await pool.query('select id from categories where active and type = $1 and ($2::uuid is null and name = $3 or id = $2) order by name limit 1', [want, UUID.test(e.categoryId ?? '') ? e.categoryId : null, named]))?.rows[0];
        if (!cat) throw new UserError(`Add an ${want} category called ${named} first.`);
        categoryId = cat.id;
      }
    } else {
      const cat = (await pool.query('select type, active from categories where id = $1', [e.categoryId ?? null]).catch(() => null))?.rows[0];
      if (!cat || cat.type !== e.type || !cat.active) throw new UserError('Choose a category.');
      categoryId = e.categoryId!;
    }
    if (e.type === 'expense') {
      if (from.kind === 'wallet') memberId = from.member_id!; // a wallet is spent by its owner
      else if (actor.isAdmin && e.memberId) {
        if (!(await pool.query('select 1 from members where id = $1 and active', [e.memberId]).catch(() => null))?.rowCount) throw new UserError('Unknown member.');
        memberId = e.memberId;
      }
    }
    lines.push([from.id, plus ? e.amountPaise : -e.amountPaise]);
  }

  const c = await pool.connect();
  let id: string;
  try {
    await c.query('begin');
    const r = await c.query(
      `insert into transactions (type, txn_date, amount_paise, category_id, member_id, note, client_id, created_by, receipt_path, subtype, investment_id, loan_id, interest_paise)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) on conflict (family_id, client_id) do nothing returning id`,
      [e.type, e.date, e.amountPaise, categoryId, memberId, e.note?.trim().slice(0, 200) || null, e.clientId, actor.memberId, e.receiptPath ?? null,
        e.type === 'investment' || e.type === 'loan' ? e.subtype : null, e.type === 'investment' ? e.investmentId : null, e.type === 'loan' ? e.loanId : null, interest],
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
  const warnings = out.filter((a) => accs.get(a)!.kind !== 'credit' && accs.get(a)!.kind !== 'card' && (bal.get(a) ?? 0) < 0).map((a) => `${accs.get(a)!.name} balance is now ${formatPaise(bal.get(a)!)}.`);
  const cards = (await pool.query(`select id, name, credit_limit_paise from accounts where kind = 'card' and credit_limit_paise is not null and id = any($1::uuid[])`, [lines.map(([a]) => a)])).rows;
  const nowBal = cards.length ? await balances(pool, cards.map((c) => c.id)) : new Map<string, number>();
  for (const c of cards) if (-(nowBal.get(c.id) ?? 0) > Number(c.credit_limit_paise)) warnings.push(`${c.name} is now over its limit of ${formatPaise(Number(c.credit_limit_paise))}.`);
  return { id, duplicate: false, warnings };
}

/** Nothing is deleted: a void keeps the entry but removes it from every balance and report. */
export async function voidEntry(pool: Db, actor: Actor, id: string, reason?: string): Promise<void> {
  const t = (await pool.query('select created_by, voided_at from transactions where id = $1', [id]).catch(() => null))?.rows[0];
  if (!t) throw new UserError('Entry not found.');
  if (t.voided_at) throw new UserError('Already voided.');
  if (!actor.isAdmin) {
    const accIds = (await pool.query('select account_id from ledger_entries where transaction_id = $1', [id])).rows.map((r) => r.account_id);
    const mine = new Map((await myAccounts(pool, actor)).map((a) => [a.id, a.role]));
    if (t.created_by !== actor.memberId || !accIds.every((a) => canVoidOwn(mine.get(a) ?? null))) throw new UserError('You cannot void this entry.');
  }
  // One statement: the entry is voided together with the other half of an insurance premium (expense + investment put-in) and the payment is released,
  // and a confirmed credit-facility charge is released so its period can be confirmed again.
  await pool.query(
    `with p as (select id, expense_txn_id e, investment_txn_id i from insurance_payments where voided_at is null and $1 in (expense_txn_id, investment_txn_id)),
          v as (update transactions set voided_at = now(), voided_by = $2, void_reason = $3
                 where voided_at is null and (id = $1 or id in (select e from p) or id in (select i from p)) returning id),
          ip as (update insurance_payments set voided_at = now() where id in (select id from p) returning id),
          cc as (update credit_facility_charges set voided_at = now() where transaction_id in (select id from v) and voided_at is null returning id),
          mr as (select r.policy_id, r.received_date, r.zeroed_value from insurance_receipts r where r.kind = 'maturity' and r.transaction_id in (select id from v)),
          up as (update insurance_policies set status = 'active', updated_at = clock_timestamp() where id in (select policy_id from mr) and status = 'matured' returning investment_id),
          ui as (update investments set status = 'active' where id in (select investment_id from up) returning id),
          dv as (delete from investment_values iv using mr, insurance_policies ip where mr.zeroed_value and ip.id = mr.policy_id and iv.investment_id = ip.investment_id and iv.as_of = mr.received_date and iv.value_paise = 0 returning iv.investment_id)
     select 1`, [id, actor.memberId, reason?.slice(0, 200) || null]);
}

/** Who may see an entry (and its receipt): owner, its creator, or someone with view access to / own wallet among its accounts. */
export async function canViewEntry(pool: Db, a: Actor, id: string): Promise<boolean> {
  return !!(await pool.query(
    `select 1 from transactions t where t.id = $1 and ($2 or (t.voided_at is null and (t.created_by = $3 or exists (
       select 1 from ledger_entries e join accounts ac on ac.id = e.account_id
         left join account_access x on x.account_id = ac.id and x.member_id = $3
        where e.transaction_id = t.id and (ac.member_id = $3 or x.role = 'view')))))`,
    [id, a.isAdmin, a.memberId],
  ).catch(() => null))?.rowCount;
}

/** "2026-12" + n months -> "2027-03" etc. */
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

// Entries this person may see: owner all; member = ones they added, or on their own wallet / an account they have View on. Voided never counts.
export const VISIBLE = `t.voided_at is null and ($3 or t.created_by = $4 or exists (
  select 1 from ledger_entries e join accounts a on a.id = e.account_id
    left join account_access x on x.account_id = a.id and x.member_id = $4
   where e.transaction_id = t.id and (a.member_id = $4 or x.role = 'view')))`;

export type Dashboard = {
  income: number; expense: number;
  investment: number; // month's put in minus take out (not an expense)
  series: { month: string; income: number; expense: number }[]; // last 6 months, oldest first
  categories: { name: string; icon: string | null; total: number }[]; // expense by category, biggest first
};

/** Month totals from entries only. Transfers never count; income/expense only. */
export async function dashboard(pool: Db, a: Actor, month: string): Promise<Dashboard> {
  const months = Array.from({ length: 6 }, (_, i) => addMonths(month, i - 5));
  const args = [`${months[0]}-01`, `${addMonths(month, 1)}-01`, a.isAdmin, a.memberId];
  const rows = (await pool.query(
    `${FLOWS} select to_char(t.txn_date, 'YYYY-MM') m, t.type, sum(t.amount_paise) total from flows t
      where t.txn_date >= $1 and t.txn_date < $2 and ${VISIBLE} group by 1, 2`, args)).rows;
  const sum = (m: string, type: string) => Number(rows.find((r) => r.m === m && r.type === type)?.total ?? 0);
  const inv = Number((await pool.query(
    `select coalesce(sum(case t.subtype when 'put_in' then t.amount_paise else -t.amount_paise end), 0) n from transactions t
      where t.type = 'investment' and t.txn_date >= $1 and t.txn_date < $2 and ${VISIBLE}`, [`${month}-01`, args[1], a.isAdmin, a.memberId])).rows[0].n);
  const cats = (await pool.query(
    `${FLOWS} select c.name, c.icon, sum(t.amount_paise) total from flows t join categories c on c.id = t.category_id
      where t.type = 'expense' and t.txn_date >= $1 and t.txn_date < $2 and ${VISIBLE} group by c.id, c.name, c.icon order by total desc, c.name`,
    [`${month}-01`, args[1], a.isAdmin, a.memberId])).rows;
  return {
    income: sum(month, 'income'), expense: sum(month, 'expense'), investment: inv,
    series: months.map((m) => ({ month: m, income: sum(m, 'income'), expense: sum(m, 'expense') })),
    categories: cats.map((c) => ({ name: c.name, icon: c.icon, total: Number(c.total) })),
  };
}
