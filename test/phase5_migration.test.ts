// Phase 5 (docs/PHASES_2_TO_5_PLAN.md): family migration package. Test names start with the acceptance id.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { realFetch, testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashPassword, hashToken, newToken } from '../src/auth.ts';
import { addEntry, balances, voidEntry } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { createFacility } from '../src/facilities.ts';
import type { FacilityIn } from '../src/facilities.ts';
import { createLoan } from '../src/loans.ts';
import { createInvestment, setValue } from '../src/investments.ts';
import { addDocument, createPolicy, payPremium } from '../src/insurance.ts';
import type { PolicyIn } from '../src/insurance.ts';
import { budgetMonth, enableBudget, setAllocation } from '../src/budgets.ts';
import { createReminder } from '../src/reminders.ts';
import { createMember, today } from '../src/people.ts';
import { EXCLUDED, exportPackage, fingerprint, frame, importPackage, LIMITS, packageRecords, PackageError, readPackage, REGISTRY, sealRecords, tableOrder, undeclaredTables, validateManifest } from '../src/migration.ts';
import { resetThrottle } from '../src/migration_screens.ts';

process.env.MAX_FAMILIES_PER_USER = '200'; // the default is 3; many tests import
process.env.HMS_SCRYPT_N = String(2 ** 14); // the real default is 2^17; tests use the smallest accepted value to stay quick
const T = today(), M = T.slice(0, 7), R = (n: number) => n * 100, PW = 'correct horse battery', PASS = 'a long test passphrase';
const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
let pool: TestDb, server: Server, app: any, base: string, dir: string, work: string, bank: string, F2: string, F3: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {};
const owner = (): Actor => ({ memberId: ids.owner!, isAdmin: true });
const one = async (sql: string, p: unknown[] = []) => (await pool.owner.query(sql, p)).rows[0];
const all = async (sql: string, p: unknown[] = []) => (await pool.owner.query(sql, p)).rows;
const go = async (who: string, url: string, body?: Record<string, string | string[]> | FormData) => {
  let b: URLSearchParams | FormData | undefined;
  if (body instanceof FormData) b = body; else if (body) { b = new URLSearchParams(); for (const [k, v] of Object.entries(body)) for (const x of Array.isArray(v) ? v : [v]) b.append(k, x); }
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: b, headers: { cookie: `sid=${sid[who]}`, ...(body && !(body instanceof FormData) ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  const fl = /flash=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
  return { status: r.status, buf: Buffer.from(await r.arrayBuffer()), flash: fl ? decodeURIComponent(fl) : '', headers: r.headers, loc: r.headers.get('location') ?? '', get text() { return this.buf.toString('utf8'); } };
};
const session = async (name: string, userId: string, family: string) => {
  sid[name] = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[name]!), userId, family]);
};
const mkUser = async (email: string, pw: string, family: string) => (await one(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, $2, now(), $3) returning id`, [email, await hashPassword(pw), family])).id as string;
const fin = (o: Partial<FacilityIn> = {}): FacilityIn => ({ name: 'Axis CC', bank: 'Axis', limit: R(500000), openingUsed: R(100000), ratePct: '12', basis: '365', settlement: 'monthly', cycleDays: '', anchor: '', dueDays: '10', start: '2026-01-01', expiry: '', note: '', categoryId: '', ...o });
const pin = (o: Partial<PolicyIn> = {}): PolicyIn => ({ name: 'Star Health', provider: 'Star', kind: 'health', kindLabel: '', policyNumber: 'SH-1', coverage: R(500000), premium: R(24000), frequency: 'yearly', savings: '', start: '2026-01-15', expiry: '', maturity: '', nextDue: T, expectedMaturity: null, nominee: 'Meera', note: '', members: [], categoryId: '', remind: false, ...o });
const out = () => path.join(work, `${randomUUID()}.vpmig`);
const dump = (f: string, pass = PASS) => { const rows: Record<string, Record<string, unknown>[]> = {}; return readPackage(f, pass, { rows: (_i, t, r) => { (rows[t] ??= []).push(...r); } }).then((r) => ({ ...r, tables: rows })); };
const famCount = async () => Number((await one('select count(*) n from families')).n);
const importsCount = async () => Number((await one('select count(*) n from migration_imports')).n);
const files = (d: string) => (existsSync(d) ? readdirSync(d).sort() : []);
const exp = async (familyIds: string[], o: Partial<Parameters<typeof exportPackage>[1]> = {}) => { const f = out(); const r = await exportPackage(pool.app, { userId: ids.u1!, familyIds, passphrase: PASS, receiptsDir: dir, out: f, ...o }); return { ...r, file: f }; };
const imp = (file: string, o: Partial<Parameters<typeof importPackage>[1]> = {}) => importPackage(pool.app, { userId: ids.u1!, file, passphrase: PASS, receiptsDir: dir, tmpDir: path.join(dir, 'migrate-tmp'), ...o });
const newFam = async (id: string) => ({ db: pool.inFamily(id), id });
const snapshot = async (f: string) => JSON.stringify(await Promise.all(['members', 'accounts', 'categories', 'transactions', 'ledger_entries', 'loans', 'investments', 'investment_values', 'insurance_policies', 'insurance_payments', 'budget_periods', 'budget_allocations', 'record_audit', 'reminders'].map((t) => all(`select * from ${t} where family_id = $1 order by id`, [f]).catch(() => all(`select * from ${t} where family_id = $1`, [f])))));

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'p5-')); work = mkdtempSync(path.join(tmpdir(), 'p5w-'));
  pool = await testPool(); const F1 = pool.familyId;
  ids.owner = await createMember(pool, 'Owner', true); ids.asha = await createMember(pool, 'Asha', false);
  ids.u1 = await mkUser('owner@x.test', PW, F1); ids.u2 = await mkUser('asha@x.test', 'whatever it is', F1);
  await pool.owner.query('update members set user_id = $1 where id = $2', [ids.u1, ids.owner]); await pool.owner.query('update members set user_id = $1 where id = $2', [ids.u2, ids.asha]);
  await pool.owner.query(`update families set created_by = $1 where id = $2`, [ids.u1, F1]);
  bank = (await pool.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', $1, '2026-01-01') returning id`, [R(1000000)])).rows[0].id;
  const cash = (await pool.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Home cash', 'cash', 0, '2026-01-01') returning id`)).rows[0].id;
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [ids.asha, bank]);
  const cat = async (t: string) => (await pool.query(`select id from categories where type = $1 and active order by name limit 1`, [t])).rows[0].id as string;
  const [ex, inc, ivc] = [await cat('expense'), await cat('income'), await cat('investment')];
  const receipt = `${randomUUID()}.png`; writeFileSync(path.join(dir, receipt), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('receipt-bytes-' + 'x'.repeat(2000))]));
  const add = (e: Parameters<typeof addEntry>[2]) => addEntry(pool, owner(), e);
  await add({ type: 'expense', date: `${M}-02`, amountPaise: R(500), accountId: bank, categoryId: ex, note: 'with receipt', clientId: randomUUID(), receiptPath: receipt });
  await add({ type: 'income', date: `${M}-03`, amountPaise: R(25000), accountId: bank, categoryId: inc, clientId: randomUUID() });
  await add({ type: 'transfer', date: `${M}-04`, amountPaise: R(2000), accountId: bank, toAccountId: cash, clientId: randomUUID() });
  const loan = await createLoan(pool, owner(), { direction: 'taken', who: 'Uncle', total: R(100000), paidBefore: 0, start: '2026-01-01', end: '', note: 'n' });
  await add({ type: 'loan', subtype: 'repayment', loanId: loan, date: `${M}-05`, amountPaise: R(5000), interestPaise: R(500), accountId: bank, clientId: randomUUID() });
  const inv = await createInvestment(pool, owner(), 'Bank FD', 'fd', ''); await add({ type: 'investment', subtype: 'put_in', investmentId: inv, categoryId: ivc, date: `${M}-06`, amountPaise: R(10000), accountId: bank, clientId: randomUUID() }); await setValue(pool, owner(), inv, R(10500), T);
  await createFacility(pool, owner(), fin());
  const pol = await createPolicy(pool, owner(), pin({ name: 'LIC', kind: 'endowment', premium: R(50000), savings: '30,000' })); await payPremium(pool, owner(), pol, { accountId: bank, paidDate: T });
  await addDocument(pool, owner(), dir, pol, { buffer: Buffer.from('%PDF-1.4 policy document'), originalname: 'policy.pdf' });
  const v = (await add({ type: 'expense', date: `${M}-07`, amountPaise: R(77), accountId: bank, categoryId: ex, note: 'voided one', clientId: randomUUID() })).id; await voidEntry(pool, owner(), v, 'mistake');
  await enableBudget(pool, owner(), M); await setAllocation(pool, owner(), { categoryId: ex, effectiveMonth: M, basePaise: R(5000), carry: 'reset' });
  await createReminder(pool, { memberId: ids.owner!, name: 'Owner', isAdmin: true } as never, { name: 'Rent', frequency: 'monthly', start: '2026-12-20', scope: 'private', clientId: randomUUID() }, T);
  // a second family the same person owns, and a third where they are only a member
  F2 = (await one(`insert into families (name, created_by) values ('Second home', $1) returning id`, [ids.u1])).id; await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [F2]);
  const d2 = pool.inFamily(F2); ids.owner2 = await createMember(d2, 'Owner Two', true); await pool.owner.query('update members set user_id = $1 where id = $2', [ids.u1, ids.owner2]);
  const b2 = (await d2.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Savings 2', 'bank', 500000, '2026-01-01') returning id`)).rows[0].id;
  await addEntry(d2, { memberId: ids.owner2!, isAdmin: true }, { type: 'expense', date: `${M}-02`, amountPaise: R(10), accountId: b2, categoryId: (await d2.query(`select id from categories where type = 'expense' limit 1`)).rows[0].id, clientId: randomUUID() });
  F3 = (await one(`insert into families (name, created_by) values ('Not mine', null) returning id`)).id; const d3 = pool.inFamily(F3); await createMember(d3, 'Boss', true); const m3 = await createMember(d3, 'Me as member', false); await pool.owner.query('update members set user_id = $1 where id = $2', [ids.u1, m3]);
  app = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: dir }); server = app.listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  await session('owner', ids.u1!, F1); await session('asha', ids.u2!, F1);
});
after(async () => { server.close(); await pool.end(); rmSync(dir, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true }); });

