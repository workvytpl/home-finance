import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import type { Express, RequestHandler, Response } from 'express';
import { checkQueryToken, checkToken, tokenFor } from './csrf.ts';
import { verifyPassword } from './auth.ts';
import type { Pool } from './db.ts';
import { myFamilies } from './families.ts';
import { UserError } from './ledger.ts';
import { exportPackage, importPackage, LIMITS, MIN_PASSPHRASE, PackageError, packageIdOf, readPackage } from './migration.ts';
import type { Manifest } from './migration.ts';
import { formatPaise } from './money.ts';
import { today } from './people.ts';
import { UUID_RE } from './record_edit.ts';
import { banner, chip, empty, field, group, html, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

// Phase 5 screens: "Data Export and Migration". Open to anyone who owns at least one family, and shows only the families they own.

type Ctx = { raw: Pool; page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown; flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown; needLogin: RequestHandler; receiptsDir: string };
const HOUR = 3600_000;
const fails = new Map<string, { n: number; until: number }>(); // wrong-password throttle: 5 tries, then 10 minutes
export const resetThrottle = () => fails.clear();

export function registerMigration(app: Express, { raw, page, flash, needLogin, receiptsDir }: Ctx) {
  const tmp = path.join(receiptsDir, 'migrate-tmp');
  const upload = multer({ storage: multer.diskStorage({ destination: (_r, _f, cb) => { mkdir(tmp, { recursive: true }).then(() => cb(null, tmp), (e) => cb(e, tmp)); }, filename: (_r, _f, cb) => cb(null, `${randomUUID()}.vpmig`) }), limits: { fileSize: LIMITS.file, files: 1 } }).single('package');
  const owned = async (userId: string) => (await myFamilies(raw, userId)).filter((f) => f.is_admin);
  const sweep = async () => { try { for (const f of await readdir(tmp)) { const p = path.join(tmp, f); if (Date.now() - (await stat(p)).mtimeMs > HOUR) await rm(p, { recursive: true, force: true }); } } catch { /* nothing yet */ } };
  const fresh = async (userId: string, password: string) => { // password again, for every export and import
    const t = fails.get(userId);
    if (t && t.n >= 5 && t.until > Date.now()) throw new UserError('Too many wrong passwords. Try again in 10 minutes.');
    const hash = (await raw.query('select password_hash from users where id = $1', [userId])).rows[0]?.password_hash as string | undefined;
    if (!hash || !(await verifyPassword(password, hash))) { fails.set(userId, { n: (t && t.until > Date.now() ? t.n : 0) + 1, until: Date.now() + 600_000 }); throw new UserError('That password is not right.'); }
    fails.delete(userId);
  };
  const gate = async (req: { res?: Response }, res: Response): Promise<boolean> => {
    if ((await owned(res.locals.me.userId)).length) return true;
    res.status(403); page(res, 'Not allowed', empty('Only the owner of a family can export or migrate its data.', undefined, { href: '/', label: 'Go to Home' })); return false;
  };
  const sidecar = (t: string) => path.join(tmp, `${t}.json`);
  const loadSide = async (userId: string, t: string) => {
    if (!UUID_RE.test(t)) return null;
    try { const j = JSON.parse(await readFile(sidecar(t), 'utf8')); return j.userId === userId && Date.now() - j.at < HOUR ? j as { userId: string; at: number; manifest: Manifest } : null; } catch { return null; }
  };

  app.get('/migration', needLogin, async (req, res) => {
    if (!(await gate(req, res))) return;
    const me = res.locals.me, fams = await owned(me.userId);
    const exps = (await raw.query(`select created_at::date::text d, outcome, bytes, array_length(family_ids, 1) n from migration_exports where user_id = $1 order by created_at desc limit 8`, [me.userId])).rows;
    const imps = (await raw.query(`select i.created_at::date::text d, f.name from migration_imports i join families f on f.id = i.new_family_id where i.user_id = $1 order by i.created_at desc limit 8`, [me.userId])).rows;
    page(res, 'Data export and migration', html`<p class="hint2">Move a family you own to another VeeduPay installation, or bring one in. The package is one encrypted file. Nothing is merged or replaced: an import always creates new families.</p>
<h2>Export</h2><form method="post" action="/migration/export"><section class="sect">
${fams.map((f) => html`<label class="opt"><input type="checkbox" name="family" value="${f.family_id}" ${fams.length === 1 ? new Raw('checked') : ''}> ${f.name}</label>`)}
${field({ id: 'passphrase', label: 'Passphrase for the file', help: `At least ${MIN_PASSPHRASE} characters. It is never stored. Without it the file cannot be opened, and nobody can recover it.` }, html`<input id="passphrase" name="passphrase" type="password" minlength="${MIN_PASSPHRASE}" required autocomplete="new-password">`)}
${field({ id: 'passphrase2', label: 'Passphrase again' }, html`<input id="passphrase2" name="passphrase2" type="password" required autocomplete="new-password">`)}
${field({ id: 'password', label: 'Your password', help: 'Asked again because this copies all of the family\'s data.' }, html`<input id="password" name="password" type="password" required autocomplete="current-password">`)}
<p class="hint2">Included: members and roles, accounts, categories, all entries including voided ones, loans, investments, insurance, budgets, reminders, receipts and notes. Not included: passwords, logins, sessions and tokens.</p>
<button class="btn">Download encrypted package</button></section></form>
<h2>Import</h2><form method="post" action="/migration/import?_csrf=${tokenFor(req)}" enctype="multipart/form-data"><section class="sect">
${field({ id: 'package', label: 'Package file (.vpmig)' }, html`<input id="package" name="package" type="file" accept=".vpmig" required>`)}
${field({ id: 'ipass', label: 'Passphrase' }, html`<input id="ipass" name="passphrase" type="password" required autocomplete="off">`)}
<p class="hint2">You see what is inside and choose before anything is created.</p><button class="btn">Check the package</button></section></form>
${exps.length || imps.length ? html`<h2>History</h2>${group([...exps.map((e) => html`<div class="lrow"><div class="top"><span class="t1">Exported ${e.n} famil${e.n === 1 ? 'y' : 'ies'}</span><span class="num">${e.d}</span></div><div class="t2">${e.outcome === 'done' ? `${Math.round(Number(e.bytes) / 1024)} KB` : 'Refused'}</div></div>`), ...imps.map((i) => html`<div class="lrow"><div class="top"><span class="t1">Imported ${i.name}</span><span class="num">${i.d}</span></div></div>`)])}` : ''}`);
  });

  app.post('/migration/export', needLogin, async (req, res) => {
    const me = res.locals.me, b = req.body as Record<string, unknown>, out = path.join(tmp, `${randomUUID()}.vpmig`);
    try {
      if (!(await owned(me.userId)).length) throw new UserError('Only the owner of a family can export it.');
      const pass = String(b.passphrase ?? '');
      if (pass !== String(b.passphrase2 ?? '')) throw new UserError('The two passphrases are not the same.');
      await fresh(me.userId, String(b.password ?? ''));
      await mkdir(tmp, { recursive: true }); await sweep();
      const fam = (Array.isArray(b.family) ? b.family : b.family ? [b.family] : []).map(String);
      await exportPackage(raw, { userId: me.userId, familyIds: fam, passphrase: pass, receiptsDir, out });
      res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="veedupay-migration-${today()}.vpmig"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': String((await stat(out)).size) });
      const s = createReadStream(out); s.on('close', () => { rm(out, { force: true }).catch(() => {}); }); s.pipe(res);
    } catch (e) {
      await rm(out, { force: true });
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message); res.redirect('/migration');
    }
  });

  // The owner check, the form token and a one-upload-at-a-time limit all run BEFORE multer stores any of the body (up to 200 MB).
  // Whatever happens afterwards (refused, failed, finished, or the browser went away) the stored file is removed when the request ends.
  const uploading = new Set<string>();
  const beforeUpload: RequestHandler = async (req, res, next) => {
    try {
      if (!(await gate(req, res))) return;
      const me = res.locals.me.userId as string;
      if (uploading.has(me)) { flash(res, 'err', 'Another upload is still being checked. Wait for it to finish.'); return void res.redirect('/migration'); }
      uploading.add(me);
      res.once('close', () => { uploading.delete(me); if (req.file?.path) rm(req.file.path, { force: true }).catch(() => {}); });
      next();
    } catch (e) { next(e); }
  };
  app.post('/migration/import', needLogin, checkQueryToken, beforeUpload, (req, res, next) =>
    upload(req, res, (err) => {
      if (err) { flash(res, 'err', err.code === 'LIMIT_FILE_SIZE' ? 'The package is larger than 200 MB.' : 'Could not read the upload.'); return res.redirect('/migration'); }
      checkToken(req, res, next);
    }),
  async (req, res) => {
    const me = res.locals.me, file = req.file?.path;
    try {
      if (!file) throw new UserError('Choose a package file.');
      await sweep();
      const { manifest } = await readPackage(file, String(req.body.passphrase ?? ''), {}); // opens everything, writes nothing
      const token = randomUUID();
      await writeFile(sidecar(token), JSON.stringify({ userId: me.userId, at: Date.now(), manifest: { ...manifest, families: manifest.families.map((f) => ({ ...f, fingerprint: { accounts: f.fingerprint.accounts, counts: f.fingerprint.counts } })) } }));
      await import('node:fs/promises').then((fs) => fs.rename(file, path.join(tmp, `${token}.vpmig`)));
      res.redirect(`/migration/import/${token}`);
    } catch (e) {
      if (file) await rm(file, { force: true });
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message); res.redirect('/migration');
    }
  });

  app.get('/migration/import/:token', needLogin, async (req, res) => {
    if (!(await gate(req, res))) return;
    const t = String(req.params.token), side = await loadSide(res.locals.me.userId, t);
    if (!side) { flash(res, 'err', 'That upload has expired. Please upload the package again.'); return void res.redirect('/migration'); }
    const pkg = side.manifest.packageId;
    const done = new Set((await raw.query('select source_family_id from migration_imports where package_id = $1', [pkg])).rows.map((r) => r.source_family_id as string));
    page(res, 'Check before importing', html`${banner('good', 'The package opened and every part checked out. Nothing has been created yet.')}
<form method="post" action="/migration/import/${t}"><section class="sect"><h2>Families in this package</h2>
${side.manifest.families.map((f, i) => {
  const c = f.fingerprint.counts as Record<string, number>, bal = (f.fingerprint.accounts as [string, string, string][]).reduce((s, a) => s + Number(a[2]), 0);
  return html`<label class="opt"><input type="checkbox" name="family" value="${i}" ${done.has(f.sourceId) ? new Raw('disabled') : new Raw('checked')}><span class="nm">${f.name}: ${c.accounts} accounts, ${c.transactions} entries, ${c.members} members, ${c.loans} loans, ${c.insurance_policies} policies. Balances total ${formatPaise(bal)}${f.attachments ? `, ${f.attachments} files` : ''}.${done.has(f.sourceId) ? ' ' : ''}</span></label>${done.has(f.sourceId) ? chip('Already imported', 'warn') : ''}`;
})}
<p class="hint2">You become the owner of each new family. Other members are created without a login and invited again by email; nothing is emailed now. Your existing families are not touched.</p>
${field({ id: 'passphrase', label: 'Passphrase again' }, html`<input id="passphrase" name="passphrase" type="password" required autocomplete="off">`)}
${field({ id: 'password', label: 'Your password' }, html`<input id="password" name="password" type="password" required autocomplete="current-password">`)}
<div class="actions"><a class="btn sec" href="/migration">Cancel</a><button class="btn">Create these families</button></div></section></form>`, { back: { href: '/migration', label: 'Back' }, form: true });
  });

  app.post('/migration/import/:token', needLogin, async (req, res) => {
    const me = res.locals.me, t = String(req.params.token), b = req.body as Record<string, unknown>;
    try {
      if (!(await owned(me.userId)).length) throw new UserError('Only the owner of a family can import.'); // anyone may own a family later; this keeps the rule symmetrical with export
      const side = await loadSide(me.userId, t);
      if (!side) throw new UserError('That upload has expired. Please upload the package again.');
      await fresh(me.userId, String(b.password ?? ''));
      const picked = new Set((Array.isArray(b.family) ? b.family : b.family ? [b.family] : []).map(Number).filter((n) => Number.isInteger(n)));
      if (!picked.size) throw new UserError('Choose at least one family.');
      const r = await importPackage(raw, { userId: me.userId, file: path.join(tmp, `${t}.vpmig`), passphrase: String(b.passphrase ?? ''), select: picked, receiptsDir, tmpDir: tmp });
      await rm(path.join(tmp, `${t}.vpmig`), { force: true }); await rm(sidecar(t), { force: true });
      flash(res, 'ok', `Created ${r.families.length} famil${r.families.length === 1 ? 'y' : 'ies'}: ${r.families.map((f) => f.name).join(', ')}. ${r.pendingInvites} invitation${r.pendingInvites === 1 ? '' : 's'} waiting to be sent from Members.`.slice(0, 380));
      res.redirect('/families');
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message); res.redirect(UUID_RE.test(t) ? `/migration/import/${t}` : '/migration');
    }
  });
}
