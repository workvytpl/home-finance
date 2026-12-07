// UI redesign phase 10: sign-in and system screens show the same maths and keep the same rules.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { createMember } from '../src/people.ts';

let db: TestDb, server: Server, base: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {};
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  return { status: r.status, text: await r.text() };
};
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/\s+/g, ' ');
before(async () => {
  db = await testPool();
  ids.owner = await createMember(db, 'Owner', true);
  ids.asha = await createMember(db, 'asha', false);
  server = createApp({ pool: db.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  for (const n of ['owner', 'asha']) {
    const u = (await db.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${n}@x.test`, db.familyId])).rows[0].id;
    await db.owner.query('update members set user_id = $1 where id = $2', [u, ids[n]]);
    sid[n] = newToken();
    await db.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[n]!), u, db.familyId]);
  }
});
after(async () => { server.close(); await db.end(); });
const anon = async (url: string) => { const r = await fetch(base + url, { redirect: 'manual' }); return { status: r.status, text: await r.text() }; };

test('sign-in pages keep their fields, labels and links; the error message is shown with an alert role', async () => {
  const l = (await anon('/login')).text;
  assert.match(l, /name="email"[^>]*autocomplete="username"/); assert.match(l, /name="password"[^>]*autocomplete="current-password"/);
  assert.match(l, /href="\/forgot"/); assert.match(l, /href="\/signup"/); assert.doesNotMatch(l, /class="tabs"/, 'no app navigation when logged out');
  const r = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email: 'no@x.test', password: 'wrong' }) });
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/login');
  const flashCookie = r.headers.getSetCookie().find((c) => c.startsWith('flash='))!.split(';')[0]!;
  const shown = await (await fetch(base + '/login', { headers: { cookie: flashCookie } })).text();
  assert.match(shown, /role="alert"/); assert.match(txt(shown), /Wrong email or password\./);
  for (const u of ['/signup', '/forgot']) assert.match((await anon(u)).text, /name="email"/);
});

test('system pages: unknown URL, no permission, missing record and a server error all show the branded page with the right status', async () => {
  const a = await anon('/no-such-page');
  assert.equal(a.status, 404); assert.match(txt(a.text), /Page not found/); assert.doesNotMatch(a.text, /Cannot GET/);
  const inn = await go('owner', '/no-such-page');
  assert.equal(inn.status, 404); assert.match(inn.text, /class="tabs"/);
  const f = await go('asha', '/members');
  assert.equal(f.status, 403); assert.match(txt(f.text), /Only the owner can open this page/);
  const z = '00000000-0000-0000-0000-000000000000';
  for (const u of [`/loans/${z}`, `/investments/${z}`, `/accounts/${z}`, `/categories/${z}`]) {
    const r = await go('owner', u); assert.equal(r.status, 404, u); assert.match(txt(r.text), /We could not find/, u);
  }
  assert.equal((await anon('/invite/nope')).status, 404);
  // a failing database lookup: the error handler answers with the branded 500 page
  const broken = createApp({ pool: { query: async () => { throw new Error('boom'); } } as never, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  try {
    const r = await fetch(`http://localhost:${(broken.address() as { port: number }).port}/login`, { headers: { cookie: 'sid=abc' } });
    assert.equal(r.status, 500); assert.match(txt(await r.text()), /Something went wrong on our side/);
  } finally { broken.close(); }
});
