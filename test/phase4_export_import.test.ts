// Phase 4 (docs/PHASES_2_TO_5_PLAN.md): statement export and bank import. Test names start with the acceptance id.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { realFetch, testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, addMonths, balances, dashboard } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { csvParse, csvWrite, FileError, guard, xlsxRead, xlsxWrite, zip } from '../src/files.ts';
import { buildStatement, render, resolveRange } from '../src/statement.ts';
import { buildPlan, confirmImport, detectMapping, loadCats, parseDate, parseMoney, parseRows, readTable, reverseBatch, TEMPLATE } from '../src/importer.ts';
import type { Confirm, Mapping } from '../src/importer.ts';
import { createMember, today } from '../src/people.ts';

const T = today(), M = T.slice(0, 7), PREV = addMonths(M, -1), R = (n: number) => n * 100;
const FY = Number(T.slice(5, 7)) >= 4 ? Number(T.slice(0, 4)) : Number(T.slice(0, 4)) - 1;
const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
let pool: TestDb, server: Server, base: string, bank: string, bank2: string, cc: string, famB: string, dir: string, expCat: string, incCat: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {};
const owner = (): Actor => ({ memberId: ids.owner!, isAdmin: true });
const asha = (): Actor => ({ memberId: ids.asha!, isAdmin: false });
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const count = async (t: string) => Number((await pool.owner.query(`select count(*) n from ${t}`)).rows[0].n);
const exceptions = async () => Object.values((await pool.query(RECONCILE)).rows[0]).map(Number);
const go = async (who: string, url: string, body?: Record<string, string> | FormData) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body instanceof FormData ? body : body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body && !(body instanceof FormData) ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  const fl = /flash=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
  return { status: r.status, buf: Buffer.from(await r.arrayBuffer()), flash: fl ? decodeURIComponent(fl) : '', headers: r.headers, loc: r.headers.get('location') ?? '' , get text() { return this.buf.toString('utf8'); } };
};
const session = async (name: string, memberId: string, family: string) => {
  const u = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${name}@x.test`, family])).rows[0].id;
  await pool.owner.query('update members set user_id = $1 where id = $2', [u, memberId]);
  sid[name] = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[name]!), u, family]);
};
const exp = (date: string, paise: number, acc = bank, note = '') => addEntry(pool, owner(), { type: 'expense', date, amountPaise: paise, accountId: acc, categoryId: expCat, note, clientId: randomUUID() });
const inc = (date: string, paise: number, acc = bank, note = '') => addEntry(pool, owner(), { type: 'income', date, amountPaise: paise, accountId: acc, categoryId: incCat, note, clientId: randomUUID() });
const csvOf = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(',')).join('\r\n') + '\r\n');
const MAP: Mapping = { date: 0, description: 1, debit: 2, credit: 3, amount: -1, reference: 4, category: -1 };
const conf = (buf: Buffer, o: Partial<Confirm> & { chosen?: Set<number> } = {}): Confirm => {
  const table = readTable(buf);
  return { batchId: randomUUID(), accountId: bank, fileName: 'st.csv', fileHash: createHash('sha256').update(buf).digest('hex'), table, mapping: MAP, chosen: new Set(table.slice(1).map((_, i) => i + 2)),
    transfers: new Set(), defaultExpense: expCat, defaultIncome: incCat, ...o };
};
const bal = async (a = bank) => (await balances(pool)).get(a)!;
const upload = (who: string, acc: string, bytes: Buffer, name = 'st.csv') => { const fd = new FormData(); fd.set('file', new Blob([new Uint8Array(bytes)]), name); return go(who, `/accounts/${acc}/import`, fd); };

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'p4-'));
  pool = await testPool();
  ids.owner = await createMember(pool, 'Owner', true); ids.asha = await createMember(pool, 'Asha', false);
  const mk = async (name: string, kind: string, opening: number) => (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, $2, $3, '2025-01-01') returning id`, [name, kind, opening])).id as string;
  bank = await mk('HDFC', 'bank', R(1000000)); bank2 = await mk('SBI', 'bank', R(50000)); cc = await mk('Axis CC', 'credit', -R(20000));
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [ids.asha, bank]);
  expCat = (await one(`select id from categories where type = 'expense' and active order by name limit 1`)).id; incCat = (await one(`select id from categories where type = 'income' and active order by name limit 1`)).id;
  famB = (await pool.owner.query(`insert into families (name) values ('Other family') returning id`)).rows[0].id as string;
  await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [famB]);
  ids.bob = await createMember(pool.inFamily(famB), 'Bob', true);
  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: dir }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  await session('owner', ids.owner, pool.familyId); await session('asha', ids.asha, pool.familyId); await session('bob', ids.bob, famB);
  await exp(`${FY - 1}-12-10`, R(700)); await exp(`${FY}-05-10`, R(1000)); await inc(`${PREV}-15`, R(5000), bank, 'Rent =cmd|calc'); await exp(`${M}-02`, 12550, bank, '+SUM(A1)'); await exp(`${M}-03`, R(40), bank, '@x');
  await exp(`${M}-04`, R(90), bank, '-1+1'); await inc(`${M}-05`, R(800), bank, 'Refund'); await exp(`${M}-06`, R(300), cc, 'Card spend');
});
after(async () => { server.close(); await pool.end(); rmSync(dir, { recursive: true, force: true }); });