test('P5-01 one family is exported and imported, and every reconciliation figure is equal', async () => {
  const x = await exp([pool.familyId]), before = await famCount();
  const r = await imp(x.file);
  assert.equal(await famCount(), before + 1); assert.equal(r.families.length, 1);
  const n = await newFam(r.families[0]!.id);
  const [a, b] = [await fingerprint({ query: (s: string, p?: unknown[]) => pool.query(s, p) } as never), await fingerprint({ query: (s: string, p?: unknown[]) => n.db.query(s, p) } as never)];
  assert.deepEqual(b, a); // the import already refused any difference; this checks it independently
  const bal = async (db: typeof pool) => (await db.query(`select a.name, a.opening_balance_paise + coalesce(sum(e.amount_paise) filter (where t.voided_at is null), 0) b from accounts a left join ledger_entries e on e.account_id = a.id left join transactions t on t.id = e.transaction_id group by a.id order by 1`)).rows.map((r) => [r.name, Number(r.b)]);
  assert.deepEqual(await bal(n.db as never), await bal(pool));
  assert.deepEqual(Object.values((await n.db.query(RECONCILE)).rows[0]).map(Number), [0, 0, 0, 0]);
  const f = await one('select name, source_package_id, source_family_id, created_by from families where id = $1', [n.id]);
  assert.deepEqual([f.name, f.source_package_id, f.source_family_id, f.created_by], ['My Family', x.packageId, pool.familyId, ids.u1]);
  assert.equal(Number((await one('select count(*) n from migration_exports where package_id = $1 and outcome = $2', [x.packageId, 'done'])).n), 1);
  const [sm, dm] = [await budgetMonth(pool, M), await budgetMonth(n.db, M)]; const nid = (v: unknown) => JSON.stringify(v, (k, x) => (/Id$/.test(k) ? undefined : x)); assert.equal(nid(dm), nid(sm)); // budgets with carry; ids differ by design
  assert.ok(sm.state === 'on');
});

test('P5-02 two families of one owner come across in one package, and a subset can be chosen', async () => {
  const x = await exp([pool.familyId, F2]), before = await famCount(), m = (await dump(x.file)).manifest;
  assert.deepEqual(m.families.map((f) => f.name), ['My Family', 'Second home']);
  const r = await imp(x.file, { select: new Set([1]) }); // only the second one
  assert.deepEqual(r.families.map((f) => f.name), ['Second home']); assert.equal(await famCount(), before + 1);
  assert.equal((await one(`select count(*)::int n from accounts where family_id = $1 and name = 'Savings 2'`, [r.families[0]!.id])).n, 1);
  const both = await exp([pool.familyId, F2]), r2 = await imp(both.file);
  assert.equal(r2.families.length, 2); assert.equal(await famCount(), before + 3);
  await assert.rejects(imp((await exp([pool.familyId])).file, { select: new Set([5]) }), /Choose a family/);
});

