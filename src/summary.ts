import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { addMonths, dashboard, FLOWS, VISIBLE } from './ledger.ts';
import type { Actor, Dashboard } from './ledger.ts';
import { listLoans, outstanding } from './loans.ts';
import { formatPaise } from './money.ts';
import { today } from './people.ts';
import { catIcon, group, html, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

type Split = { name: string; total: number }[];
export type Summary = Dashboard & {
  savings: number; byMember: Split; byAccount: Split;
  loanIn: number; loanOut: number; // loan money received / paid out this month (borrowed, lent, repayments): never income or expense
  owe: number; owed: number; // loans still open, today
};

/** Month report from entries this person may see. Transfers, investments and loans are never expenses. */
export async function summary(pool: Db, a: Actor, month: string): Promise<Summary> {
  const d = await dashboard(pool, a, month);
  const args = [`${month}-01`, `${addMonths(month, 1)}-01`, a.isAdmin, a.memberId];
  const split = async (sql: string): Promise<Split> => (await pool.query(`${FLOWS} ${sql}`, args)).rows.map((r) => ({ name: r.name, total: Number(r.total) }));
  const base = `from flows t join members m on m.id = t.member_id join ledger_entries e on e.transaction_id = t.id join accounts ac on ac.id = e.account_id
      where t.type = 'expense' and t.txn_date >= $1 and t.txn_date < $2 and ${VISIBLE}`;
  const loan = (await pool.query(
    `select coalesce(sum(e.amount_paise - t.interest_paise) filter (where e.amount_paise > 0), 0) i, coalesce(sum(-e.amount_paise - t.interest_paise) filter (where e.amount_paise < 0), 0) o
       from transactions t join ledger_entries e on e.transaction_id = t.id
      where t.type = 'loan' and t.txn_date >= $1 and t.txn_date < $2 and ${VISIBLE}`, args)).rows[0];
  const open = outstanding(await listLoans(pool, a));
  return {
    ...d, savings: d.income - d.expense,
    byMember: await split(`select m.name, sum(t.amount_paise) total ${base} group by m.id, m.name order by total desc, m.name`),
    byAccount: await split(`select ac.name, sum(t.amount_paise) total ${base} group by ac.id, ac.name order by total desc, ac.name`),
    loanIn: Number(loan.i), loanOut: Number(loan.o), owe: open.taken, owed: open.given,
  };
}

type Ctx = { pool: Db; page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown; needLogin: RequestHandler };

export function registerSummary(app: Express, { pool, page, needLogin }: Ctx) {
  app.get('/summary', needLogin, async (req, res) => {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month)) ? String(req.query.month) : today().slice(0, 7);
    const s = await summary(pool, res.locals.me, month);
    const bars = (rows: { name: string; total: number; icon?: string | null }[]) => rows.length
      ? rows.map((r) => html`<div class="hbar"><div class="t">${r.icon === undefined ? '' : catIcon({ icon: r.icon, type: 'expense' })}<span class="nm">${r.name}</span><b>${formatPaise(r.total)}</b></div><div class="tr"><i style="width:${Math.max(2, Math.round((r.total / rows[0]!.total) * 100))}%"></i></div></div>`)
      : html`<p class="muted plain">No expenses in this month.</p>`;
    const line = (label: string, v: number, cls = '') => html`<div class="kv"><span>${label}</span><b class="num ${cls}">${formatPaise(v)}</b></div>`;
    page(res, 'Monthly summary', html`<form method="get" action="/summary" class="month"><label class="sr" for="month">Month</label><input id="month" type="month" name="month" value="${month}" onchange="this.form.submit()"><noscript><button class="btn sec">Show</button></noscript></form>
${group([line('Income', s.income, 'pos'), line('Expenses', s.expense, 'neg'), line('Savings (income minus expenses)', s.savings, s.savings < 0 ? 'neg' : '')])}
<h2>Not expenses</h2>${group([line('Investment (put in minus taken out)', s.investment), line('Loan money in (excluding interest)', s.loanIn), line('Loan money out (lent or repaid, excluding interest)', s.loanOut)])}
<p class="hint2">Shown on their own lines and never added to expenses. Still open today: you owe ${formatPaise(s.owe)}, owed to you ${formatPaise(s.owed)}.</p>
<h2>By category</h2><div class="sect">${bars(s.categories)}</div>
<h2>By member</h2><div class="sect">${bars(s.byMember)}</div>
<h2>By account</h2><div class="sect">${bars(s.byAccount)}</div>
<p class="hint2">Based on entries you can see. Transfers (including allowances) are not expenses. The Home page has the charts.</p>`, {});
  });
}