test('P4-01 CSV, XLSX and PDF open and their totals match, for every range', async () => {
  const days = (await one(`select 1`)) && 0; assert.equal(days, 0);
  for (const key of ['this_month', 'last_month', 'fy', 'all'] as const) {
    const r = resolveRange(key, '', ''), s = await buildStatement(pool, owner(), bank, r);
    assert.equal(s.opening + s.credit - s.debit, s.closing, key);
    for (const row of s.rows) assert.ok((!r.from || row.date >= r.from) && (!r.to || row.date <= r.to));
    const csv = csvParse(render(s, 'csv', { running: true, notes: true }).body as string);
    const head = csv.findIndex((x) => x[0] === 'Date'), tot = csv.find((x) => x[4] === 'Totals')!;
    assert.equal(csv.length - head - 1, s.rows.length + 3); // opening, entries, totals, closing
    assert.equal(tot[5], (s.debit / 100).toFixed(2)); assert.equal(tot[6], (s.credit / 100).toFixed(2));
    const x = xlsxRead(render(s, 'xlsx', { running: true, notes: true }).body as Buffer);
    assert.equal(x.find((y) => y[4] === 'Totals')![5], (s.debit / 100).toFixed(2));
    const pdf = (render(s, 'pdf', { running: true, notes: true }).body as Buffer).toString('latin1');
    assert.ok(pdf.startsWith('%PDF-1.4') && pdf.trimEnd().endsWith('%%EOF') && pdf.includes('Closing balance'));
    assert.equal(pdf.slice(Number(/startxref\n(\d+)/.exec(pdf)![1])).startsWith('xref'), true); // the cross-reference table is where the file says it is
  }
  assert.equal((await buildStatement(pool, owner(), bank, resolveRange('all', '', ''))).closing, await bal());
  assert.deepEqual(resolveRange('custom', `${M}-02`, `${M}-04`), { from: `${M}-02`, to: `${M}-04`, label: 'Custom' }); // inclusive
  const c = await buildStatement(pool, owner(), bank, resolveRange('custom', `${M}-02`, `${M}-04`));
  assert.deepEqual(c.rows.map((r) => r.date), [`${M}-02`, `${M}-03`, `${M}-04`]);
  assert.throws(() => resolveRange('custom', `${M}-05`, `${M}-02`), /after the end/);
  assert.deepEqual([resolveRange('fy', '', '', '2027-02-10').from, resolveRange('fy', '', '', '2027-04-01').from, resolveRange('fy', '', '', '2027-04-01').label], ['2026-04-01', '2027-04-01', 'FY 2027-28']);
  for (const f of ['csv', 'xlsx', 'pdf']) { const r = await go('owner', `/accounts/${bank}/statement/download?range=all&format=${f}&running=1&notes=1`); assert.equal(r.status, 200, f); assert.ok(r.buf.length > 100); }
  assert.ok((await count('export_audit')) >= 3);
  const a = await one('select format, row_count, range_label from export_audit order by created_at desc limit 1'); assert.equal(a.format, 'pdf'); assert.ok(a.row_count > 0);
});