test('P5-03 a family where you are only a member is not listed, and a forged id is refused', async () => {
  const page = await go('owner', '/migration'); assert.equal(page.status, 200);
  assert.match(page.text, /My Family/); assert.match(page.text, /Second home/); assert.ok(!page.text.includes(`name="family" value="${F3}"`));
  assert.equal((await go('asha', '/migration')).status, 403); // owns nothing
  const before = Number((await one(`select count(*) n from migration_exports where outcome = 'refused'`)).n);
  await assert.rejects(exp([F3]), /only export families you own/);
  await assert.rejects(exp([randomUUID()]), /only export families you own/);
  await assert.rejects(exp([pool.familyId, F3]), /only export families you own/);
  assert.equal(Number((await one(`select count(*) n from migration_exports where outcome = 'refused'`)).n), before + 3);
  resetThrottle();
  const r = await go('owner', '/migration/export', { family: F3, passphrase: PASS, passphrase2: PASS, password: PW }); // through the screen too
  assert.equal(r.status, 302); assert.match(r.flash, /only export families you own/);
  const bad = await go('owner', '/migration/export', { family: pool.familyId, passphrase: PASS, passphrase2: PASS, password: 'wrong' }); assert.match(bad.flash, /password is not right/);
  assert.match((await go('owner', '/migration/export', { family: pool.familyId, passphrase: 'short', passphrase2: 'short', password: PW })).flash, /at least 12/);
  assert.match((await go('owner', '/migration/export', { family: pool.familyId, passphrase: PASS, passphrase2: PASS + 'x', password: PW })).flash, /not the same/);
  assert.match((await go('owner', '/migration/export', { passphrase: PASS, passphrase2: PASS, password: PW })).flash, /Choose at least one family/);
  const ok = await go('owner', '/migration/export', { family: pool.familyId, passphrase: PASS, passphrase2: PASS, password: PW });
  assert.equal(ok.status, 200); assert.match(ok.headers.get('content-disposition') ?? '', /^attachment; filename="veedupay-migration-\d{4}-\d\d-\d\d\.vpmig"$/); assert.match(ok.headers.get('cache-control') ?? '', /no-store/);
  writeFileSync(path.join(work, 'dl.vpmig'), ok.buf); assert.equal((await dump(path.join(work, 'dl.vpmig'))).manifest.families.length, 1);
  assert.deepEqual(files(path.join(dir, 'migrate-tmp')).filter((f) => f.endsWith('.vpmig')), []); // the download left nothing behind
  for (let i = 0; i < 5; i++) await go('owner', '/migration/export', { family: pool.familyId, passphrase: PASS, passphrase2: PASS, password: 'nope' });
  assert.match((await go('owner', '/migration/export', { family: pool.familyId, passphrase: PASS, passphrase2: PASS, password: PW })).flash, /Too many wrong passwords/); resetThrottle();
});

test('P5-04 the importing user becomes the owner of the new family, and the source rows do not change', async () => {
  const before = await snapshot(pool.familyId), x = await exp([pool.familyId]), r = await imp(x.file), id = r.families[0]!.id;
  assert.equal(await snapshot(pool.familyId), before); // byte for byte, every key table
  const me = await one(`select id, user_id, is_admin, active from members where family_id = $1 and user_id = $2`, [id, ids.u1]);
  assert.ok(me.is_admin && me.active); assert.notEqual(me.id, ids.owner); // the exporting owner's row, under a new id
  assert.equal((await one(`select name from members where id = $1`, [me.id])).name, 'Owner');
  assert.equal(Number((await one(`select count(*) n from members where family_id = $1 and is_admin and user_id is not null`, [id])).n), 1);
  assert.deepEqual((await pool.app.query('select family_id from my_families($1) where family_id = $2', [ids.u1, id])).rows.map((r) => r.family_id), [id]);
});

test('P5-05 every id is new, every reference points inside the new family, and no source id or file name is reused', async () => {
  const r = await imp((await exp([pool.familyId])).file), n = r.families[0]!.id;
  for (const t of Object.keys(REGISTRY)) {
    const cols = (await all(`select column_name from information_schema.columns where table_name = $1 and data_type = 'uuid' and column_name <> 'family_id'`, [t])).map((c) => c.column_name as string);
    for (const c of cols) { // a uuid in the new family that also appears anywhere in the source family would be a reused id
      const reused = await one(`select count(*)::int n from ${t} a where a.family_id = $1 and a.${c} is not null and (a.${c} in (select id from members where family_id = $2) or a.${c} in (select id from accounts where family_id = $2) or a.${c} in (select id from transactions where family_id = $2) or a.${c} in (select id from categories where family_id = $2))`, [n, pool.familyId]);
      assert.equal(reused.n, 0, `${t}.${c}`);
    }
  }
  assert.equal(Number((await one(`select count(*) n from transactions a join transactions b on a.client_id = b.client_id and a.family_id = $1 and b.family_id = $2`, [n, pool.familyId])).n), 0);
  const [rs, rn] = [await all(`select receipt_path p from transactions where family_id = $1 and receipt_path is not null`, [pool.familyId]), await all(`select receipt_path p from transactions where family_id = $1 and receipt_path is not null`, [n])];
  assert.equal(rn.length, rs.length); assert.ok(rn.every((x) => !rs.some((y) => y.p === x.p)) && rn.every((x) => existsSync(path.join(dir, x.p)))); // a new name, and the file is really there
  const [ds, dn] = [await all(`select stored_name p from insurance_documents where family_id = $1`, [pool.familyId]), await all(`select stored_name p from insurance_documents where family_id = $1`, [n])];
  assert.ok(dn.length === 1 && ds[0].p !== dn[0].p && readFileSync(path.join(dir, 'policy', dn[0].p), 'utf8') === '%PDF-1.4 policy document');
  assert.equal(readFileSync(path.join(dir, rn[0].p)).length, readFileSync(path.join(dir, rs[0].p)).length);
});

test('P5-06 other members arrive without a login, and get access only after accepting an invitation', async () => {
  const r = await imp((await exp([pool.familyId])).file), n = r.families[0]!.id;
  const rows = await all(`select m.name, m.user_id, m.is_admin from members m where m.family_id = $1 order by m.name`, [n]);
  assert.deepEqual(rows.map((x) => [x.name, x.user_id === null]), [['Asha', true], ['Owner', false]]);
  assert.equal((await all(`select 1 from sessions where family_id = $1`, [n])).length, 0);
  assert.equal((await pool.app.query('select family_id from my_families($1) where family_id = $2', [ids.u2, n])).rowCount, 0); // Asha has no access yet
  assert.equal(r.pendingInvites, 1);
  const inv = await one(`select email, accepted_at, expires_at > now() open, token_hash from invites where family_id = $1`, [n]);
  assert.deepEqual([inv.email, inv.accepted_at, inv.open], ['asha@x.test', null, true]);
  assert.match(inv.token_hash, /^[0-9a-f]{64}$/); // an unemailed token nobody holds: nothing was sent from here
  await pool.app.query('select link_pending($1)', [ids.u2]); // she accepts by verifying the address
  assert.equal((await pool.app.query('select family_id, is_admin from my_families($1) where family_id = $2', [ids.u2, n])).rows[0].is_admin, false);
  assert.equal((await one(`select role from account_access where family_id = $1 and member_id = (select id from members where family_id = $1 and name = 'Asha')`, [n])).role, 'add'); // her access came across
  // a member whose email is the importer's own: refused, naming the member
  const clash = out(); const recs: Buffer[] = []; let m: any;
  for await (const rec of packageRecords((await exp([pool.familyId])).file, PASS)) { if (rec.type === frame.T.manifest) { m = JSON.parse(rec.payload.toString()); m.families[0].people.find((p: { name: string }) => p.name === 'Asha').email = 'owner@x.test'; recs.push(frame.json(frame.T.manifest, m)); } else recs.push(frame.rec(rec.type, rec.payload)); }
  await sealRecords(clash, PASS, m.packageId, recs); const c0 = await famCount();
  await assert.rejects(imp(clash), /Member "Asha" .* your own email/); assert.equal(await famCount(), c0);
});

