// Security audit fixes (docs/SECURITY_AUDIT_2026-12-10.md): login guessing limit, browser headers, real visitor addresses,
// the email allowance split, the "forgot password" visitor limit, change password, and the migration memory cap.
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { resetIpLimits } from '../src/limits.ts';
import { hashPassword } from '../src/auth.ts';
import { readPackage, sealRecords } from '../src/migration.ts';

let pool: TestDb, server: Server, base: string;
const mails: { to: string; subject: string }[] = [];
const send = async (to: string, subject: string) => void mails.push({ to, subject });
const form = (p: string, body: Record<string, string>, cookie = '', ip?: string) =>
  fetch(base + p, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...(ip ? { 'x-forwarded-for': ip } : {}) }, body: new URLSearchParams(body) });
const get = (p: string, cookie = '') => fetch(base + p, { redirect: 'manual', headers: { cookie } });
const sid = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.startsWith('sid=')) ?? '';
const flashOf = (r: Response) => decodeURIComponent(r.headers.getSetCookie().find((c) => c.startsWith('flash='))?.split(';')[0] ?? '');
const setEnv = (k: string, v?: string) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };

/** A verified login that is a member of the test family. */
async function user(email: string, pw = 'right-pass-1') {
  const id = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at) values ($1, $2, now()) returning id`, [email, await hashPassword(pw)])).rows[0].id;
  await pool.owner.query(`insert into members (family_id, name, user_id, is_admin) values ($1, 'Asha', $2, not exists (select 1 from members where family_id = $1 and is_admin))`, [pool.familyId, id]);
  return id as string;
}
const login = (email: string, password: string, ip?: string) => form('/login', { email, password }, '', ip);

before(async () => {
  pool = await testPool();
  server = createApp({ pool: pool.app, send, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
after(async () => { server.close(); await pool.end(); });
beforeEach(() => { mails.length = 0; resetIpLimits(); });

test('login: after too many wrong passwords for one email, even the right one waits; other visitors and emails are not blocked by it', async () => {
  setEnv('MAX_LOGIN_FAILS', '3');
  try {
    await user('lock@x.test');
    for (let i = 0; i < 3; i++) assert.match(flashOf(await login('lock@x.test', 'wrong', `10.0.0.${i + 1}`)), /Wrong email or password/);
    const blocked = await login('lock@x.test', 'right-pass-1', '10.0.0.9');
    assert.equal(sid(blocked), '');
    assert.match(flashOf(blocked), /Too many wrong tries/);
    resetIpLimits(); // the wait is over
    assert.notEqual(sid(await login('lock@x.test', 'right-pass-1', '10.0.0.9')), '');
  } finally { setEnv('MAX_LOGIN_FAILS', '1000'); }
});

test('login: one visitor guessing across many emails is stopped too; unknown emails get the same answer', async () => {
  setEnv('MAX_LOGIN_FAILS', '3');
  try {
    await user('ip@x.test');
    for (const e of ['a@x.test', 'b@x.test', 'c@x.test']) assert.match(flashOf(await login(e, 'guess', '10.1.1.1')), /Wrong email or password/);
    assert.match(flashOf(await login('ip@x.test', 'right-pass-1', '10.1.1.1')), /Too many wrong tries/);
    assert.notEqual(sid(await login('ip@x.test', 'right-pass-1', '10.1.1.2')), ''); // another visitor
  } finally { setEnv('MAX_LOGIN_FAILS', '1000'); }
});

test('headers: every reply protects against framing, sniffing and caching; fonts keep their long cache; HSTS only on https', async () => {
  const r = await get('/login');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.match(r.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('strict-transport-security'), null); // plain http here
  assert.equal((await get('/nope')).headers.get('x-frame-options'), 'DENY');
  const font = await get('/fonts/inter-latin-400-normal.woff2');
  assert.equal(font.status, 200);
  assert.match(font.headers.get('cache-control') ?? '', /max-age=31536000/);
  const s = createApp({ pool: pool.app, send, appUrl: 'https://x.test', receiptsDir: '.' }).listen(0);
  try {
    const h = await fetch(`http://localhost:${(s.address() as { port: number }).port}/login`);
    assert.match(h.headers.get('strict-transport-security') ?? '', /max-age=31536000/);
  } finally { s.close(); }
});

