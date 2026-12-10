// Final hardening (docs/MASTER_FINAL_HARDENING_PLAN.md): wallet statements, duplicate tiers, per-row categories. Test names start with H-.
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
import { addEntry, addMonths, balances, voidEntry } from '../src/ledger.ts';
import { addRate, createFacility, facilityView } from '../src/facilities.ts';
import { createPolicy, sniffDoc } from '../src/insurance.ts';
import { enableBudget, setAllocation } from '../src/budgets.ts';
import { existsSync, readdirSync } from 'node:fs';
import type { Actor } from '../src/ledger.ts';
import { csvParse, csvWrite, FileError, guard, xlsxRead, xlsxWrite, zip } from '../src/files.ts';
import { buildStatement, render, resolveRange } from '../src/statement.ts';
import { buildPlan, confirmImport, detectBalance, fileBalances, parseBalance, reconcile, detectMapping, loadCats, parseDate, parseMoney, parseRows, readTable, reverseBatch, TEMPLATE } from '../src/importer.ts';
import type { Confirm, Mapping } from '../src/importer.ts';
import { createMember, today } from '../src/people.ts';

const T = today(), M = T.slice(0, 7), PREV = addMonths(M, -1), R = (n: number) => n * 100;
const FY = Number(T.slice(5, 7)) >= 4 ? Number(T.slice(0, 4)) : Number(T.slice(0, 4)) - 1;
const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
let pool: TestDb, server: Server, base: string, bank: string, bank2: string, famB: string, dir: string, expCat: string, incCat: string;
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
const upload = (who: string, acc: string, bytes: Buffer, name = 'st.csv') => { const fd = new FormData(); fd.set('file', new Blob([new Uint8Array(bytes)]), name); return go(who, `/accounts/${acc}/import`, fd); };
const D = (day: number) => `${String(day).padStart(2, '0')}/${M.slice(5)}/${M.slice(0, 4)}`;
const post = async (who: string, url: string, params: URLSearchParams) => { // repeated field names, like a real form with many ticked rows
  const r = await fetch(base + url, { redirect: 'manual', method: 'POST', body: params, headers: { cookie: `sid=${sid[who]}`, 'content-type': 'application/x-www-form-urlencoded' } });
  return { status: r.status, loc: r.headers.get('location') ?? '' };
};

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'h-'));
  pool = await testPool();
  ids.owner = await createMember(pool, 'Owner', true); ids.asha = await createMember(pool, 'Asha', false);
  const mk = async (name: string, kind: string, opening: number) => (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, $2, $3, '2025-01-01') returning id`, [name, kind, opening])).id as string;
  bank = await mk('HDFC', 'bank', R(1000000)); bank2 = await mk('SBI', 'bank', R(50000));
  expCat = (await one(`select id from categories where type = 'expense' and active order by name limit 1`)).id; incCat = (await one(`select id from categories where type = 'income' and active order by name limit 1`)).id;
  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: dir }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  await session('owner', ids.owner, pool.familyId); await session('asha', ids.asha, pool.familyId);
});
after(async () => { server.close(); await pool.end(); rmSync(dir, { recursive: true, force: true }); });

test('H-1 wallets have an owner-only statement: link on both wallet screens, owner name in the file, closing balance equals the wallet balance', async () => {
  const w = (await one(`select id, name from accounts where kind = 'wallet' and member_id = $1`, [ids.asha])) as { id: string; name: string };
  await addEntry(pool, owner(), { type: 'transfer', date: `${M}-01`, amountPaise: R(2000), accountId: bank, toAccountId: w.id, clientId: randomUUID() });
  await addEntry(pool, { memberId: ids.asha!, isAdmin: false }, { type: 'expense', date: `${M}-02`, amountPaise: R(350), accountId: w.id, categoryId: expCat, note: 'Vegetables', clientId: randomUUID() });
  assert.match((await go('owner', `/accounts/${w.id}`)).text, new RegExp(`href="/accounts/${w.id}/statement"`));
  assert.match((await go('owner', '/wallets')).text, new RegExp(`href="/accounts/${w.id}/statement"`));
  const r = await go('owner', `/accounts/${w.id}/statement/download?range=all&format=csv&running=1&notes=1`);
  assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition') ?? '', /asha-wallet-all-history/);
  const rows = csvParse(r.text); assert.ok(rows.flat().includes('Account: Asha wallet (wallet)')); assert.ok(rows.flat().includes('Vegetables'));
  const closing = rows.find((x) => x.includes('Closing balance'))!, owed = (await balances(pool)).get(w.id)!;
  assert.equal(owed, R(2000) - R(350)); assert.ok(closing.some((c) => Number(c) === owed / 100 || c === '1,650.00' || /1,?650/.test(c)), JSON.stringify(closing));
  for (const u of [`/accounts/${w.id}/statement`, `/accounts/${w.id}/statement/download?range=all&format=csv`]) { const m = await go('asha', u); assert.equal(m.status, 403, u); assert.ok(!/Vegetables/.test(m.text), u); } // a member, even on their own wallet, is refused
});

test('H-2 duplicate detection has three tiers and never drops a row without listing it', async () => {
  const d = `${M}-10`, d2 = `${M}-11`;
  const first = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [D(10), 'Milk', '100.00', '', 'UPI-9']]);
  await confirmImport(pool, owner(), conf(first)); // existing entry 1: imported, carries a reference
  await addEntry(pool, owner(), { type: 'expense', date: d, amountPaise: R(100), accountId: bank, categoryId: expCat, note: 'Taxi', clientId: randomUUID() }); // existing entry 2: typed by hand
  await addEntry(pool, owner(), { type: 'expense', date: d2, amountPaise: R(250), accountId: bank, categoryId: expCat, note: 'Auto fare', clientId: randomUUID() });
  const buf = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'],
    [D(10), 'Milk', '100.00', '', 'UPI-9'], [D(10), 'Taxi ride', '100.00', '', ''], [D(10), 'Snacks', '100.00', '', 'UPI-77'], [D(11), 'Cab from station', '250.00', '', 'UPI-80']]);
  const cats = await loadCats(pool), acc = { id: bank, name: 'HDFC', kind: 'bank', status: 'active' };
  const plan = await buildPlan(pool, acc, parseRows(readTable(buf), MAP), cats);
  assert.deepEqual(plan.map((p) => p.dup), ['ref', 'likely', null, 'amount']); // the third is a genuine second purchase: nothing existing is left to match it
  assert.equal(plan[3]!.existing?.note, 'Auto fare'); assert.equal(plan[0]!.existing?.ref, 'UPI-9');
  const up = await upload('owner', bank, buf), pv = (await go('owner', up.loc)).text;
  assert.match(pv, /Already imported/); assert.match(pv, /Likely duplicate/); assert.match(pv, /Check: same date and amount/); assert.match(pv, /Entry already in your books: [^<]*Auto fare/);
  assert.match(pv, /1 already imported, 1 likely duplicates, 1 with the same date and amount/);
  const ticked = [...pv.matchAll(/<input type="checkbox" name="row" value="(\d+)" data-p="-?\d+" (checked)?>/g)].map((m) => [m[1], !!m[2]]);
  assert.deepEqual(ticked, [['2', false], ['3', false], ['4', true], ['5', true]]); // already imported and likely duplicates start unticked; the rest start ticked
  const c = conf(buf, { chosen: new Set([4, 5]) });
  const before = Number((await one(`select count(*) n from transactions where voided_at is null`)).n);
  await confirmImport(pool, owner(), c);
  assert.equal(Number((await one(`select count(*) n from transactions where voided_at is null`)).n), before + 2);
  assert.deepEqual((await pool.query('select row_no, status from import_rows where batch_id = $1 order by row_no', [c.batchId])).rows.map((r) => r.status), ['skipped_duplicate', 'skipped_duplicate', 'imported', 'imported']); // every row is accounted for
  const c2 = conf(buf, { chosen: new Set([2]) }); await confirmImport(pool, owner(), c2); // "import anyway" on a flagged row
  assert.equal(Number((await one(`select count(*) n from transactions where voided_at is null`)).n), before + 3);
  assert.match((await go('owner', `/imports/${c.batchId}`)).text, /Left out: possible duplicates\s*<\/span><b class="num">2</);
});

test('H-3 a category can be chosen for each row that needs one; only the right type is accepted; 5,000 rows fit in one form post', async () => {
  const other = (await one(`select id from categories where type = 'expense' and active and id <> $1 order by name limit 1`, [expCat])).id;
  const buf = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference', 'Category'], [D(20), 'Unknown shop', '12.00', '', 'k1', 'Nothing like this'], [D(20), 'Pay', '', '40.00', 'k2', ''], [D(21), 'Known', '5.00', '', 'k3', (await one('select name from categories where id = $1', [expCat])).name]]);
  const m: Mapping = { ...MAP, category: 5 }, up = await upload('owner', bank, buf), pv = (await go('owner', up.loc + '?m_date=0&m_description=1&m_debit=2&m_credit=3&m_reference=4&m_category=5')).text;
  assert.match(pv, /name="cat_row_2"/); assert.match(pv, /name="cat_row_3"/); assert.ok(!/name="cat_row_4"/.test(pv)); // a row whose file category matched needs no choice
  const income = (await one(`select id from categories where type = 'income' and active order by name desc limit 1`)).id;
  const c = conf(buf, { mapping: m, rowCats: new Map([[2, other], [3, expCat]]) }); // row 3 is money in: an expense category is ignored and the default income category is used
  await confirmImport(pool, owner(), { ...c, defaultIncome: income });
  assert.deepEqual((await pool.query(`select t.note, t.category_id from transactions t where t.import_batch_id = $1 order by t.note`, [c.batchId])).rows.map((r) => [r.note, r.category_id]), [['Known', expCat], ['Pay', income], ['Unknown shop', other]]);
  await assert.rejects(confirmImport(pool, owner(), conf(buf, { mapping: m, defaultExpense: '', defaultIncome: '' })), /Choose a category/);
  // 5,000 rows, all needing a category: one tick and one choice each is 10,000 fields, inside the 12,000 limit, through the real form handler
  const rows = [['Date', 'Description', 'Debit', 'Credit', 'Reference']]; for (let i = 0; i < 5000; i++) rows.push([D(1 + (i % 27)), `Bulk ${i}`, `${1 + (i % 9)}.00`, '', `B-${i}`]);
  const big = csvOf(rows), bigUp = await upload('owner', bank, big), token = bigUp.loc.split('/').pop()!;
  const prev = (await go('owner', bigUp.loc)).text; assert.equal((prev.match(/name="cat_row_\d+"/g) ?? []).length, 5000);
  const p = new URLSearchParams({ batch: token, cat_expense: expCat, cat_income: incCat }); for (const k of ['date', 'description', 'debit', 'credit', 'amount', 'reference', 'category']) p.set(`m_${k}`, String({ date: 0, description: 1, debit: 2, credit: 3, amount: '', reference: 4, category: '' }[k]));
  for (let n = 2; n <= 5001; n++) { p.append('row', String(n)); p.append(`cat_row_${n}`, n % 2 ? other : expCat); }
  const r = await post('owner', `/accounts/${bank}/import/${token}`, p);
  assert.equal(r.status, 302); assert.match(r.loc, /^\/imports\//);
  assert.equal(Number((await one(`select count(*) n from transactions where import_batch_id = $1 and category_id = $2`, [token, other])).n), 2500);
});

test('H-4 Cash Credit: day-by-day use, a rate change inside a custom 45-day cycle, a leap year and a backdated draw, against a hand calculation', async () => {
  const bk = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Axis', 'bank', 100000000, '2024-01-01') returning id`)).id as string;
  const f = await createFacility(pool, owner(), { name: 'Leap CC', bank: 'Axis', limit: R(500000), openingUsed: R(100000), ratePct: '10', basis: 'actual', settlement: 'custom', cycleDays: '45', anchor: '2024-02-01', dueDays: '10', start: '2024-02-15', expiry: '', note: '', categoryId: '' });
  const acc = (await one('select account_id from credit_facilities where id = $1', [f])).account_id as string;
  await addRate(pool, owner(), f, '2024-03-01', '12');
  const draw = (date: string, amt: number) => addEntry(pool, owner(), { type: 'transfer', date, amountPaise: amt, accountId: acc, toAccountId: bk, clientId: randomUUID() });
  await draw('2024-03-06', R(50000));
  const period = async () => (await facilityView(pool, f))!.periods.find((p) => p.start === '2024-02-01')!;
  // 15 days (15 to 29 Feb 2024, including the leap day) x 1,00,000 at 10%, 5 days x 1,00,000 at 12%, 11 days x 1,50,000 at 12%, each over 366: 4,08,000 / 366 rupees = 111,475.41 paise
  assert.equal((await period()).estimate, 111475); assert.deepEqual([(await period()).start, (await period()).end], ['2024-02-01', '2024-03-16']);
  const page = (await go('owner', `/facilities/${f}/days?period=2024-02-01`)).text;
  assert.equal((page.match(/class="kv"><span>\d\d\/\d\d\/2024<\/span>/g) ?? []).length, 31); assert.match(page, /29\/02\/2024<\/span><b class="num ">₹1,00,000\.00 · 10\.00%/); assert.match(page, /06\/03\/2024<\/span><b class="num ">₹1,50,000\.00 · 12\.00%/);
  assert.match(page, /Estimated interest for these 31 days<\/span><b class="num">₹1,114\.75/);
  const before = await count('transactions');
  const late = await draw('2024-03-01', R(20000)); // a backdated draw changes the estimate: +16 days x 20,000 at 12% / 366
  assert.equal((await period()).estimate, 121967); // 4,46,400 / 366 rupees = 121,967.21 paise
  await voidEntry(pool, owner(), late.id, 'wrong entry'); assert.equal((await period()).estimate, 111475); // and the void takes it back
  assert.equal(await count('transactions'), before + 1); // looking at estimates posts nothing; only the draw itself was a transaction
  assert.equal((await go('asha', `/facilities/${f}/days?period=2024-02-01`)).status, 403);
});