test('P5-07 the package holds no password, hash, session or token, and the file itself shows nothing readable', async () => {
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ('SESSIONSECRETHASH0001', $1, $2, now() + interval '1 day')`, [ids.u1, pool.familyId]);
  await pool.owner.query(`insert into invites (family_id, email, member_id, token_hash, expires_at, invited_by) values ($3, 'new@x.test', $1, 'INVITESECRETHASH0002', now() + interval '1 day', $2)`, [ids.asha, ids.owner, pool.familyId]);
  const hash = (await one('select password_hash h from users where id = $1', [ids.u1])).h as string;
  const x = await exp([pool.familyId]), plain = JSON.stringify(await dump(x.file)), raw = readFileSync(x.file, 'latin1');
  for (const secret of [hash, hash.split(':')[1]!, 'SESSIONSECRETHASH0001', 'INVITESECRETHASH0002', 'password_hash', 'token_hash']) assert.ok(!plain.includes(secret), secret);
  for (const t of ['users', 'sessions', 'invites', 'email_verifications', 'password_resets', 'email_log']) assert.ok(!(t in (await dump(x.file)).tables), t);
  for (const word of ['HDFC', 'Uncle', 'Star Health', 'transactions', 'asha@x.test', 'VeeduPay']) assert.ok(!raw.includes(word), `${word} readable in the file`);
  assert.deepEqual(Object.keys(EXCLUDED).sort(), ['export_audit', 'invites', 'sessions']);
  await pool.owner.query(`delete from sessions where token_hash = 'SESSIONSECRETHASH0001'`); await pool.owner.query(`delete from invites where token_hash = 'INVITESECRETHASH0002'`);
});

test('P5-08 a wrong passphrase, a flipped byte, a cut file and an unknown version are all refused and write nothing', async () => {
  const x = await exp([pool.familyId]), good = readFileSync(x.file), before = [await famCount(), await importsCount()], tryFile = async (b: Buffer, pass = PASS) => { const f = out(); writeFileSync(f, b); return imp(f, { passphrase: pass }); };
  const same = /Could not open this package/;
  await assert.rejects(tryFile(good, 'not the passphrase'), same);
  for (const at of [good.length - 5, Math.floor(good.length / 2), 14 + 40]) { const b = Buffer.from(good); b[at] = b[at]! ^ 1; await assert.rejects(tryFile(b), same, `byte ${at}`); } // the end (tag), the middle, the header
  await assert.rejects(tryFile(good.subarray(0, good.length - 17)), same); await assert.rejects(tryFile(good.subarray(0, 40)), same); await assert.rejects(tryFile(Buffer.concat([good, Buffer.from('x')])), same);
  await assert.rejects(tryFile(Buffer.from('not a package at all')), /not a VeeduPay migration package/);
  const future = Buffer.from(good), hl = good.readUInt32BE(8), h = JSON.parse(good.subarray(12, 12 + hl).toString()); h.format = 2;
  const hb = Buffer.from(JSON.stringify(h)); const fut = Buffer.concat([good.subarray(0, 8), Buffer.from([0, 0, 0, hb.length]), hb, good.subarray(12 + hl)]);
  await assert.rejects(tryFile(fut), /newer version/); assert.ok(future.length);
  assert.deepEqual([await famCount(), await importsCount()], before);
  assert.equal((await dump(x.file)).manifest.families.length, 1); // and the untouched file still opens
});

test('P5-09 oversize counts, oversize expansion, repeated sections, bad JSON and path-like names are refused', async () => {
  const x = await exp([pool.familyId]), recs: { type: number; payload: Buffer }[] = []; for await (const r of packageRecords(x.file, PASS)) recs.push(r);
  const man = JSON.parse(recs[0]!.payload.toString()), pid = man.packageId as string;
  const build = async (mutate: (m: any, r: Buffer[]) => void) => { const m = JSON.parse(JSON.stringify(man)), r = recs.slice(1).map((x) => frame.rec(x.type, x.payload)); mutate(m, r); const f = out(); await sealRecords(f, PASS, pid, [frame.json(frame.T.manifest, m), ...r]); return f; };
  const before = [await famCount(), await importsCount()];
  await assert.rejects(imp(await build((m) => { m.families[0].tables[0].rows = LIMITS.records + 1; })), /not valid/);
  await assert.rejects(imp(await build((m) => { m.families[0].tables.push({ ...m.families[0].tables[0] }); })), /twice/);
  await assert.rejects(imp(await build((m) => { m.families[0].tables[0].name = 'users'; })), /unknown table/);
  await assert.rejects(imp(await build((m) => { m.sections.push('quantum'); })), /does not know/);
  await assert.rejects(imp(await build((m) => { m.format = 3; })), /unsupported format/);
  await assert.rejects(imp(await build((_m, r) => { r.splice(1, 0, frame.rec(frame.T.rows, Buffer.from('{not json'))); })), /not readable/);
  await assert.rejects(imp(await build((_m, r) => { r.reverse(); })), /manifest|out of order|end/); // sections out of order
  await assert.rejects(imp(await build((_m, r) => { r.splice(0, 0, r[0]!); })), /out of order|repeated|more .* rows/); // a section repeated
  await assert.rejects(imp(await build((_m, r) => { r.pop(); })), /incomplete/);
  const bad = async (patch: (row: any) => void) => { const f = out(), r = [...recs.slice(1)].map((x) => ({ ...x })); for (const x of r) if (x.type === frame.T.rows) { const j = JSON.parse(x.payload.toString()); if (j.t === 'transactions') { patch(j.rows.find((q: any) => q.receipt_path)); x.payload = Buffer.from(JSON.stringify(j)); } } await sealRecords(f, PASS, pid, [recs[0]!, ...r].map((x: { type: number; payload: Buffer }) => frame.rec(x.type, x.payload))); return imp(f); };
  await assert.rejects(bad((row) => { row.receipt_path = '../../etc/passwd'; }), /file name .* not acceptable/);
  await assert.rejects(bad((row) => { row.receipt_path = `${randomUUID()}.exe`; }), /not acceptable/);
  await assert.rejects(bad((row) => { row.surprise_column = 1; }), /does not know the field|do not have the same fields/);
  await assert.rejects(bad((row) => { row.id = 'not-a-uuid'; }), /not an id/);
  const att = (name: string) => build((m, r) => { const i = r.findIndex((b) => b[0] === frame.T.attStart); const j = JSON.parse(r[i]!.subarray(5).toString()); j.name = name; r[i] = frame.json(frame.T.attStart, j); void m; });
  await assert.rejects(imp(await att('../../outside.png')), /not acceptable/); await assert.rejects(imp(await att('sub/dir.png')), /not acceptable/);
  const keep = { ...LIMITS }; try { LIMITS.expanded = 100; await assert.rejects(imp(x.file), /1 GB limit/); LIMITS.expanded = keep.expanded; LIMITS.ratio = -1e4; await assert.rejects(imp(x.file), /expands far more/); LIMITS.ratio = keep.ratio; LIMITS.records = 3; await assert.rejects(imp(x.file), /more records|table entry/); } finally { Object.assign(LIMITS, keep); }
  assert.throws(() => validateManifest({ format: 1 }), PackageError);
  assert.deepEqual([await famCount(), await importsCount()], before);
});

test('P5-10 the same package cannot be imported twice', async () => {
  const x = await exp([pool.familyId, F2]), r = await imp(x.file, { select: new Set([0]) }), before = [await famCount(), await importsCount()];
  await assert.rejects(imp(x.file, { select: new Set([0]) }), /already imported from this package/);
  await assert.rejects(imp(x.file), /already imported from this package/); // asking for both: the first is a replay, so nothing is added
  assert.deepEqual([await famCount(), await importsCount()], before); assert.ok(r.families[0]);
  const second = await imp(x.file, { select: new Set([1]) }); assert.equal(second.families.length, 1); // the other family in it can still come across once
  const raced = await Promise.allSettled([imp((await exp([F2])).file), imp((await exp([F2])).file)]); assert.equal(raced.filter((p) => p.status === 'fulfilled').length, 2); // different packages are different imports
  const same = (await exp([F2])).file, two = await Promise.allSettled([imp(same), imp(same)]);
  assert.equal(two.filter((p) => p.status === 'fulfilled').length, 1); assert.equal(two.filter((p) => p.status === 'rejected').length, 1);
});

test('P5-11 a failure part way leaves no rows and no files', async () => {
  const x = await exp([pool.familyId]), before = [await famCount(), await importsCount(), Number((await one('select count(*) n from transactions')).n), Number((await one('select count(*) n from members')).n)];
  const filesBefore = files(dir).concat(files(path.join(dir, 'policy')));
  for (const table of ['members', 'transactions', 'budget_allocations', 'insurance_payments']) await assert.rejects(imp(x.file, { hooks: { afterRows: (_f, t) => { if (t === table) throw new Error('boom ' + table); } } }), new RegExp('boom ' + table));
  assert.deepEqual([await famCount(), await importsCount(), Number((await one('select count(*) n from transactions')).n), Number((await one('select count(*) n from members')).n)], before);
  assert.deepEqual(files(dir).concat(files(path.join(dir, 'policy'))), filesBefore); assert.deepEqual(files(path.join(dir, 'migrate-tmp')).filter((f) => !f.endsWith('.json') && !f.endsWith('.vpmig')), []);
  assert.equal((await imp(x.file)).families.length, 1); // and the same package imports fine afterwards: the failed tries left no replay marker
});

test('P5-12 balances and history of loans, the credit facility, investments, insurance and budgets reconcile', async () => {
  const r = await imp((await exp([pool.familyId])).file), n = await newFam(r.families[0]!.id);
  const q = async (db: { query: (s: string, p?: unknown[]) => Promise<any> }, sql: string) => (await db.query(sql)).rows;
  const same = async (sql: string) => assert.deepEqual(await q(n.db, sql), await q(pool, sql), sql);
  await same(`select direction, counterparty, total_paise from loans order by 1, 2`);
  await same(`select coalesce(sum(amount_paise - interest_paise), 0) p, coalesce(sum(interest_paise), 0) i from transactions where type = 'loan' and voided_at is null`);
  await same(`select a.name, a.opening_balance_paise + coalesce(sum(e.amount_paise), 0) b from accounts a left join ledger_entries e on e.account_id = a.id left join transactions t on t.id = e.transaction_id and t.voided_at is null where a.kind = 'credit' group by a.id`);
  await same(`select limit_paise, basis, settlement, due_days from credit_facilities`); await same(`select rate_bp from credit_facility_rates order by effective_from`);
  await same(`select i.name, (select value_paise from investment_values v where v.investment_id = i.id order by as_of desc limit 1) v from investments i order by 1`);
  await same(`select p.name, count(x.id) n, coalesce(sum(x.total_paise), 0) s from insurance_policies p left join insurance_payments x on x.policy_id = p.id group by p.id order by 1`);
  await same(`select base_paise, carry_mode from budget_allocations order by effective_month, base_paise`); await same(`select start_month::text s from budget_periods order by 1`);
  assert.deepEqual(Object.values((await n.db.query(RECONCILE)).rows[0]).map(Number), [0, 0, 0, 0]);
  // a changed figure is caught: the same package with an opening balance altered must be refused and write nothing
  const x = await exp([pool.familyId]), recs: Buffer[] = []; let pid = '';
  for await (const rec of packageRecords(x.file, PASS)) { let p = rec.payload; if (rec.type === frame.T.manifest) pid = JSON.parse(p.toString()).packageId; if (rec.type === frame.T.rows) { const j = JSON.parse(p.toString()); if (j.t === 'accounts') { j.rows[0].opening_balance_paise += 100; p = Buffer.from(JSON.stringify(j)); } } recs.push(frame.rec(rec.type, p)); }
  const forged = out(); await sealRecords(forged, PASS, pid, recs); const before = await famCount();
  await assert.rejects(imp(forged), /does not match the original/); assert.equal(await famCount(), before);
});

test('P5-13 voided, closed and audit rows come across as they were', async () => {
  const r = await imp((await exp([pool.familyId])).file), n = r.families[0]!.id;
  const v = await one(`select voided_at is not null v, void_reason, note from transactions where family_id = $1 and note = 'voided one'`, [n]); assert.deepEqual([v.v, v.void_reason], [true, 'mistake']);
  for (const t of ['transactions', 'ledger_entries', 'budget_audit', 'record_audit', 'reminders', 'reminder_occurrences', 'import_batches', 'categories']) assert.equal((await one(`select count(*)::int n from ${t} where family_id = $1`, [n])).n, (await one(`select count(*)::int n from ${t} where family_id = $1`, [pool.familyId])).n, t);
  assert.equal((await one(`select count(*)::int n from transactions where family_id = $1 and voided_at is not null`, [n])).n, (await one(`select count(*)::int n from transactions where family_id = $1 and voided_at is not null`, [pool.familyId])).n);
  assert.equal(Number((await one(`select count(*) n from budget_audit where family_id = $1`, [n])).n) > 0, true);
  assert.equal((await one(`select count(*)::int n from categories where family_id = $1 and name = 'Loan interest'`, [n])).n, 1); // not copied again from the starter list
});

test('P5-14 an export is one consistent snapshot, even with writes going on', async () => {
  const x = await exp([pool.familyId], { hooks: { afterSnapshot: async () => { for (let i = 0; i < 5; i++) await addEntry(pool, owner(), { type: 'expense', date: T, amountPaise: R(1 + i), accountId: bank, categoryId: (await pool.query(`select id from categories where type = 'expense' limit 1`)).rows[0].id, clientId: randomUUID() }); } } });
  const m = (await dump(x.file)).manifest, inPackage = (await dump(x.file)).tables.transactions!.length;
  assert.equal(m.families[0]!.tables.find((t) => t.name === 'transactions')!.rows, inPackage); assert.equal(m.families[0]!.fingerprint.counts && (m.families[0]!.fingerprint.counts as Record<string, number>).transactions, inPackage);
  assert.ok(Number((await one(`select count(*) n from transactions where family_id = $1`, [pool.familyId])).n) >= inPackage + 5); // the five new entries exist, but are not in the package
  const r = await imp(x.file); assert.equal(r.families.length, 1); // and the package is consistent with itself: figures match after import
});

test('P5-15 an owner whose role was removed before the export runs is refused', async () => {
  await pool.owner.query('update members set is_admin = false where id = $1', [ids.owner2]);
  try {
    await assert.rejects(exp([F2]), /only export families you own/);
    assert.equal((await go('owner', '/migration/export', { family: F2, passphrase: PASS, passphrase2: PASS, password: PW })).status, 302);
    assert.equal(files(work).filter((f) => f.endsWith('.vpmig') && statSync(path.join(work, f)).size === 0).length, 0);
  } finally { await pool.owner.query('update members set is_admin = true where id = $1', [ids.owner2]); }
  await pool.owner.query('update members set active = false where id = $1', [ids.owner2]);
  try { await assert.rejects(exp([F2]), /only export families you own/); } finally { await pool.owner.query('update members set active = true where id = $1', [ids.owner2]); }
});

test('P5-16 a large package across many chunks imports, and temporary files are cleaned and expire', async () => {
  const big = []; for (let i = 0; i < 3; i++) { const n = `${randomUUID()}.png`; writeFileSync(path.join(dir, n), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(1_500_000, i + 1)])); big.push(n); }
  const ex = (await pool.query(`select id from categories where type = 'expense' limit 1`)).rows[0].id;
  for (const [i, n] of big.entries()) await addEntry(pool, owner(), { type: 'expense', date: T, amountPaise: R(2 + i), accountId: bank, categoryId: ex, clientId: randomUUID(), receiptPath: n });
  const c = await pool.owner.connect(); try { await c.query('begin'); await c.query(`select set_config('app.family_id', $1, true)`, [pool.familyId]);
    await c.query(`insert into transactions (family_id, type, txn_date, amount_paise, category_id, member_id, client_id, created_by) select $1, 'expense', $2, 100 + g, $3, $4, gen_random_uuid(), $4 from generate_series(1, 2500) g`, [pool.familyId, T, ex, ids.owner]);
    await c.query(`insert into ledger_entries (family_id, transaction_id, account_id, amount_paise) select $1, id, $2, -amount_paise from transactions where family_id = $1 and client_id not in (select client_id from transactions where created_at < now() - interval '1 second') and created_at >= now() - interval '1 minute' and not exists (select 1 from ledger_entries e where e.transaction_id = transactions.id)`, [pool.familyId, bank]);
    await c.query('commit'); } finally { c.release(); }
  const x = await exp([pool.familyId]); assert.ok(statSync(x.file).size > 3_000_000 && x.rows > 2500);
  const r = await imp(x.file); assert.equal(r.families.length, 1); assert.deepEqual(files(path.join(dir, 'migrate-tmp')).filter((f) => !f.includes('.')), []); // the working folder is gone
  const sizes = (await all(`select receipt_path p from transactions where family_id = $1 and receipt_path is not null`, [r.families[0]!.id])).map((q) => readFileSync(path.join(dir, q.p)).length).sort((a, b) => a - b); assert.deepEqual(sizes.slice(-3), [1_500_004, 1_500_004, 1_500_004]);
  // the screen path: an uploaded package waits in a temporary folder and expires after an hour
  const x2 = await exp([pool.familyId]); // the first package was imported above, and a package imports once
  const up = async () => { const fd = new FormData(); fd.set('package', new Blob([new Uint8Array(readFileSync(x2.file))]), 'p.vpmig'); fd.set('passphrase', PASS); return go('owner', '/migration/import', fd); };
  const first = await up(); assert.match(first.loc, /^\/migration\/import\/[0-9a-f-]{36}$/); const tok = first.loc.split('/').pop()!, tmp = path.join(dir, 'migrate-tmp');
  assert.ok(files(tmp).includes(`${tok}.vpmig`) && files(tmp).includes(`${tok}.json`));
  assert.match((await go('owner', first.loc)).text, /Create these families/); assert.equal((await go('asha', first.loc)).status, 403);
  const old = new Date(Date.now() - 2 * 3600_000); for (const f of [`${tok}.vpmig`, `${tok}.json`]) utimesSync(path.join(tmp, f), old, old);
  await up(); assert.ok(!files(tmp).includes(`${tok}.vpmig`) && !files(tmp).includes(`${tok}.json`)); // swept by the next upload
  assert.match((await go('owner', first.loc)).flash, /expired/);
  const fresh = (await up()).loc, before = await famCount(); // confirm: password again, passphrase again
  assert.match((await go('owner', fresh, { family: '0', passphrase: PASS, password: 'wrong' })).flash, /password is not right/);
  assert.match((await go('owner', fresh, { family: '0', passphrase: 'wrong passphrase!', password: PW })).flash, /Could not open/); assert.equal(await famCount(), before);
  const done = await go('owner', fresh, { family: '0', passphrase: PASS, password: PW }); assert.equal(done.loc, '/families', done.flash); assert.match(done.flash, /Created 1 family/); assert.equal(await famCount(), before + 1);
  assert.ok(!files(tmp).some((f) => f.startsWith(fresh.split('/').pop()!))); assert.match((await go('owner', '/families')).text, /My Family/);
  assert.match((await go('owner', fresh, { family: '0', passphrase: PASS, password: PW })).flash, /expired/); // the same page cannot be used twice
  const mp = await go('owner', fresh); assert.equal(mp.status, 302);
});

test('P5-17 there is no merge, replace or delete route, and every route is guarded', async () => {
  const routes: { path: string; methods: string[] }[] = [];
  const walk = (stack: any[], prefix = '') => { for (const l of stack) { if (l.route) routes.push({ path: prefix + l.route.path, methods: Object.keys(l.route.methods).filter((m) => l.route.methods[m]) }); else if (l.handle?.stack) walk(l.handle.stack, prefix); } };
  walk(app.router.stack);
  const mine = routes.filter((r) => /migration/.test(r.path));
  assert.deepEqual(mine.map((r) => `${r.methods.join(',')} ${r.path}`).sort(), ['get /migration', 'get /migration/import/:token', 'post /migration/export', 'post /migration/import', 'post /migration/import/:token'].sort());
  assert.ok(!routes.some((r) => /merge|replace|overwrite|restore/.test(r.path) || r.methods.some((m) => m === 'delete' || m === 'put')));
  const src = readFileSync(new URL('../src/migration.ts', import.meta.url), 'utf8') + readFileSync(new URL('../src/migration_screens.ts', import.meta.url), 'utf8');
  assert.ok(!/\b(update|delete from|truncate)\s+(families|accounts|transactions|ledger_entries|loans|investments|categories)\b/i.test(src), 'no statement changes an existing family table');
  // forms need the token; a signed-out visitor is sent to log in
  const post = (u: string, body: string) => realFetch(base + u, { method: 'POST', redirect: 'manual', headers: { cookie: `sid=${sid.owner}`, 'content-type': 'application/x-www-form-urlencoded' }, body });
  assert.equal((await post('/migration/export', `family=${pool.familyId}&passphrase=${PASS}&passphrase2=${PASS}&password=${PW}`)).status, 403);
  assert.equal((await post(`/migration/import/${randomUUID()}`, 'family=0')).status, 403);
  const fd = new FormData(); fd.set('package', new Blob(['x']), 'p.vpmig'); assert.equal((await realFetch(`${base}/migration/import`, { method: 'POST', redirect: 'manual', headers: { cookie: `sid=${sid.owner}` }, body: fd })).status, 403);
  assert.equal((await realFetch(`${base}/migration`, { redirect: 'manual' })).status, 302);
});

test('VTT-12 M1 a refused upload never reaches the disk, a started one is always cleaned up, and one upload at a time per person', async () => {
  const tmp = path.join(dir, 'migrate-tmp'), leftovers = () => files(tmp).filter((f) => f.endsWith('.vpmig') && !existsSync(path.join(tmp, f.replace(/\.vpmig$/, '.json'))));
  const big = new Uint8Array(3 * 1024 * 1024).fill(7);
  const send = async (sidCookie: string, url: string, tokenKey: string | null) => {
    const fd = new FormData(); fd.set('package', new Blob([big]), 'p.vpmig'); fd.set('passphrase', PASS);
    const { csrfToken } = await import('../src/csrf.ts');
    const u = tokenKey === null ? url : `${url}?_csrf=${encodeURIComponent(csrfToken(tokenKey))}`;
    try { return (await realFetch(base + u, { method: 'POST', redirect: 'manual', headers: { cookie: `sid=${sidCookie}` }, body: fd })).status; } catch { return 0; } // the server may close the connection before the whole body is sent
  };
  const before = leftovers(), allBefore = files(tmp).filter((f) => f.endsWith('.vpmig')).length;
  assert.ok([403, 0].includes(await send(sid.asha!, '/migration/import', sid.asha!)), 'a person who owns no family is refused'); // asha owns nothing
  assert.ok([403, 0].includes(await send(sid.owner!, '/migration/import', null)), 'no token in the address: refused');
  assert.ok([403, 0].includes(await send(sid.owner!, '/migration/import', 'some-other-session-key')), 'wrong token: refused');
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(leftovers(), before); // none of the refused bodies was stored
  // a token that only appears in the body (not the address) is refused before the body is stored too
  const fd = new FormData(); fd.set('_csrf', 'wrong'); fd.set('package', new Blob([big]), 'p.vpmig');
  try { await realFetch(`${base}/migration/import?_csrf=wrong`, { method: 'POST', redirect: 'manual', headers: { cookie: `sid=${sid.owner}` }, body: fd }); } catch { /* connection closed early */ }
  await new Promise((r) => setTimeout(r, 300)); assert.deepEqual(leftovers(), before);
  // one upload at a time: a second upload from the same person is refused while the first is still arriving; the first's partial file goes when it drops
  const { csrfToken } = await import('../src/csrf.ts'), http = await import('node:http'), u = new URL(base);
  const boundary = 'xBOUNDARYx', head = `--${boundary}\r\nContent-Disposition: form-data; name="package"; filename="p.vpmig"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  const slow = http.request({ host: u.hostname, port: u.port, method: 'POST', path: `/migration/import?_csrf=${encodeURIComponent(csrfToken(sid.owner!))}`, headers: { cookie: `sid=${sid.owner}`, 'content-type': `multipart/form-data; boundary=${boundary}`, 'transfer-encoding': 'chunked' } });
  slow.on('error', () => {}); slow.write(head); slow.write(Buffer.alloc(64 * 1024, 1));
  await new Promise((r) => setTimeout(r, 300));
  try {
    assert.equal(files(tmp).filter((f) => f.endsWith('.vpmig')).length, allBefore + 1); // the first upload is being stored
    const second = await send(sid.owner!, '/migration/import', sid.owner!);
    assert.ok([302, 0].includes(second)); // refused with a message (or the connection closed early)
  } finally { slow.destroy(); } // the browser goes away
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(leftovers(), before); // nothing survives
  assert.match((await go('owner', '/migration')).text, /migration\/import\?_csrf=/); // the real page puts the token in the form's address
});

