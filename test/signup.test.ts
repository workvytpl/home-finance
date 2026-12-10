import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { resetIpLimits } from '../src/limits.ts';
import { createMember, sendInvite } from '../src/people.ts';
import { requestReset, resetPassword } from '../src/profile.ts';

let pool: TestDb, server: Server, base: string;
const mails: { to: string; html: string }[] = [];
const send = async (to: string, _s: string, h: string) => void mails.push({ to, html: h });
const form = (path: string, body: Record<string, string>, cookie = '') =>
  fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
const get = (path: string, cookie = '') => fetch(base + path, { redirect: 'manual', headers: { cookie } });
const cookieOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c!.startsWith('flash=')).join('; ');
const tokenIn = (kind: string) => new RegExp(`/${kind}/([^"]+)"`).exec(mails.at(-1)!.html)![1]!;
const one = async (sql: string, p: unknown[] = []) => (await pool.owner.query(sql, p)).rows[0];
const setEnv = (k: string, v?: string) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };

before(async () => {
  pool = await testPool();
  server = createApp({ pool: pool.app, send, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
after(async () => { server.close(); await pool.end(); });
beforeEach(() => { mails.length = 0; resetIpLimits(); });

/** Sign up and verify; returns the cookie of the new session. */
async function signUp(email: string, pw = 'secret-pass-1') {
  await form('/signup', { email });
  const t = tokenIn('verify');
  const r = await form(`/verify/${t}`, { password: pw, password2: pw });
  assert.equal(r.headers.get('location'), '/');
  return cookieOf(r);
}

test('sign-up: link by email, nothing works before it, then a password and a login with no family yet', async () => {
  const r = await form('/signup', { email: 'New@X.test' });
  assert.equal(r.headers.get('location'), '/login');
  assert.equal(mails.length, 1);
  assert.equal(mails[0]!.to, 'new@x.test');
  const t = tokenIn('verify');
  assert.equal((await one(`select count(*)::int n from email_verifications where token_hash = $1`, [t])).n, 0); // raw token not stored
  // not usable before the link is used
  assert.equal((await form('/login', { email: 'new@x.test', password: '!' })).headers.get('location'), '/login');
  assert.equal((await one(`select email_verified_at from users where email = 'new@x.test'`)).email_verified_at, null);
  assert.equal((await get(`/verify/${t}`)).status, 200); // opening the link does not use it
  assert.equal((await form(`/verify/${t}`, { password: 'short', password2: 'short' })).headers.get('location'), `/verify/${t}`); // bad password: link still alive
  const ok = await form(`/verify/${t}`, { password: 'secret-pass-1', password2: 'secret-pass-1' });
  const cookie = cookieOf(ok);
  assert.equal(ok.headers.get('location'), '/');
  assert.equal((await get('/', cookie)).headers.get('location'), '/welcome'); // no family yet
  assert.equal((await get('/accounts', cookie)).headers.get('location'), '/welcome');
  assert.equal((await get('/welcome', cookie)).status, 200);
  // a later login works the same way
  const login = await form('/login', { email: 'new@x.test', password: 'secret-pass-1' });
  assert.equal(login.headers.get('location'), '/');
});

test('verification link: works once, expires after 10 minutes, and a newer link replaces an older one', async () => {
  await form('/signup', { email: 'once@x.test' });
  const t1 = tokenIn('verify');
  assert.match((await one(`select (expires_at - created_at)::text d from email_verifications order by created_at desc limit 1`)).d, /^00:10:00/);
  await form('/signup', { email: 'once@x.test' }); // wait is 0 in tests
  const t2 = tokenIn('verify');
  assert.equal((await get(`/verify/${t1}`)).headers.get('location'), '/signup'); // replaced
  assert.equal((await form(`/verify/${t1}`, { password: 'secret-pass-1', password2: 'secret-pass-1' })).headers.get('location'), '/signup');
  assert.equal((await get(`/verify/${t2}`)).status, 200);
  assert.equal((await form(`/verify/${t2}`, { password: 'secret-pass-1', password2: 'secret-pass-1' })).headers.get('location'), '/');
  assert.equal((await form(`/verify/${t2}`, { password: 'other-pass-22', password2: 'other-pass-22' })).headers.get('location'), '/signup'); // used
  assert.equal((await one(`select count(*)::int n from users where email = 'once@x.test'`)).n, 1);

  await form('/signup', { email: 'late@x.test' });
  const t3 = tokenIn('verify');
  await pool.owner.query(`update email_verifications set expires_at = now() - interval '1 second' where used_at is null`);
  assert.equal((await get(`/verify/${t3}`)).headers.get('location'), '/signup'); // expired
  assert.equal((await form(`/verify/${t3}`, { password: 'secret-pass-1', password2: 'secret-pass-1' })).headers.get('location'), '/signup');
  assert.equal((await one(`select email_verified_at from users where email = 'late@x.test'`)).email_verified_at, null);
});

test('a registered address gets the same answer and no email; nobody can take over an address before its owner', async () => {
  await signUp('taken@x.test');
  mails.length = 0;
  const a = await form('/signup', { email: 'taken@x.test' });
  const b = await form('/signup', { email: 'fresh@x.test' });
  assert.equal(a.headers.get('location'), b.headers.get('location'));
  assert.equal(a.headers.get('set-cookie')!.replace(/%20/g, ' '), b.headers.get('set-cookie')!.replace(/%20/g, ' '));
  assert.equal(mails.length, 1);
  assert.equal(mails[0]!.to, 'fresh@x.test');
  // the password is chosen only after the link: a stranger who typed the address cannot set it
  assert.equal((await form('/login', { email: 'fresh@x.test', password: 'anything-1' })).headers.get('location'), '/login');
});

test('60-second wait: a second request for the same person sends nothing (sign-up, reset, invite)', async () => {
  setEnv('RESEND_SECONDS', '60');
  try {
    await form('/signup', { email: 'wait@x.test' });
    await form('/signup', { email: 'wait@x.test' });
    assert.equal(mails.length, 1);
    await pool.owner.query(`update email_verifications set created_at = now() - interval '61 seconds'`);
    await form('/signup', { email: 'wait@x.test' });
    assert.equal(mails.length, 2); // after the wait it sends again

    // reset
    const verify = tokenIn('verify');
    await form(`/verify/${verify}`, { password: 'secret-pass-1', password2: 'secret-pass-1' });
    mails.length = 0;
    await requestReset(pool, send, 'http://x.test', 'wait@x.test');
    await requestReset(pool, send, 'http://x.test', 'wait@x.test');
    assert.equal(mails.length, 1);
    await pool.owner.query(`update password_resets set created_at = now() - interval '61 seconds'`);
    await requestReset(pool, send, 'http://x.test', 'wait@x.test');
    assert.equal(mails.length, 2);

    // invite
    mails.length = 0;
    const m = await createMember(pool, 'Waiter', false);
    await sendInvite(pool, send, 'http://x.test', m, 'w@x.test', m);
    await assert.rejects(sendInvite(pool, send, 'http://x.test', m, 'w@x.test', m), /wait/i);
    assert.equal(mails.length, 1);
    await pool.owner.query(`update invites set created_at = now() - interval '61 seconds'`);
    await sendInvite(pool, send, 'http://x.test', m, 'w@x.test', m);
    assert.equal(mails.length, 2);
    // an invite stays valid 7 days
    assert.match((await one(`select (expires_at - created_at)::text d from invites order by created_at desc limit 1`)).d, /^7 days/);
  } finally { setEnv('RESEND_SECONDS', '0'); }
});

test('password reset: link lasts 10 minutes, works once, and the old 60-minute rule is gone', async () => {
  await signUp('reset@x.test', 'first-pass-11');
  mails.length = 0;
  await requestReset(pool, send, 'http://x.test', 'reset@x.test');
  assert.match(mails[0]!.html, /expires in 10 minutes/);
  assert.match((await one(`select (expires_at - created_at)::text d from password_resets order by created_at desc limit 1`)).d, /^00:10:00/);
  const t = tokenIn('reset');
  assert.equal(await resetPassword(pool, t, 'second-pass-2'), true);
  assert.equal(await resetPassword(pool, t, 'third-pass-33'), false);
  await requestReset(pool, send, 'http://x.test', 'reset@x.test');
  const t2 = tokenIn('reset');
  await pool.owner.query(`update password_resets set expires_at = now() - interval '1 second' where used_at is null`);
  assert.equal(await resetPassword(pool, t2, 'third-pass-33'), false);
  // a person with no family can reset too
  assert.equal((await one(`select count(*)::int n from members m join users u on u.id = m.user_id where u.email = 'reset@x.test'`)).n, 0);
});

test('email caps: the hourly and the daily limit stop sending, without telling the person', async () => {
  setEnv('MAX_EMAILS_PER_HOUR', '4'); // sign-up links may use half of each cap (security audit fix), so 2 here
  try {
    await pool.owner.query('delete from email_log');
    for (const e of ['c1@x.test', 'c2@x.test', 'c3@x.test']) assert.equal((await form('/signup', { email: e })).headers.get('location'), '/login');
    assert.equal(mails.length, 2); // the third was not sent
    assert.equal((await one(`select count(*)::int n from users where email = 'c3@x.test'`)).n, 0); // and left nothing behind
    await pool.owner.query(`update email_log set sent_at = now() - interval '2 hours'`);
    await form('/signup', { email: 'c3@x.test' });
    assert.equal(mails.length, 3); // the hour passed
    setEnv('MAX_EMAILS_PER_HOUR', '1000');
    setEnv('MAX_EMAILS_PER_DAY', '6'); // half is 3: c1, c2 (2h ago) and c3 already count for the day
    await form('/signup', { email: 'c4@x.test' });
    assert.equal(mails.length, 3);
    await pool.owner.query(`update email_log set sent_at = now() - interval '2 days'`);
    await form('/signup', { email: 'c4@x.test' });
    assert.equal(mails.length, 4);
  } finally { setEnv('MAX_EMAILS_PER_HOUR'); setEnv('MAX_EMAILS_PER_DAY'); }
});

test('sign-up attempts per IP address are limited', async () => {
  setEnv('MAX_SIGNUPS_PER_IP_HOUR', '2');
  try {
    for (const e of ['i1@x.test', 'i2@x.test', 'i3@x.test']) await form('/signup', { email: e });
    assert.equal(mails.length, 2);
  } finally { setEnv('MAX_SIGNUPS_PER_IP_HOUR', '1000'); }
});

test('abandoned unverified sign-ups are purged after 7 days; old email log rows after 30', async () => {
  await form('/signup', { email: 'old@x.test' });
  await pool.owner.query(`update users set created_at = now() - interval '8 days' where email = 'old@x.test'`);
  await pool.owner.query(`update email_log set sent_at = now() - interval '31 days'`);
  await form('/signup', { email: 'trigger@x.test' });
  assert.equal((await one(`select count(*)::int n from users where email = 'old@x.test'`)).n, 0);
  assert.equal((await one(`select count(*)::int n from email_log where sent_at < now() - interval '30 days'`)).n, 0);
});

test('create a family: owner, own wallet, starter categories, cap of 3, and only its own data is visible', async () => {
  const cookie = await signUp('maker@x.test');
  const bad = await form('/family', { family: '', name: 'Maya' }, cookie);
  assert.equal(bad.headers.get('location'), '/welcome');
  assert.equal((await one(`select count(*)::int n from families`)).n, 1); // only the test's own family so far
  const r = await form('/family', { family: 'Maker Home', name: 'Maya' }, cookie);
  assert.equal(r.headers.get('location'), '/');
  const f = await one(`select id, created_by from families where name = 'Maker Home'`);
  assert.equal(f.created_by, (await one(`select id from users where email = 'maker@x.test'`)).id);
  const m = await one(`select id, name, is_admin from members where family_id = $1`, [f.id]);
  assert.deepEqual([m.name, m.is_admin], ['Maya', true]);
  assert.equal((await one(`select count(*)::int n from accounts where family_id = $1 and kind = 'wallet' and member_id = $2`, [f.id, m.id])).n, 1);
  assert.equal((await one(`select count(*)::int n from categories where family_id = $1`, [f.id])).n, 20);
  // the session now opens that family, as its owner, and sees nothing of the test family
  const home = await get('/', cookie);
  assert.equal(home.status, 200);
  assert.equal((await get('/members', cookie)).status, 200);
  assert.doesNotMatch(await (await get('/accounts', cookie)).text(), /Owner wallet/);
  // cap
  await form('/family', { family: 'Second', name: 'Maya' }, cookie);
  await form('/family', { family: 'Third', name: 'Maya' }, cookie);
  const fourth = await form('/family', { family: 'Fourth', name: 'Maya' }, cookie);
  assert.equal(fourth.headers.get('location'), '/families');
  assert.equal((await one(`select count(*)::int n from families where created_by = (select id from users where email = 'maker@x.test')`)).n, 3);
  assert.equal((await one(`select count(*)::int n from families where name = 'Fourth'`)).n, 0);
  // the people of another family cannot be reached through the new one
  assert.equal((await one(`select count(*)::int n from members where family_id = (select id from families where name = 'Maker Home') and name = 'Owner'`)).n, 0);
});

test('an invite sent before sign-up is not joined by signing up; the person joins by accepting the link (consent)', async () => {
  const owner = await createMember(pool, 'Boss', true);
  const pending = await createMember(pool, 'Guest', false);
  await sendInvite(pool, send, 'http://x.test', pending, 'guest@x.test', owner);
  const t = tokenIn('invite');
  mails.length = 0;
  const cookie = await signUp('guest@x.test');
  assert.equal((await get('/', cookie)).headers.get('location'), '/welcome'); // not joined by itself
  assert.equal((await one(`select user_id is null open from members where id = $1`, [pending])).open, true);
  assert.equal((await form(`/invite/${t}`, { answer: 'join' }, cookie)).headers.get('location'), '/');
  assert.equal((await get('/', cookie)).status, 200);
  assert.equal((await one(`select accepted_at is not null a from invites where member_id = $1`, [pending])).a, true);
});

test('an unverified sign-up does not block an invite to the same address', async () => {
  await form('/signup', { email: 'half@x.test' }); // never verified
  const m = await createMember(pool, 'Half', false);
  await sendInvite(pool, send, 'http://x.test', m, 'half@x.test', m);
  const t = tokenIn('invite');
  const r = await form(`/invite/${t}`, { password: 'secret-pass-1', password2: 'secret-pass-1' });
  assert.equal(r.headers.get('location'), '/');
  assert.equal((await one(`select count(*)::int n from users where email = 'half@x.test' and email_verified_at is not null`)).n, 1);
});
