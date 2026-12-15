import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Db, Pool } from './db.ts';
import { budgetMonth } from './budgets.ts';
import { settings } from './limits.ts';
import { UserError } from './ledger.ts';

// Phase 5: move a family to another installation. One encrypted file (.vpmig), written and read with node:crypto only: no ZIP, so no archive extraction,
// no paths to traverse and no expansion to bomb. Every limit below is a counter on the stream. Nothing is merged, replaced or deleted: an import always
// creates NEW families with NEW ids.

export class PackageError extends UserError {}
const BAD = 'Could not open this package. Check the passphrase, and that the file is complete and unchanged.';
const MB = 1024 * 1024;
export const CHUNK = MB;
export const LIMITS = { file: 200 * MB, expanded: 1024 * MB, ratio: 20, records: 500_000, record: 16 * MB, attachment: 6 * MB, families: 50, rowBatch: 500 };
export const FORMAT = 1;
export const MIN_PASSPHRASE = 12;
const MAGIC = Buffer.from('VPMIG\x01\x00\x00', 'latin1');
const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, o: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
// One key derivation at a time: each needs about 128 MB of native memory at N = 2^17 (measured), so two at once could push a 512 MB container over its limit.
let kdfQueue: Promise<unknown> = Promise.resolve();
const kdf = (pass: string, salt: Buffer, n: number): Promise<Buffer> => {
  const run = kdfQueue.then(() => scryptAsync(pass.normalize('NFKC'), salt, 32, { N: n, r: 8, p: 1, maxmem: 160 * MB }));
  kdfQueue = run.catch(() => {});
  return run;
};
// The package says how hard its passphrase is to check. A crafted one must not make the server use more memory than it has (about 128 MB at 2^17).
export const MAX_N = 2 ** 17;
export const SCRYPT_N = () => { const n = Number(process.env.HMS_SCRYPT_N); return Number.isInteger(n) && n >= 2 ** 14 && n <= MAX_N && (n & (n - 1)) === 0 ? n : MAX_N; };

// ---------- the section registry: every table that belongs to a family is named here, or in EXCLUDED with the reason ----------
export const REGISTRY: Record<string, string> = {
  members: 'people', categories: 'categories',
  accounts: 'accounts', account_access: 'accounts', credit_facilities: 'accounts', credit_facility_rates: 'accounts',
  loans: 'loans_investments', investments: 'loans_investments', investment_values: 'loans_investments',
  import_batches: 'imports', import_mappings: 'imports', import_rows: 'imports',
  transactions: 'ledger', ledger_entries: 'ledger', credit_facility_charges: 'ledger', allowance_rules: 'allowances', allowance_confirmations: 'allowances', cash_counts: 'allowances',
  reminders: 'reminders', reminder_members: 'reminders', reminder_occurrences: 'reminders', reminder_notifications: 'reminders', reminder_actions: 'reminders',
  insurance_policies: 'insurance', insurance_policy_members: 'insurance', insurance_payments: 'insurance', insurance_receipts: 'insurance', insurance_documents: 'insurance', insurance_claims: 'insurance', insurance_claim_expenses: 'insurance',
  budget_periods: 'budgets', budget_allocations: 'budgets', budget_audit: 'budgets', record_audit: 'audit',
};
/** Tables with a family_id that are deliberately NOT carried over. */
export const EXCLUDED: Record<string, string> = {
  sessions: 'logins and tokens are never copied', invites: 'invitation tokens are never copied; pending invitations are created fresh', export_audit: 'the old installation\'s own export log',
};
export const SECTIONS = [...new Set(Object.values(REGISTRY))];
const NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|pdf)$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_COLUMNS: Record<string, { col: string; kind: 'receipt' | 'policy' }> = { transactions: { col: 'receipt_path', kind: 'receipt' }, insurance_documents: { col: 'stored_name', kind: 'policy' } };