test('P5-18 a version 1 reader refuses future versions and unknown sections, and the compatibility rules are written down', async () => {
  const c = pool.owner;
  assert.deepEqual(await undeclaredTables(c), []); // every table with a family_id is carried over or deliberately excluded
  const order = await tableOrder(c); assert.equal(order.length, Object.keys(REGISTRY).length); assert.ok(order.indexOf('members') < order.indexOf('accounts') && order.indexOf('accounts') < order.indexOf('ledger_entries') && order.indexOf('transactions') < order.indexOf('ledger_entries'));
  await pool.owner.query('create table zz_future (id uuid primary key, family_id uuid not null)');
  try { assert.deepEqual(await undeclaredTables(c), ['zz_future']); } finally { await pool.owner.query('drop table zz_future'); } // a new module that forgets its section is caught here
  assert.throws(() => validateManifest({ format: 2, packageId: randomUUID(), sections: [], families: [] }), /unsupported format/);
  const doc = readFileSync(new URL('../docs/PHASE_5_HANDOVER.md', import.meta.url), 'utf8');
  for (const must of ['Package format version 1', 'section registry', 'unknown mandatory', 'Compatibility']) assert.ok(doc.includes(must), must);
  const h = createHash('sha256').update(await one('select 1 x').then(() => 'ok')).digest('hex'); assert.ok(h);
});

