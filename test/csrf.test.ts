import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { realFetch, testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { csrfToken } from '../src/csrf.ts';
import { resetIpLimits } from '../src/limits.ts';

let pool: TestDb, server: Server, base: string;
const mails: { to: string; html: string }[] = [];
const send = async (to: string, _s: string, h: string) => void mails.push({ to, html: h });
// realFetch: nothing is added for us, so each test says exactly what the "browser" sends.
const post = (path: string, body: Record<string, string>, cookie: string, extra: Record<string, string> = {}) =>
  realFetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', ...extra }, body: new URLSearchParams(body) });
const sidOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c!.startsWith('sid='))!;
const tok = (cookie: string) => csrfToken(/sid=([^;]+)/.exec(cookie)![1]!);
const count = async (name: string) => Number((await pool.owner.query('select count(*) from categories where name = $1', [name])).rows[0].count);

before(async () => {
  pool = await testPool();
  server = createApp({ pool: pool.app, send, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
after(async () => { server.close(); await pool.end(); });
beforeEach(() => { mails.length = 0; resetIpLimits(); });

let n = 0;
async function signUp(who: string, family: string) {
  const email = `${who}${++n}@x.test`;
  await fetch(base + '/signup', { method: 'POST', body: new URLSearchParams({ email }) });
  const t = /\/verify\/([^"]+)"/.exec(mails.at(-1)!.html)![1]!;
  const sid = sidOf(await fetch(base + `/verify/${t}`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: 'secret-pass-1', password2: 'secret-pass-1' }) }));
  await fetch(base + '/family', { method: 'POST', redirect: 'manual', headers: { cookie: sid }, body: new URLSearchParams({ family, name: 'Me' }) });
  return sid;
}

test('every POST form in a page carries the token; signed-out pages get a csrf cookie', async () => {
  const r = await realFetch(base + '/login');
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('csrf='))!;
  assert.ok(cookie, 'csrf cookie set');
  assert.match(await r.text(), /<form method="post" action="\/login"><input type="hidden" name="_csrf" value="[\w-]+">/);
  const a = await signUp('a', 'Alpha');
  const page = await (await realFetch(base + '/categories', { headers: { cookie: a } })).text();
  const forms = page.match(/<form\b[^>]*method="post"[^>]*>/g)!.length;
  assert.ok(forms >= 2);
  assert.equal(page.split(`name="_csrf" value="${tok(a)}"`).length - 1, forms + 0);
  assert.ok(!(await realFetch(base + '/healthz')).headers.get('content-type')!.includes('html'));
});

test('missing, wrong, foreign-session token and foreign Origin/Referer are all refused and change nothing', async () => {
  const a = await signUp('a', 'Alpha'), b = await signUp('b', 'Beta');
  const body = { name: 'Forged', type: 'expense' };
  for (const [label, r] of [
    ['no token', await post('/categories', body, a)],
    ['wrong token', await post('/categories', { ...body, _csrf: 'nope' }, a)],
    ['other family member token', await post('/categories', { ...body, _csrf: tok(b) }, a)],
    ['foreign Origin', await post('/categories', { ...body, _csrf: tok(a) }, a, { origin: 'https://evil.example' })],
    ['Origin null', await post('/categories', { ...body, _csrf: tok(a) }, a, { origin: 'null' })],
    ['foreign Referer', await post('/categories', { ...body, _csrf: tok(a) }, a, { referer: 'https://evil.example/x' })],
  ] as const) {
    assert.equal(r.status, 403, label);
    assert.match(await r.text(), /did not come from VeeduPay/, label);
  }
  assert.equal(await count('Forged'), 0);
  // the right token from our own origin works
  const ok = await post('/categories', { ...body, _csrf: tok(a) }, a, { origin: base });
  assert.equal(ok.status, 302);
  assert.equal(await count('Forged'), 1);
});

test('sample of every module: no token means 403 (and the session stays)', async () => {
  const a = await signUp('a', 'Alpha');
  const routes = ['/add', '/entries/1/void', '/loans', '/loans/1/status', '/investments', '/investments/1/value', '/wallets/count', '/wallets/1/allowance',
    '/reminders', '/reminders/1/status', '/notifications/1/read', '/budgets/settings', '/budgets/disable', '/budgets/accounts', '/families/switch', '/families/rename', '/families/leave',
    '/profile', '/members/invite', '/accounts', '/categories', '/logout', '/family'];
  for (const p of routes) assert.equal((await post(p, {}, a)).status, 403, p);
  assert.equal((await realFetch(base + '/', { headers: { cookie: a } })).status, 200); // still signed in: logout did not run
});

test('sign-in forms: wrong or missing token refused, valid one signs in; logout needs the token', async () => {
  const a = await signUp('a', 'Alpha'), email = `a${n}@x.test`;
  const csrf = 'abc123', c = `csrf=${csrf}`;
  assert.equal((await post('/login', { email, password: 'secret-pass-1' }, c)).status, 403);
  assert.equal((await post('/login', { email, password: 'secret-pass-1', _csrf: 'x' }, c)).status, 403);
  assert.equal((await post('/login', { email, password: 'secret-pass-1', _csrf: csrfToken(csrf) }, '')).status, 403); // no cookie at all
  const ok = await post('/login', { email, password: 'secret-pass-1', _csrf: csrfToken(csrf) }, c, { origin: base });
  assert.equal(ok.status, 302);
  const out = await post('/logout', { _csrf: tok(a) }, a);
  assert.equal(out.status, 302);
  assert.equal((await realFetch(base + '/', { headers: { cookie: a }, redirect: 'manual' })).status, 302); // session gone
});

test('multipart Add entry form: refused without the token, passes the gate with it', async () => {
  const a = await signUp('a', 'Alpha');
  const mp = (token?: string) => {
    const f = new FormData();
    f.set('type', 'expense'); if (token) f.set('_csrf', token);
    return realFetch(base + '/add', { method: 'POST', redirect: 'manual', headers: { cookie: a }, body: f });
  };
  assert.equal((await mp()).status, 403);
  assert.equal((await mp('wrong')).status, 403);
  assert.notEqual((await mp(tok(a))).status, 403); // reaches the normal validation (sent back with a message)
  const f = new FormData(); f.set('type', 'expense'); f.set('_csrf', tok(a));
  assert.equal((await realFetch(base + '/add', { method: 'POST', redirect: 'manual', headers: { cookie: a, origin: 'https://evil.example' }, body: f })).status, 403);
});

test('switching family keeps working: the token follows the session, not the family', async () => {
  const a = await signUp('a', 'Switch One');
  await fetch(base + '/family', { method: 'POST', redirect: 'manual', headers: { cookie: a }, body: new URLSearchParams({ family: 'Switch Two', name: 'Me' }) });
  const id = (await pool.owner.query(`select id from families where name = 'Switch One'`)).rows[0].id;
  assert.equal((await post('/families/switch', { id, _csrf: tok(a) }, a)).status, 302);
  assert.equal((await post('/families/switch', { id }, a)).status, 403);
});