type Col = { name: string; type: string };
type Cols = Map<string, Col[]>;
type Q = { query: (sql: string, p?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };
const asDb = (c: Q): Db => ({ query: (s, p) => c.query(s, p) as never, connect: async () => ({ query: (s: string, p?: unknown[]) => c.query(s, p) as never, release() {} }) });

/** Non-generated columns of every registry table, from the live schema (the package never decides what a column is). */
export async function columnsOf(c: Q): Promise<Cols> {
  const rows = (await c.query(`select table_name t, column_name c, data_type d from information_schema.columns where table_schema = 'public' and table_name = any($1) and is_generated = 'NEVER' and column_name <> 'family_id' order by table_name, ordinal_position`, [Object.keys(REGISTRY)])).rows;
  const m: Cols = new Map();
  for (const r of rows) (m.get(r.t) ?? m.set(r.t, []).get(r.t)!).push({ name: r.c, type: r.d });
  return m;
}
/** Tables in foreign-key order (parents first). A cycle is a bug, never silently ordered. */
export async function tableOrder(c: Q): Promise<string[]> {
  const names = Object.keys(REGISTRY), deps = new Map<string, Set<string>>(names.map((n) => [n, new Set<string>()]));
  for (const r of (await c.query(`select a.relname child, b.relname parent from pg_constraint k join pg_class a on a.oid = k.conrelid join pg_class b on b.oid = k.confrelid where k.contype = 'f' and a.relname = any($1) and b.relname = any($1) and a.relname <> b.relname`, [names])).rows) deps.get(r.child)!.add(r.parent);
  const out: string[] = [], left = new Set(names);
  while (left.size) {
    const next = [...left].sort().find((n) => [...deps.get(n)!].every((d) => !left.has(d)));
    if (!next) throw new Error(`foreign key cycle among ${[...left].join(', ')}`);
    out.push(next); left.delete(next);
  }
  return out;
}
/** Every table that has a family_id column and is neither carried over nor excluded. Must be empty: a new module has to declare its section. */
export async function undeclaredTables(c: Q): Promise<string[]> {
  const rows = (await c.query(`select table_name t from information_schema.columns where table_schema = 'public' and column_name = 'family_id' order by 1`)).rows.map((r) => r.t as string);
  return rows.filter((t) => !(t in REGISTRY) && !(t in EXCLUDED));
}

// ---------- the numbers that must survive the move ----------
async function reconcileSql(): Promise<string> {
  try { return await readFile(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8'); }
  catch { throw new UserError('The budget check file is missing from this installation, so a migration cannot be verified. Nothing was done.'); }
}
export type Fingerprint = Record<string, unknown>;
/** Id-free figures for the family the connection is set to. Equal before and after the move, or the import is refused. */
export async function fingerprint(c: Q, months?: string[]): Promise<Fingerprint> {
  const rows = async (sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows;
  const counts: Record<string, number> = {};
  for (const t of Object.keys(REGISTRY)) counts[t] = Number((await rows(`select count(*) n from ${t}`))[0].n);
  const db = asDb(c);
  const periods = await rows(`select start_month::text s, end_month::text e, cancelled_at is not null x from budget_periods order by start_month, id`);
  const now = (await rows(`select to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM') m`))[0].m as string;
  const ms = months ?? periods.filter((p) => !p.x).flatMap((p) => { const out: string[] = []; let m = String(p.s).slice(0, 7); const end = p.e ? String(p.e).slice(0, 7) : now; for (let i = 0; i < 36 && m <= end && m <= now; i++) { out.push(m); const [y, mo] = m.split('-').map(Number) as [number, number]; m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; } return out; });
  const budget: unknown[] = [];
  for (const m of ms) { const b = await budgetMonth(db, m); budget.push(b.state === 'on' ? [m, b.areas.map((a) => [a.area, a.totals])] : [m, 'off']); }
  const rec = Object.values((await rows(await reconcileSql()))[0]).map(Number);
  return {
    counts, months: ms, budget, reconcile: rec,
    accounts: (await rows(`select a.name, a.kind, (a.opening_balance_paise + coalesce(sum(e.amount_paise) filter (where t.voided_at is null), 0))::text bal from accounts a left join ledger_entries e on e.account_id = a.id left join transactions t on t.id = e.transaction_id group by a.id order by 1, 2, 3`)).map((r) => [r.name, r.kind, r.bal]),
    ledger: (await rows(`select t.type, (t.voided_at is not null) voided, count(*)::int n, sum(t.amount_paise)::text s, sum(t.interest_paise)::text i from transactions t group by 1, 2 order by 1, 2`)).map((r) => [r.type, r.voided, r.n, r.s, r.i]),
    entries: (await rows(`select e.amount_paise > 0 plus, (t.voided_at is not null) voided, count(*)::int n, sum(e.amount_paise)::text s from ledger_entries e join transactions t on t.id = e.transaction_id group by 1, 2 order by 1, 2`)).map((r) => [r.plus, r.voided, r.n, r.s]),
    loans: (await rows(`select l.direction, l.counterparty, l.total_paise::text tot, l.status, coalesce(sum(t.amount_paise - t.interest_paise) filter (where t.subtype = 'repayment' and t.voided_at is null), 0)::text repaid, coalesce(sum(t.interest_paise) filter (where t.voided_at is null), 0)::text intr from loans l left join transactions t on t.loan_id = l.id group by l.id order by 1, 2, 3`)).map((r) => [r.direction, r.counterparty, r.tot, r.status, r.repaid, r.intr]),
    investments: (await rows(`select i.name, i.kind, i.status, coalesce(sum(case t.subtype when 'put_in' then t.amount_paise else -t.amount_paise end) filter (where t.voided_at is null), 0)::text net,
        (select v.value_paise::text from investment_values v where v.investment_id = i.id order by v.as_of desc, v.created_at desc limit 1) latest from investments i left join transactions t on t.investment_id = i.id group by i.id order by 1, 2, 3`)).map((r) => [r.name, r.kind, r.status, r.net, r.latest]),
    facilities: (await rows(`select a.name, f.limit_paise::text lim, (select count(*)::int from credit_facility_rates r where r.facility_id = f.id) rates, (select coalesce(sum(c.actual_paise), 0)::text from credit_facility_charges c where c.facility_id = f.id and c.voided_at is null) charged from credit_facilities f join accounts a on a.id = f.account_id order by 1, 2`)).map((r) => [r.name, r.lim, r.rates, r.charged]),
    insurance: (await rows(`select p.name, p.premium_paise::text prem, p.status, (select count(*)::int from insurance_payments i where i.policy_id = p.id and i.voided_at is null) pays, (select coalesce(sum(i.total_paise), 0)::text from insurance_payments i where i.policy_id = p.id and i.voided_at is null) paid,
        (select coalesce(sum(r.amount_paise), 0)::text from insurance_receipts r where r.policy_id = p.id) rec from insurance_policies p order by 1, 2`)).map((r) => [r.name, r.prem, r.status, r.pays, r.paid, r.rec]),
    allocations: (await rows(`select coalesce(sum(base_paise), 0)::text s, count(*)::int n from budget_allocations`))[0],
  };
}

// ---------- the container ----------
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
type Header = { format: number; kdf: 'scrypt'; n: number; r: 8; p: 1; salt: string; prefix: string; packageId: string };
const aad = (base: Buffer, i: number, final: boolean) => Buffer.concat([base, u64(i), Buffer.from([final ? 1 : 0])]);
const nonce = (prefix: Buffer, i: number) => Buffer.concat([prefix, u64(i)]);

class Sealer {
  private parts: Buffer[] = []; private len = 0; private i = 0; bytes = 0;
  private fh: FileHandle; private key: Buffer; private prefix: Buffer; private base: Buffer;
  constructor(fh: FileHandle, key: Buffer, prefix: Buffer, base: Buffer) { this.fh = fh; this.key = key; this.prefix = prefix; this.base = base; }
  async write(b: Buffer) {
    this.parts.push(b); this.len += b.length;
    while (this.len > CHUNK) { const all = Buffer.concat(this.parts); await this.emit(all.subarray(0, CHUNK), false); this.parts = [all.subarray(CHUNK)]; this.len = all.length - CHUNK; }
  }
  async end() { await this.emit(Buffer.concat(this.parts), true); }
  private async emit(p: Buffer, final: boolean) {
    const c = createCipheriv('aes-256-gcm', this.key, nonce(this.prefix, this.i)); c.setAAD(aad(this.base, this.i, final));
    const ct = Buffer.concat([c.update(p), c.final()]), out = Buffer.concat([u32(p.length), ct, c.getAuthTag()]);
    await this.fh.write(out); this.bytes += out.length; this.i++;
  }
}
const rec = (type: number, payload: Buffer) => Buffer.concat([Buffer.from([type]), u32(payload.length), payload]);
const json = (type: number, v: unknown) => rec(type, Buffer.from(JSON.stringify(v)));
const T = { manifest: 1, rows: 2, attStart: 3, attData: 4, end: 9 } as const;

/** Opens a package and yields its records, decrypting chunk by chunk. Every failure of the cryptography reads the same: wrong passphrase and tampering are not told apart. */
async function* records(file: string, pass: string): AsyncGenerator<{ type: number; payload: Buffer }> {
  const fh = await open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    if (size > LIMITS.file) throw new PackageError('This package is larger than the 200 MB limit.');
    const read = async (pos: number, n: number) => { const b = Buffer.alloc(n); const r = await fh.read(b, 0, n, pos); if (r.bytesRead !== n) throw new PackageError(BAD); return b; };
    if (size < 8 + 4 || !(await read(0, 8)).equals(MAGIC)) throw new PackageError('This is not a VeeduPay migration package.');
    const hl = (await read(8, 4)).readUInt32BE(); if (hl < 2 || hl > 4096) throw new PackageError(BAD);
    const hb = await read(12, hl);
    let h: Header; try { h = JSON.parse(hb.toString('utf8')); } catch { throw new PackageError(BAD); }
    if (typeof h.format !== 'number' || h.format > FORMAT) throw new PackageError('This package was made by a newer version of VeeduPay and cannot be read by this one.');
    if (h.format !== FORMAT || h.kdf !== 'scrypt' || h.r !== 8 || h.p !== 1 || !Number.isInteger(h.n) || h.n < 2 ** 14 || h.n > MAX_N || (h.n & (h.n - 1)) !== 0) throw new PackageError('This package uses settings this version does not accept.');
    const salt = Buffer.from(String(h.salt), 'base64'), prefix = Buffer.from(String(h.prefix), 'base64');
    if (salt.length !== 16 || prefix.length !== 4 || !UUID_RE.test(String(h.packageId))) throw new PackageError(BAD);
    const key = await kdf(pass, salt, h.n), base = createHash('sha256').update(hb).digest();
    let pos = 12 + hl, i = 0, expanded = 0, count = 0, sawEnd = false;
    let buf: Buffer = Buffer.alloc(0);
    if (pos >= size) throw new PackageError(BAD);
    while (pos < size) {
      if (size - pos < 4 + 16) throw new PackageError(BAD);
      const n = (await read(pos, 4)).readUInt32BE(); if (n > CHUNK || pos + 4 + n + 16 > size) throw new PackageError(BAD);
      const ct = await read(pos + 4, n), tag = await read(pos + 4 + n, 16), final = pos + 4 + n + 16 === size;
      const d = createDecipheriv('aes-256-gcm', key, nonce(prefix, i)); d.setAAD(aad(base, i, final)); d.setAuthTag(tag);
      let plain: Buffer; try { plain = Buffer.concat([d.update(ct), d.final()]); } catch { throw new PackageError(BAD); }
      pos += 4 + n + 16; i++; expanded += plain.length;
      if (expanded > LIMITS.expanded) throw new PackageError('This package expands beyond the 1 GB limit and was refused.');
      if (expanded > LIMITS.ratio * size + MB) throw new PackageError('This package expands far more than it should and was refused.');
      buf = buf.length ? Buffer.concat([buf, plain]) : plain;
      while (buf.length >= 5) {
        const len = buf.readUInt32BE(1);
        if (len > LIMITS.record) throw new PackageError('This package holds a record larger than allowed and was refused.');
        if (buf.length < 5 + len) break;
        if (++count > LIMITS.records) throw new PackageError('This package holds more records than the limit and was refused.');
        if (sawEnd) throw new PackageError('This package has data after its end marker.');
        const r = { type: buf[0]!, payload: buf.subarray(5, 5 + len) }; buf = buf.subarray(5 + len);
        if (r.type === T.end) sawEnd = true;
        yield r;
      }
    }
    if (buf.length || !sawEnd) throw new PackageError('This package is incomplete.');
  } finally { await fh.close(); }
}
export async function packageIdOf(file: string): Promise<string | null> {
  const fh = await open(file, 'r');
  try { const b = Buffer.alloc(4096 + 12); const r = await fh.read(b, 0, b.length, 0); if (r.bytesRead < 14 || !b.subarray(0, 8).equals(MAGIC)) return null; const hl = b.readUInt32BE(8); return JSON.parse(b.subarray(12, 12 + hl).toString('utf8')).packageId ?? null; } catch { return null; } finally { await fh.close(); }
}

// ---------- manifest ----------
export type Person = { id: string; name: string; email: string | null; admin: boolean };
export type FamilyMeta = { sourceId: string; name: string; adminMemberId: string; tables: { name: string; rows: number }[]; attachments: number; missingFiles: number; people: Person[]; fingerprint: Fingerprint };
export type Manifest = { format: number; packageId: string; createdAt: string; sections: string[]; families: FamilyMeta[] };
const bad = (m: string): never => { throw new PackageError(`This package is not valid: ${m}.`); };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function validateManifest(m: unknown, packageId?: string): Manifest {
  if (!isObj(m)) return bad('no manifest');
  if (m.format !== FORMAT) return bad('unsupported format');
  if (typeof m.packageId !== 'string' || !UUID_RE.test(m.packageId) || (packageId && m.packageId !== packageId)) return bad('package id');
  const sections = m.sections;
  if (!Array.isArray(sections) || sections.some((s) => typeof s !== 'string')) return bad('sections');
  const unknown = (sections as string[]).filter((s) => !SECTIONS.includes(s));
  if (unknown.length) return bad(`it needs sections this version does not know (${unknown.slice(0, 3).join(', ')})`);
  const fams = m.families;
  if (!Array.isArray(fams) || fams.length < 1 || fams.length > LIMITS.families) return bad('families');
  for (const f of fams as unknown[]) {
    if (!isObj(f) || typeof f.name !== 'string' || !f.name.trim() || f.name.length > 80 || typeof f.sourceId !== 'string' || !UUID_RE.test(f.sourceId) || typeof f.adminMemberId !== 'string' || !UUID_RE.test(f.adminMemberId)) return bad('family entry');
    if (!Array.isArray(f.tables) || !Number.isInteger(f.attachments) || (f.attachments as number) < 0 || !Array.isArray(f.people) || !isObj(f.fingerprint)) return bad('family entry');
    const seen = new Set<string>();
    for (const t of f.tables as unknown[]) {
      if (!isObj(t) || typeof t.name !== 'string' || !Number.isInteger(t.rows) || (t.rows as number) < 0 || (t.rows as number) > LIMITS.records) return bad('table entry');
      if (!(t.name in REGISTRY)) return bad(`unknown table ${String(t.name).slice(0, 40)}`);
      if (seen.has(t.name)) return bad(`table ${t.name} appears twice`);
      seen.add(t.name);
    }
    for (const p of f.people as unknown[]) if (!isObj(p) || typeof p.id !== 'string' || !UUID_RE.test(p.id) || typeof p.name !== 'string' || (p.email !== null && typeof p.email !== 'string')) return bad('people');
  }
  return m as unknown as Manifest;
}

// ---------- reading a package in order, checking the shape as it goes ----------
export type Handlers = {
  manifest?: (m: Manifest) => void | Promise<void>;
  familyStart?: (i: number, f: FamilyMeta) => void | Promise<void>;
  rows?: (i: number, table: string, rows: Record<string, unknown>[]) => void | Promise<void>;
  attachment?: (i: number, a: { kind: string; name: string }, data: Buffer) => void | Promise<void>;
  familyEnd?: (i: number, f: FamilyMeta) => void | Promise<void>;
};
export async function readPackage(file: string, pass: string, h: Handlers): Promise<{ manifest: Manifest; rows: number; attachments: number }> {
  let m: Manifest | null = null, fam = 0, tbl = 0, seen = 0, att = 0, rows = 0, atts = 0, ended = false;
  let cur: { name: string; kind: string; size: number; sha: string; parts: Buffer[]; got: number } | null = null;
  const next = async () => {
    for (;;) {
      if (fam >= m!.families.length) return;
      const f = m!.families[fam]!;
      while (tbl < f.tables.length && seen === f.tables[tbl]!.rows) { tbl++; seen = 0; }
      if (tbl < f.tables.length || att < f.attachments) return;
      await h.familyEnd?.(fam, f); fam++; tbl = 0; seen = 0; att = 0;
      if (fam < m!.families.length) await h.familyStart?.(fam, m!.families[fam]!);
    }
  };
  for await (const r of records(file, pass)) {
    if (!m) {
      if (r.type !== T.manifest) return bad('the manifest must come first');
      let j: unknown; try { j = JSON.parse(r.payload.toString('utf8')); } catch { return bad('manifest is not readable'); }
      m = validateManifest(j, await packageIdOf(file) ?? undefined);
      await h.manifest?.(m); await h.familyStart?.(0, m.families[0]!); await next(); continue;
    }
    if (ended) return bad('data after the end');
    if (r.type === T.rows) {
      if (cur) return bad('a file was cut short');
      let j: any; try { j = JSON.parse(r.payload.toString('utf8')); } catch { return bad('rows are not readable'); }
      const f = m.families[fam];
      if (!f || tbl >= f.tables.length || !isObj(j) || j.f !== fam || j.t !== f.tables[tbl]!.name || !Array.isArray(j.rows) || !j.rows.length) return bad('sections are out of order, repeated or missing');
      if (seen + j.rows.length > f.tables[tbl]!.rows) return bad(`more ${j.t} rows than the manifest says`);
      if (j.rows.some((x: unknown) => !isObj(x))) return bad('a row is not an object');
      await h.rows?.(fam, j.t, j.rows); seen += j.rows.length; rows += j.rows.length; await next();
    } else if (r.type === T.attStart) {
      let j: any; try { j = JSON.parse(r.payload.toString('utf8')); } catch { return bad('attachment header'); }
      const f = m.families[fam];
      if (cur || !f || tbl < f.tables.length || att >= f.attachments || !j || typeof j !== 'object' || j.f !== fam) return bad('attachments are out of order');
      const size = Number(j.size);
      if (typeof j.name !== 'string' || !NAME_RE.test(j.name) || (j.kind !== 'receipt' && j.kind !== 'policy') || !Number.isInteger(size) || size < 0 || size > LIMITS.attachment || typeof j.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(j.sha256)) return bad('an attachment name or size is not acceptable');
      cur = { name: j.name, kind: j.kind, size, sha: j.sha256, parts: [], got: 0 };
    } else if (r.type === T.attData) {
      if (!cur) return bad('attachment data without a header');
      cur.parts.push(r.payload); cur.got += r.payload.length;
      if (cur.got > cur.size) return bad('an attachment is larger than it says');
    } else if (r.type === T.end) {
      if (cur) { /* a cut-short file is caught just below */ }
      let j: any; try { j = JSON.parse(r.payload.toString('utf8')); } catch { return bad('end marker'); }
      if (cur || fam < m.families.length || !isObj(j) || j.rows !== rows || j.attachments !== atts) return bad('the end marker does not match what was read');
      ended = true; continue;
    } else if (r.type === T.manifest) return bad('a second manifest');
    else return bad('an unknown record');
    if (cur && ((r.type === T.attData && cur.got === cur.size) || (r.type === T.attStart && cur.size === 0))) {
      const c = cur, data = Buffer.concat(c.parts);
      if (createHash('sha256').update(data).digest('hex') !== c.sha) return bad('an attachment does not match its fingerprint');
      cur = null; await h.attachment?.(fam, { kind: c.kind, name: c.name }, data); att++; atts++; await next();
    }
  }
  if (!m || !ended) return bad('it is incomplete');
  return { manifest: m, rows, attachments: atts };
}

// ---------- export ----------
const fileMeta = async (dir: string, name: string) => { try { return await readFile(path.join(dir, path.basename(name))); } catch { return null; } };

export async function exportPackage(raw: Pool, o: { userId: string; familyIds: string[]; passphrase: string; receiptsDir: string; out: string; hooks?: { afterSnapshot?: () => void | Promise<void> } }): Promise<{ packageId: string; rows: number; bytes: number }> {
  if ((o.passphrase ?? '').length < MIN_PASSPHRASE) throw new UserError(`Choose a passphrase of at least ${MIN_PASSPHRASE} characters.`);
  const ids = [...new Set(o.familyIds)];
  if (!ids.length || ids.length > LIMITS.families || ids.some((i) => !UUID_RE.test(i))) throw new UserError('Choose at least one family.');
  const packageId = randomUUID();
  const c = await raw.connect();
  let fh: FileHandle | null = null;
  try {
    await c.query('begin isolation level repeatable read read only');
    await c.query('select 1'); // the snapshot starts here; everything below reads the same moment
    const owned = new Set((await c.query('select family_id from my_families($1) where is_admin', [o.userId])).rows.map((r) => r.family_id as string));
    const denied = ids.filter((i) => !owned.has(i));
    if (denied.length) throw new UserError('You can only export families you own. Your role may have changed; reload the page.');
    const cols = await columnsOf(c), order = (await tableOrder(c)).filter((t) => cols.has(t));
    const setFam = (id: string) => c.query(`select set_config('app.family_id', $1, true)`, [id]);
    const metas: FamilyMeta[] = [], files: Map<number, { kind: 'receipt' | 'policy'; name: string }[]> = new Map();
    for (const [idx, id] of ids.entries()) {
      await setFam(id);
      const fname = (await c.query('select name from families where id = $1', [id])).rows[0]?.name as string | undefined;
      if (!fname) throw new UserError('Family not found.');
      const people = (await c.query(`select m.id, m.name, m.is_admin admin, m.user_id, lower(u.email) email from members m left join users u on u.id = m.user_id order by m.id`)).rows;
      const mine = people.find((p) => p.user_id === o.userId && p.admin);
      if (!mine) throw new UserError('You can only export families you own.');
      const tables: { name: string; rows: number }[] = [];
      for (const t of order) tables.push({ name: t, rows: Number((await c.query(`select count(*) n from ${t}`)).rows[0].n) });
      const fl: { kind: 'receipt' | 'policy'; name: string }[] = [];
      for (const [t, fc] of Object.entries(FILE_COLUMNS)) for (const r of (await c.query(`select distinct ${fc.col} n from ${t} where ${fc.col} is not null`)).rows) if (NAME_RE.test(r.n)) fl.push({ kind: fc.kind, name: r.n });
      let present = 0; const have: typeof fl = [];
      for (const f of fl) if (await fileMeta(f.kind === 'policy' ? path.join(o.receiptsDir, 'policy') : o.receiptsDir, f.name)) { have.push(f); present++; }
      files.set(idx, have);
      metas.push({ sourceId: id, name: fname, adminMemberId: mine.id, tables, attachments: present, missingFiles: fl.length - present,
        people: people.map((p) => ({ id: p.id, name: p.name, email: p.email ?? null, admin: p.admin && p.user_id === o.userId })), fingerprint: await fingerprint(c) });
    }
    await o.hooks?.afterSnapshot?.(); // test hook: writes made here, by other connections, must not appear in the package
    const manifest: Manifest = { format: FORMAT, packageId, createdAt: new Date().toISOString(), sections: SECTIONS, families: metas };
    const salt = randomBytes(16), prefix = randomBytes(4), n = SCRYPT_N();
    const header: Header = { format: FORMAT, kdf: 'scrypt', n, r: 8, p: 1, salt: salt.toString('base64'), prefix: prefix.toString('base64'), packageId };
    const hb = Buffer.from(JSON.stringify(header)), key = await kdf(o.passphrase, salt, n);
    fh = await open(o.out, 'w', 0o600);
    await fh.write(Buffer.concat([MAGIC, u32(hb.length), hb]));
    const s = new Sealer(fh, key, prefix, createHash('sha256').update(hb).digest());
    await s.write(json(T.manifest, manifest));
    let rows = 0, atts = 0;
    for (const [idx, id] of ids.entries()) {
      await setFam(id);
      for (const t of order) {
        const cl = cols.get(t)!, hasId = cl.some((x) => x.name === 'id'), list = cl.map((x) => x.name).join(', ');
        let last: string | null = null;
        for (;;) {
          const batch: any[] = hasId
            ? (await c.query(`select ${list} from ${t} where ($1::uuid is null or id > $1) order by id limit ${LIMITS.rowBatch}`, [last])).rows
            : last === null ? (await c.query(`select ${list} from ${t} order by ctid`)).rows : [];
          if (!batch.length) break;
          await s.write(json(T.rows, { f: idx, t, rows: batch })); rows += batch.length;
          if (!hasId || batch.length < LIMITS.rowBatch) break;
          last = batch[batch.length - 1].id;
        }
      }
      for (const f of files.get(idx)!) {
        const data = (await fileMeta(f.kind === 'policy' ? path.join(o.receiptsDir, 'policy') : o.receiptsDir, f.name))!;
        await s.write(json(T.attStart, { f: idx, kind: f.kind, name: f.name, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }));
        for (let p = 0; p < data.length; p += CHUNK) await s.write(rec(T.attData, data.subarray(p, p + CHUNK)));
        atts++;
      }
    }
    await s.write(json(T.end, { rows, attachments: atts }));
    await s.end(); await fh.close(); fh = null;
    await c.query('commit');
    await raw.query(`insert into migration_exports (package_id, user_id, family_ids, rows_total, bytes, outcome) values ($1, $2, $3, $4, $5, 'done')`, [packageId, o.userId, ids, rows, s.bytes]);
    return { packageId, rows, bytes: s.bytes };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    if (fh) await fh.close().catch(() => {});
    await rm(o.out, { force: true });
    if (e instanceof UserError) await raw.query(`insert into migration_exports (package_id, user_id, family_ids, outcome) values ($1, $2, $3, 'refused')`, [packageId, o.userId, ids.filter((i) => UUID_RE.test(i))]).catch(() => {});
    throw e;
  } finally { c.release(); }
}

// ---------- import ----------
const remapJson = (v: unknown, map: (s: string) => string, depth = 0): unknown => {
  if (depth > 20) throw new PackageError('This package holds data nested too deeply.');
  if (typeof v === 'string') return UUID_RE.test(v) ? map(v) : v;
  if (Array.isArray(v)) return v.map((x) => remapJson(x, map, depth + 1));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remapJson(x, map, depth + 1)]));
  return v;
};