// ---------- final hardening (docs/MASTER_FINAL_HARDENING_PLAN.md): two different email logins in one installation ----------
test('H-5 a different login (second email) imports the package through the screens: it becomes the owner, the source and its members stay untouched, nothing is emailed, a wrong passphrase and a replay write nothing', async () => {
  resetThrottle();
  const PWB = 'bob has his own password';
  const FB = (await one(`insert into families (name) values ('Bob home') returning id`)).id as string; await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [FB]);
  const bobMember = await createMember(pool.inFamily(FB), 'Bob', true);
  ids.bobUser = await mkUser('bob@y.test', PWB, FB); await pool.owner.query('update members set user_id = $1 where id = $2', [ids.bobUser, bobMember]); await pool.owner.query('update families set created_by = $1 where id = $2', [ids.bobUser, FB]);
  await session('bob', ids.bobUser, FB);
  const src = await snapshot(pool.familyId), mails = Number((await one('select count(*) n from email_log')).n), fams = await famCount();
  // the exporter (owner@x.test) downloads the package from the screen, with the second passphrase and their own password
  const dl = await go('owner', '/migration/export', { family: pool.familyId, passphrase: PASS, passphrase2: PASS, password: PW });
  assert.equal(dl.status, 200); assert.match(dl.headers.get('content-disposition') ?? '', /\.vpmig"$/); assert.match(dl.headers.get('cache-control') ?? '', /no-store/);
  const pkg = dl.buf, up = (pass: string, bytes = pkg, who = 'bob') => { const fd = new FormData(); fd.set('package', new Blob([new Uint8Array(bytes)]), 'p.vpmig'); fd.set('passphrase', pass); return go(who, '/migration/import', fd); };
  // a wrong passphrase: refused at the check step, nothing created
  const wrong = await up('not the passphrase at all'); assert.equal(wrong.status, 302); assert.equal(wrong.loc, '/migration'); assert.match(wrong.flash, /Could not open/); assert.equal(await famCount(), fams);
  // the right one: preview, then confirm with passphrase and the importer's OWN password (the exporter's password does not work for the second login)
  const ok = await up(PASS); assert.match(ok.loc, /^\/migration\/import\/[0-9a-f-]{36}$/);
  const preview = await go('bob', ok.loc); assert.equal(preview.status, 200); assert.match(preview.text, /My Family/); assert.match(preview.text, /Nothing has been created yet/);
  assert.equal((await go('owner', ok.loc)).status, 302); // the exporter cannot open Bob's waiting upload
  const bad = await go('bob', ok.loc, { family: '0', passphrase: PASS, password: PW }); assert.match(bad.flash, /password is not right/); assert.equal(await famCount(), fams);
  const done = await go('bob', ok.loc, { family: '0', passphrase: PASS, password: PWB }); assert.equal(done.status, 302); assert.equal(done.loc, '/families'); assert.equal(await famCount(), fams + 1);
  const nf = (await one(`select id, created_by, source_family_id from families where source_family_id = $1 and created_by = $2 order by created_at desc limit 1`, [pool.familyId, ids.bobUser])).id as string;
  const mine = async (u: string) => (await pool.app.query('select family_id, is_admin from my_families($1)', [u])).rows.map((r) => [r.family_id, r.is_admin]);
  assert.ok((await mine(ids.bobUser!)).some((r) => r[0] === nf && r[1] === true)); assert.ok(!(await mine(ids.u1!)).some((r) => r[0] === nf)); // Bob owns the copy; the exporter has no access to it
  assert.ok(!(await mine(ids.bobUser!)).some((r) => r[0] === pool.familyId)); // and Bob still cannot reach the source family
  assert.match((await go('bob', '/families/switch', { id: pool.familyId })).flash, /not a member/);
  assert.equal(await snapshot(pool.familyId), src); // the source is byte for byte as before
  assert.equal(Number((await one('select count(*) n from email_log')).n), mails); // no mail went out
  assert.equal((await all(`select 1 from sessions where family_id = $1`, [nf])).length, 0);
  const asha = await one(`select m.user_id, (select count(*)::int from invites i where i.member_id = m.id and i.email = 'asha@x.test' and i.accepted_at is null) pending from members m where m.family_id = $1 and m.name = 'Asha'`, [nf]);
  assert.deepEqual([asha.user_id, asha.pending], [null, 1]); // Asha exists in the old family with her own login, but in the copy she is only invited
  assert.equal((await pool.app.query('select family_id from my_families($1) where family_id = $2', [ids.u2, nf])).rowCount, 0);
  // the same package again, by the same login: that family is shown as already imported and cannot be picked
  const again = await up(PASS); const prev2 = await go('bob', again.loc); assert.match(prev2.text, /name="family" value="0" disabled/);
  const r2 = await go('bob', again.loc, { family: '0', passphrase: PASS, password: PWB }); assert.match(r2.flash, /already|Choose at least one/); assert.equal(await famCount(), fams + 1);
});

