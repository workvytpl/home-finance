import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { createMember } from '../src/people.ts';
import { hashPassword, verifyPassword } from '../src/auth.ts';
import { parseDate, requestReset, resetPassword } from '../src/profile.ts';
import type { TestDb } from './helpers.ts';

let pool: TestDb, server: Server, base: string;
const mails: { to: string; html: string }[] = [];
const send = async (to: string, _s: string, h: string) => void mails.push({ to, html: h });
const quiet = console.log;
const ids: Record<string, string> = {};

before(async () => {
  console.log = () => {}; // keep the reset links out of test output
  pool = await testPool();
  for (const [name, email, admin] of [['Owner', 'owner@x.test', true], ['Asha', 'asha@x.test', false]] as const) {
    const m = await createMember(pool, name, admin);
    const u = (await pool.query(`insert into users (email, password_hash, email_verified_at) values ($1, $2, now()) returning id`, [email, await hashPassword('old-pass-1')])).rows[0].id;
    await pool.query('update members set user_id = $1 where id = $2', [u, m]);
    ids[name] = m;
  }
  server = createApp({ pool: pool.app, send, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
after(async () => {
  console.log = quiet;
  server.close();
  await pool.end();
});

async function login(email: string, password = 'old-pass-1') {
  const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password }) });
  return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
const post = (path: string, cookie: string, form: Record<string, string>) =>
  fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
const tokenIn = () => /\/reset\/([^"]+)"/.exec(mails.at(-1)!.html)![1]!;

test('profile: edits name, phone and DOB (DD/MM/YYYY); only the logged-in member is changed', async () => {
  const asha = await login('asha@x.test');
  const r = await post('/profile', asha, { name: 'Ashu', phone: '98765 43210', dob: '25/12/1990', member_id: ids.Owner! });
  assert.equal(r.headers.get('location'), '/profile');
  const rows = (await pool.query(`select m.name, u.phone, u.date_of_birth::text dob from members m join users u on u.id = m.user_id order by m.name`)).rows;
  assert.deepEqual(rows, [{ name: 'Ashu', phone: '98765 43210', dob: '1990-12-25' }, { name: 'Owner', phone: null, dob: null }]);
  assert.equal((await pool.query(`select name from accounts where member_id = $1 and kind = 'wallet'`, [ids.Asha])).rows[0].name, 'Ashu wallet');
  assert.match(await (await fetch(base + '/profile', { headers: { cookie: asha } })).text(), /value="25\/12\/1990"/);
  assert.equal((await fetch(base + '/profile', { redirect: 'manual' })).headers.get('location'), '/login'); // logged out: no access
  // bad input changes nothing
  await post('/profile', asha, { name: 'X', phone: 'abc', dob: '' });
  await post('/profile', asha, { name: 'X', phone: '', dob: '31/02/1990' });
  assert.equal((await pool.query(`select name from members where id = $1`, [ids.Asha])).rows[0].name, 'Ashu');
  assert.equal(parseDate('29/02/2023'), null);
  assert.equal(parseDate('29/02/2024'), '2024-02-29');
});

test('forgot password: same answer for unknown email, token stored hashed, single use, expires', async () => {
  mails.length = 0;
  const a = await post('/forgot', '', { email: 'nobody@x.test' });
  const b = await post('/forgot', '', { email: 'asha@x.test' });
  assert.equal(a.headers.get('location'), b.headers.get('location'));
  assert.equal(a.headers.get('set-cookie'), b.headers.get('set-cookie'));
  assert.equal(mails.length, 1);
  const token = tokenIn();
  assert.equal((await pool.query(`select count(*)::int n from password_resets where token_hash = $1`, [token])).rows[0].n, 0); // raw token not stored

  const oldSession = await login('asha@x.test');
  assert.equal(await resetPassword(pool, token, 'new-pass-22'), true);
  assert.equal(await resetPassword(pool, token, 'other-pass-3'), false); // single use
  assert.ok(await verifyPassword('new-pass-22', (await pool.owner.query(`select password_hash from users where email = 'asha@x.test'`)).rows[0].password_hash));
  assert.equal((await fetch(base + '/', { redirect: 'manual', headers: { cookie: oldSession } })).headers.get('location'), '/login'); // old sessions ended

  await requestReset(pool, send, 'http://x.test', 'asha@x.test');
  const t2 = tokenIn();
  await pool.query(`update password_resets set expires_at = now() - interval '1 second' where used_at is null`);
  assert.equal(await resetPassword(pool, t2, 'third-pass-4'), false); // expired
  await requestReset(pool, send, 'http://x.test', 'asha@x.test');
  await requestReset(pool, send, 'http://x.test', 'asha@x.test');
  assert.equal(await resetPassword(pool, t2, 'third-pass-4'), false); // an older link dies when a newer one is asked for
});
