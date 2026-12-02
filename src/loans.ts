import type { Express, RequestHandler, Response } from 'express';
import type { Pool } from './db.ts';
import { canAdd, LOAN_MINE, LOAN_SEE, myAccounts, UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { html, icon, Raw } from './views.ts';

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
export async function listLoans(pool: Pool, a: Actor, id: string | null = null): Promise<Loan[]> {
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
export async function createLoan(pool: Pool, a: Actor, f: { direction: string; who: string; total: number | null; paidBefore: number | null; start: string; end: string; note: string }): Promise<string> {
  if (f.direction !== 'taken' && f.direction !== 'given') throw new UserError('Choose taken or given.');
  if (!f.who.trim()) throw new UserError('Enter who the loan is with.');
  if (f.total === null || f.total <= 0 || f.total > MAX_PAISE) throw new UserError('Enter the total amount, like 1,00,000.');
  const before = f.paidBefore ?? 0;
  if (before < 0 || before > f.total) throw new UserError('Amount already repaid cannot be more than the total.');
  for (const d of [f.start, f.end]) if (!DATE.test(d) || Number.isNaN(Date.parse(d))) throw new UserError('Enter valid start and end dates.');
  if (f.end < f.start) throw new UserError('The end date cannot be before the start date.');
  if (!a.isAdmin && !(await myAccounts(pool, a)).some((x) => canAdd(x.role) && x.kind !== 'wallet')) throw new UserError('You need a bank or cash account you can add entries to.');
  return (await pool.query(
    `insert into loans (direction, counterparty, total_paise, paid_before_paise, start_date, end_date, note, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [f.direction, f.who.trim().slice(0, 80), f.total, before, f.start, f.end, f.note.trim().slice(0, 200) || null, a.memberId])).rows[0].id;
}

export async function setLoanStatus(pool: Pool, a: Actor, id: string, status: 'active' | 'closed'): Promise<void> {
  if (!(await pool.query(`select 1 from loans l where l.id = $1 and ${LOAN_MINE}`, [id, a.isAdmin, a.memberId]).catch(() => null))?.rowCount) throw new UserError('You cannot change this loan.');
  await pool.query('update loans set status = $2 where id = $1', [id, status]);
}

type Ctx = {
  pool: Pool;
  page: (res: Response, title: string, body: Raw) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  needLogin: RequestHandler;
};

export function registerLoans(app: Express, { pool, page, flash, needLogin }: Ctx) {
  const dirTxt = (l: Loan) => (l.direction === 'taken' ? 'You owe' : 'Owes you');
  const state = (l: Loan) => (l.status === 'closed' ? ' · closed' : l.overdue ? ' · overdue' : l.remaining === 0 ? ' · fully repaid' : '');

  app.get('/loans', needLogin, async (_req, res) => {
    const list = await listLoans(pool, res.locals.me);
    const o = outstanding(list);
    page(res, 'Loans', html`${list.length ? html`<div class="card"><div class="row"><span class="muted">You still owe</span><b>${formatPaise(o.taken)}</b></div>
<div class="row"><span class="muted">Still owed to you</span><b>${formatPaise(o.given)}</b></div></div>` : html`<p class="muted">No loans yet. Tap + to add one.</p>`}
${list.map((l) => html`<a class="card row ${l.status === 'closed' ? 'off' : ''}" href="/loans/${l.id}" style="color:inherit;text-decoration:none"><div class="lead">${icon('loan')}<div><b>${l.counterparty}</b>
<div class="muted">${dirTxt(l)} · ends ${formatDate(l.endDate)}<b class="${l.overdue ? 'neg' : ''}">${state(l)}</b></div></div></div>
<div style="text-align:right"><b>${formatPaise(l.remaining)}</b><div class="muted">of ${formatPaise(l.total)}</div></div></a>`)}
<a class="fab" href="/loans/new" aria-label="New loan" title="New loan">+</a>`);
  });

  app.get('/loans/new', needLogin, (_req, res) =>
    page(res, 'New loan', html`<form method="post" action="/loans"><label>Direction</label><select name="direction"><option value="taken">Loan taken (you owe)</option><option value="given">Loan given (owes you)</option></select>
<label>Who with</label><input name="who" maxlength="80" required autofocus placeholder="Name or bank">
<label>Total amount (₹)</label><input name="total" inputmode="decimal" required autocomplete="off">
<label>Already repaid before using this app (₹, optional)</label><input name="before" inputmode="decimal" autocomplete="off">
<label>Start date</label><input name="start" type="date" value="${today()}" required><label>End date</label><input name="end" type="date" required>
<label>Note (optional)</label><input name="note" maxlength="200">
<p class="muted">Money received or given out, and each repayment, are recorded from the + button (Loan). No interest or EMI is tracked.</p>
<div class="actions"><a class="cancel" href="/loans">Cancel</a><button>Save</button></div></form>`));

  app.post('/loans', needLogin, async (req, res) => {
    const b = req.body, rupees = (k: string) => (String(b[k] ?? '').trim() ? parseRupees(String(b[k])) : 0);
    try {
      const id = await createLoan(pool, res.locals.me, { direction: String(b.direction ?? ''), who: String(b.who ?? ''), total: rupees('total'), paidBefore: rupees('before'),
        start: String(b.start ?? ''), end: String(b.end ?? ''), note: String(b.note ?? '') });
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
    if (!l) return void res.status(404).send('Not found');
    const txns = (await pool.query(
      `select t.txn_date d, t.subtype, t.amount_paise amt, m.name who, t.note from transactions t join members m on m.id = t.created_by
        where t.loan_id = $1 and t.voided_at is null order by t.txn_date desc, t.created_at desc limit 100`, [id])).rows;
    page(res, l.counterparty, html`<p class="muted">${dirTxt(l)} · ${formatDate(l.startDate)} to ${formatDate(l.endDate)}${state(l)}${l.note ? ` · ${l.note}` : ''}</p>
<div class="card"><div class="row"><span class="muted">Total</span><b>${formatPaise(l.total)}</b></div>
<div class="row"><span class="muted">Paid so far${l.paidBefore ? ` (incl. ${formatPaise(l.paidBefore)} before the app)` : ''}</span><b>${formatPaise(l.paid)}</b></div>
<div class="row"><span class="muted">Remaining</span><b class="${l.overdue ? 'neg' : ''}">${formatPaise(l.remaining)}</b></div></div>
${l.overdue ? html`<p class="err">The end date has passed and money is still left.</p>` : ''}
${l.mine && l.status === 'active' ? html`<div class="actions"><a class="cancel" href="/add?type=loan&loan=${l.id}&sub=disburse">${l.direction === 'taken' ? 'Loan received' : 'Loan given out'}</a><a class="cancel" href="/add?type=loan&loan=${l.id}&sub=repayment">Repayment</a></div>` : ''}
<h2>Money in and out</h2>${txns.length ? txns.map((x) => html`<div class="card row"><div><b>${x.subtype === 'repayment' ? 'Repayment' : l.direction === 'taken' ? 'Loan received' : 'Loan given out'}</b><div class="muted">${formatDate(x.d)} · ${x.who}${x.note ? ` · ${x.note}` : ''}</div></div><b>${formatPaise(x.amt)}</b></div>`) : html`<p class="muted">Nothing recorded yet.</p>`}
${l.mine ? html`<form method="post" action="/loans/${l.id}/status"><input type="hidden" name="status" value="${l.status === 'active' ? 'closed' : 'active'}"><button class="danger">${l.status === 'active' ? 'Mark as closed' : 'Reopen'}</button></form>` : ''}`);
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