test('H-6 the raw database pool of registerMigration: it is the app role, so family tables show nothing without a family; every statement it runs by itself names only installation-level tables', async () => {
  for (const t of Object.keys(REGISTRY)) assert.equal(Number((await pool.app.query(`select count(*) n from ${t}`)).rows[0].n), 0, `${t} readable without a family`);
  assert.equal((await pool.app.query(`select current_user u, (select rolsuper from pg_roles where rolname = current_user) su`)).rows[0].su, false);
  const screens = readFileSync(new URL('../src/migration_screens.ts', import.meta.url), 'utf8'), engine = readFileSync(new URL('../src/migration.ts', import.meta.url), 'utf8');
  const direct = [...screens.matchAll(/raw\.query\((['`])([\s\S]*?)\1/g), ...engine.matchAll(/\braw\.query\((['`])([\s\S]*?)\1/g)].map((m) => m[2]!);
  assert.ok(direct.length >= 6, 'the scan found the statements');
  const tables = new Set(direct.flatMap((s) => [...s.matchAll(/\b(?:from|join|into|update)\s+([a-z_]+)/gi)].map((m) => m[1]!.toLowerCase())).filter((t) => !['select', 'lateral'].includes(t)));
  for (const t of tables) assert.ok(['users', 'migration_exports', 'migration_imports', 'families'].includes(t), `raw statement touches ${t}`);
  // inside a transaction the engine reads a family only after set_config for an id taken from the caller's own admin list
  assert.match(engine, /my_families\(\$1\) where is_admin/); assert.match(engine, /ids\.filter\(\(i\) => !owned\.has\(i\)\)/); assert.ok(engine.indexOf("set_config('app.family_id'") > engine.indexOf('my_families($1) where is_admin'));
  // attack: the owner of one family asks for another family's id, and a family where they are only a member
  await assert.rejects(exp([F3]), /only export families you own/); await assert.rejects(exp([randomUUID()]), /only export families you own/);
});

test('H-7 package tampering beyond a flipped byte: a dropped last chunk, swapped chunks, a duplicated chunk, header settings outside range, and the 200 MB limit', async () => {
  const exCat = (await pool.query(`select id from categories where type = 'expense' limit 1`)).rows[0].id; // two 1.5 MB receipts make the package span several 1 MB chunks, whatever ran before
  for (let i = 0; i < 2; i++) { const n = `${randomUUID()}.png`; writeFileSync(path.join(dir, n), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(1_500_000, i + 7)])); await addEntry(pool, owner(), { type: 'expense', date: T, amountPaise: R(3 + i), accountId: bank, categoryId: exCat, clientId: randomUUID(), receiptPath: n }); }
  const x = await exp([pool.familyId]), good = readFileSync(x.file), hl = good.readUInt32BE(8), start = 12 + hl;
  const chunks: [number, number][] = []; for (let p = start; p < good.length;) { const n = good.readUInt32BE(p); chunks.push([p, p + 4 + n + 16]); p += 4 + n + 16; }
  assert.ok(chunks.length >= 3, `package has ${chunks.length} chunks`);
  const same = /Could not open this package/, tryFile = (b: Buffer) => { const f = out(); writeFileSync(f, b); return imp(f); }, cut = (i: number) => good.subarray(...chunks[i]!), head = good.subarray(0, start);
  const before = [await famCount(), await importsCount()];
  await assert.rejects(tryFile(Buffer.concat([head, ...chunks.slice(0, -1).map((_, i) => cut(i))])), same); // last chunk dropped: the new last chunk was not sealed as final
  await assert.rejects(tryFile(Buffer.concat([head, cut(1), cut(0), ...chunks.slice(2).map((_, i) => cut(i + 2))])), same); // first two chunks swapped
  await assert.rejects(tryFile(Buffer.concat([head, cut(0), cut(0), ...chunks.slice(1).map((_, i) => cut(i + 1))])), same); // one chunk repeated
  await assert.rejects(tryFile(Buffer.concat([head, cut(0), ...chunks.slice(2).map((_, i) => cut(i + 2))])), same); // one chunk removed
  const withHeader = (edit: (h: Record<string, unknown>) => void) => { const h = JSON.parse(good.subarray(12, start).toString()); edit(h); const hb = Buffer.from(JSON.stringify(h)); return Buffer.concat([good.subarray(0, 8), Buffer.from([0, 0, 0, hb.length]), hb, good.subarray(start)]); };
  await assert.rejects(tryFile(withHeader((h) => { h.n = 2 ** 10; })), /settings this version does not accept/); // a weak key cost is refused outright
  await assert.rejects(tryFile(withHeader((h) => { h.n = 2 ** 21; })), /settings this version does not accept/); // an enormous one too (memory)
  await assert.rejects(tryFile(withHeader((h) => { h.n = 2 ** 15; })), same); // an allowed value that is not the one used: wrong key
  await assert.rejects(tryFile(withHeader((h) => { h.packageId = randomUUID(); })), same); // the package id is part of what is authenticated
  const big = out(); writeFileSync(big, good.subarray(0, 8)); const fs = await import('node:fs'); fs.truncateSync(big, LIMITS.file + 1); // a sparse file one byte over 200 MB, refused before anything is read
  await assert.rejects(imp(big), /larger than the 200 MB limit/);
  const exact = out(); fs.writeFileSync(exact, good.subarray(0, 8)); fs.truncateSync(exact, LIMITS.file); await assert.rejects(imp(exact), /not a VeeduPay migration package|Could not open/); // exactly 200 MB passes the size gate and then fails as a package
  assert.deepEqual([await famCount(), await importsCount()], before); assert.equal((await dump(x.file)).manifest.families.length, 1);
});