test('H-8 insurance documents: only a real PDF, JPEG or PNG by its first bytes; polyglots and renamed files are neutralised on the way out; owner only', async () => {
  const id = await createPolicy(pool, owner(), { name: 'Doc test', provider: 'Star', kind: 'health', kindLabel: '', policyNumber: 'X1', coverage: R(500000), premium: R(24000), frequency: 'yearly', savings: '', start: '2026-01-15', expiry: '', maturity: '', nextDue: T, expectedMaturity: null, nominee: '', note: '', members: [], categoryId: '', remind: false });
  const up = (name: string, bytes: Buffer, who = 'owner') => { const fd = new FormData(); fd.set('doc', new Blob([new Uint8Array(bytes)]), name); return go(who, `/insurance/${id}/docs`, fd); };
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  // refused: wrong type under a right-looking name, markup first, a script that only mentions %PDF- later, archives, SVG, GIF, empty
  for (const [name, bytes] of [['a.pdf', Buffer.from('<html><script>alert(1)</script>')], ['b.pdf', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')], ['c.pdf', Buffer.from('<script>x</script>%PDF-1.4')], ['d.png', Buffer.from('PK\u0003\u0004zipped')], ['e.jpg', Buffer.from('GIF89a....')], ['f.pdf', Buffer.alloc(0)], ['g.pdf', Buffer.from(' %PDF-1.4 leading space')]] as [string, Buffer][])
    assert.match((await up(name, bytes)).flash, /PDF, JPEG or PNG|Choose|document/i, name);
  assert.ok(!existsSync(path.join(dir, 'policy')) || readdirSync(path.join(dir, 'policy')).length === 0); assert.equal(Number((await one('select count(*) n from insurance_documents where policy_id = $1', [id])).n), 0); // nothing refused was stored
  // accepted by its header, then served so that a browser cannot run it: attachment, its real type, nosniff, a sandboxing policy, never cached
  const poly = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('<html><script>alert(document.cookie)</script></html>')]); // a PDF that is also HTML, named as HTML
  for (const [name, bytes, type, ext] of [['invoice.html', poly, 'application/pdf', 'pdf'], ['photo.php.jpg', Buffer.concat([JPG, Buffer.from('<?php system($_GET[1]); ?>')]), 'image/jpeg', 'jpg'], ['x.svg', Buffer.concat([PNG, Buffer.from('<svg onload=alert(1)>')]), 'image/png', 'png'], ['..\\..\\boot.ini.pdf', Buffer.from('%PDF-1.7 /JS (app.alert(1)) /OpenAction'), 'application/pdf', 'pdf']] as [string, Buffer, string, string][]) {
    assert.match((await up(name, bytes)).flash, /Document added/, name);
    const d = await one('select id, stored_name, original_name, content_type from insurance_documents where policy_id = $1 and original_name = $2', [id, (await one('select original_name from insurance_documents where policy_id = $1 order by created_at desc limit 1', [id])).original_name]);
    assert.match(d.stored_name, new RegExp(`^[0-9a-f-]{36}\\.${ext}$`)); assert.equal(d.content_type, type); assert.doesNotMatch(d.original_name, /[\/\\<>:]/);
    const r = await go('owner', `/insurance/${id}/docs/${d.id}`);
    assert.equal(r.headers.get('content-type'), type); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.match(r.headers.get('content-disposition') ?? '', /^attachment; filename="[\w. -]+"$/);
    assert.match(r.headers.get('content-security-policy') ?? '', /sandbox/); assert.match(r.headers.get('cache-control') ?? '', /no-store/); assert.deepEqual(r.buf, bytes); // stored bytes are served exactly, with no content rewriting
    assert.equal((await go('asha', `/insurance/${id}/docs/${d.id}`)).status, 403);
  }
  assert.ok(readdirSync(path.join(dir, 'policy')).every((f) => /^[0-9a-f-]{36}\.(pdf|jpg|png)$/.test(f))); // nothing in the folder keeps a user-chosen name or extension
  assert.equal(sniffDoc(Buffer.from('%PDF')), null); assert.equal(sniffDoc(PNG.subarray(0, 7)), null);
  assert.equal((await go('owner', `/insurance/${id}/docs/..%2F..%2Fetc%2Fpasswd`)).status, 404);
});

test('H-9 reconciliation evidence: after an import, a partial import, a transfer match, a reversal, a backdated import and a void, every balance equals opening plus its ledger and the four budget checks are zero', async () => {
  const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
  const cat = (await one(`select id from categories where type = 'expense' and active order by name limit 1`)).id as string;
  await enableBudget(pool, owner(), M); await setAllocation(pool, owner(), { categoryId: cat, effectiveMonth: M, basePaise: R(5000), carry: 'reset' });
  const evidence: Record<string, unknown>[] = [];
  const check = async (step: string) => {
    const want = new Map((await pool.query(`select a.id, a.opening_balance_paise + coalesce(sum(e.amount_paise) filter (where t.voided_at is null), 0) b from accounts a left join ledger_entries e on e.account_id = a.id left join transactions t on t.id = e.transaction_id group by a.id`)).rows.map((r) => [r.id as string, Number(r.b)]));
    const got = await balances(pool); const accounts: Record<string, number> = {};
    for (const [id, b] of want) { assert.equal(got.get(id), b, `${step}: balance of ${id}`); if ([bank, bank2].includes(id)) accounts[id === bank ? 'HDFC' : 'SBI'] = b; }
    const lines = Number((await one(`select count(*) n from transactions t where t.voided_at is null and t.type <> 'transfer' and not exists (select 1 from ledger_entries e where e.transaction_id = t.id)`)).n); assert.equal(lines, 0, `${step}: every counted entry has a ledger line`);
    const unbalanced = (await pool.query(`select t.id from transactions t join ledger_entries e on e.transaction_id = t.id where t.type = 'transfer' and t.voided_at is null group by t.id having sum(e.amount_paise) <> 0`)).rowCount; assert.equal(unbalanced, 0, `${step}: every transfer nets to zero`);
    const budget = Object.values((await pool.query(RECONCILE)).rows[0]).map(Number); assert.deepEqual(budget, [0, 0, 0, 0], `${step}: budget_reconcile.sql`);
    evidence.push({ step, accounts, budget_reconcile: budget, transfers_net_zero: true });
  };
  const prevDmy = (d: number) => `${String(d).padStart(2, '0')}/${PREV.slice(5)}/${PREV.slice(0, 4)}`;
  await check('start');
  const f1 = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [D(3), 'Rent share', '1200.00', '', 'Z1'], [D(4), 'Interest', '', '35.50', 'Z2'], [D(4), 'Grocer', '640.25', '', 'Z3']]), c1 = conf(f1);
  await confirmImport(pool, owner(), c1); await check('import of 3 rows');
  const f2 = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [D(5), 'Fuel', '2000.00', '', 'Y1'], [D(5), 'Skip me', '99.00', '', 'Y2'], [D(6), 'Refund', '', '150.00', 'Y3']]);
  await confirmImport(pool, owner(), conf(f2, { chosen: new Set([2, 4]) })); await check('partial import (one row unticked)');
  const orphan = (await addEntry(pool, owner(), { type: 'income', date: D(7).split('/').reverse().join('-'), amountPaise: R(5000), accountId: bank2, categoryId: incCat, note: 'Received from HDFC', clientId: randomUUID() })).id;
  const f3 = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [D(7), 'To SBI', '5000.00', '', 'X1']]), c3 = conf(f3, { transfers: new Set([2]) });
  const sbiBefore = (await balances(pool)).get(bank2)!;
  await confirmImport(pool, owner(), c3); await check('transfer matched to an existing entry'); assert.equal((await balances(pool)).get(bank2), sbiBefore); // the other account's balance did not move: its income became the transfer's other half
  await reverseBatch(pool, owner(), c3.batchId, 'wrong match'); await check('reversal of the transfer batch'); assert.equal((await one('select voided_at from transactions where id = $1', [orphan])).voided_at, null); // the original income is back
  const f4 = csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference'], [prevDmy(10), 'Old bill', '800.00', '', 'W1'], [prevDmy(11), 'Old income', '', '300.00', 'W2'], [D(1), 'Early this month', '410.00', '', 'W3']]);
  await confirmImport(pool, owner(), conf(f4)); await check('backdated import (last month, and earlier in the budgeted month)');
  const t1 = (await one(`select t.id from transactions t where t.import_batch_id = $1 and t.note = 'Grocer'`, [c1.batchId])).id as string;
  await voidEntry(pool, owner(), t1, 'duplicate'); await check('void of one imported entry');
  await reverseBatch(pool, owner(), c1.batchId, 'undo').then(() => assert.fail('a batch with a hand-voided entry must not be reversed'), (e) => assert.match(String(e.message), /already voided by hand/)); await check('unsafe reversal refused, nothing changed');
  console.log('EVIDENCE ' + JSON.stringify(evidence));
});

