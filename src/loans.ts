import type { Express, Request, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { addMonths, canAdd, LOAN_MINE, LOAN_SEE, myAccounts, UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { randomUUID } from 'node:crypto';
import { createReminder, ReminderError } from './reminders.ts';
import { audit, change } from './budgets.ts';
import { cleanNote, editHistory, hidden, historyBlock, noteBlock, onlyOwner, recordEdit, STALE, UUID_RE, validDate } from './record_edit.ts';
import { banner, chip, empty, field, group, html, Raw, seg } from './views.ts';
import type { Ui2 } from './views.ts';

export type Loan = {
  id: string; direction: 'taken' | 'given'; counterparty: string; total: number; paidBefore: number; repaid: number;
  interestPaid: number; paid: number; remaining: number; startDate: string; endDate: string | null; status: string; note: string | null; overdue: boolean; mine: boolean; ver: string;
  emi: number | null; emiDay: number | null; emiReminderId: string | null;
};

/** Paid = repaid before the app + the principal part of non-voided repayments (interest never reduces the loan). Remaining = total − paid. Overdue = open loan past its end date with money left (no end date = never overdue). */
export function position(total: number, paidBefore: number, repaid: number, endDate: string | null, status: string, now: string) {
  const paid = paidBefore + repaid, remaining = total - paid;
  return { paid, remaining, overdue: status === 'active' && remaining > 0 && endDate !== null && endDate < now };
}

/** Loans this person may see (owner all), with paid and remaining added up from entries. */
export async function listLoans(pool: Db, a: Actor, id: string | null = null): Promise<Loan[]> {
  const rows = (await pool.query(
    `select l.*, l.updated_at::text ver, ${LOAN_MINE} mine, coalesce(sum(t.amount_paise - t.interest_paise) filter (where t.subtype = 'repayment'), 0) repaid, coalesce(sum(t.interest_paise), 0) interest
       from loans l left join transactions t on t.loan_id = l.id and t.voided_at is null
      where ${LOAN_SEE} and ($1::uuid is null or l.id = $1) group by l.id order by l.status, l.end_date nulls last, l.counterparty`,
    [id, a.isAdmin, a.memberId],
  )).rows;
  return rows.map((r) => ({
    id: r.id, direction: r.direction, counterparty: r.counterparty, total: Number(r.total_paise), paidBefore: Number(r.paid_before_paise), repaid: Number(r.repaid), interestPaid: Number(r.interest),
    startDate: r.start_date, endDate: r.end_date, status: r.status, note: r.note, mine: r.mine, ver: r.ver,
    emi: r.emi_paise === null ? null : Number(r.emi_paise), emiDay: r.emi_day, emiReminderId: r.emi_reminder_id,
    ...position(Number(r.total_paise), Number(r.paid_before_paise), Number(r.repaid), r.end_date, r.status, today()),
  }));
}

/** What is still owed: by the household (taken) and to the household (given), on open loans. */
export const outstanding = (list: Loan[]) => ({
  taken: list.filter((l) => l.direction === 'taken' && l.status === 'active').reduce((s, l) => s + l.remaining, 0),
  given: list.filter((l) => l.direction === 'given' && l.status === 'active').reduce((s, l) => s + l.remaining, 0),
});

export async function createLoan(pool: Db, a: Actor, f: { direction: string; who: string; total: number | null; paidBefore: number | null; start: string; end: string; note: string; categoryId?: string; emi?: number | null; emiDay?: number | null }): Promise<string> {
  if (f.direction !== 'taken' && f.direction !== 'given') throw new UserError('Choose taken or given.');
  if (!f.who.trim()) throw new UserError('Enter who the loan is with.');
  if (f.total === null || f.total <= 0 || f.total > MAX_PAISE) throw new UserError('Enter the total amount, like 1,00,000.');
  const before = f.paidBefore ?? 0;
  if (before < 0 || before > f.total) throw new UserError('Amount already repaid cannot be more than the total.');
  if (!validDate(f.start)) throw new UserError('Enter a valid start date.');
  if (f.end && !validDate(f.end)) throw new UserError('Enter a valid end date, or leave it blank.');
  if (f.end && f.end < f.start) throw new UserError('The end date cannot be before the start date.');
  if (!a.isAdmin && !(await myAccounts(pool, a)).some((x) => canAdd(x.role) && x.kind !== 'wallet')) throw new UserError('You need a bank or cash account you can add entries to.');
  const emi = f.emi ?? null, emiDay = f.emiDay ?? null;
  checkEmi(f.direction, emi, emiDay);
  const cat = f.categoryId || null; // optional budget category for the repayments (a loan category of this family)
  if (cat && !(await pool.query(`select 1 from categories where id = $1 and type = 'loan' and active`, [cat]).catch(() => null))?.rowCount) throw new UserError('Choose a loan category.');
  return (await pool.query(
    `insert into loans (direction, counterparty, total_paise, paid_before_paise, start_date, end_date, note, created_by, category_id, emi_paise, emi_day) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
    [f.direction, f.who.trim().slice(0, 80), f.total, before, f.start, f.end || null, cleanNote(f.note), a.memberId, cat, emi, emiDay])).rows[0].id;
}

/** The optional monthly EMI (decision A): only for a loan taken, amount above zero, a due day 1 to 31. Either may be left out; they only feed a reminder. */
export function checkEmi(direction: string, emi: number | null, day: number | null): void {
  if (emi === null && day === null) return;
  if (direction !== 'taken') throw new UserError('A monthly EMI applies to a loan you took.');
  if (emi !== null && (!Number.isInteger(emi) || emi <= 0 || emi > MAX_PAISE)) throw new UserError('Enter the monthly EMI as an amount above zero, like 12,500, or leave it blank.');
  if (day !== null && (!Number.isInteger(day) || day < 1 || day > 31)) throw new UserError('Enter the due day of the month, from 1 to 31.');
}

/** The first date on or after `now` that falls on the due day (a short month uses its last day). */
export function nextEmiDate(day: number, now: string): string {
  const at = (ym: string) => { const [y, m] = ym.split('-').map(Number) as [number, number]; return `${ym}-${String(Math.min(day, new Date(Date.UTC(y, m, 0)).getUTCDate())).padStart(2, '0')}`; };
  const here = at(now.slice(0, 7));
  return here >= now ? here : at(addMonths(now.slice(0, 7), 1));
}

/** An ordinary private monthly reminder for the EMI. It never posts money. One live reminder per loan. */
export async function createEmiReminder(pool: Db, a: Actor, id: string): Promise<string> {
  onlyOwner(a, 'a loan');
  if (!UUID_RE.test(id)) throw new UserError('Loan not found.');
  const l = (await pool.query('select counterparty, direction, status, emi_paise, emi_day, emi_reminder_id from loans where id = $1', [id])).rows[0];
  if (!l) throw new UserError('Loan not found.');
  if (l.direction !== 'taken' || l.emi_day === null) throw new UserError('Set the EMI due day on the loan first.');
  if (l.status !== 'active') throw new UserError('That loan is closed.');
  if (l.emi_reminder_id) {
    const live = (await pool.query(`select 1 from reminders where id = $1 and status = 'active'`, [l.emi_reminder_id])).rowCount;
    if (live) throw new UserError('This loan already has an EMI reminder.');
  }
  const now = today();
  const rid = await createReminder(pool, { memberId: a.memberId }, { name: `EMI: ${String(l.counterparty).slice(0, 70)}`, amountPaise: l.emi_paise === null ? null : Number(l.emi_paise), frequency: 'monthly',
    start: nextEmiDate(l.emi_day, now), dayOfMonth: l.emi_day, scope: 'private', clientId: randomUUID() }, now).catch((e) => { if (e instanceof ReminderError) throw new UserError(e.message); throw e; });
  await pool.query('update loans set emi_reminder_id = $2 where id = $1', [id, rid]);
  return rid;
}

export async function setLoanStatus(pool: Db, a: Actor, id: string, status: 'active' | 'closed'): Promise<void> {
  if (!(await pool.query(`select 1 from loans l where l.id = $1 and ${LOAN_MINE}`, [id, a.isAdmin, a.memberId]).catch(() => null))?.rowCount) throw new UserError('You cannot change this loan.');
  await pool.query('update loans set status = $2 where id = $1', [id, status]);
}

export type LoanEdit = { who?: string; start?: string; end?: string; note?: string; categoryId?: string; total?: number; reason?: string; emi?: number | null; emiDay?: number | null };
const LOAN_LABELS = { emi: 'monthly EMI', emiDay: 'EMI due day', total: 'original amount', who: 'who with', start: 'start date', end: 'end date', note: 'notes', category: 'budget category' };

/** Months of repayments that move when a loan's budget category changes (only loans taken are counted by the budget). */
export async function loanCategoryImpact(pool: Db, id: string): Promise<{ month: string; n: number; paise: number }[]> {
  if (!UUID_RE.test(id)) return [];
  return (await pool.query(
    `select to_char(t.txn_date, 'YYYY-MM') as month, count(*)::int as n, sum(t.amount_paise - t.interest_paise) as paise from transactions t join loans l on l.id = t.loan_id
      where t.loan_id = $1 and t.subtype = 'repayment' and t.voided_at is null and l.direction = 'taken' group by 1 order by 1`, [id])).rows
    .map((r) => ({ month: r.month, n: r.n, paise: Number(r.paise) }));
}

/**
 * Owner-only edit of a loan's details. Total, direction, amount repaid before the app and every transaction are never touched here.
 * `ver` is the loan's version from the form (stale save refused). A category change that moves repayments needs `confirmed`.
 * Everything happens in one transaction under the family's budget lock. Returns false when nothing changed.
 */
export async function updateLoan(pool: Db, a: Actor, id: string, ver: string, f: LoanEdit, confirmed = false): Promise<boolean> {
  onlyOwner(a, 'a loan');
  if (!UUID_RE.test(id)) throw new UserError('Loan not found.');
  return change(pool, undefined, async (q) => {
    const cur = (await q('select *, updated_at::text ver from loans where id = $1 for update', [id])).rows[0];
    if (!cur) throw new UserError('Loan not found.');
    if (cur.ver !== ver) throw new UserError(STALE);
    const who = f.who === undefined ? cur.counterparty : f.who.trim().slice(0, 80);
    const start = f.start ?? cur.start_date;
    const end = f.end === undefined ? cur.end_date : f.end || null;
    const note = f.note === undefined ? cur.note : cleanNote(f.note);
    const cat = f.categoryId === undefined ? cur.category_id : f.categoryId || null;
    if (!who) throw new UserError('Enter who the loan is with.');
    if (!validDate(start)) throw new UserError('Enter a valid start date.');
    if (end && !validDate(end)) throw new UserError('Enter a valid end date, or leave it blank.');
    if (end && end < start) throw new UserError('The end date cannot be before the start date.');
    const first = (await q(`select min(txn_date)::text d from transactions where loan_id = $1 and voided_at is null`, [id])).rows[0].d as string | null;
    if (first && start > first) throw new UserError(`The start date cannot be after the first entry on this loan (${formatDate(first)}). Choose ${formatDate(first)} or earlier.`);
    if (cat && cat !== cur.category_id && !(await q(`select 1 from categories where id = $1 and type = 'loan' and active`, [cat])).rowCount) throw new UserError('Choose a loan category.');
    const total = f.total === undefined ? Number(cur.total_paise) : f.total;
    if (total !== Number(cur.total_paise)) {
      if (!Number.isInteger(total) || total <= 0 || total > MAX_PAISE) throw new UserError('Enter the original amount, like 1,00,000.');
      const m = (await q(`select coalesce(sum(amount_paise - interest_paise) filter (where subtype = 'repayment'), 0) repaid, coalesce(sum(amount_paise) filter (where subtype = 'disburse'), 0) moved
                            from transactions where loan_id = $1 and voided_at is null`, [id])).rows[0];
      const paid = Number(cur.paid_before_paise) + Number(m.repaid);
      if (total < paid) throw new UserError(`The original amount cannot be less than the principal already repaid (${formatPaise(paid)}). Void the wrong repayment first if it was a mistake.`);
      if (total < Number(m.moved)) throw new UserError(`The original amount cannot be less than the loan money already recorded (${formatPaise(Number(m.moved))}). Void or correct that entry first.`);
    }
    const emi = f.emi === undefined ? (cur.emi_paise === null ? null : Number(cur.emi_paise)) : f.emi, emiDay = f.emiDay === undefined ? cur.emi_day : f.emiDay;
    checkEmi(cur.direction, emi, emiDay);
    const catChanged = (cat ?? null) !== (cur.category_id ?? null);
    if (catChanged && cur.direction === 'taken' && !confirmed
      && (await q(`select 1 from transactions where loan_id = $1 and subtype = 'repayment' and voided_at is null`, [id])).rowCount) throw new UserError('Confirm the budget category change first.');
    const changed = await recordEdit(q, a, 'loan', id,
      { emi: cur.emi_paise === null ? null : Number(cur.emi_paise), emiDay: cur.emi_day, total: Number(cur.total_paise), who: cur.counterparty, start: cur.start_date, end: cur.end_date, note: cur.note, category: cur.category_id },
      { emi, emiDay, total, who, start, end, note, category: cat }, f.reason);
    if (!changed) return false;
    await q('update loans set counterparty = $2, start_date = $3, end_date = $4, note = $5, category_id = $6, total_paise = $7, emi_paise = $8, emi_day = $9, updated_at = clock_timestamp() where id = $1', [id, who, start, end, note, cat, total, emi, emiDay]);
    if (catChanged) await audit(q, a, 'set_loan_category', cat ?? cur.category_id, null, { loanId: id, category: cur.category_id }, { loanId: id, category: cat });
    return true;
  });
}

type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  needLogin: RequestHandler;
};

export function registerLoans(app: Express, { pool, page, flash, needLogin }: Ctx) {
  const dirTxt = (l: Loan) => (l.direction === 'taken' ? 'You owe' : 'Owed to you');
  const endTxt = (l: Loan) => (l.endDate ? formatDate(l.endDate) : 'Not specified');

  const tags = (l: Loan) => (l.status === 'closed' || l.overdue || l.remaining === 0 ? html`<div class="tags">${l.status === 'closed' ? chip('Closed') : ''}${l.status !== 'closed' && l.overdue ? chip('Overdue', 'red') : ''}${l.status !== 'closed' && !l.overdue && l.remaining === 0 ? chip('Fully repaid') : ''}</div>` : '');

  const FILTERS = [['all', 'All'], ['owe', 'You owe'], ['owed', 'Owed to you']] as const;
  const EMPTY = { all: ['No loans yet', 'Add a loan you took or gave to track what is left to repay.'], owe: ['No loans you owe', 'Loans you took will show here.'], owed: ['No loans owed to you', 'Loans you gave will show here.'] } as const;
  app.get('/loans', needLogin, async (req, res) => {
    const list = await listLoans(pool, res.locals.me);
    const o = outstanding(list); // both totals always cover every loan you can see, whichever filter is chosen, and are never netted
    const show = (['owe', 'owed'] as const).find((x) => x === req.query.show) ?? 'all';
    const shown = list.filter((l) => show === 'all' || (show === 'owe' ? l.direction === 'taken' : l.direction === 'given'));
    const [et, eb] = EMPTY[show];
    page(res, 'Loans', html`${list.length ? html`<section class="sect hero"><div class="trio two"><div><small>You still owe</small><b>${formatPaise(o.taken)}</b></div><div><small>Still owed to you</small><b>${formatPaise(o.given)}</b></div></div></section>
${seg(FILTERS.map(([k, label]) => ({ href: `/loans?show=${k}`, label, on: k === show })), 'Show loans')}
${shown.length ? group(shown.map((l) => html`<a class="lrow" href="/loans/${l.id}"><div class="top"><span class="t1">${l.counterparty}</span><span class="num">${formatPaise(l.remaining)}</span></div>
<div class="t2">${dirTxt(l)} · End date ${endTxt(l)}</div><div class="t2">Loan total ${formatPaise(l.total)}</div>${tags(l)}</a>`)) : empty(et, eb)}`
      : empty(...EMPTY.all, { href: '/loans/new', label: 'New loan' })}`, { action: { href: '/loans/new', label: 'New loan' } });
  });

  const loanCats = async () => (await pool.query(`select id, name from categories where type = 'loan' and active order by name`)).rows;
  const catField = (cats: { id: string; name: string }[], cur = '') => cats.length ? field({ id: 'category', label: 'Budget category', optional: true, help: 'Repayments of a loan you took count under this category in the family budget.' },
    html`<select id="category" name="category"><option value="">No category</option>${cats.map((c) => html`<option value="${c.id}" ${new Raw(c.id === cur ? 'selected' : '')}>${c.name}</option>`)}</select>`) : '';
  const noteField = (v = '') => field({ id: 'note', label: 'Notes', optional: true, help: 'Up to 1,000 characters.' }, html`<textarea id="note" name="note" maxlength="1000" rows="3">${v}</textarea>`);

  app.get('/loans/new', needLogin, async (_req, res) =>
    page(res, 'New loan', html`<form method="post" action="/loans"><section class="sect">${field({ id: 'direction', label: 'Direction' }, html`<select id="direction" name="direction"><option value="taken">Loan taken (you owe)</option><option value="given">Loan given (owes you)</option></select>`)}
${field({ id: 'who', label: 'Who with' }, html`<input id="who" name="who" maxlength="80" required autofocus placeholder="Name or bank">`)}
${field({ id: 'total', label: 'Total amount (₹)' }, html`<input id="total" name="total" inputmode="decimal" required autocomplete="off">`)}
${field({ id: 'before', label: 'Already repaid before using this app (₹)', optional: true }, html`<input id="before" name="before" inputmode="decimal" autocomplete="off">`)}
${field({ id: 'start', label: 'Start date' }, html`<input id="start" name="start" type="date" value="${today()}" required>`)}
${field({ id: 'end', label: 'End date', optional: true, help: 'Leave blank if there is no fixed end date. It is then shown as Not specified and the loan is never overdue.' }, html`<input id="end" name="end" type="date">`)}
${noteField()}${catField(await loanCats())}
${field({ id: 'emi', label: 'Monthly EMI (₹)', optional: true, help: 'Only for a loan you took. It is a reminder amount; nothing is posted from it.' }, html`<input id="emi" name="emi" inputmode="decimal" autocomplete="off" value="">`)}
${field({ id: 'emiDay', label: 'EMI due day of the month', optional: true, help: '1 to 31. A short month uses its last day.' }, html`<input id="emiDay" name="emiDay" inputmode="numeric" maxlength="2" value="">`)}</section>
<p class="hint2">Money received or given out, and each repayment, are recorded from Add entry (Loan). Interest is recorded as the interest part of a repayment. An EMI amount and due day only drive a reminder; repayments are always entered by hand.</p>
<div class="actions"><a class="btn sec" href="/loans">Cancel</a><button class="btn">Save</button></div></form>`, { back: { href: '/loans', label: 'Loans' }, form: true }));

  const emiIn = (b: Record<string, unknown>) => ({ emi: String(b.emi ?? '').trim() ? parseRupees(String(b.emi)) ?? -1 : null, emiDay: String(b.emiDay ?? '').trim() ? (/^\d{1,2}$/.test(String(b.emiDay).trim()) ? Number(String(b.emiDay).trim()) : -1) : null });
  app.post('/loans', needLogin, async (req, res) => {
    const b = req.body, rupees = (k: string) => (String(b[k] ?? '').trim() ? parseRupees(String(b[k])) : 0);
    try {
      const id = await createLoan(pool, res.locals.me, { direction: String(b.direction ?? ''), who: String(b.who ?? ''), total: rupees('total'), paidBefore: rupees('before'),
        start: String(b.start ?? ''), end: String(b.end ?? ''), note: String(b.note ?? ''), categoryId: String(b.category ?? ''), ...emiIn(b) });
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
    const l = (await listLoans(pool, res.locals.me, UUID_RE.test(id) ? id : null))[0];
    if (!l) { res.status(404); return void page(res, 'Not found', empty('We could not find this loan.', undefined, { href: '/loans', label: 'All loans' }), {}); }
    const txns = (await pool.query(
      `select t.txn_date d, t.subtype, t.amount_paise amt, t.interest_paise intr, m.name who, t.note from transactions t join members m on m.id = t.created_by
        where t.loan_id = $1 and t.voided_at is null order by t.txn_date desc, t.created_at desc limit 100`, [id])).rows;
    const loanCat = (await pool.query(`select c.id, c.name from loans x join categories c on c.id = x.category_id where x.id = $1`, [id])).rows[0];
    const admin = res.locals.me.isAdmin;
    const hist = admin ? await editHistory(pool, id) : [];
    page(res, l.counterparty, html`<div class="tags plain">${chip(dirTxt(l), 'navy')}${l.status === 'closed' ? chip('Closed') : l.overdue ? chip('Overdue', 'red') : l.remaining === 0 ? chip('Fully repaid') : ''}</div>
<section class="sect hero"><small>Remaining</small><b class="big num ${l.overdue ? 'neg' : ''}">${formatPaise(l.remaining)}</b></section>
<div class="group">
<div class="kv"><span>Paid so far${l.paidBefore ? ` (incl. ${formatPaise(l.paidBefore)} before the app)` : ''}</span><b class="num">${formatPaise(l.paid)}</b></div>
${l.interestPaid ? html`<div class="kv"><span>Interest ${l.direction === 'taken' ? 'paid' : 'received'} so far</span><b class="num">${formatPaise(l.interestPaid)}</b></div>` : ''}
<div class="kv"><span>Start date</span><b>${formatDate(l.startDate)}</b></div><div class="kv"><span>End date</span><b>${endTxt(l)}</b></div></div>
${l.overdue ? banner('bad', 'The end date has passed and money is still left.') : ''}
${l.direction === 'taken' ? html`<div class="group"><div class="kv"><span>Budget category</span><b>${loanCat?.name ?? 'None'}</b></div></div>` : ''}
${l.emi !== null || l.emiDay !== null ? html`<div class="group"><div class="kv"><span>Monthly EMI</span><b class="num">${l.emi === null ? 'Not set' : formatPaise(l.emi)}</b></div><div class="kv"><span>Due day</span><b>${l.emiDay ?? 'Not set'}</b></div></div>` : ''}
${admin && l.direction === 'taken' && l.emiDay !== null && l.status === 'active' ? html`<form method="post" action="/loans/${l.id}/emi-reminder"><div class="acts2"><button class="btn sec">Remind me of the EMI each month</button></div></form>` : ''}
${admin ? html`<div class="acts2"><a class="btn sec" href="/loans/${l.id}/edit">Edit loan</a></div>` : ''}
${l.mine && l.status === 'active' ? html`<div class="acts2"><a class="btn sec" href="/add?type=loan&loan=${l.id}&sub=disburse">${l.direction === 'taken' ? 'Loan received' : 'Loan given out'}</a><a class="btn sec" href="/add?type=loan&loan=${l.id}&sub=repayment">Repayment</a></div>` : ''}
${noteBlock(l.note, l.mine)}
<h2>Money in and out</h2>${txns.length ? group(txns.map((x) => html`<div class="lrow"><div class="top"><span class="t1">${x.subtype === 'repayment' ? 'Repayment' : l.direction === 'taken' ? 'Loan received' : 'Loan given out'}</span><span class="num">${formatPaise(x.amt)}</span></div><div class="t2">${x.subtype === 'repayment' ? `${x.intr > 0 ? `Principal ${formatPaise(x.amt - x.intr)}, interest ${formatPaise(x.intr)} · ` : ''}` : ''}${formatDate(x.d)} · ${x.who}${x.note ? ` · ${x.note}` : ''}</div></div>`)) : html`<p class="muted plain">Nothing recorded yet.</p>`}
${historyBlock(hist, LOAN_LABELS)}
${l.mine ? html`<div class="zone"><form method="post" action="/loans/${l.id}/status"><input type="hidden" name="status" value="${l.status === 'active' ? 'closed' : 'active'}"><button class="btn ${l.status === 'active' ? 'danger' : 'sec'}">${l.status === 'active' ? 'Mark as closed' : 'Reopen'}</button></form></div>` : ''}`, { back: { href: '/loans', label: 'Loans' } });
  });

  const notFound = (res: Response) => { res.status(404); return void page(res, 'Not found', empty('We could not find this loan.', undefined, { href: '/loans', label: 'All loans' }), {}); };
  const ownerOnly = (res: Response, id: string) => { flash(res, 'err', 'Only the owner can edit a loan.'); res.redirect(`/loans/${id}`); };

  app.get('/loans/:id/edit', needLogin, async (req, res) => {
    const id = String(req.params.id);
    if (!res.locals.me.isAdmin) return ownerOnly(res, id);
    const l = (await listLoans(pool, res.locals.me, UUID_RE.test(id) ? id : null))[0];
    if (!l) return notFound(res);
    const cat = (await pool.query('select category_id from loans where id = $1', [id])).rows[0]?.category_id ?? '';
    page(res, 'Edit loan', html`<form method="post" action="/loans/${l.id}/edit"><input type="hidden" name="v" value="${l.ver}"><section class="sect">
${field({ id: 'who', label: 'Who with' }, html`<input id="who" name="who" maxlength="80" required value="${l.counterparty}">`)}
${field({ id: 'start', label: 'Start date', help: 'It cannot be after the first entry on this loan.' }, html`<input id="start" name="start" type="date" required value="${l.startDate}">`)}
${field({ id: 'end', label: 'End date', optional: true, help: 'Leave blank for no fixed end date (shown as Not specified).' }, html`<input id="end" name="end" type="date" value="${l.endDate ?? ''}">`)}
${field({ id: 'total', label: 'Original amount (₹)', help: `It cannot be less than the principal already repaid (${formatPaise(l.paid)}). Entries and balances are not changed.` }, html`<input id="total" name="total" inputmode="decimal" autocomplete="off" required value="${l.total / 100}">`)}
${noteField(l.note ?? '')}${l.direction === 'taken' ? catField(await loanCats(), cat) : ''}
${l.direction === 'taken' ? html`${field({ id: 'emi', label: 'Monthly EMI (₹)', optional: true, help: 'Only for a loan you took. It is a reminder amount; nothing is posted from it.' }, html`<input id="emi" name="emi" inputmode="decimal" autocomplete="off" value="${l.emi === null ? '' : l.emi / 100}">`)}
${field({ id: 'emiDay', label: 'EMI due day of the month', optional: true, help: '1 to 31. A short month uses its last day.' }, html`<input id="emiDay" name="emiDay" inputmode="numeric" maxlength="2" value="${l.emiDay ?? ''}">`)}` : ''}
${field({ id: 'reason', label: 'Reason for this change', help: 'Kept in the edit history. Up to 300 characters.' }, html`<input id="reason" name="reason" maxlength="300" required>`)}</section>
<h2>Cannot be changed here</h2><div class="group"><div class="kv"><span>Direction</span><b>${dirTxt(l)}</b></div><div class="kv"><span>Total</span><b class="num">${formatPaise(l.total)}</b></div><div class="kv"><span>Repaid before the app</span><b class="num">${formatPaise(l.paidBefore)}</b></div></div>
<p class="hint2">Money already recorded stays as it is. If the direction is wrong, close this loan and add a new one. To change the original amount, edit it above; a loan-received entry that is wrong is voided first. A wrong entry is corrected by voiding it.</p>
<div class="actions"><a class="btn sec" href="/loans/${l.id}">Cancel</a><button class="btn">Save</button></div></form>`, { back: { href: `/loans/${l.id}`, label: l.counterparty }, form: true });
  });

  /** Saves an edit, or (when the budget category would move repayments) shows what moves and waits for Confirm. */
  const save = async (req: Request, res: Response, fields: LoanEdit, back: string) => {
    const id = String(req.params.id), v = String(req.body.v ?? ''), me = res.locals.me;
    if (!me.isAdmin) return ownerOnly(res, id);
    try {
      const l = (await listLoans(pool, me, UUID_RE.test(id) ? id : null))[0];
      if (!l) return notFound(res);
      const curCat = (await pool.query('select category_id from loans where id = $1', [id])).rows[0]?.category_id ?? '';
      const impact = fields.categoryId !== undefined && fields.categoryId !== curCat && req.body.confirm !== '1' ? await loanCategoryImpact(pool, id) : [];
      if (impact.length) {
        const names = new Map((await pool.query(`select id, name from categories where type = 'loan'`)).rows.map((c) => [c.id, c.name]));
        const total = impact.reduce((s, x) => s + x.paise, 0), n = impact.reduce((s, x) => s + x.n, 0);
        const post: Record<string, string> = { v, confirm: '1' };
        for (const [k, x] of Object.entries(req.body)) if (['who', 'start', 'end', 'note', 'category', 'total', 'reason', 'emi', 'emiDay'].includes(k)) post[k] = String(x);
        return void page(res, 'Confirm category change', html`<p class="hint2">${l.counterparty}: the budget category changes from <b>${names.get(curCat) ?? 'No category'}</b> to <b>${names.get(fields.categoryId!) ?? 'No category'}</b>.</p>
${banner('warn', `${n} repayment${n === 1 ? '' : 's'} (${formatPaise(total)}) already made will count under the new category in every month, past ones included. Carry-over for both categories is recalculated. No transaction is changed.`)}
${group(impact.map((x) => html`<div class="kv"><span>${x.month.split('-').reverse().join('/')} · ${x.n} repayment${x.n === 1 ? '' : 's'}</span><b class="num">${formatPaise(x.paise)}</b></div>`))}
<form method="post" action="${back}">${hidden(post)}<div class="actions"><a class="btn sec" href="/loans/${id}">Cancel</a><button class="btn">Confirm change</button></div></form>`, { back: { href: `/loans/${id}`, label: l.counterparty } });
      }
      const changed = await updateLoan(pool, me, id, v, fields, req.body.confirm === '1');
      flash(res, 'ok', changed ? 'Saved.' : 'Nothing was changed.');
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      return res.redirect(back.endsWith('/edit') ? back : `/loans/${id}`);
    }
    res.redirect(`/loans/${id}`);
  };

  app.post('/loans/:id/edit', needLogin, (req, res) => {
    const b = req.body, id = String(req.params.id);
    return save(req, res, { who: String(b.who ?? ''), start: String(b.start ?? ''), end: String(b.end ?? ''), note: String(b.note ?? ''), reason: String(b.reason ?? ''), ...(b.emi !== undefined || b.emiDay !== undefined ? emiIn(b) : {}), ...(b.total !== undefined ? { total: parseRupees(String(b.total)) ?? -1 } : {}), ...(b.category !== undefined ? { categoryId: String(b.category) } : {}) }, `/loans/${id}/edit`);
  });

  app.post('/loans/:id/category', needLogin, (req, res) => save(req, res, { categoryId: String(req.body.category ?? ''), reason: String(req.body.reason ?? '') }, `/loans/${String(req.params.id)}/category`));

  app.post('/loans/:id/emi-reminder', needLogin, async (req, res) => {
    const id = String(req.params.id);
    try { await createEmiReminder(pool, res.locals.me, id); flash(res, 'ok', 'Reminder set. You will be reminded each month; the repayment is still entered by hand.'); } catch (e) {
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

export type Overview = { owe: number; owed: number; paidPrincipal: number; paidInterest: number; receivedPrincipal: number; receivedInterest: number };

/**
 * Home loan overview for a month (YYYY-MM). Outstanding is as of that month's end: loans started by then, minus the principal repaid by then
 * (voids excluded). For the current or a later month only open loans count, as on the Loans page. Flows are the principal and interest of repayments
 * dated inside the month, "paid" for loans you took and "received" for loans you gave. Only loans this person may see are included.
 */
export async function loanOverview(pool: Db, a: Actor, month: string): Promise<Overview> {
  const first = `${month}-01`, next = `${addMonths(month, 1)}-01`;
  const current = month >= today().slice(0, 7);
  const rows = (await pool.query(
    `select l.direction, l.total_paise - l.paid_before_paise open, l.start_date::text sd, l.status,
            coalesce(sum(t.amount_paise - t.interest_paise) filter (where t.subtype = 'repayment' and t.txn_date < $4::date), 0) pr_to,
            coalesce(sum(t.amount_paise - t.interest_paise) filter (where t.subtype = 'repayment' and t.txn_date >= $5::date and t.txn_date < $4::date), 0) pr_m,
            coalesce(sum(t.interest_paise) filter (where t.subtype = 'repayment' and t.txn_date >= $5::date and t.txn_date < $4::date), 0) in_m
       from loans l left join transactions t on t.loan_id = l.id and t.voided_at is null
      where $1::text is null and ${LOAN_SEE} group by l.id`, [null, a.isAdmin, a.memberId, next, first])).rows;
  const o: Overview = { owe: 0, owed: 0, paidPrincipal: 0, paidInterest: 0, receivedPrincipal: 0, receivedInterest: 0 };
  for (const r of rows) {
    const taken = r.direction === 'taken';
    if (r.sd < next && (!current || r.status === 'active')) o[taken ? 'owe' : 'owed'] += Number(r.open) - Number(r.pr_to);
    if (taken) { o.paidPrincipal += Number(r.pr_m); o.paidInterest += Number(r.in_m); } else { o.receivedPrincipal += Number(r.pr_m); o.receivedInterest += Number(r.in_m); }
  }
  return o;
}
