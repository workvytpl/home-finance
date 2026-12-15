import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import type { Express, RequestHandler, Response } from 'express';
import { checkToken } from './csrf.ts';
import { inFamily } from './db.ts';
import type { Db } from './db.ts';
import { csvParse, FileError, MAX_ROWS, xlsxRead } from './files.ts';
import { UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE } from './money.ts';
import { today } from './people.ts';
import { UUID_RE, validDate } from './record_edit.ts';
import { banner, chip, empty, field, group, html, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

// Phase 4: bank statement import. Preview writes nothing to the database. Confirm writes every chosen row in ONE database transaction, or nothing.
// Every rule is applied again on the server at confirm time from the stored file; the preview page is never trusted.

export const MAX_BYTES = 5 * 1024 * 1024;
export const FIELDS = ['date', 'description', 'debit', 'credit', 'amount', 'reference', 'category'] as const;
export type FieldKey = (typeof FIELDS)[number];
export type Mapping = Record<FieldKey, number>; // column index, -1 = not in the file
export const TEMPLATE = 'Date,Description,Debit,Credit,Reference,Category\r\n15/04/2026,Grocery store,1250.50,,UPI-1001,Groceries\r\n16/04/2026,Salary credit,,50000.00,NEFT-2002,Salary\r\n';

const NAMES: Record<FieldKey, RegExp> = {
  date: /^(txn |transaction |value |posting )?date$/, description: /^(description|narration|particulars|details|remarks|transaction (details|remarks))$/,
  debit: /^(debit|withdrawals?|withdrawal amt\.?|dr\.?|paid out|money out)$/, credit: /^(credit|deposits?|deposit amt\.?|cr\.?|paid in|money in)$/,
  amount: /^amount$/, reference: /^(ref(erence)?( no\.?| number)?|chq\/ref no\.?|utr|cheque no\.?)$/, category: /^category$/,
};
export function detectMapping(header: string[]): Mapping {
  const m = Object.fromEntries(FIELDS.map((f) => [f, -1])) as Mapping;
  header.forEach((h, i) => { const k = h.trim().toLowerCase(); for (const f of FIELDS) if (m[f] < 0 && NAMES[f].test(k)) m[f] = i; });
  return m;
}
const mappingError = (m: Mapping): string | null => m.date < 0 ? 'Choose the column that holds the date.' : m.amount < 0 && m.debit < 0 && m.credit < 0 ? 'Choose the Debit and Credit columns, or one Amount column.' : null;

// ---------- reading a file ----------
export function readTable(buf: Buffer): string[][] {
  if (buf.length === 0) throw new FileError('The file is empty.');
  if (buf.length > MAX_BYTES) throw new FileError('The file is larger than 5 MB.');
  if (buf.subarray(0, 4).toString('latin1') === '%PDF') throw new FileError('This is a PDF. Import needs a CSV or Excel (.xlsx) file.');
  let t: string[][];
  if (buf[0] === 0x50 && buf[1] === 0x4b) t = xlsxRead(buf);
  else {
    let s: string;
    try { s = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { s = buf.toString('latin1'); } // older bank exports are not UTF-8
    t = csvParse(s);
  }
  if (t.length < 2) throw new FileError('The file has a header but no entries.');
  if (t.length - 1 > MAX_ROWS) throw new FileError(`This file has more than ${MAX_ROWS} rows. Split it and import in parts.`);
  return t;
}

// ---------- reading the values: text to paise, never floating point ----------
export function parseDate(s: string): string | null {
  const v = s.trim();
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v), d: string | null = null;
  if (m) d = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  else if (/^\d{4}-\d\d-\d\d$/.test(v)) d = v;
  else if (/^\d{5}$/.test(v) && Number(v) > 20000 && Number(v) < 80000) d = new Date(Date.UTC(1899, 11, 30) + Number(v) * 86400000).toISOString().slice(0, 10); // Excel date number
  return d && validDate(d) ? d : null;
}
/** "1,25,000.50", "₹ 1250", "INR 5.5" -> paise. null = empty. Throws on anything else. */
export function parseMoney(s: string): number | null {
  const v = s.replace(/₹|INR|Rs\.?|,|\s/gi, '');
  if (v === '') return null;
  const m = /^(-?)(\d{1,14})(?:\.(\d{1,2}))?$/.exec(v);
  if (!m) throw new UserError('Use an amount like 1250.50.');
  const p = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0') || 0);
  if (p > MAX_PAISE) throw new UserError('That amount is too large.');
  return m[1] ? -p : p;
}

export type Row = { no: number; date: string | null; desc: string; paise: number | null; ref: string; cat: string; error: string | null }; // paise: debit negative, credit positive
export function parseRows(table: string[][], m: Mapping): Row[] {
  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
  return table.slice(1).map((r, k) => {
    const row: Row = { no: k + 2, date: null, desc: at(r, m.description).slice(0, 200), paise: null, ref: at(r, m.reference).slice(0, 120), cat: at(r, m.category), error: null };
    try {
      row.date = parseDate(at(r, m.date));
      if (!row.date) throw new UserError('The date is missing or not DD/MM/YYYY.');
      if (m.amount >= 0) row.paise = parseMoney(at(r, m.amount));
      else {
        const d = parseMoney(at(r, m.debit)), c = parseMoney(at(r, m.credit));
        if ((d ?? 0) < 0 || (c ?? 0) < 0) throw new UserError('Debit and Credit must not be negative.');
        if (d && c) throw new UserError('Both Debit and Credit are filled.');
        row.paise = d ? -d : c ?? null;
      }
      if (!row.paise) throw new UserError('There is no amount.');
    } catch (e) { if (!(e instanceof UserError)) throw e; row.error = e.message; }
    return row;
  });
}

// ---------- the plan: what each row would become ----------
export type Cand = { txnId: string; accountName: string; date: string; note: string };
/** How a row matches an entry already in the account. ref: same reference (already imported). likely: same date, amount and a similar description. amount: only date and amount match, which can be a genuine second purchase. */
export type Dup = 'ref' | 'likely' | 'amount';
export type Existing = { id: string; date: string; paise: number; note: string; ref: string; cat: string };
export type Planned = Row & { dup: Dup | null; existing: Existing | null; repeated: boolean; cand: Cand | null; catId: string | null };
/** Rows that start unticked: the ones that are almost certainly already in the books. The owner can still tick them ("Import anyway"). */
export const flagged = (p: { dup: Dup | null }) => p.dup === 'ref' || p.dup === 'likely';
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function similar(a: string, b: string): boolean {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  const A = new Set(x.split(' ')), B = new Set(y.split(' '));
  let n = 0; for (const w of A) if (B.has(w)) n++;
  return n / (A.size + B.size - n) >= 0.5;
}
type Account = { id: string; name: string; kind: string; status: string };

async function account(pool: Db, id: string): Promise<Account> {
  const a = UUID_RE.test(id) ? (await pool.query('select id, name, kind, status from accounts where id = $1', [id])).rows[0] : null;
  if (!a) throw new UserError('Account not found.');
  if (a.kind === 'wallet') throw new UserError('Wallets cannot be imported into. Their entries are logged by the member.');
  if (a.status !== 'active') throw new UserError(`${a.name} is closed.`);
  return a;
}

export const key = (date: string, paise: number) => `${date}|${paise}`;

export async function buildPlan(pool: Db, acc: Account, rows: Row[], cats: { expense: Map<string, string>; income: Map<string, string> }): Promise<Planned[]> {
  const ok = rows.filter((r) => !r.error);
  const lo = ok.reduce((m, r) => (r.date! < m ? r.date! : m), '9999-12-31'), hi = ok.reduce((m, r) => (r.date! > m ? r.date! : m), '0000-01-01');
  const have = new Map<string, Existing[]>(); // what the account already holds, so a re-uploaded file is recognised
  if (ok.length) for (const r of (await pool.query(
    `select t.id, t.txn_date::text d, e.amount_paise::text a, coalesce(t.note, '') note, coalesce(t.source_ref, '') ref, coalesce(c.name, '') cat
       from ledger_entries e join transactions t on t.id = e.transaction_id left join categories c on c.id = t.category_id
      where e.account_id = $1 and t.voided_at is null and t.txn_date between $2 and $3 order by t.txn_date, t.created_at, t.id`, [acc.id, lo, hi])).rows)
    (have.get(key(r.d, Number(r.a))) ?? have.set(key(r.d, Number(r.a)), []).get(key(r.d, Number(r.a)))!).push({ id: r.id, date: r.d, paise: Number(r.a), note: r.note, ref: r.ref, cat: r.cat });
  const seen = new Map<string, number>();
  for (const r of ok) seen.set(key(r.date!, r.paise!), (seen.get(key(r.date!, r.paise!)) ?? 0) + 1);
  // single-entry income/expense on OTHER accounts, within 3 days: a possible other half of a transfer
  const near = ok.length ? (await pool.query(
    `select t.id, t.txn_date::text d, e.amount_paise::text a, a.name acc, coalesce(t.note, '') note from ledger_entries e join transactions t on t.id = e.transaction_id join accounts a on a.id = e.account_id
      where e.account_id <> $1 and a.kind <> 'wallet' and t.voided_at is null and t.type in ('income', 'expense') and t.import_batch_id is null
        and t.txn_date between ($2::date - 3) and ($3::date + 3) order by t.txn_date, t.created_at, t.id`, [acc.id, lo, hi])).rows : [];
  const used = new Set<string>();
  const out: Planned[] = rows.map((r) => ({ ...r, dup: null, existing: null, repeated: false, cand: null, catId: null }));
  // Three passes, strongest first, each existing entry is matched to at most one row: same reference, then similar description, then date and amount only.
  const tiers: [Dup, (p: Planned, x: Existing) => boolean][] = [['ref', (p, x) => !!p.ref && x.ref === p.ref], ['likely', (p, x) => similar(x.note, p.desc)], ['amount', () => true]];
  for (const [tier, fits] of tiers) for (const p of out) {
    if (p.error || p.dup || ((acc.kind === 'credit' || acc.kind === 'card') && p.paise! > 0)) continue;
    const list = have.get(key(p.date!, p.paise!)), i = list ? list.findIndex((x) => fits(p, x)) : -1;
    if (list && i >= 0) { p.dup = tier; p.existing = list.splice(i, 1)[0]!; }
  }
  return out.map((p) => {
    const r = p;
    if (r.error) return p;
    if ((acc.kind === 'credit' || acc.kind === 'card') && r.paise! > 0) { p.error = 'Money into a credit facility is a repayment. Import it on the bank account that paid it.'; return p; }
    if (!p.dup && (seen.get(key(r.date!, r.paise!)) ?? 0) > 1) p.repeated = true;
    if (!p.dup) {
      const want = -r.paise!, day = Date.parse(`${r.date}T00:00:00Z`);
      const best = near.filter((x) => !used.has(x.id) && Number(x.a) === want && Math.abs(Date.parse(`${x.d}T00:00:00Z`) - day) <= 3 * 86400000)
        .sort((a, b) => Math.abs(Date.parse(`${a.d}T00:00:00Z`) - day) - Math.abs(Date.parse(`${b.d}T00:00:00Z`) - day))[0];
      if (best) { used.add(best.id); p.cand = { txnId: best.id, accountName: best.acc, date: best.d, note: best.note }; }
    }
    p.catId = (r.paise! < 0 ? cats.expense : cats.income).get(r.cat.trim().toLowerCase()) ?? null;
    return p;
  });
}

// ---------- opening and closing check (preview only, writes nothing) ----------
const BAL_NAME = /^(closing |running |available )?balance( amt\.?| \(inr\))?$/;
export const detectBalance = (header: string[]): number => header.findIndex((h) => BAL_NAME.test(h.trim().toLowerCase()));
/** A running balance cell: "1,25,000.50", "₹ 900", "250.00 Cr" (credit, positive) or "250.00 Dr" (debit, negative). null = empty or not a number. */
export function parseBalance(s: string): number | null {
  const m = /^(.*?)\s*(cr|dr)\.?$/i.exec(s.trim()), neg = m?.[2]?.toLowerCase() === 'dr';
  try { const p = parseMoney(m ? m[1]! : s); return p === null ? null : neg ? -Math.abs(p) : p; } catch { return null; }
}
export type FileBal = { open: number; close: number; from: string; to: string };
/** The file's own opening and closing figures from its running-balance column. null when any row lacks one (then nothing is compared). A newest-first file is read from the bottom. */
export function fileBalances(table: string[][], rows: Row[], col: number): FileBal | null {
  const ok = rows.filter((r) => !r.error);
  if (col < 0 || !ok.length) return null;
  const bal = ok.map((r) => parseBalance(table[r.no - 1]?.[col] ?? ''));
  if (bal.some((b) => b === null)) return null;
  const desc = ok[0]!.date! > ok[ok.length - 1]!.date!, a = desc ? ok.length - 1 : 0, z = desc ? 0 : ok.length - 1;
  const dates = ok.map((r) => r.date!).sort();
  return { open: bal[a]! - ok[a]!.paise!, close: bal[z]!, from: dates[0]!, to: dates[dates.length - 1]! };
}
export type Books = { current: number; before: number; atEnd: number }; // ledger balance now, before the file's first date, and up to its last date
export async function loadBooks(pool: Db, accId: string, f: FileBal | null): Promise<Books> {
  const r = (await pool.query(
    `select a.opening_balance_paise::bigint + coalesce(sum(e.amount_paise) filter (where t.voided_at is null), 0) cur,
            a.opening_balance_paise::bigint + coalesce(sum(e.amount_paise) filter (where t.voided_at is null and t.txn_date < $2::date), 0) bef,
            a.opening_balance_paise::bigint + coalesce(sum(e.amount_paise) filter (where t.voided_at is null and t.txn_date <= $3::date), 0) fin
       from accounts a left join ledger_entries e on e.account_id = a.id left join transactions t on t.id = e.transaction_id where a.id = $1 group by a.id`, [accId, f?.from ?? '0001-01-01', f?.to ?? '9999-12-31'])).rows[0];
  return { current: Number(r.cur), before: Number(r.bef), atEnd: Number(r.fin) };
}
/** What the ticked rows do to the account. A credit facility is shown as the amount used (the ledger balance with the sign turned), and its file figures are not compared: banks print that amount with either sign. */
export function reconcile(books: Books, ticked: number[], file: FileBal | null, credit: boolean) {
  const inn = ticked.filter((n) => n > 0).reduce((s, n) => s + n, 0), out = ticked.filter((n) => n < 0).reduce((s, n) => s - n, 0), sg = credit ? -1 : 1;
  return { inn, out, current: sg * books.current, closing: sg * (books.current + inn - out),
    openDiff: file && !credit ? file.open - books.before : null, closeDiff: file && !credit ? file.close - (books.atEnd + inn - out) : null };
}
const gap = (d: number, what: string) => d === 0 ? `${what}: matches your books.` : `${what}: the file is ${formatPaise(Math.abs(d))} ${d > 0 ? 'higher' : 'lower'} than your books.`;
export const diffWords = { open: (d: number) => gap(d, "The file's opening balance"), close: (d: number) => gap(d, "The file's closing balance") };

export type Cats = { expense: Map<string, string>; income: Map<string, string>; list: { id: string; name: string; type: string }[] };
export async function loadCats(pool: Db): Promise<Cats> {
  const list = (await pool.query(`select id, name, type from categories where active and type in ('expense', 'income') order by name`)).rows;
  const by = (t: string) => new Map<string, string>(list.filter((c) => c.type === t).map((c) => [c.name.toLowerCase(), c.id]));
  return { expense: by('expense'), income: by('income'), list };
}

// ---------- confirm ----------
export type Confirm = { batchId: string; accountId: string; fileName: string; fileHash: string; table: string[][]; mapping: Mapping; chosen: Set<number>; transfers: Set<number>; defaultExpense: string; defaultIncome: string; rowCats?: Map<number, string>; saveAs?: string };
export type Hooks = { afterRow?: (index: number) => void | Promise<void> };

export async function confirmImport(pool: Db, actor: Actor, c: Confirm, hooks: Hooks = {}): Promise<{ imported: number; transfers: number; skipped: number }> {
  if (!actor.isAdmin) throw new UserError('Only the owner can import.');
  if (!UUID_RE.test(c.batchId)) throw new UserError('Please upload the file again.');
  const bad = mappingError(c.mapping);
  if (bad) throw new UserError(bad);
  const acc = await account(pool, c.accountId), cats = await loadCats(pool);
  const plan = await buildPlan(pool, acc, parseRows(c.table, c.mapping), cats);
  const pickCat = (id: string, type: string) => (id && cats.list.some((x) => x.id === id && x.type === type) ? id : null);
  const dExp = pickCat(c.defaultExpense, 'expense'), dInc = pickCat(c.defaultIncome, 'income');
  const take = plan.filter((p) => c.chosen.has(p.no) && !p.error);
  // The category of a row: the one picked for that row, else the one named in the file, else the default for money out or in.
  const catFor = (p: Planned) => pickCat(c.rowCats?.get(p.no) ?? '', p.paise! < 0 ? 'expense' : 'income') ?? p.catId ?? (p.paise! < 0 ? dExp : dInc);
  const missing = take.filter((p) => !catFor(p) && !(c.transfers.has(p.no) && p.cand));
  if (missing.length) throw new UserError(`Choose a category for the ${missing.some((p) => p.paise! < 0) ? 'expense' : 'income'} rows that do not name one (${missing.length} row${missing.length === 1 ? '' : 's'}).`);
  if (!take.length) throw new UserError('Choose at least one row to import.');

  const con = await pool.connect();
  try {
    await con.query('begin');
    const total = (f: (p: Planned) => boolean) => take.filter(f).reduce((s, p) => s + Math.abs(p.paise!), 0);
    const b = await con.query(
      `insert into import_batches (id, account_id, file_name, file_hash, rows_total, rows_imported, money_in_paise, money_out_paise, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (id) do nothing returning id`,
      [c.batchId, acc.id, c.fileName.replace(/[^\w. -]/g, '_').slice(0, 120) || 'file', c.fileHash, plan.length, take.length, total((p) => p.paise! > 0), total((p) => p.paise! < 0), actor.memberId]);
    if (!b.rowCount) { await con.query('rollback'); throw new UserError('This file was already imported. Nothing was added again.'); }
    let transfers = 0;
    for (const [i, p] of plan.entries()) {
      let status = 'skipped_by_user', txn: string | null = null, replaces: string | null = null;
      const ref = (p.ref || `${c.fileHash.slice(0, 10)}:${p.no}`).slice(0, 120);
      if (p.error) status = 'skipped_invalid';
      else if (c.chosen.has(p.no)) {
        const out = p.paise! < 0, amt = Math.abs(p.paise!);
        const cand = c.transfers.has(p.no) ? p.cand : null;
        const locked = cand ? (await con.query(`select id from transactions where id = $1 and voided_at is null for update`, [cand.txnId])).rows[0] : null;
        txn = randomUUID();
        if (cand && locked) {
          const other = (await con.query('select account_id from ledger_entries where transaction_id = $1', [cand.txnId])).rows;
          if (other.length !== 1) throw new UserError('An earlier entry changed while you were importing. Try again.');
          const [from, to] = out ? [acc.id, other[0].account_id] : [other[0].account_id, acc.id];
          await con.query(`insert into transactions (id, type, txn_date, amount_paise, member_id, note, client_id, created_by, import_batch_id, source_ref) values ($1, 'transfer', $2, $3, $4, $5, $6, $4, $7, $8)`,
            [txn, p.date, amt, actor.memberId, p.desc || null, randomUUID(), c.batchId, ref]);
          await con.query('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, $3), ($1, $4, $5)', [txn, from, -amt, to, amt]);
          await con.query(`update transactions set voided_at = now(), voided_by = $2, void_reason = $3 where id = $1`, [cand.txnId, actor.memberId, `Matched as transfer by import ${c.batchId}`]);
          status = 'transfer'; replaces = cand.txnId; transfers++;
        } else {
          await con.query(`insert into transactions (id, type, txn_date, amount_paise, category_id, member_id, note, client_id, created_by, import_batch_id, source_ref) values ($1, $2, $3, $4, $5, $6, $7, $8, $6, $9, $10)`,
            [txn, out ? 'expense' : 'income', p.date, amt, catFor(p), actor.memberId, p.desc || null, randomUUID(), c.batchId, ref]);
          await con.query('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, $3)', [txn, acc.id, p.paise]);
          status = 'imported';
        }
      } else if (p.dup) status = 'skipped_duplicate';
      await con.query(`insert into import_rows (batch_id, row_no, status, fingerprint, source_ref, error, transaction_id, replaces_txn_id) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [c.batchId, p.no, status, p.error ? null : key(p.date!, p.paise!), ref, p.error, txn, replaces]);
      await hooks.afterRow?.(i);
    }
    const label = c.saveAs?.trim().slice(0, 40);
    if (label) await con.query(`insert into import_mappings (label, mapping, created_by) values ($1, $2, $3) on conflict (family_id, label) do update set mapping = excluded.mapping`,
      [label, JSON.stringify({ map: c.mapping, header: c.table[0]!.map((h) => h.trim().toLowerCase()) }), actor.memberId]);
    await con.query('commit');
    return { imported: take.length - transfers, transfers, skipped: plan.length - take.length };
  } catch (e) {
    await con.query('rollback').catch(() => {});
    throw e;
  } finally { con.release(); }
}

// ---------- reverse ----------
export async function reverseBatch(pool: Db, actor: Actor, batchId: string, reason: string): Promise<number> {
  if (!actor.isAdmin) throw new UserError('Only the owner can reverse an import.');
  const why = reason.trim().slice(0, 200);
  if (!why) throw new UserError('Give a reason for reversing this import.');
  if (!UUID_RE.test(batchId)) throw new UserError('Import not found.');
  const con = await pool.connect();
  try {
    await con.query('begin');
    const b = (await con.query('select status from import_batches where id = $1 for update', [batchId])).rows[0];
    if (!b) throw new UserError('Import not found.');
    if (b.status === 'reversed') throw new UserError('This import was already reversed.');
    const rows = (await con.query(`select r.row_no, r.replaces_txn_id, t.id, t.voided_at from import_rows r join transactions t on t.id = r.transaction_id where r.batch_id = $1 and r.transaction_id is not null order by r.row_no for update of t`, [batchId])).rows;
    const gone = rows.filter((r) => r.voided_at);
    if (gone.length) throw new UserError(`Some of these entries were already voided by hand (rows ${gone.slice(0, 10).map((r) => r.row_no).join(', ')}${gone.length > 10 ? ', ...' : ''}). Reversing would leave the books inconsistent, so nothing was changed.`);
    await con.query(`update transactions set voided_at = now(), voided_by = $2, void_reason = $3 where import_batch_id = $1 and voided_at is null`, [batchId, actor.memberId, `Import reversed: ${why}`.slice(0, 200)]);
    const back = rows.filter((r) => r.replaces_txn_id).map((r) => r.replaces_txn_id);
    if (back.length) await con.query(`update transactions set voided_at = null, voided_by = null, void_reason = null where id = any($1) and void_reason = $2`, [back, `Matched as transfer by import ${batchId}`]);
    await con.query(`update import_batches set status = 'reversed', reversed_by = $2, reversed_at = now(), reverse_reason = $3 where id = $1`, [batchId, actor.memberId, why]);
    await con.query('commit');
    return rows.length;
  } catch (e) { await con.query('rollback').catch(() => {}); throw e; } finally { con.release(); }
}

// ---------- screens ----------
type Ctx = { pool: Db; page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown; flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown; needAdmin: RequestHandler; receiptsDir: string };
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } }).single('file');
const HOUR = 3600_000;

// With JavaScript the balance check follows the ticks as they change; without it the page shows the default ticks (the server computes the same numbers).
const RECON_JS = new Raw(String.raw`<script>(function(){var r=document.getElementById('recon');if(!r)return;var boxes=document.querySelectorAll('input[name=row]');
function fmt(p){var a=Math.abs(p),w=String(Math.floor(a/100)),h=w.slice(0,-3).replace(/\B(?=(\d{2})+$)/g,','),g=h?h+','+w.slice(-3):w;return(p<0?'-':'')+'₹'+g+'.'+String(a%100).padStart(2,'0')}
function gap(d,w){return d===0?w+': matches your books.':w+': the file is '+fmt(Math.abs(d))+(d>0?' higher':' lower')+' than your books.'}
function set(id,t){var e=document.getElementById(id);if(e)e.textContent=t}
function upd(){var i=0,o=0;boxes.forEach(function(b){if(b.checked&&!b.disabled){var p=+b.getAttribute('data-p');if(p>0)i+=p;else o-=p}});
var cr=r.getAttribute('data-credit')==='1',cur=+r.getAttribute('data-cur'),end=+r.getAttribute('data-end'),fc=r.getAttribute('data-fclose');
set('r-in',fmt(i));set('r-out',fmt(o));set('r-close',fmt(cr?-(cur+i-o):cur+i-o));
if(fc!==''&&!cr)set('r-fclose',gap(+fc-(end+i-o),"The file's closing balance"))}
boxes.forEach(function(b){b.addEventListener('change',upd)});upd()})()</script>`);
export function registerImport(app: Express, { pool, page, flash, needAdmin, receiptsDir }: Ctx) {
  const tmp = path.join(receiptsDir, 'import-tmp');
  const miss = (res: Response, what = 'account') => { res.status(404); return void page(res, 'Not found', empty(`We could not find this ${what}.`, undefined, { href: '/accounts', label: 'All accounts' })); };
  const load = async (famId: string, accId: string, token: string) => {
    if (!UUID_RE.test(token)) return null;
    try {
      const m = JSON.parse(await readFile(path.join(tmp, `${token}.json`), 'utf8'));
      return m.familyId === famId && m.accountId === accId && Date.now() - m.at < HOUR ? { ...m, buf: Buffer.from(m.b64, 'base64') } as { fileName: string; hash: string; buf: Buffer } : null;
    } catch { return null; }
  };
  const sweep = async () => { try { for (const f of await readdir(tmp)) { const p = path.join(tmp, f); if (Date.now() - (await stat(p)).mtimeMs > HOUR) await rm(p, { force: true }); } } catch { /* no folder yet */ } };

  app.get('/import/template.csv', needAdmin, (_req, res) => {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="veedupay-import-template.csv"', 'Cache-Control': 'no-store' });
    res.send(TEMPLATE);
  });

  app.get('/accounts/:id/import', needAdmin, async (req, res) => {
    let acc: Account;
    try { acc = await account(pool, String(req.params.id)); } catch (e) { if (!(e instanceof UserError)) throw e; flash(res, 'err', e.message); return void res.redirect('/accounts'); }
    page(res, 'Import entries', html`<form method="post" action="/accounts/${acc.id}/import" enctype="multipart/form-data"><section class="sect">
<p class="hint2">Into ${acc.name}. A CSV or Excel (.xlsx) file, up to 5 MB and ${MAX_ROWS} rows. You see a preview first and nothing is saved until you confirm.</p>
${field({ id: 'file', label: 'Statement file' }, html`<input id="file" name="file" type="file" accept=".csv,.xlsx,text/csv" required>`)}
<p class="hint2"><a href="/import/template.csv">Download the template</a> (Date as DD/MM/YYYY, Debit and Credit in rupees). Bank files with other column names can be matched in the next step.</p>
<div class="actions"><a class="btn sec" href="/accounts/${acc.id}">Cancel</a><button class="btn">Preview</button></div></section></form>`,
      { back: { href: `/accounts/${acc.id}`, label: acc.name }, form: true });
  });

  app.post('/accounts/:id/import', needAdmin, (req, res, next) =>
    upload(req, res, (err) => {
      const back = `/accounts/${UUID_RE.test(String(req.params.id)) ? String(req.params.id) : ''}/import`;
      if (err) { flash(res, 'err', err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 5 MB.' : 'Could not read the upload.'); return res.redirect(back); }
      checkToken(req, res, () => inFamily(res.locals.me.familyId, next));
    }),
  async (req, res) => {
    const accId = String(req.params.id);
    try {
      const acc = await account(pool, accId);
      if (!req.file) throw new UserError('Choose a file.');
      try { readTable(req.file.buffer); } catch (e) { if (e instanceof FileError) throw new UserError(e.message); throw e; }
      await mkdir(tmp, { recursive: true }); await sweep();
      const token = randomUUID();
      await writeFile(path.join(tmp, `${token}.json`), JSON.stringify({ familyId: res.locals.me.familyId, accountId: acc.id, fileName: req.file.originalname.replace(/[^\w. -]/g, '_').slice(0, 120), hash: createHash('sha256').update(req.file.buffer).digest('hex'), b64: req.file.buffer.toString('base64'), at: Date.now() }));
      res.redirect(`/accounts/${acc.id}/import/${token}`);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message); res.redirect(`/accounts/${accId}/import`);
    }
  });

  const mappingFrom = async (table: string[][], q: Record<string, unknown>): Promise<Mapping> => {
    const hdr = table[0]!.map((h) => h.trim().toLowerCase());
    if (FIELDS.some((f) => typeof q[`m_${f}`] === 'string')) return Object.fromEntries(FIELDS.map((f) => { const n = Number(q[`m_${f}`]); return [f, Number.isInteger(n) && n >= 0 && n < hdr.length ? n : -1]; })) as Mapping;
    const saved = (await pool.query('select mapping from import_mappings order by created_at desc')).rows.find((r) => JSON.stringify(r.mapping.header) === JSON.stringify(hdr));
    return saved ? saved.mapping.map : detectMapping(hdr);
  };

  app.get('/accounts/:id/import/:token', needAdmin, async (req, res) => {
    const accId = String(req.params.id), token = String(req.params.token);
    let acc: Account;
    try { acc = await account(pool, accId); } catch (e) { if (!(e instanceof UserError)) throw e; return miss(res); }
    const f = await load(res.locals.me.familyId, accId, token);
    if (!f) { flash(res, 'err', 'That upload has expired. Please upload the file again.'); return void res.redirect(`/accounts/${accId}/import`); }
    const table = readTable(f.buf), m = await mappingFrom(table, req.query), bad = mappingError(m), cats = await loadCats(pool);
    const qb = Number(req.query.m_balance), bcol = typeof req.query.m_balance === 'string' ? (Number.isInteger(qb) && qb >= 0 && qb < table[0]!.length && req.query.m_balance !== '' ? qb : -1) : detectBalance(table[0]!);
    const sel = (fk: FieldKey | 'balance', label: string) => field({ id: `m_${fk}`, label }, html`<select id="m_${fk}" name="m_${fk}"><option value="">Not in my file</option>${table[0]!.map((h, i) => html`<option value="${i}" ${(fk === 'balance' ? bcol : m[fk]) === i ? new Raw('selected') : ''}>${h || `Column ${i + 1}`}</option>`)}</select>`);
    const mapForm = html`<details class="acc" ${bad ? new Raw('open') : ''}><summary>Columns in your file</summary><form method="get" action="/accounts/${accId}/import/${token}"><section class="sect">
${sel('date', 'Date')}${sel('description', 'Description')}${sel('debit', 'Debit (money out)')}${sel('credit', 'Credit (money in)')}${sel('amount', 'Single amount column (negative = money out)')}${sel('reference', 'Reference')}${sel('category', 'Category')}${sel('balance', 'Running balance (to check against your books)')}
<button class="btn sec">Update preview</button></section></form></details>`;
    const back = { back: { href: `/accounts/${accId}/import`, label: 'Upload another file' } };
    if (bad) return void page(res, 'Match your columns', html`${banner('warn', bad)}${mapForm}`, back);
    const plan = await buildPlan(pool, acc, parseRows(table, m), cats);
    const ok = plan.filter((p) => !p.error), pre = ok.filter((p) => !flagged(p)), nDup = (d: Dup) => plan.filter((p) => p.dup === d).length;
    const inn = pre.filter((p) => p.paise! > 0).reduce((s, p) => s + p.paise!, 0), out = pre.filter((p) => p.paise! < 0).reduce((s, p) => s - p.paise!, 0);
    const rows = parseRows(table, m), fb = fileBalances(table, rows, bcol), books = await loadBooks(pool, accId, fb), credit = acc.kind === 'credit' || acc.kind === 'card';
    const rc = reconcile(books, pre.map((p) => p.paise!), fb, credit), kv = (k: string, v: unknown, id = '') => html`<div class="kv"><span>${k}</span><b class="num" ${id ? new Raw(`id="${id}"`) : ''}>${v}</b></div>`;
    const noBal = bcol >= 0 && !fb ? 'Some rows have no running balance, so the file was not compared with your books.' : '';
    const recon = html`<h2>Balance check</h2><div id="recon" data-credit="${credit ? 1 : 0}" data-cur="${books.current}" data-end="${books.atEnd}" data-open="${fb ? rc.openDiff ?? '' : ''}" data-fclose="${fb ? fb.close : ''}">${group([
  kv(credit ? 'Used now' : 'Balance in your books now', formatPaise(rc.current)), kv(credit ? 'Added by the ticked rows' : 'Money in, ticked rows', credit ? formatPaise(rc.out) : formatPaise(rc.inn), credit ? 'r-out' : 'r-in'), ...(credit ? [] : [kv('Money out, ticked rows', formatPaise(rc.out), 'r-out')]),
  kv(credit ? 'Used after import' : 'Balance after import', formatPaise(rc.closing), 'r-close')])}
<p class="hint2" id="r-note">Totals follow the rows ticked below. Nothing is saved until you press Import.${credit ? ' The file’s own balances are not compared for a credit facility.' : ''} ${noBal}</p>
${rc.openDiff !== null ? html`<p class="hint2" id="r-open">${diffWords.open(rc.openDiff)}</p><p class="hint2" id="r-fclose">${diffWords.close(rc.closeDiff!)}</p>` : ''}</div>`;
    const catSel = (id: string, type: string, label: string) => field({ id, label, help: 'Used for rows whose own Category column does not match one of your categories.' },
      html`<select id="${id}" name="${id}"><option value="">Choose a category</option>${cats.list.filter((c) => c.type === type).map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>`);
    const hidden = FIELDS.map((k) => html`<input type="hidden" name="m_${k}" value="${m[k] >= 0 ? m[k] : ''}">`);
    const reuse = (await pool.query('select 1 from import_batches where file_hash = $1 and status = \'done\' limit 1', [f.hash])).rowCount;
    page(res, 'Check before importing', html`${reuse ? banner('warn', 'A file with exactly this content was imported before. Rows that match entries already in your books are flagged below; the likely repeats are not ticked.') : ''}
${banner('good', `${f.fileName}: ${plan.length} rows. ${pre.length} ready to import (${formatPaise(inn)} in, ${formatPaise(out)} out), ${nDup('ref')} already imported, ${nDup('likely')} likely duplicates, ${nDup('amount')} with the same date and amount as an entry you already have, ${plan.filter((p) => p.error).length} with problems.`)}
${mapForm}${recon}
<form method="post" action="/accounts/${accId}/import/${token}"><input type="hidden" name="batch" value="${token}">${hidden}<section class="sect">
${catSel('cat_expense', 'expense', 'Category for money out')}${catSel('cat_income', 'income', 'Category for money in')}
${field({ id: 'save_as', label: 'Remember this column layout as', optional: true, help: 'For example "HDFC statement". Next time the same columns are matched for you.' }, html`<input id="save_as" name="save_as" maxlength="40" autocomplete="off">`)}</section>
<h2>Rows</h2><p class="hint2">Untick a row to leave it out. Rows that are already imported or very likely repeats start unticked: tick one to import it anyway. Rows that only share a date and amount with an existing entry start ticked, because two real purchases can look alike: check them. Nothing is saved until you press Import.</p>
${group(plan.map((p) => html`<div class="lrow"><label class="opt"><input type="checkbox" name="row" value="${p.no}" data-p="${p.paise ?? 0}" ${p.error ? new Raw('disabled') : flagged(p) ? '' : new Raw('checked')}>
<span class="nm">Row ${p.no}${p.error ? '' : html`: ${formatDate(p.date!)} · ${p.desc || '(no description)'} · ${formatPaise(Math.abs(p.paise!))} ${p.paise! < 0 ? 'out' : 'in'}`}${p.dup && flagged(p) ? ' · tick to import anyway' : ''}</span></label>
<div class="t2">${p.error ? html`${chip('Problem', 'red')} ${p.error}` : html`${p.dup === 'ref' ? chip('Already imported', 'warn') : p.dup === 'likely' ? chip('Likely duplicate', 'warn') : p.dup === 'amount' ? chip('Check: same date and amount', 'warn') : ''}${p.repeated ? chip('Repeated in this file', 'navy') : ''}${p.cat ? html` Category: ${p.cat}${p.catId ? '' : ' (not found: pick one below, or the choice above is used)'}` : ''}`}</div>
${p.existing ? html`<div class="t2">Entry already in your books: ${formatDate(p.existing.date)} · ${p.existing.note || '(no note)'}${p.existing.cat ? ` · ${p.existing.cat}` : ''}${p.existing.ref ? ` · ref ${p.existing.ref}` : ''} · ${formatPaise(Math.abs(p.existing.paise))} ${p.existing.paise < 0 ? 'out' : 'in'}</div>` : ''}
${!p.error && !p.catId && !p.cand ? field({ id: `cat_row_${p.no}`, label: `Category for row ${p.no}`, optional: true }, html`<select id="cat_row_${p.no}" name="cat_row_${p.no}"><option value="">Use the choice above</option>${cats.list.filter((c) => c.type === (p.paise! < 0 ? 'expense' : 'income')).map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>`) : ''}
${p.cand ? html`<label class="opt"><input type="checkbox" name="xfer" value="${p.no}"> Record as one transfer with the ${p.paise! < 0 ? 'income' : 'expense'} on ${p.cand.accountName} dated ${formatDate(p.cand.date)}${p.cand.note ? ` (${p.cand.note})` : ''}. That entry is replaced by the transfer.</label>` : ''}</div>`))}
<div class="actions"><a class="btn sec" href="/accounts/${accId}">Cancel</a><button class="btn">Import ticked rows</button></div></form>${RECON_JS}`, { ...back, form: true });
  });

  app.post('/accounts/:id/import/:token', needAdmin, async (req, res) => {
    const accId = String(req.params.id), token = String(req.params.token), b = req.body as Record<string, unknown>;
    const rowCats = new Map<number, string>(Object.entries(b).flatMap(([k, v]) => { const m = /^cat_row_(\d{1,6})$/.exec(k); return m && typeof v === 'string' && v ? [[Number(m[1]), v] as [number, string]] : []; }));
    const list = (v: unknown) => new Set((Array.isArray(v) ? v : v === undefined ? [] : [v]).map(Number).filter((n) => Number.isInteger(n) && n > 1));
    try {
      const f = await load(res.locals.me.familyId, accId, token);
      if (!f) throw new UserError('That upload has expired. Please upload the file again.');
      const table = readTable(f.buf);
      const mapping = Object.fromEntries(FIELDS.map((k) => { const n = Number(b[`m_${k}`]); return [k, b[`m_${k}`] !== '' && Number.isInteger(n) && n >= 0 && n < table[0]!.length ? n : -1]; })) as Mapping;
      const r = await confirmImport(pool, res.locals.me, { batchId: token, accountId: accId, fileName: f.fileName, fileHash: f.hash, table, mapping, chosen: list(b.row), transfers: list(b.xfer),
        defaultExpense: String(b.cat_expense ?? ''), defaultIncome: String(b.cat_income ?? ''), rowCats, saveAs: String(b.save_as ?? '') });
      await rm(path.join(tmp, `${token}.json`), { force: true });
      flash(res, 'ok', `Imported ${r.imported + r.transfers} rows${r.transfers ? ` (${r.transfers} as transfers)` : ''}. ${r.skipped} left out.`);
      res.redirect(`/imports/${token}`);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      res.redirect(/already imported/.test(e.message) ? `/imports/${token}` : `/accounts/${accId}/import/${token}`);
    }
  });

  app.get('/imports', needAdmin, async (_req, res) => {
    const rows = (await pool.query(`select b.id, b.file_name, b.created_at::date::text d, b.rows_imported, b.status, a.name acc from import_batches b join accounts a on a.id = b.account_id order by b.created_at desc limit 100`)).rows;
    page(res, 'Imports', rows.length ? group(rows.map((r) => html`<a class="lrow" href="/imports/${r.id}"><div class="top"><span class="t1">${r.file_name}</span><span class="num">${r.rows_imported} rows</span></div>
<div class="t2">${r.acc} · ${formatDate(r.d)} ${r.status === 'reversed' ? chip('Reversed', 'warn') : ''}</div></a>`)) : empty('No imports yet.', 'Open an account and choose Import entries.', { href: '/accounts', label: 'Accounts' }));
  });

  app.get('/imports/:id', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    const b = UUID_RE.test(id) ? (await pool.query(`select b.*, b.created_at::date::text d, a.name acc, m.name by from import_batches b join accounts a on a.id = b.account_id join members m on m.id = b.created_by where b.id = $1`, [id])).rows[0] : null;
    if (!b) return miss(res, 'import');
    const rows = (await pool.query('select row_no, status, error from import_rows where batch_id = $1 order by row_no', [id])).rows;
    const n = (s: string) => rows.filter((r) => r.status === s).length, kv = (k: string, v: unknown) => html`<div class="kv"><span>${k}</span><b class="num">${v}</b></div>`;
    const problems = rows.filter((r) => r.status === 'skipped_invalid');
    page(res, b.file_name, html`<div class="tags plain">${chip(b.status === 'done' ? 'Imported' : 'Reversed', b.status === 'done' ? 'g' : 'warn')}</div>
${group([kv('Account', b.acc), kv('Imported on', formatDate(b.d)), kv('Imported by', b.by), kv('Rows in the file', b.rows_total), kv('Entries added', n('imported')), kv('Transfers added', n('transfer')),
  kv('Left out: possible duplicates', n('skipped_duplicate')), kv('Left out: unticked', n('skipped_by_user')), kv('Left out: problems', problems.length), kv('Money in', formatPaise(Number(b.money_in_paise))), kv('Money out', formatPaise(Number(b.money_out_paise)))])}
${problems.length ? html`<h2>Rows that could not be imported</h2>${group(problems.map((r) => html`<div class="lrow"><div class="top"><span class="t1">Row ${r.row_no}</span></div><div class="t2">${r.error}</div></div>`))}` : ''}
${b.status === 'reversed' ? html`<p class="hint2">Reversed: ${b.reverse_reason}. The entries stay in the history as voided.</p>`
  : html`<h2>Undo this import</h2><form method="post" action="/imports/${b.id}/reverse"><section class="sect"><p class="hint2">Voids every entry this import added, in one step. Nothing is deleted. Entries you added later are not touched.</p>
${field({ id: 'reason', label: 'Reason' }, html`<input id="reason" name="reason" maxlength="200" required>`)}<button class="btn danger">Reverse this import</button></section></form>`}`, { back: { href: '/imports', label: 'Imports' } });
  });

  app.post('/imports/:id/reverse', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    try { flash(res, 'ok', `Reversed. ${await reverseBatch(pool, res.locals.me, id, String(req.body.reason ?? ''))} entries voided.`); } catch (e) { if (!(e instanceof UserError)) throw e; flash(res, 'err', e.message); }
    res.redirect(`/imports/${UUID_RE.test(id) ? id : ''}`.replace(/\/$/, ''));
  });
}