test('P4-02 members (even with view access) and forged account ids are denied', async () => {
  for (const u of [`/accounts/${bank}/statement`, `/accounts/${bank}/statement/download?range=all&format=csv`, `/accounts/${bank}/import`, '/imports', '/import/template.csv']) assert.equal((await go('asha', u)).status, 403, u);
  await assert.rejects(buildStatement(pool, asha(), bank, resolveRange('all', '', '')), /Only the owner/);
  const n = await count('export_audit');
  const forged = await go('bob', `/accounts/${bank}/statement/download?range=all&format=csv`); // another family's account id: nothing leaks, nothing audited
  assert.equal(forged.status, 302); assert.match(forged.flash, /Account not found/);
  assert.equal((await go('owner', `/accounts/${randomUUID()}/statement/download?range=all&format=csv`)).status, 302);
  assert.equal((await go('bob', `/accounts/${bank}/statement`)).status, 404);
  assert.equal(await count('export_audit'), n);
  await assert.rejects(buildStatement(pool.inFamily(famB), { memberId: ids.bob!, isAdmin: true }, bank, resolveRange('all', '', '')), /Account not found/);
});

test('P4-03 opening, debits, credits, closing and running balance reconcile, including a CC account', async () => {
  const s = await buildStatement(pool, owner(), bank, resolveRange('all', '', ''));
  let run = s.opening; for (const r of s.rows) { run += r.credit - r.debit; assert.equal(r.balance, run); }
  assert.equal(run, s.closing);
  const m = await buildStatement(pool, owner(), bank, resolveRange('this_month', '', ''));
  const before = Number((await one(`select coalesce(sum(e.amount_paise), 0) s from ledger_entries e join transactions t on t.id = e.transaction_id where e.account_id = $1 and t.voided_at is null and t.txn_date < $2`, [bank, `${M}-01`])).s);
  assert.equal(m.opening, R(1000000) + before); // the opening row carries everything before the range
  const c = await buildStatement(pool, owner(), cc, resolveRange('all', '', ''));
  assert.deepEqual([c.opening, c.debit, c.credit, c.closing], [-R(20000), R(300), 0, -R(20300)]); // utilization went up by a debit
  const csv = csvParse(render(c, 'csv', { running: true, notes: false }).body as string);
  assert.match(csv.map((r) => r[0]).join('\n'), /amount used goes up/);
  assert.equal(csv.at(-1)![7], '20300.00'); // shown as amount used (Dr), positive
  assert.equal(csv.find((r) => r[0] === 'Date')![7], 'Balance used (Dr)');
});

test('P4-04 optional columns can be left out, and voided entries never appear', async () => {
  const s = await buildStatement(pool, owner(), bank, resolveRange('all', '', ''));
  const plain = csvParse(render(s, 'csv', { running: false, notes: false }).body as string).find((r) => r[0] === 'Date')!;
  assert.deepEqual(plain, ['Date', 'Transaction ID', 'Type', 'Category', 'Description', 'Debit', 'Credit', 'Recorded by']);
  assert.equal(csvParse(render(s, 'csv', { running: true, notes: true }).body as string).find((r) => r[0] === 'Date')!.length, 10);
  const v = (await exp(`${M}-07`, R(11), bank, 'to be voided')).id;
  assert.ok((await buildStatement(pool, owner(), bank, resolveRange('all', '', ''))).rows.some((r) => r.id === v));
  await pool.query(`update transactions set voided_at = now(), voided_by = $2 where id = $1`, [v, ids.owner]);
  const after = await buildStatement(pool, owner(), bank, resolveRange('all', '', ''));
  assert.ok(!after.rows.some((r) => r.id === v)); assert.equal(after.closing, await bal());
});

