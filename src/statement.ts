import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { csvWrite, inr, pdfWrite, xlsxWrite } from './files.ts';
import type { Cell } from './files.ts';
import { addMonths, UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate } from './money.ts';
import { today } from './people.ts';
import { UUID_RE, validDate } from './record_edit.ts';
import { empty, field, html, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

// Phase 4: account statement export (CSV, XLSX, PDF). Owner only. The numbers come from the ledger on demand; the export is never stored.

export const FORMATS = { csv: 'CSV (spreadsheet text)', xlsx: 'Excel (.xlsx)', pdf: 'PDF' } as const;
export type Format = keyof typeof FORMATS;
export const MAX_EXPORT_ROWS = 100_000;
export const RANGES = { this_month: 'This month', last_month: 'Last month', fy: 'This financial year (April to March)', all: 'All history', custom: 'Custom dates' } as const;
export type RangeKey = keyof typeof RANGES;

export type Range = { from: string | null; to: string | null; label: string };
const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (ym: string) => { const [y, m] = ym.split('-').map(Number) as [number, number]; return `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`; };

/** Indian financial year (1 April to 31 March) is the one containing `now`. Custom dates are inclusive. */
export function resolveRange(key: string, from: string, to: string, now = today()): Range {
  const ym = now.slice(0, 7), y = Number(now.slice(0, 4)), m = Number(now.slice(5, 7));
  if (key === 'this_month') return { from: `${ym}-01`, to: lastDay(ym), label: 'This month' };
  if (key === 'last_month') { const p = addMonths(ym, -1); return { from: `${p}-01`, to: lastDay(p), label: 'Last month' }; }
  if (key === 'fy') { const s = m >= 4 ? y : y - 1; return { from: `${s}-04-01`, to: `${s + 1}-03-31`, label: `FY ${s}-${String(s + 1).slice(2)}` }; }
  if (key === 'all') return { from: null, to: null, label: 'All history' };
  if (key === 'custom') {
    if (!validDate(from) || !validDate(to)) throw new UserError('Enter both dates.');
    if (from > to) throw new UserError('The start date is after the end date.');
    return { from, to, label: 'Custom' };
  }
  throw new UserError('Choose a date range.');
}

export type StatementRow = { date: string; id: string; type: string; category: string; description: string; debit: number; credit: number; balance: number; by: string; note: string };
export type Statement = { name: string; kind: string; range: Range; opening: number; rows: StatementRow[]; debit: number; credit: number; closing: number };

/** Statement rows for one account. Debit = money out (for a CC/OD facility: the amount used goes up), credit = money in (for a facility: a repayment). Voided entries never appear. */
export async function buildStatement(pool: Db, actor: Actor, accountId: string, range: Range): Promise<Statement> {
  if (!actor.isAdmin) throw new UserError('Only the owner can export statements.');
  const acc = UUID_RE.test(accountId) ? (await pool.query('select id, name, kind, opening_balance_paise o from accounts where id = $1', [accountId])).rows[0] : null;
  if (!acc) throw new UserError('Account not found.');
  const before = range.from ? Number((await pool.query(
    `select coalesce(sum(e.amount_paise), 0) s from ledger_entries e join transactions t on t.id = e.transaction_id where e.account_id = $1 and t.voided_at is null and t.txn_date < $2`, [accountId, range.from])).rows[0].s) : 0;
  const rows = (await pool.query(
    `select t.id, t.txn_date::text d, t.type, t.subtype, e.amount_paise amt, t.note, c.name cat, m.name by,
            (select string_agg(a2.name, ', ' order by a2.name) from ledger_entries e2 join accounts a2 on a2.id = e2.account_id where e2.transaction_id = t.id and e2.account_id <> e.account_id) other,
            l.counterparty, iv.name inv
       from ledger_entries e join transactions t on t.id = e.transaction_id
       left join categories c on c.id = t.category_id left join members m on m.id = t.created_by left join loans l on l.id = t.loan_id left join investments iv on iv.id = t.investment_id
      where e.account_id = $1 and t.voided_at is null and ($2::date is null or t.txn_date >= $2) and ($3::date is null or t.txn_date <= $3)
      order by t.txn_date, t.created_at, t.id limit $4`, [accountId, range.from, range.to, MAX_EXPORT_ROWS + 1])).rows;
  if (rows.length > MAX_EXPORT_ROWS) throw new UserError(`This range has more than ${MAX_EXPORT_ROWS.toLocaleString('en-IN')} entries. Choose a shorter range.`);
  const opening = Number(acc.o) + before;
  let bal = opening, debit = 0, credit = 0;
  const out: StatementRow[] = rows.map((r) => {
    const amt = Number(r.amt);
    bal += amt; if (amt < 0) debit -= amt; else credit += amt;
    const what = r.type === 'transfer' ? (amt < 0 ? `Transfer to ${r.other ?? 'another account'}` : `Transfer from ${r.other ?? 'another account'}`)
      : r.type === 'loan' ? `Loan ${r.subtype === 'repayment' ? 'repayment' : 'money'}: ${r.counterparty ?? ''}` : r.type === 'investment' ? `Investment ${r.subtype === 'put_in' ? 'put in' : 'take out'}: ${r.inv ?? ''}` : r.cat ?? '';
    return { date: r.d, id: r.id, type: r.type, category: r.cat ?? '', description: what, debit: amt < 0 ? -amt : 0, credit: amt > 0 ? amt : 0, balance: bal, by: r.by ?? '', note: r.note ?? '' };
  });
  return { name: acc.name, kind: acc.kind, range, opening, rows: out, debit, credit, closing: bal };
}

/** The file as a table of cells plus header lines. A credit facility shows its balance as the amount used (positive = used). */
function layout(s: Statement, opt: { running: boolean; notes: boolean }, generated: string) {
  const cc = s.kind === 'credit' || s.kind === 'card', sign = cc ? -1 : 1;
  const span = s.range.from || s.range.to ? `${s.range.from ? formatDate(s.range.from) : 'start'} to ${s.range.to ? formatDate(s.range.to) : 'today'}` : 'All history';
  const lines = ['Account statement', `Account: ${s.name} (${s.kind === 'card' ? 'Credit card' : cc ? 'CC / OD facility' : s.kind})`, `Period: ${s.range.label}, ${span}`, `Generated: ${formatDate(generated)} (amounts in INR)`,
    cc ? 'Debit = amount used goes up. Credit = repayment. Balance = amount used (Dr); a negative balance is a credit balance.' : 'Debit = money out. Credit = money in. Transfers are shown on both accounts.'];
  const head = ['Date', 'Transaction ID', 'Type', 'Category', 'Description', 'Debit', 'Credit', ...(opt.running ? [cc ? 'Balance used (Dr)' : 'Balance'] : []), 'Recorded by', ...(opt.notes ? ['Notes'] : [])];
  const row = (date: string, id: string, type: string, cat: string, desc: string, d: Cell, c: Cell, bal: number | null, by: string, note: string): Cell[] =>
    [date, id, type, cat, desc, d, c, ...(opt.running ? [bal === null ? '' : bal * sign] : []), by, ...(opt.notes ? [note] : [])];
  const body: Cell[][] = [
    row(s.range.from ? formatDate(s.range.from) : '', '', '', '', 'Opening balance', '', '', s.opening, '', ''),
    ...s.rows.map((r) => row(formatDate(r.date), r.id, r.type, r.category, r.description, r.debit || '', r.credit || '', r.balance, r.by, r.note)),
    row('', '', '', '', 'Totals', s.debit, s.credit, null, '', ''),
    row(s.range.to ? formatDate(s.range.to) : formatDate(generated), '', '', '', 'Closing balance', '', '', s.closing, '', ''),
  ];
  return { lines, head, body };
}

export function render(s: Statement, format: Format, opt: { running: boolean; notes: boolean }, generated = today()): { body: Buffer | string; type: string; ext: string } {
  const { lines, head, body } = layout(s, opt, generated);
  if (format === 'csv') return { body: csvWrite([...lines.map((l) => [l]), [], head, ...body]), type: 'text/csv; charset=utf-8', ext: 'csv' };
  if (format === 'xlsx') return { body: xlsxWrite([...lines.map((l) => [l]), [], head, ...body]), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
  const txt = (c: Cell) => (typeof c === 'number' ? inr(c) : c);
  const n = head.length, wide = Math.round((842 - 60) / 1), base: Record<string, number> = { Date: 52, 'Transaction ID': 60, Type: 48, Category: 80, Description: 120, Debit: 92, Credit: 92, Balance: 92, 'Balance used (Dr)': 92, 'Recorded by': 70, Notes: 0 };
  const widths = head.map((h) => base[h] ?? 70), used = widths.reduce((a, b) => a + b, 0);
  if (opt.notes) widths[n - 1] = Math.max(60, wide - (used - 0));
  const right = head.map((h) => ['Debit', 'Credit', 'Balance', 'Balance used (Dr)'].includes(h));
  const bold = new Set([0, body.length - 2, body.length - 1]);
  // the PDF shows the first 8 characters of an id: the full id is in the CSV and Excel files
  return { body: pdfWrite({ title: 'VeeduPay account statement', lines: lines.slice(1), head, widths, right, bold, rows: body.map((r) => r.map((c, i) => (head[i] === 'Transaction ID' ? String(c).slice(0, 8) : txt(c)))) }), type: 'application/pdf', ext: 'pdf' };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'account';
export const fileName = (s: Statement, ext: string, now = today()) => `${slug(s.name)}-${slug(s.range.label)}-${now}.${ext}`;

type Ctx = { pool: Db; page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown; flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown; needAdmin: RequestHandler };

export function registerStatement(app: Express, { pool, page, flash, needAdmin }: Ctx) {
  app.get('/accounts/:id/statement', needAdmin, async (req, res) => {
    const acc = UUID_RE.test(String(req.params.id)) ? (await pool.query('select id, name from accounts where id = $1', [String(req.params.id)])).rows[0] : null;
    if (!acc) { res.status(404); return void page(res, 'Not found', empty('We could not find this account.', undefined, { href: '/accounts', label: 'All accounts' })); }
    const t = today();
    page(res, 'Download statement', html`<form method="get" action="/accounts/${acc.id}/statement/download"><section class="sect">
<p class="hint2">${acc.name}. Voided entries are left out. Only you, the owner, can download statements.</p>
${field({ id: 'range', label: 'Period' }, html`<select id="range" name="range">${Object.entries(RANGES).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>`)}
${field({ id: 'from', label: 'From (custom only)', optional: true }, html`<input id="from" name="from" type="date" value="${t.slice(0, 8)}01">`)}
${field({ id: 'to', label: 'To (custom only)', optional: true }, html`<input id="to" name="to" type="date" value="${t}">`)}
${field({ id: 'format', label: 'File type' }, html`<select id="format" name="format">${Object.entries(FORMATS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>`)}
<label class="opt"><input type="checkbox" name="running" value="1" checked> Show running balance</label>
<label class="opt"><input type="checkbox" name="notes" value="1" checked> Show notes</label>
<div class="actions"><a class="btn sec" href="/accounts/${acc.id}">Cancel</a><button class="btn">Download</button></div></section></form>`,
      { back: { href: `/accounts/${acc.id}`, label: acc.name }, form: true });
  });

  app.get('/accounts/:id/statement/download', needAdmin, async (req, res) => {
    const id = String(req.params.id), q = req.query as Record<string, string | undefined>;
    try {
      const format = String(q.format ?? '') as Format;
      if (!(format in FORMATS)) throw new UserError('Choose a file type.');
      const s = await buildStatement(pool, res.locals.me, id, resolveRange(String(q.range ?? ''), String(q.from ?? ''), String(q.to ?? '')));
      const out = render(s, format, { running: q.running === '1', notes: q.notes === '1' });
      await pool.query('insert into export_audit (account_id, range_label, from_date, to_date, format, row_count, created_by) values ($1, $2, $3, $4, $5, $6, $7)',
        [id, s.range.label.slice(0, 40), s.range.from, s.range.to, format, s.rows.length, res.locals.me.memberId]);
      res.set({ 'Content-Type': out.type, 'Content-Disposition': `attachment; filename="${fileName(s, out.ext)}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.send(out.body);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      res.redirect(UUID_RE.test(id) ? `/accounts/${id}/statement` : '/accounts');
    }
  });
}