export type ImportResult = { families: { sourceId: string; id: string; name: string; rows: number }[]; pendingInvites: number };
export type ImportOpts = { userId: string; file: string; passphrase: string; select?: Set<number>; receiptsDir: string; tmpDir: string; hooks?: { afterRows?: (family: number, table: string) => void | Promise<void> } };

export async function importPackage(raw: Pool, o: ImportOpts): Promise<ImportResult> {
  const c = await raw.connect();
  const idMap = new Map<string, string>(), nameMap = new Map<string, string>(), staged: { tmp: string; final: string }[] = [], done: string[] = [];
  const map = (s: string) => { const k = s.toLowerCase(); let n = idMap.get(k); if (!n) { n = randomUUID(); idMap.set(k, n); } return n; };
  const result: ImportResult = { families: [], pendingInvites: 0 };
  const work = path.join(o.tmpDir, randomUUID());
  let cols: Cols | null = null, curFam: { id: string; sourceId: string; name: string; rows: number } | null = null, importer = '';
  try {
    await mkdir(work, { recursive: true });
    await c.query('begin');
    const u = (await c.query('select email, email_verified_at from users where id = $1', [o.userId])).rows[0];
    if (!u?.email_verified_at) throw new UserError('Verify your email address before importing.');
    importer = String(u.email).toLowerCase();
    cols = await columnsOf(c);
    const sel = (i: number) => !o.select || o.select.has(i);
    const q = async (sql: string, p?: unknown[]) => c.query(sql, p);
    await readPackage(o.file, o.passphrase, {
      async manifest(m) {
        if (o.select && ![...o.select].every((i) => Number.isInteger(i) && i >= 0 && i < m.families.length)) throw new UserError('Choose a family from the package.');
        if (![...m.families.keys()].some(sel)) throw new UserError('Choose at least one family to import.');
        for (const [i, f] of m.families.entries()) if (sel(i)) {
          const clash = f.people.find((p) => !p.admin && p.email && p.email.toLowerCase() === importer);
          if (clash) throw new UserError(`Member "${clash.name}" in ${f.name} has your own email address. Change it in the source family before exporting, so you are not invited as someone else.`);
        }
      },
      async familyStart(i, f) {
        curFam = null;
        if (!sel(i)) return;
        let fid: string;
        try { fid = (await q('select migration_create_family($1, $2, $3, $4, $5) id', [o.userId, f.name, (await packageIdOf(o.file))!, f.sourceId, settings().maxFamilies])).rows[0].id; }
        catch (e) { const msg = String((e as Error).message); throw new UserError(/already imported/.test(msg) ? `${f.name} was already imported from this package. Nothing was added again.` : /family limit/.test(msg) ? 'You have reached the limit of families for one account.' : /not verified/.test(msg) ? 'Verify your email address before importing.' : msg); }
        await q(`select set_config('app.family_id', $1, true)`, [fid]);
        curFam = { id: fid, sourceId: f.sourceId, name: f.name, rows: 0 };
      },
      async rows(i, table, rows) {
        if (!sel(i) || !curFam) return;
        await insertRows(c, cols!, table, rows, map, nameMap);
        curFam.rows += rows.length;
        await o.hooks?.afterRows?.(i, table);
      },
      async attachment(i, a, data) {
        if (!sel(i)) return;
        const to = nameMap.get(`${a.kind}:${a.name}`);
        if (!to) throw new PackageError('This package holds a file that no record refers to.');
        const tmp = path.join(work, to); await writeFile(tmp, data, { mode: 0o600 });
        staged.push({ tmp, final: path.join(a.kind === 'policy' ? path.join(o.receiptsDir, 'policy') : o.receiptsDir, to) });
      },
      async familyEnd(i, f) {
        if (!sel(i) || !curFam) return;
        const mapped = idMap.get(f.adminMemberId.toLowerCase());
        if (!mapped || !(await q('update members set user_id = $1 where id = $2 and is_admin returning id', [o.userId, mapped])).rowCount) throw new PackageError('The owner of this family is missing from the package.');
        for (const p of f.people) if (!p.admin && p.email) { // no login is copied: the person is invited again, and nothing is emailed from here
          const mid = idMap.get(p.id.toLowerCase()); if (!mid) continue;
          await q(`insert into invites (email, member_id, token_hash, expires_at, invited_by) values ($1, $2, $3, now() + interval '30 days', $4)`, [p.email.toLowerCase(), mid, createHash('sha256').update(randomBytes(32)).digest('hex'), mapped]);
          result.pendingInvites++;
        }
        const now = await fingerprint(c, f.fingerprint.months as string[]), was = f.fingerprint;
        for (const k of Object.keys(was)) if (JSON.stringify(now[k]) !== JSON.stringify(was[k])) throw new PackageError(`The moved data does not match the original (${k}), so nothing was imported.`);
        result.families.push({ ...curFam });
      },
    });
    await mkdir(path.join(o.receiptsDir, 'policy'), { recursive: true });
    for (const s of staged) { await rename(s.tmp, s.final); done.push(s.final); } // files first: a name nobody refers to is harmless, a missing file is not
    await c.query('commit');
    return result;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    for (const f of done) await rm(f, { force: true });
    if (e instanceof PackageError || e instanceof UserError) throw e;
    throw e;
  } finally { await rm(work, { recursive: true, force: true }); c.release(); }
}