test('visitor address: each visitor behind the proxy has their own sign-up allowance', async () => {
  setEnv('MAX_SIGNUPS_PER_IP_HOUR', '1');
  try {
    await form('/signup', { email: 'p1@x.test' }, '', '1.1.1.1');
    await form('/signup', { email: 'p2@x.test' }, '', '2.2.2.2');
    await form('/signup', { email: 'p3@x.test' }, '', '1.1.1.1'); // over this visitor's allowance
    assert.deepEqual(mails.map((m) => m.to), ['p1@x.test', 'p2@x.test']);
  } finally { setEnv('MAX_SIGNUPS_PER_IP_HOUR', '1000'); }
});

test('email allowance: sign-up links use at most half of the cap, so a password reset still goes out', async () => {
  await pool.owner.query('delete from email_log');
  setEnv('MAX_EMAILS_PER_HOUR', '4');
  try {
    await user('reset@x.test');
    for (const e of ['s1', 's2', 's3', 's4']) await form('/signup', { email: `${e}@x.test` }, '', `3.3.3.${e.slice(1)}`);
    assert.equal(mails.length, 2);
    await form('/forgot', { email: 'reset@x.test' });
    assert.deepEqual(mails.at(-1), { to: 'reset@x.test', subject: 'Password Reset' });
  } finally { setEnv('MAX_EMAILS_PER_HOUR'); await pool.owner.query('delete from email_log'); }
});

test('forgot password: one visitor can only ask so often', async () => {
  setEnv('MAX_RESETS_PER_IP_HOUR', '1');
  try {
    await user('f1@x.test'); await user('f2@x.test');
    await form('/forgot', { email: 'f1@x.test' }, '', '4.4.4.4');
    await form('/forgot', { email: 'f2@x.test' }, '', '4.4.4.4');
    await form('/forgot', { email: 'f2@x.test' }, '', '5.5.5.5');
    assert.deepEqual(mails.map((m) => m.to), ['f1@x.test', 'f2@x.test']);
  } finally { setEnv('MAX_RESETS_PER_IP_HOUR', '1000'); }
});

test('change password: needs the current one, keeps this device signed in and logs out the others', async () => {
  await user('chg@x.test', 'old-pass-11');
  const here = sid(await login('chg@x.test', 'old-pass-11')), other = sid(await login('chg@x.test', 'old-pass-11'));
  assert.equal((await get('/profile', here)).status, 200);
  assert.match(await (await get('/profile', here)).text(), /action="\/profile\/password"/);
  assert.match(flashOf(await form('/profile/password', { current: 'nope', password: 'new-pass-22', password2: 'new-pass-22' }, here)), /current password is not right/);
  assert.match(flashOf(await form('/profile/password', { current: 'old-pass-11', password: 'new-pass-22', password2: 'different' }, here)), /do not match/);
  assert.match(flashOf(await form('/profile/password', { current: 'old-pass-11', password: 'new-pass-22', password2: 'new-pass-22' }, here)), /Password changed/);
  assert.equal((await get('/profile', here)).status, 200); // still signed in here
  assert.equal((await get('/profile', other)).headers.get('location'), '/login'); // the other device is logged out
  assert.equal(sid(await login('chg@x.test', 'old-pass-11')), '');
  assert.notEqual(sid(await login('chg@x.test', 'new-pass-22')), '');
});

test('change password: guessing the current password is limited', async () => {
  setEnv('MAX_LOGIN_FAILS', '2');
  try {
    await user('chg2@x.test', 'old-pass-11');
    const c = sid(await login('chg2@x.test', 'old-pass-11'));
    for (let i = 0; i < 2; i++) await form('/profile/password', { current: 'nope', password: 'new-pass-22', password2: 'new-pass-22' }, c);
    assert.match(flashOf(await form('/profile/password', { current: 'old-pass-11', password: 'new-pass-22', password2: 'new-pass-22' }, c)), /Too many wrong tries/);
  } finally { setEnv('MAX_LOGIN_FAILS', '1000'); }
});