test('P4-05 spreadsheet formulas are neutralised, file names are safe, and nothing is cached', async () => {
  assert.deepEqual(['=1+1', '+1', '-1', '@a', '\tx', 'ok', '=HYPERLINK("x")'].map(guard), ["'=1+1", "'+1", "'-1", "'@a", "' x", 'ok', `'=HYPERLINK("x")`]);
  const s = await buildStatement(pool, owner(), bank, resolveRange('all', '', ''));
  const csv = render(s, 'csv', { running: true, notes: true }).body as string;
  for (const bad of ["Rent =cmd|calc", '+SUM(A1)', '@x', '-1+1']) assert.ok(csv.includes(bad)); // text kept
  const cell = csvParse(csv).flat().filter((c) => /^(\+SUM|@x|-1\+1|'\+SUM|'@x|'-1\+1)/.test(c));
  assert.deepEqual(cell.sort(), ["'+SUM(A1)", "'-1+1", "'@x"].sort()); // every risky note starts with an apostrophe
  assert.ok(xlsxRead(render(s, 'xlsx', { running: true, notes: true }).body as Buffer).flat().includes("'+SUM(A1)"));
  const odd = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, 'bank', 0, '2025-01-01') returning id`, ['../Evil;"name\r\nX-Injected: 1'])).id;
  const r = await go('owner', `/accounts/${odd}/statement/download?range=all&format=csv`);
  assert.match(r.headers.get('content-disposition') ?? '', /^attachment; filename="[a-z0-9-]+\.csv"$/);
  assert.match(r.headers.get('cache-control') ?? '', /no-store/); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('x-injected'), null);
});

test('P4-06 the template, mapped CSV and XLSX are read exactly, and bad rows are named', async () => {
  const t = readTable(Buffer.from(TEMPLATE)), rows = parseRows(t, detectMapping(t[0]!));
  assert.deepEqual(rows.map((r) => [r.no, r.date, r.paise, r.error]), [[2, '2026-04-15', -125050, null], [3, '2026-04-16', 5000000, null]]);
  assert.deepEqual(detectMapping(['Txn Date', 'Narration', 'Withdrawal Amt.', 'Deposit Amt.', 'Chq/Ref No.']), { date: 0, description: 1, debit: 2, credit: 3, amount: -1, reference: 4, category: -1 });
  assert.deepEqual([parseDate('05/12/2026'), parseDate('2026-12-05'), parseDate('05-12-2026'), parseDate('45000'), parseDate('31/02/2026'), parseDate('5 Dec')], ['2026-12-05', '2026-12-05', '2026-12-05', '2023-03-15', null, null]);
  assert.deepEqual(['1,25,000.50', '₹ 1250', 'INR 5.5', '0.07', ''].map(parseMoney), [12500050, 125000, 550, 7, null]);
  for (const bad of ['1.234', '12.5.1', 'abc', '1e3']) assert.throws(() => parseMoney(bad), /Use an amount/);
  const sheet = readTable(csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], ['01/05/2026', 'ok', '10.00', '', 'a'], ['32/05/2026', 'bad date', '10', '', ''], ['01/05/2026', 'both', '5', '5', ''], ['01/05/2026', 'none', '', '', ''], ['01/05/2026', 'neg', '-5', '', '']]));
  assert.deepEqual(parseRows(sheet, MAP).map((r) => [r.no, r.error]), [[2, null], [3, 'The date is missing or not DD/MM/YYYY.'], [4, 'Both Debit and Credit are filled.'], [5, 'There is no amount.'], [6, 'Debit and Credit must not be negative.']]);
  const x = readTable(xlsxWrite([['Date', 'Description', 'Debit', 'Credit', 'Reference'], ['07/05/2026', 'Milk', 4050, '', 'u1']]));
  assert.deepEqual(parseRows(x, MAP).map((r) => [r.date, r.paise, r.desc]), [['2026-05-07', -4050, 'Milk']]);
  const single = parseRows(readTable(csvOf([['Date', 'Narration', 'Amount'], ['01/05/2026', 'Fuel', '-500'], ['02/05/2026', 'Refund', '100.25']])), { ...detectMapping(['Date', 'Narration', 'Amount']) });
  assert.deepEqual(single.map((r) => r.paise), [-50000, 10025]);
  assert.deepEqual(csvParse('a,"b,c","d ""q"" e"\r\n"x\ny",2,3\r\n'), [['a', 'b,c', 'd "q" e'], ['x\ny', '2', '3']]);
});

test('P4-07 a preview writes nothing to the database', async () => {
  const buf = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [`01/${M.slice(5)}/${M.slice(0, 4)}`, 'Preview only', '10.00', '', 'p1']]);
  const tables = ['transactions', 'ledger_entries', 'import_batches', 'import_rows', 'import_mappings'], before = await Promise.all(tables.map(count));
  const up = await upload('owner', bank, buf);
  assert.equal(up.status, 302); assert.match(up.loc, new RegExp(`^/accounts/${bank}/import/[0-9a-f-]{36}$`));
  const pv = await go('owner', up.loc);
  assert.equal(pv.status, 200); assert.match(pv.text, /Preview only/); assert.match(pv.text, /Import ticked rows/);
  await go('owner', up.loc + '?m_date=0&m_description=1&m_debit=2&m_credit=3'); // changing columns is still a preview
  assert.deepEqual(await Promise.all(tables.map(count)), before);
});

test('P4-08 a retry or double confirm imports once, duplicates are flagged, repeated lines are kept', async () => {
  const d = `${M}-10`, dmy = `10/${M.slice(5)}/${M.slice(0, 4)}`;
  const buf = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [dmy, 'Tea', '20.00', '', 'r1'], [dmy, 'Tea', '20.00', '', 'r2'], [dmy, 'Bonus', '', '300.00', 'r3']]);
  const cats = await loadCats(pool), acc = { id: bank, name: 'HDFC', kind: 'bank', status: 'active' };
  const plan = await buildPlan(pool, acc, parseRows(readTable(buf), MAP), cats);
  assert.deepEqual(plan.map((p) => [p.dup, p.repeated]), [[false, true], [false, true], [false, false]]); // two identical lines are not duplicates of each other
  const c = conf(buf), b0 = await bal();
  const res = await Promise.allSettled([confirmImport(pool, owner(), c), confirmImport(pool, owner(), c), confirmImport(pool, owner(), c)]);
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  for (const r of res) if (r.status === 'rejected') assert.match(String(r.reason.message), /already imported/);
  assert.equal(await bal(), b0 - R(40) + R(300)); assert.equal((await one('select count(*)::int n from transactions where import_batch_id = $1', [c.batchId])).n, 3);
  assert.deepEqual((await pool.query('select row_no, status from import_rows where batch_id = $1 order by row_no', [c.batchId])).rows.map((r) => r.status), ['imported', 'imported', 'imported']);
  const again = await buildPlan(pool, acc, parseRows(readTable(buf), MAP), cats); // the same file again: everything is already in the books
  assert.deepEqual(again.map((p) => p.dup), [true, true, true]);
  const c2 = conf(buf, { chosen: new Set([2]) }); // the owner can still tick a duplicate on purpose
  await confirmImport(pool, owner(), c2); assert.equal(await bal(), b0 - R(40) + R(300) - R(20));
  assert.equal((await one(`select count(*)::int n from transactions where txn_date = $1 and note = 'Tea' and voided_at is null`, [d])).n, 3);
});

test('P4-09 an opposite entry on another account is proposed as one transfer; a confirmed pair becomes one transfer, unmatched rows stay separate', async () => {
  const day = `${M}-12`, dmy = (n: number) => `${String(n).padStart(2, '0')}/${M.slice(5)}/${M.slice(0, 4)}`;
  const orphan = (await inc(day, R(5000), bank2, 'Received from HDFC')).id;
  const buf = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [dmy(13), 'To SBI', '5000.00', '', 'x1'], [dmy(13), 'Electricity', '1234.00', '', 'x2']]);
  const cats = await loadCats(pool), plan = await buildPlan(pool, { id: bank, name: 'HDFC', kind: 'bank', status: 'active' }, parseRows(readTable(buf), MAP), cats);
  assert.equal(plan[0]!.cand?.txnId, orphan); assert.equal(plan[1]!.cand, null);
  const [a0, b0] = [await bal(bank), await bal(bank2)];
  const unconfirmed = conf(buf, { chosen: new Set([3]) }); // only the second row, no pairing
  await confirmImport(pool, owner(), unconfirmed); assert.equal(await bal(bank2), b0); // the other account was not touched
  const c = conf(buf, { chosen: new Set([2]), transfers: new Set([2]) });
  const r = await confirmImport(pool, owner(), c);
  assert.deepEqual([r.transfers, r.imported], [1, 0]);
  const t = await one(`select id, type from transactions where import_batch_id = $1`, [c.batchId]); assert.equal(t.type, 'transfer');
  assert.deepEqual((await pool.query('select account_id, amount_paise::int a from ledger_entries where transaction_id = $1 order by amount_paise', [t.id])).rows.map((x) => [x.account_id, x.a]), [[bank, -R(5000)], [bank2, R(5000)]]);
  assert.equal(await bal(bank), a0 - R(1234) - R(5000)); assert.equal(await bal(bank2), b0); // income replaced by the transfer: the same ₹5,000 arrives, once
  assert.equal((await one('select voided_at is not null v from transactions where id = $1', [orphan])).v, true);
  assert.equal((await dashboard(pool, owner(), M)).income >= 0, true);
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
  // reversing brings the replaced entry back
  assert.equal(await reverseBatch(pool, owner(), c.batchId, 'wrong pairing'), 1);
  assert.equal((await one('select voided_at is null v from transactions where id = $1', [orphan])).v, true); assert.equal(await bal(bank2), b0); assert.equal(await bal(bank), a0 - R(1234)); // both back where they were
});

test('P4-10 every chosen row is written together, and a failure part way leaves nothing behind', async () => {
  const dmy = `15/${M.slice(5)}/${M.slice(0, 4)}`;
  const buf = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [dmy, 'A', '1.00', '', 'f1'], [dmy, 'B', '2.00', '', 'f2'], [dmy, 'C', '3.00', '', 'f3'], [dmy, 'D', '', '4.00', 'f4']]);
  const tables = ['transactions', 'ledger_entries', 'import_batches', 'import_rows'], before = await Promise.all(tables.map(count)), b0 = await bal();
  const c = conf(buf);
  await assert.rejects(confirmImport(pool, owner(), c, { afterRow: (i) => { if (i === 2) throw new Error('disk full'); } }), /disk full/);
  assert.deepEqual(await Promise.all(tables.map(count)), before); assert.equal(await bal(), b0);
  const ok = await confirmImport(pool, owner(), { ...c }); assert.deepEqual([ok.imported, ok.skipped], [4, 0]); // the same batch id works now: nothing was left half-written
  assert.equal(await bal(), b0 - 600 + 400); assert.equal((await one('select rows_imported, money_in_paise::int i, money_out_paise::int o from import_batches where id = $1', [c.batchId])).o, 600);
  await assert.rejects(confirmImport(pool, owner(), conf(buf, { chosen: new Set() })), /at least one row/);
  await assert.rejects(confirmImport(pool, owner(), conf(buf, { defaultExpense: '', defaultIncome: '' })), /Choose a category/);
  await assert.rejects(confirmImport(pool, asha(), conf(buf)), /Only the owner/);
  const credit = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [`15/${M.slice(5)}/${M.slice(0, 4)}`, 'Pay in', '', '4.00', 'c1']]);
  await assert.rejects(confirmImport(pool, owner(), conf(credit, { accountId: cc })), /at least one row/); // money into a facility is a repayment, never an import row
  assert.match((await buildPlan(pool, { id: cc, name: 'CC', kind: 'credit', status: 'active' }, parseRows(readTable(credit), MAP), await loadCats(pool)))[0]!.error!, /repayment/);
  const w = (await one(`select id from accounts where kind = 'wallet' limit 1`)).id;
  await assert.rejects(confirmImport(pool, owner(), conf(buf, { accountId: w })), /Wallets cannot/);
});

test('P4-11 a reversal voids every row of the batch with a reason, and is refused when a row was voided by hand', async () => {
  const dmy = `16/${M.slice(5)}/${M.slice(0, 4)}`;
  const buf = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [dmy, 'R1', '7.00', '', 'v1'], [dmy, 'R2', '8.00', '', 'v2']]);
  const later = (await exp(`${M}-17`, R(3), bank, 'added after the import')).id;
  const c = conf(buf), b0 = await bal(); await confirmImport(pool, owner(), c);
  await assert.rejects(reverseBatch(pool, owner(), c.batchId, '  '), /Give a reason/);
  await assert.rejects(reverseBatch(pool, asha(), c.batchId, 'x'), /Only the owner/);
  const first = (await one('select transaction_id from import_rows where batch_id = $1 and row_no = 3', [c.batchId])).transaction_id;
  await pool.query(`update transactions set voided_at = now(), voided_by = $2 where id = $1`, [first, ids.owner]);
  await assert.rejects(reverseBatch(pool, owner(), c.batchId, 'oops'), /rows 3\)/); // names the row and changes nothing
  assert.equal((await one('select status from import_batches where id = $1', [c.batchId])).status, 'done'); assert.equal((await one(`select count(*)::int n from transactions where import_batch_id = $1 and voided_at is null`, [c.batchId])).n, 1);
  await pool.query('update transactions set voided_at = null, voided_by = null where id = $1', [first]);
  assert.equal(await reverseBatch(pool, owner(), c.batchId, 'wrong month'), 2);
  const v = await one(`select count(*)::int n, min(void_reason) r from transactions where import_batch_id = $1 and voided_at is not null`, [c.batchId]); assert.deepEqual([v.n, v.r], [2, 'Import reversed: wrong month']);
  assert.equal(await bal(), b0); assert.equal((await one('select voided_at is null v from transactions where id = $1', [later])).v, true); // later entries untouched
  const b = await one('select status, reverse_reason, reversed_by from import_batches where id = $1', [c.batchId]); assert.deepEqual([b.status, b.reverse_reason, b.reversed_by], ['reversed', 'wrong month', ids.owner]);
  await assert.rejects(reverseBatch(pool, owner(), c.batchId, 'again'), /already reversed/);
  assert.match((await go('owner', `/imports/${c.batchId}`)).text, /Reversed/);
});

test('P4-12 a backdated import changes the past month and balances correctly, and the budget checks stay at zero', async () => {
  const old = addMonths(M, -3), dmy = `05/${old.slice(5)}/${old.slice(0, 4)}`;
  const [d0, b0] = [await dashboard(pool, owner(), old), await bal()];
  const buf = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [dmy, 'Old bill', '999.00', '', 'b1'], [dmy, 'Old pay', '', '2000.00', 'b2']]);
  const c = conf(buf); await confirmImport(pool, owner(), c);
  const d1 = await dashboard(pool, owner(), old);
  assert.deepEqual([d1.expense - d0.expense, d1.income - d0.income], [R(999), R(2000)]); assert.equal(await bal(), b0 + R(2000) - R(999));
  assert.equal((await buildStatement(pool, owner(), bank, resolveRange('custom', `${old}-01`, `${old}-28`))).rows.filter((r) => r.date === `${old}-05`).length, 2);
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
  await reverseBatch(pool, owner(), c.batchId, 'test'); assert.deepEqual([(await dashboard(pool, owner(), old)).expense, await bal()], [d0.expense, b0]);
});

test('P4-13 oversize files, too many rows, zip bombs and malformed files are refused', async () => {
  const ok = readTable(csvOf([['Date', 'Description', 'Debit', 'Credit'], ['01/05/2026', 'x', '1', '']]));
  assert.equal(ok.length, 2);
  const big = csvOf([['Date', 'Description', 'Debit', 'Credit'], ...Array.from({ length: 5001 }, () => ['01/05/2026', 'x', '1', ''])]);
  assert.throws(() => readTable(big), /more than 5000 rows/);
  assert.equal(readTable(csvOf([['Date', 'Description', 'Debit', 'Credit'], ...Array.from({ length: 5000 }, () => ['01/05/2026', 'x', '1', ''])])).length, 5001);
  assert.throws(() => readTable(Buffer.alloc(5 * 1024 * 1024 + 1, 65)), /larger than 5 MB/);
  assert.throws(() => readTable(Buffer.from('%PDF-1.4 x')), /PDF/); assert.throws(() => readTable(Buffer.from('')), /empty/);
  assert.throws(() => readTable(Buffer.from('Date,Description\r\n"unterminated,1\r\n')), /damaged|quoted/); assert.throws(() => readTable(Buffer.from('Date,Description\r\nab"c,1\r\n')), /quote/);
  assert.throws(() => readTable(Buffer.from('a,b\r\n1,\u0000\r\n')), /CSV text file/);
  // a zip bomb: a tiny part that claims to be, and is, enormous
  const bomb = Buffer.alloc(30 * 1024 * 1024), data = deflateRawSync(bomb);
  const mk = (name: string, raw: Buffer, method: number, usize: number) => { // a hand-made zip with real or false sizes
    const n = Buffer.from(name), h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(method ? 20 : 20, 4); h.writeUInt16LE(method, 8); h.writeUInt32LE(raw.length, 18); h.writeUInt32LE(usize, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(method, 10); c.writeUInt32LE(raw.length, 20); c.writeUInt32LE(usize, 24); c.writeUInt16LE(n.length, 28);
    const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + n.length, 12); e.writeUInt32LE(30 + n.length + raw.length, 16);
    return Buffer.concat([h, n, raw, c, n, e]);
  };
  assert.throws(() => readTable(mk('xl/worksheets/sheet1.xml', data, 8, bomb.length)), /unreasonable size/);
  const small = Buffer.alloc(3 * 1024 * 1024), sd = deflateRawSync(small); // inside the size cap, but a lying header is caught too
  assert.throws(() => readTable(mk('xl/worksheets/sheet1.xml', sd, 8, 1000)), /damaged|unreasonable/);
  assert.throws(() => readTable(zip([['xl/worksheets/sheet1.xml', Buffer.from('<worksheet><sheetData><row><c r="A1"><v>1</v></c></sheetData></worksheet>')]])), /XML does not close/);
  assert.throws(() => readTable(zip([['xl/worksheets/sheet1.xml', Buffer.from('<!DOCTYPE x [<!ENTITY a "aaaa">]><worksheet><sheetData/></worksheet>')]])), /unsafe XML/);
  assert.throws(() => xlsxRead(Buffer.from('PK\u0003\u0004 not a zip')), FileError);
  const o = await upload('owner', bank, Buffer.alloc(5 * 1024 * 1024 + 10, 65)); assert.match(o.flash, /larger than 5 MB/);
  assert.match((await upload('owner', bank, Buffer.from('%PDF-1.4 x'), 'x.csv')).flash, /PDF/);
  assert.match((await upload('owner', bank, Buffer.from('Date,Description\r\n'), 'e.csv')).flash, /no entries/);
  assert.equal(csvWrite([['a']]).startsWith('﻿'), true);
});

test('P4-14 another family cannot see or reverse a batch, a mapping or an uploaded file; every new POST needs the form token', async () => {
  const dmy = `18/${M.slice(5)}/${M.slice(0, 4)}`;
  const buf = csvOf([['Narration', 'Txn Date', 'Withdrawal Amt.', 'Deposit Amt.'], ['Ink', dmy, '5.00', '']]);
  const up = await upload('owner', bank, buf); const token = up.loc.split('/').pop()!;
  const pv = await go('owner', up.loc + '?m_date=1&m_description=0&m_debit=2&m_credit=3'); assert.equal(pv.status, 200);
  assert.equal((await go('bob', up.loc)).status, 404); // the file and the account are not his
  const cat = (await one(`select id from categories where type = 'expense' limit 1`)).id;
  const post = await go('owner', up.loc, { batch: token, m_date: '1', m_description: '0', m_debit: '2', m_credit: '3', m_amount: '', m_reference: '', m_category: '', row: '2', cat_expense: cat, cat_income: '', save_as: 'My bank' });
  assert.equal(post.loc, `/imports/${token}`); assert.match(post.flash, /Imported 1 row/);
  assert.equal((await one('select count(*)::int n from import_mappings')).n, 1);
  const again = await upload('owner', bank, buf); // the saved layout is recognised for the same columns
  assert.match((await go('owner', again.loc)).text, /<option value="1" selected>Txn Date/);
  assert.equal((await go('bob', `/imports/${token}`)).status, 404);
  assert.match((await go('bob', `/imports/${token}/reverse`, { reason: 'no' })).flash, /not found/);
  assert.equal((await one('select status from import_batches where id = $1', [token])).status, 'done');
  await assert.rejects(reverseBatch(pool.inFamily(famB), { memberId: ids.bob!, isAdmin: true }, token, 'x'), /Import not found/);
  assert.equal(Number((await pool.inFamily(famB).query('select count(*) n from import_mappings')).rows[0].n), 0);
  assert.equal(Number((await pool.inFamily(famB).query('select count(*) n from import_batches')).rows[0].n), 0);
  for (const t of ['export_audit', 'import_batches', 'import_rows', 'import_mappings']) assert.equal(Number((await pool.app.query(`select count(*) n from ${t}`)).rows[0].n), 0, `${t} with no family`);
  await assert.rejects(pool.query('update export_audit set row_count = 0'), /permission denied/); await assert.rejects(pool.query('delete from import_rows'), /permission denied/);
  await assert.rejects(pool.query(`insert into import_mappings (family_id, label, mapping, created_by) values ($1, 'x', '{}', $2)`, [famB, ids.owner]), /row-level security|violates/);
  for (const u of [`/accounts/${bank}/import/${token}`, `/imports/${token}/reverse`]) { // no form token: refused
    const r = await realFetch(base + u, { method: 'POST', redirect: 'manual', headers: { cookie: `sid=${sid.owner}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'reason=x' }); assert.equal(r.status, 403, u);
  }
  const fd = new FormData(); fd.set('file', new Blob(['a']), 'a.csv');
  assert.equal((await realFetch(`${base}/accounts/${bank}/import`, { method: 'POST', redirect: 'manual', headers: { cookie: `sid=${sid.owner}` }, body: fd })).status, 403);
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
});