const BATCH = 200;
async function insertRows(c: Q, cols: Cols, table: string, rows: Record<string, unknown>[], map: (s: string) => string, nameMap: Map<string, string>) {
  const cl = cols.get(table); if (!cl) throw new PackageError(`unknown table ${table}`);
  const known = new Map(cl.map((x) => [x.name, x.type])), names = Object.keys(rows[0]!);
  for (const k of names) if (!known.has(k)) throw new PackageError(`this version does not know the field ${table}.${k.slice(0, 40)}`);
  const fc = FILE_COLUMNS[table];
  for (let i = 0; i < rows.length; i += BATCH) {
    const part = rows.slice(i, i + BATCH), params: unknown[] = [];
    const tuples = part.map((r) => {
      const ks = Object.keys(r); if (ks.length !== names.length || !ks.every((k) => k in (rows[0] ?? {}))) throw new PackageError(`rows of ${table} do not have the same fields`);
      return '(' + names.map((k) => {
        const type = known.get(k)!; let v = r[k];
        if (table === 'members' && k === 'user_id') v = null;
        else if (v !== null && v !== undefined) {
          if (type === 'uuid') { if (typeof v !== 'string' || !UUID_RE.test(v)) throw new PackageError(`${table}.${k} is not an id`); v = map(v); }
          else if (type === 'jsonb') v = JSON.stringify(remapJson(v, map));
          else if (fc && k === fc.col) { if (typeof v !== 'string' || !NAME_RE.test(v)) throw new PackageError('a file name in this package is not acceptable'); const key = `${fc.kind}:${v}`; let n = nameMap.get(key); if (!n) { n = `${randomUUID()}${path.extname(v).toLowerCase()}`; nameMap.set(key, n); } v = n; }
          else if (typeof v === 'object') throw new PackageError(`${table}.${k} holds an unexpected value`);
          else if (typeof v === 'string' && v.length > 100_000) throw new PackageError(`${table}.${k} is too long`);
        }
        params.push(v ?? null); return `$${params.length}`;
      }).join(', ') + ')';
    });
    await c.query(`insert into ${table} (${names.join(', ')}) values ${tuples.join(', ')}`, params);
  }
}

// ---------- support for tests: build and take apart packages record by record ----------
export const packageRecords = records;
export const frame = { rec, json, T };
export async function sealRecords(file: string, pass: string, packageId: string, recs: Buffer[], n = 2 ** 14): Promise<void> {
  const salt = randomBytes(16), prefix = randomBytes(4);
  const header: Header = { format: FORMAT, kdf: 'scrypt', n, r: 8, p: 1, salt: salt.toString('base64'), prefix: prefix.toString('base64'), packageId };
  const hb = Buffer.from(JSON.stringify(header)), fh = await open(file, 'w');
  try {
    await fh.write(Buffer.concat([MAGIC, u32(hb.length), hb]));
    const s = new Sealer(fh, await kdf(pass, salt, n), prefix, createHash('sha256').update(hb).digest());
    for (const r of recs) await s.write(r);
    await s.end();
  } finally { await fh.close(); }
}