test('migration: a package asking for more passphrase memory than the server allows is refused before any work', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'vp-')), ok = path.join(dir, 'ok.vpmig'), big = path.join(dir, 'big.vpmig');
  await sealRecords(ok, 'a passphrase long enough', randomUUID(), [], 2 ** 14);
  const b = await readFile(ok), len = b.readUInt32BE(8), h = JSON.parse(b.subarray(12, 12 + len).toString());
  const nh = Buffer.from(JSON.stringify({ ...h, n: 2 ** 19 })), l = Buffer.alloc(4); l.writeUInt32BE(nh.length);
  await writeFile(big, Buffer.concat([b.subarray(0, 8), l, nh, b.subarray(12 + len)]));
  await assert.rejects(readPackage(big, 'a passphrase long enough', {}), /settings this version does not accept/);
});

test('common passwords are refused wherever a password is set; the login only goes back to an invite path', async () => {
  const { weakPassword } = await import('../src/auth.ts');
  for (const p of ['password123', 'PASSWORD123', '12345678', 'qwertyuiop', 'aaaaaaaaaa', 'short']) assert.ok(weakPassword(p), p);
  for (const p of ['right-pass-1', 'Tea at 4 on the terrace']) assert.equal(weakPassword(p), null, p);
  await user('weak@x.test', 'old-pass-11');
  const c = sid(await login('weak@x.test', 'old-pass-11'));
  assert.match(flashOf(await form('/profile/password', { current: 'old-pass-11', password: 'password123', password2: 'password123' }, c)), /too common/);
  // open-redirect guard: only /invite/<token> is honoured after login
  assert.equal((await form('/login', { email: 'weak@x.test', password: 'old-pass-11', next: 'https://evil.test/x' })).headers.get('location'), '/');
  assert.equal((await form('/login', { email: 'weak@x.test', password: 'old-pass-11', next: '//evil.test/invite/aaaaaaaaaaaaaaaaaaaaaaaa' })).headers.get('location'), '/');
  assert.equal((await form('/login', { email: 'weak@x.test', password: 'old-pass-11', next: '/invite/aaaaaaaaaaaaaaaaaaaaaaaa' })).headers.get('location'), '/invite/aaaaaaaaaaaaaaaaaaaaaaaa');
});

test('the app database user keeps only what the code uses (audit item 8)', async () => {
  const app = pool.app, denied = (sql: string) => assert.rejects(app.query(sql), /permission denied/, sql);
  await denied(`update users set email = 'x@x.test' where false`); // a login's address can never be moved by the app
  await denied(`insert into users (id, email, password_hash) values (gen_random_uuid(), 'y@x.test', '!')`);
  await denied('delete from password_resets where false');
  await denied('delete from email_verifications where false');
  await denied('update email_log set kind = kind where false');
  await denied('select 1 from starter_categories');
  await denied(`insert into migration_imports (package_id, source_family_id, user_id, new_family_id) select gen_random_uuid(), gen_random_uuid(), id, $$00000000-0000-0000-0000-000000000000$$ from users where false`);
  await denied('create table t_should_not_exist (x int)');
  // what the code needs still works
  await app.query(`update users set password_hash = $$x$$, email_verified_at = email_verified_at, last_family_id = last_family_id, phone = phone, date_of_birth = date_of_birth where false`);
  await app.query('select id, email, email_verified_at, last_family_id, phone, date_of_birth, created_at from users where false');
  await app.query('delete from users where false');
});

