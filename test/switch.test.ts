import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { resetIpLimits } from '../src/limits.ts';

let pool: TestDb, server: Server, base: string;
const mails: { to: string; html: string }[] = [];
const send = async (to: string, _s: string, h: string) => void mails.push({ to, html: h });
const form = (path: string, body: Record<string, string>, cookie = '') =>
  fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
const get = (path: string, cookie = '') => fetch(base + path, { redirect: 'manual', headers: { cookie } });
const cookieOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c!.startsWith('flash=')).join('; ');
const one = async (sql: string, p: unknown[] = []) => (await pool.owner.query(sql, p)).rows[0];

before(async () => {
  pool = await testPool();
  server = createApp({ pool: pool.app, send, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
after(async () => { server.close(); await pool.end(); });
beforeEach(() => { mails.length = 0; resetIpLimits(); });

async function signUp(email: string) {
  await form('/signup', { email });
  const t = /\/verify\/([^"]+)"/.exec(mails.at(-1)!.html)![1]!;
  return cookieOf(await form(`/verify/${t}`, { password: 'secret-pass-1', password2: 'secret-pass-1' }));
}
const createFam = (cookie: string, family: string) => form('/family', { family, name: 'Me' }, cookie);
const famId = async (name: string) => (await one('select id from families where name = $1', [name])).id as string;
const active = async (email: string) => (await one(`select f.name from sessions s join users u on u.id = s.user_id join families f on f.id = s.family_id where u.email = $1 order by s.created_at desc limit 1`, [email]))?.name;

test('switch only into families you belong to; data of A is not visible in B; header and menu show the family', async () => {
  const a = await signUp('a@x.test'), b = await signUp('b@x.test');
  await createFam(a, 'Alpha'); await createFam(b, 'Beta');
  await form('/family', { family: 'Alpha Two', name: 'Me' }, a);
  const alpha = await famId('Alpha'), beta = await famId('Beta');
  // an account only in Alpha
  await pool.owner.query(`insert into accounts (family_id, name, kind, opening_date) values ($1, 'Alpha Secret Bank', 'bank', '2026-01-01') on conflict do nothing`, [alpha]);
  // A is in Alpha Two now (created last). Switch back to Alpha.
  assert.equal(await active('a@x.test'), 'Alpha Two');
  assert.ok(!(await (await get('/accounts', a)).text()).includes('Alpha Secret Bank'));
  assert.equal((await form('/families/switch', { id: alpha }, a)).headers.get('location'), '/');
  assert.equal(await active('a@x.test'), 'Alpha');
  const home = await (await get('/accounts', a)).text();
  assert.ok(home.includes('Alpha Secret Bank'));
  assert.match(home, /class="fam"[^>]*>Alpha</); // header shows the active family
  assert.ok(home.includes('Alpha Two') && home.includes('Owner')); // menu lists both with role
  // not a member of Beta: refused, session unchanged
  const r = await form('/families/switch', { id: beta }, a);
  assert.equal(r.headers.get('location'), '/');
  assert.equal(await active('a@x.test'), 'Alpha');
  assert.ok(!(await (await get('/accounts', a)).text()).includes('Beta'));
  assert.equal((await form('/families/switch', { id: 'not-an-id' }, a)).status, 302);
  assert.equal(await active('a@x.test'), 'Alpha');
  // B sees nothing of Alpha
  assert.ok(!(await (await get('/accounts', b)).text()).includes('Alpha Secret Bank'));
});

test('a removed member cannot switch in, and a session in a family they were removed from falls back', async () => {
  const a = await signUp('own@x.test'), m = await signUp('mem@x.test');
  await createFam(a, 'Own Fam'); await createFam(m, 'Mem Fam');
  const own = await famId('Own Fam');
  const u = (await one(`select id from users where email = 'mem@x.test'`)).id;
  await pool.owner.query(`insert into members (family_id, name, user_id) values ($1, 'Mem', $2)`, [own, u]);
  assert.equal((await form('/families/switch', { id: own }, m)).headers.get('location'), '/');
  assert.equal(await active('mem@x.test'), 'Own Fam');
  await pool.owner.query(`update members set active = false where family_id = $1 and user_id = $2`, [own, u]);
  assert.equal((await get('/accounts', m)).status, 200); // falls back to their own family instead of failing
  assert.equal(await active('mem@x.test'), 'Mem Fam');
  await form('/families/switch', { id: own }, m);
  assert.equal(await active('mem@x.test'), 'Mem Fam'); // refused
});

test('creating over the cap is refused', async () => {
  const c = await signUp('cap@x.test');
  for (const n of ['C1', 'C2', 'C3']) assert.equal((await createFam(c, n)).headers.get('location'), '/');
  const r = await createFam(c, 'C4');
  assert.equal(r.headers.get('location'), '/families');
  assert.equal((await one(`select count(*)::int n from families where name = 'C4'`)).n, 0);
  // the new family has the owner, a wallet and starter categories
  const f = await famId('C1');
  assert.equal((await one(`select count(*)::int n from members where family_id = $1 and is_admin`, [f])).n, 1);
  assert.equal((await one(`select count(*)::int n from accounts where family_id = $1 and kind = 'wallet'`, [f])).n, 1);
  assert.ok((await one(`select count(*)::int n from categories where family_id = $1`, [f])).n > 0);
});

test('owner renames; a member cannot; member leaves, owner cannot', async () => {
  const o = await signUp('ro@x.test'), m = await signUp('rm@x.test');
  await createFam(o, 'Ren Fam');
  const f = await famId('Ren Fam');
  const mu = (await one(`select id from users where email = 'rm@x.test'`)).id;
  await pool.owner.query(`insert into members (family_id, name, user_id) values ($1, 'Mem', $2)`, [f, mu]);
  await form('/families/switch', { id: f }, m);
  await form('/families/rename', { name: 'Hacked' }, m);
  assert.equal((await one(`select name from families where id = $1`, [f])).name, 'Ren Fam');
  await form('/families/rename', { name: 'Ren Fam 2' }, o);
  assert.equal((await one(`select name from families where id = $1`, [f])).name, 'Ren Fam 2');
  assert.match(await (await get('/', o)).text(), /class="fam"[^>]*>Ren Fam 2</);
  // owner cannot leave
  await form('/families/leave', {}, o);
  assert.equal((await one(`select active from members where family_id = $1 and is_admin`, [f])).active, true);
  // member leaves: row kept but inactive, session moves on (here: to a family of their own, or welcome)
  await form('/families/leave', {}, m);
  assert.equal((await one(`select active from members where family_id = $1 and user_id = $2`, [f, mu])).active, false);
  assert.equal((await get('/', m)).headers.get('location'), '/welcome'); // no other family
  assert.equal((await form('/families/switch', { id: f }, m)).headers.get('location'), '/welcome'); // refused, no family
  assert.equal((await get('/', m)).headers.get('location'), '/welcome');
});