test('H-10 the PDF statement shows the largest amounts in full: no cut-off figure in a debit, credit, balance or totals cell', async () => {
  const big = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Big account', 'bank', 99999999999, '2025-01-01') returning id`)).id as string;
  await addEntry(pool, owner(), { type: 'income', date: `${M}-01`, amountPaise: 99999999999, accountId: big, categoryId: incCat, clientId: randomUUID() });
  await addEntry(pool, owner(), { type: 'expense', date: `${M}-02`, amountPaise: 99999999999, accountId: big, categoryId: expCat, clientId: randomUUID() });
  await addEntry(pool, owner(), { type: 'income', date: `${M}-03`, amountPaise: 99999999999, accountId: big, categoryId: incCat, clientId: randomUUID() });
  const s = await buildStatement(pool, owner(), big, resolveRange('all', '', '')), pdf = (render(s, 'pdf', { running: true, notes: true }).body as Buffer).toString('latin1');
  for (const full of ['9,99,99,999.99', '1,99,99,99,999.98']) assert.ok(pdf.includes(full), `${full} is in the PDF`); // totals and closing are whole
  assert.ok(!/[0-9]~/.test(pdf), 'no figure ends in ~');
});

// ---- follow-up: opening and closing balance check in the import preview (spec CR-10) ----
const pv = (t: string, id: string) => new RegExp(`id="${id}">([^<]*)<`).exec(t)?.[1];
const txCount = async () => Number((await one(`select count(*) n from transactions`)).n);
const mkAcc = async (name: string, kind: string, opening: number) => (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, $2, $3, '2025-01-01') returning id`, [name, kind, opening])).id as string;

test('H-11 balance helpers: running-balance cells, newest-first files, rows without a balance, ticked and unticked rows', () => {
  assert.equal(parseBalance('1,25,000.50'), 12500050); assert.equal(parseBalance('250.00 Cr'), 25000); assert.equal(parseBalance('250.00 Dr'), -25000); assert.equal(parseBalance(''), null); assert.equal(parseBalance('abc'), null);
  assert.equal(detectBalance(['Date', 'Narration', 'Closing Balance']), 2); assert.equal(detectBalance(['Date', 'Amount']), -1);
  const hdr = ['Date', 'Description', 'Debit', 'Credit', 'Reference', 'Balance'];
  const asc = [hdr, [D(5), 'Rent', '1000.00', '', '', '9000.00'], [D(6), 'Pay', '', '2500.00', '', '11500.00'], [D(7), 'Shop', '300.00', '', '', '11200.00']];
  const rows = parseRows(asc, MAP);
  assert.deepEqual(fileBalances(asc, rows, 5), { open: 10000_00, close: 11200_00, from: `${M}-05`, to: `${M}-07` });
  const desc = [hdr, asc[3]!, asc[2]!, asc[1]!]; // newest first
  assert.deepEqual(fileBalances(desc, parseRows(desc, MAP), 5), { open: 10000_00, close: 11200_00, from: `${M}-05`, to: `${M}-07` });
  const hole = [hdr, asc[1]!, [D(6), 'Pay', '', '2500.00', '', ''], asc[3]!];
  assert.equal(fileBalances(hole, parseRows(hole, MAP), 5), null); assert.equal(fileBalances(asc, rows, -1), null);
  const f = fileBalances(asc, rows, 5)!, books = { current: 10000_00, before: 10000_00, atEnd: 10000_00 };
  const all = reconcile(books, [-1000_00, 2500_00, -300_00], f, false);
  assert.deepEqual([all.inn, all.out, all.closing, all.openDiff, all.closeDiff], [2500_00, 1300_00, 11200_00, 0, 0]);
  const some = reconcile(books, [2500_00], f, false); // two rows unticked: the books will not reach the file's closing figure
  assert.deepEqual([some.inn, some.out, some.closing, some.closeDiff], [2500_00, 0, 12500_00, -1300_00]);
  const cc = reconcile({ current: -20000_00, before: -20000_00, atEnd: -20000_00 }, [-500_00], f, true); // credit facility: shown as amount used, file not compared
  assert.deepEqual([cc.current, cc.closing, cc.out, cc.openDiff, cc.closeDiff], [20000_00, 20500_00, 500_00, null, null]);
});

test('H-12 the preview shows balance, ticked totals and the file comparison, and writes nothing', async () => {
  const acc = await mkAcc('Recon Bank', 'bank', R(10000));
  const hdr = ['Date', 'Description', 'Debit', 'Credit', 'Reference', 'Balance'];
  const file = (close: string) => csvOf([hdr, [D(5), 'Rent', '1000.00', '', 'R-1', '9000.00'], [D(6), 'Pay', '', '2500.00', 'R-2', '11500.00'], [D(7), 'Shop', '300.00', '', 'R-3', close]]);
  const t0 = await txCount();
  let t = (await go('owner', (await upload('owner', acc, file('11200.00'))).loc)).text;
  assert.deepEqual([pv(t, 'r-in'), pv(t, 'r-out'), pv(t, 'r-close')], ['₹2,500.00', '₹1,300.00', '₹11,200.00']);
  assert.match(t, /Balance in your books now<\/span><b class="num" >?₹10,000\.00/); assert.match(t, /opening balance: matches your books/); assert.match(t, /closing balance: matches your books/);
  assert.match(t, /data-p="-100000"/); assert.match(t, /<script>\(function\(\)\{var r=document\.getElementById\('recon'\)/); // the live version is only an enhancement of the same numbers
  t = (await go('owner', (await upload('owner', acc, file('11250.00'))).loc)).text; // the file disagrees with the books by 50.00
  assert.match(t, /closing balance: the file is ₹50\.00 higher than your books/);
  assert.equal(await txCount(), t0, 'previews write nothing');
  // an entry already in the books: that row starts unticked and the totals follow the default ticks; the books already hold it, so the closing comparison still matches
  await addEntry(pool, owner(), { type: 'expense', date: `${M}-07`, amountPaise: R(300), accountId: acc, categoryId: expCat, note: 'Shop', clientId: randomUUID() });
  t = (await go('owner', (await upload('owner', acc, file('11200.00'))).loc)).text;
  assert.deepEqual([pv(t, 'r-in'), pv(t, 'r-out'), pv(t, 'r-close')], ['₹2,500.00', '₹1,000.00', '₹11,200.00']); // 9,700 now, +2,500, -1,000
  assert.match(t, /closing balance: matches your books/); assert.match(t, /opening balance: matches your books/);
  // a file without a balance column: no comparison, no error
  t = (await go('owner', (await upload('owner', acc, csvOf([hdr.slice(0, 5), [D(5), 'Rent', '1000.00', '', 'R-1']]))).loc)).text;
  assert.ok(!/id="r-fclose"/.test(t)); assert.equal(pv(t, 'r-out'), '₹1,000.00'); // the books hold only the Shop entry, so the Rent row is ticked
});

test('H-13 a credit facility shows the amount used and never compares the file', async () => {
  const cc = await mkAcc('Recon CC', 'credit', -R(20000));
  const t = (await go('owner', (await upload('owner', cc, csvOf([['Date', 'Description', 'Debit', 'Credit', 'Reference', 'Balance'], [D(5), 'Fuel', '500.00', '', 'C-1', '20500.00'], [D(6), 'Refund', '', '100.00', 'C-2', '20400.00']]))).loc)).text;
  assert.match(t, /Used now<\/span><b class="num" >?₹20,000\.00/); assert.equal(pv(t, 'r-out'), '₹500.00'); assert.equal(pv(t, 'r-close'), '₹20,500.00'); // the money-in row is refused, so it is not counted
  assert.match(t, /not compared for a credit facility/); assert.ok(!/id="r-fclose"/.test(t));
});

// ---- follow-up: facility due-date reminder ----
test('H-14 facility reminder: owner only, private, once per due date, never touches the ledger', async () => {
  const f = await createFacility(pool, owner(), { name: 'Reminder CC', bank: 'Axis', limit: R(500000), openingUsed: R(100000), ratePct: '10', basis: 'actual', settlement: 'monthly', cycleDays: '', anchor: '', dueDays: '10', start: `${addMonths(M, -2)}-01`, expiry: '', note: '', categoryId: '' });
  const v = (await facilityView(pool, f))!, due = v.nextDue!.date;
  const ledger = async () => JSON.stringify([await count('transactions'), await count('ledger_entries'), [...(await balances(pool)).entries()]]);
  const before = await ledger(), remCount = async () => Number((await one(`select count(*) n from reminders where name like 'Interest due: Reminder CC%'`)).n);
  const page = (await go('owner', `/facilities/${f}`)).text;
  assert.match(page, /Remind me before the due date/); assert.match(page, new RegExp(`action="/facilities/${f}/remind"`));
  assert.equal((await go('asha', `/facilities/${f}`)).status, 403); assert.equal((await go('asha', `/facilities/${f}/remind`, {})).status, 403); assert.equal(await remCount(), 0); // a member cannot see or press it
  const r = await go('owner', `/facilities/${f}/remind`, {});
  assert.equal(r.status, 302); assert.match(r.flash, /Reminder set for/);
  const row = await one(`select * from reminders where name like 'Interest due: Reminder CC%'`);
  assert.deepEqual([row.frequency, row.share_scope, row.amount_paise, row.start_date.toISOString?.().slice(0, 10) ?? String(row.start_date).slice(0, 10), row.created_by], ['once', 'private', null, due, ids.owner]);
  await go('owner', `/facilities/${f}/remind`, {}); await go('owner', `/facilities/${f}/remind`, {}); // second and third press, and a double tap
  assert.equal(await remCount(), 1, 'no duplicate reminders');
  const after = (await go('owner', `/facilities/${f}`)).text;
  assert.match(after, new RegExp(`A private reminder is set for ${due.slice(8)}/${due.slice(5, 7)}/${due.slice(0, 4)}`)); assert.ok(!/Remind me before the due date/.test(after));
  assert.equal(await ledger(), before, 'a reminder never posts money');
  assert.ok(!(await go('asha', '/reminders')).text.includes('Reminder CC'), 'private to the owner');
});