test('hms_app cannot read password hashes or session tokens, only use the lookups (VTT-12 M2)', async () => {
  const app = pool.app, denied = (sql: string) => assert.rejects(app.query(sql), /permission denied/, sql);
  const fid = pool.familyId, token = 'tok-' + Math.random();
  const uid = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at) values ('m2@x.test', 'secret-hash', now()) returning id`)).rows[0].id;
  await pool.owner.query(`insert into members (family_id, name, user_id, is_admin) values ($1, 'M2', $2, false)`, [fid, uid]);
  await denied('select password_hash from users');
  await denied('select * from users');
  await denied('select u.password_hash from users u join members m on m.user_id = u.id');
  await denied('select * from sessions');
  await denied('select token_hash from sessions');
  await denied('insert into sessions (token_hash, user_id, expires_at) select $$x$$, id, now() from users limit 0');
  await denied('update sessions set family_id = family_id where false');
  await denied('delete from sessions where false');
  // the lookups still work, and only for the one person asked about
  const login = (await app.query('select * from login_lookup($1)', ['m2@x.test'])).rows;
  assert.equal(login.length, 1); assert.equal(login[0].password_hash, 'secret-hash'); assert.equal(login[0].family_id, fid);
  assert.equal((await app.query('select * from login_lookup($1)', ['nobody@x.test'])).rowCount, 0);
  assert.equal((await app.query('select password_hash_of($1) h', [uid])).rows[0].h, 'secret-hash');
  await app.query('select session_start($1, $2, $3)', [token, uid, fid]);
  assert.equal((await app.query('select * from session_lookup($1)', [token])).rows[0].user_id, uid);
  assert.equal((await app.query('select * from session_lookup($1)', ['wrong'])).rowCount, 0);
  await app.query('select session_set_family($1, null)', [token]);
  assert.equal((await app.query('select family_id from session_lookup($1)', [token])).rows[0].family_id, null);
  await app.query('select sessions_end_for($1, $2)', [uid, token]); // keeps the named one
  assert.equal((await app.query('select * from session_lookup($1)', [token])).rowCount, 1);
  await app.query('select session_end($1)', [token]);
  assert.equal((await app.query('select * from session_lookup($1)', [token])).rowCount, 0);
  // the functions are not open to everyone, and have a fixed search path
  assert.equal((await pool.owner.query(`select has_function_privilege('public', 'login_lookup(text)', 'execute') p`)).rows[0].p, false);
  const fn = await pool.owner.query(`select proname from pg_proc where proname in ('login_lookup','password_hash_of','session_start','session_lookup','session_set_family','session_end','sessions_end_for')
    and (not prosecdef or proconfig is null or not proconfig::text like '%search_path%')`);
  assert.deepEqual(fn.rows, []);
});

test('the app starts as hms_owner, not the master database login (audit item 8, second half)', async () => {
  await pool.owner.query(`alter role hms_owner password 'owner-test-pw'`);
  const url = new URL(process.env.DATABASE_URL ?? 'postgres://hms:hms@localhost:5432/hms');
  url.pathname = '/hms_test'; url.username = 'hms_owner'; url.password = 'owner-test-pw';
  const { makePool, migrate } = await import('../src/db.ts');
  const owner = makePool(url.toString());
  try {
    assert.equal((await owner.query('select rolsuper from pg_roles where rolname = current_user')).rows[0].rolsuper, false);
    const notOurs = await owner.query(`select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
      where s.nspname = 'public' and c.relkind in ('r', 'p', 'S') and pg_get_userbyid(c.relowner) <> 'hms_owner'
      union all select p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace
      where s.nspname = 'public' and pg_get_userbyid(p.proowner) <> 'hms_owner'`);
    assert.deepEqual(notOurs.rows, []);
    await migrate(owner); // start-up runs migrations as hms_owner: nothing left to do, no error
    await owner.query(`alter role hms_app password 'hms_app'`); // start-up sets the app user's password
    assert.ok((await owner.query('select count(*)::int as n from families')).rows[0].n > 0); // sees past the family lock, like the lookups need
    await owner.query('create table t_future (x int)'); // a later migration's new table is usable by the app
    assert.equal((await owner.query(`select has_table_privilege('hms_app', 't_future', 'select') as ok`)).rows[0].ok, true);
    await owner.query('drop table t_future');
    await assert.rejects(owner.query(`copy (select 1) to program 'true'`), /permission denied|must be superuser|privileges/i);
    await assert.rejects(owner.query('create role t_super superuser'), /permission denied|must be superuser|privilege/i);
  } finally {
    await owner.end();
  }
});
