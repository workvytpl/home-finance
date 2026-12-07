import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { canAdd, LOAN_MINE, LOAN_SEE, myAccounts, UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { setLoanCategory } from './budgets.ts';
import { banner, chip, empty, field, group, html, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

export type Loan = {
  id: string; direction: 'taken' | 'given'; counterparty: string; total: number; paidBefore: number; repaid: number;
  paid: number; remaining: number; startDate: string; endDate: string; status: string; note: string | null; overdue: boolean; mine: boolean;
};

/** Paid = repaid before the app + non-voided repayments. Remaining = total − paid. Overdue = open loan past its end date with money left. */
export function position(total: number, paidBefore: number, repaid: number, endDate: string, status: string, now: string) {
  const paid = paidBefore + repaid, remaining = total - paid;
  return { paid, remaining, overdue: status === 'active' && remaining > 0 && endDate < now };
}

/** Loans this person may see (owner all), with paid and remaining added up from entries. */
export async function listLoans(pool: Db, a: Actor, id: string | null = null): Promise<Loan[]> {
  const rows = (await pool.query(
    `select l.*, ${LOAN_MINE} mine, coalesce(sum(t.amount_paise) filter (where t.subtype = 'repayment'), 0) repaid
       from loans l left join transactions t on t.loan_id = l.id and t.voided_at is null
      where ${LOAN_SEE} and ($1::uuid is null or l.id = $1) group by l.id order by l.status, l.end_date, l.counterparty`,
    [id, a.isAdmin, a.memberId],
  )).rows;
  return rows.map((r) => ({
    id: r.id, direction: r.direction, counterparty: r.counterparty, total: Number(r.total_paise), paidBefore: Number(r.paid_before_paise), repaid: Number(r.repaid),
    startDate: r.start_date, endDate: r.end_date, status: r.status, note: r.note, mine: r.mine,
    ...position(Number(r.total_paise), Number(r.paid_before_paise), Number(r.repaid), r.end_date, r.status, today()),
  }));
}

/** What is still owed: by the household (taken) and to the household (given), on open loans. */
export const outstanding = (list: Loan[]) => ({
  taken: list.filter((l) => l.direction === 'taken' && l.status === 'active').reduce((s, l) => s + l.remaining, 0),
  given: list.filter((l) => l.direction === 'given' && l.status === 'active').reduce((s, l) => s + l.remaining, 0),
});

const DATE = /^\d{4}-\d\d-\d\d$/;
export async function createLoan(pool: Db, a: Actor, f: { direction: string; who: string; total: number | null; paidBefore: number | null; start: string; end: string; note: string; categoryId?: string }): Promise<string> {
  if (f.direction !== 'taken' && f.direction !== 'given') throw new UserError('Choose taken or given.');
  if (!f.who.trim()) throw new UserError('Enter who the loan is with.');
  if (f.total === null || f.total <= 0 || f.total > MAX_PAISE) throw new UserError('Enter the total amount, like 1,00,000.');
  const before = f.paidBefore ?? 0;
  if (before < 0 || before > f.total) throw new UserError('Amount already repaid cannot be more than the total.');
  for (const d of [f.start, f.end]) if (!DATE.test(d) || Number.isNaN(Date.parse(d))) throw new UserError('Enter valid start and end dates.');
  if (f.end < f.start) throw new UserError('The end date cannot be before the start date.');
  if (!a.isAdmin && !(await myAccounts(pool, a)).some((x) => canAdd(x.role) && x.kind !== 'wallet')) throw new UserError('You need a bank or cash account you can add entries to.');
  const cat = f.categoryId || null; // optional budget category for the repayments (a loan category of this family)
  if (cat && !(await pool.query(`select 1 from categories where id = $1 and type = 'loan' and active`, [cat]).catch(() => null))?.rowCount) throw new UserError('Choose a loan category.');
  return (await pool.query(
    `insert into loans (direction, counterparty, total_paise, paid_before_paise, start_date, end_date, note, created_by, category_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [f.direction, f.who.trim().slice(0, 80), f.total, before, f.start, f.end, f.note.trim().slice(0, 200) || null, a.memberId, cat])).rows[0].id;
}

export async function setLoanStatus(pool: Db, a: Actor, id: string, status: 'active' | 'closed'): Promise<void> {
  if (!(await pool.query(`select 1 from loans l where l.id = $1 and ${LOAN_MINE}`, [id, a.isAdmin, a.memberId]).catch(() => null))?.rowCount) throw new UserError('You cannot change this loan.');
  await pool.query('update loans set status = $2 where id = $1', [id, status]);
}

type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  needLogin: RequestHandler;
};

export function registerLoans(app: Express, { pool, page, flash, needLogin }: Ctx) {
  const dirTxt = (l: Loan) => (l.direction === 'taken' ? 'You owe' : 'Owes you');
  const state = (l: Loan) => (l.status === 'closed' ? ' · closed' : l.overdue ? ' · overdue' : l.remaining === 0 ? ' · fully repaid' : '');

  const tags = (l: Loan) => (l.status === 'closed' || l.overdue || l.remaining === 0 ? html`<div class="tags">${l.status === 'closed' ? chip('Closed') : ''}${l.status !== 'closed' && l.overdue ? chip('Overdue', 'red') : ''}${l.status !== 'closed' && !l.overdue && l.remaining === 0 ? chip('Fully repaid') : ''}</div>` : '');

  app.get('/loans', needLogin, async (_req, res) => {
    const list = await listLoans(pool, res.locals.me);
    const o = outstanding(list);
    page(res, 'Loans', html`${list.length ? html`<section class="sect hero"><div class="trio two"><div><small>You still owe</small><b>${formatPaise(o.taken)}</b></div><div><small>Still owed to you</small><b>${formatPaise(o.given)}</b></div></div></section>
${group(list.map((l) => html`<a class="lrow" href="/loans/${l.id}"><div class="top"><span class="t1">${l.counterparty}</span><span class="num">${formatPaise(l.remaining)}</span></div>
<div class="t2">${dirTxt(l)} · ends ${formatDate(l.endDate)}</div><div class="t2">Loan total ${formatPaise(l.total)}</div>${tags(l)}</a>`))}`
      : empty('No loans yet', 'Add a loan you took or gave to track what is left to repay.', { href: '/loans/new', label: 'New loan' })}`, { action: { href: '/loans/new', label: 'New loan' } });
  });

  const loanCats = async () => (await pool.query(`select id, name from categories where type = 'loan' and active order by name`)).rows;
  const catField = (cats: { id: string; name: string }[], cur = '') => cats.length ? field({ id: 'category', label: 'Budget category', optional: true, help: 'Repayments of a loan you took count under this category in the family budget.' },
    html`<select id="category" name="category"><option value="">No category</option>${cats.map((c) => html`<option value="${c.id}" ${new Raw(c.id === cur ? 'selected' : '')}>${c.name}</option>`)}</select>`) : '';

  app.get('/loans/new', needLogin, async (_req, res) =>
    page(res, 'New loan', html`<form method="post" action="/loans"><section class="sect">${field({ id: 'direction', label: 'Direction' }, html`<select id="direction" name="direction"><option value="taken">Loan taken (you owe)</option><option value="given">Loan given (owes you)</option></select>`)}
${field({ id: 'who', label: 'Who with' }, html`<input id="who" name="who" maxlength="80" required autofocus placeholder="Name or bank">`)}
${field({ id: 'total', label: 'Total amount (₹)' }, html`<input id="total" name="total" inputmode="decimal" required autocomplete="off">`)}
${field({ id: 'before', label: 'Already repaid before using this app (₹)', optional: true }, html`<input id="before" name="before" inputmode="decimal" autocomplete="off">`)}
${field({ id: 'start', label: 'Start date' }, html`<input id="start" name="start" type="date" value="${today()}" required>`)}
${field({ id: 'end', label: 'End date' }, html`<input id="end" name="end" type="date" required>`)}
${field({ id: 'note', label: 'Note', optional: true }, html`<input id="note" name="note" maxlength="200">`)}${catField(await loanCats())}</section>
<p class="hint2">Money received or given out, and each repayment, are recorded from Add entry (Loan). No interest or EMI is tracked.</p>
<div class="actions"><a class="btn sec" href="/loans">Cancel</a><button class="btn">Save</button></div></form>`, { back: { href: '/loans', label: 'Loans' }, form: true }));

  app.post('/loans', needLogin, async (req, res) => {
    const b = req.body, rupees = (k: string) => (String(b[k] ?? '').trim() ? parseRupees(String(b[k])) : 0);
    try {
      const id = await createLoan(pool, res.locals.me, { direction: String(b.direction ?? ''), who: String(b.who ?? ''), total: rupees('total'), paidBefore: rupees('before'),
        start: String(b.start ?? ''), end: String(b.end ?? ''), note: String(b.note ?? ''), categoryId: String(b.category ?? '') });
      flash(res, 'ok', 'Loan added.');
      res.redirect(`/loans/${id}`);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      res.redirect('/loans/new');
    }
  });

  app.get('/loans/:id', needLogin, async (req, res) => {
    const id = String(req.params.id);
    const l = (await listLoans(pool, res.locals.me, /^[0-9a-f-]{36}$/i.test(id) ? id : null))[0];
    if (!l) { res.status(404); return void page(res, 'Not found', empty('We could not find this loan.', undefined, { href: '/loans', label: 'All loans' }), {}); }
    const txns = (await pool.query(
      `select t.txn_date d, t.subtype, t.amount_paise amt, m.name who, t.note from transactions t join members m on m.id = t.created_by
        where t.loan_id = $1 and t.voided_at is null order by t.txn_date desc, t.created_at desc limit 100`, [id])).rows;
    const loanCat = (await pool.query(`select c.id, c.name from loans x join categories c on c.id = x.category_id where x.id = $1`, [id])).rows[0];
    page(res, l.counterparty, html`<div class="tags plain">${chip(dirTxt(l), 'navy')}${l.status === 'closed' ? chip('Closed') : l.overdue ? chip('Overdue', 'red') : l.remaining === 0 ? chip('Fully repaid') : ''}</div>
<p class="hint2">${formatDate(l.startDate)} to ${formatDate(l.endDate)}${l.note ? ` · ${l.note}` : ''}</p>
<section class="sect hero"><small>Remaining</small><b class="big num ${l.overdue ? 'neg' : ''}">${formatPaise(l.remaining)}</b></section>
<div class="group"><div class="kv"><span>Total</span><b class="num">${formatPaise(l.total)}</b></div>
<div class="kv"><span>Paid so far${l.paidBefore ? ` (incl. ${formatPaise(l.paidBefore)} before the app)` : ''}</span><b class="num">${formatPaise(l.paid)}</b></div></div>
${l.overdue ? banner('bad', 'The end date has passed and money is still left.') : ''}
${l.direction === 'taken' ? html`<div class="group"><div class="kv"><span>Budget category</span><b>${loanCat?.name ?? 'None'}</b></div></div>
${res.locals.me.isAdmin ? html`<form method="post" action="/loans/${l.id}/category" class="inl8"><section class="sect">${catField(await loanCats(), loanCat?.id ?? '')}<button class="btn sec">Save category</button></section></form>` : ''}` : ''}
${l.mine && l.status === 'active' ? html`<div class="acts2"><a class="btn sec" href="/add?type=loan&loan=${l.id}&sub=disburse">${l.direction === 'taken' ? 'Loan received' : 'Loan given out'}</a><a class="btn sec" href="/add?type=loan&loan=${l.id}&sub=repayment">Repayment</a></div>` : ''}
<h2>Money in and out</h2>${txns.length ? group(txns.map((x) => html`<div class="lrow"><div class="top"><span class="t1">${x.subtype === 'repayment' ? 'Repayment' : l.direction === 'taken' ? 'Loan received' : 'Loan given out'}</span><span class="num">${formatPaise(x.amt)}</span></div><div class="t2">${formatDate(x.d)} · ${x.who}${x.note ? ` · ${x.note}` : ''}</div></div>`)) : html`<p class="muted plain">Nothing recorded yet.</p>`}
${l.mine ? html`<div class="zone"><form method="post" action="/loans/${l.id}/status"><input type="hidden" name="status" value="${l.status === 'active' ? 'closed' : 'active'}"><button class="btn ${l.status === 'active' ? 'danger' : 'sec'}">${l.status === 'active' ? 'Mark as closed' : 'Reopen'}</button></form></div>` : ''}`, { back: { href: '/loans', label: 'Loans' } });
  });

  app.post('/loans/:id/category', needLogin, async (req, res) => {
    const id = String(req.params.id);
    try { await setLoanCategory(pool, res.locals.me, id, String(req.body.category ?? '') || null); flash(res, 'ok', 'Saved.'); } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
    }
    res.redirect(`/loans/${id}`);
  });

  app.post('/loans/:id/status', needLogin, async (req, res) => {
    const id = String(req.params.id);
    try { await setLoanStatus(pool, res.locals.me, id, req.body.status === 'closed' ? 'closed' : 'active'); flash(res, 'ok', 'Saved.'); } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
    }
    res.redirect(`/loans/${id}`);
  });
}
