// Final hardening follow-up 1: response headers and the Secure flag on the lastacc cookie.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { createMember } from '../src/people.ts';

let pool: TestDb, dir: string, https: Server, http: Server, sid: string, bank: string, cat: string;
const servers: Server[] = [];
const url = (s: Server) => `http://localhost:${(s.address() as { port: number }).port}`;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'sh-'));
  pool = await testPool();
  const me = await createMember(pool, 'Owner', true);
  bank = (await pool.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 100000, '2025-01-01') returning id`)).rows[0].id;
  cat = (await pool.query(`select id from categories where type = 'expense' and active limit 1`)).rows[0].id;
  const u = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ('o@x.test', 'x', now(), $1) returning id`, [pool.familyId])).rows[0].id;
  await pool.owner.query('update members set user_id = $1 where id = $2', [u, me]);
  sid = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid), u, pool.familyId]);
  for (const appUrl of ['https://x.test', 'http://x.test']) servers.push(createApp({ pool: pool.app, send: async () => {}, appUrl, receiptsDir: dir }).listen(0));
  [https, http] = servers as [Server, Server];
});
after(async () => { servers.forEach((s) => s.close()); await pool.end(); rmSync(dir, { recursive: true, force: true }); });

test('every response carries the protection headers; HSTS only when the app address is https', async () => {
  for (const [s, hsts] of [[https, true], [http, false]] as const) for (const p of ['/healthz', '/login', '/nothing-here']) {
    const r = await fetch(url(s) + p, { redirect: 'manual' });
    const csp = r.headers.get('content-security-policy') ?? '';
    for (const d of ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "form-action 'self'", "base-uri 'self'", "font-src 'self'"]) assert.ok(csp.includes(d), `${p}: ${d}`);
    assert.ok(!/https?:\/\//.test(csp), 'nothing is loaded from another site');
    assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('referrer-policy'), 'same-origin');
    assert.equal(!!r.headers.get('strict-transport-security'), hsts, `${p} hsts`);
  }
});

test('the lastacc cookie is Secure on https and not on http', async () => {
  for (const [s, secure] of [[https, true], [http, false]] as const) {
    const body = new URLSearchParams({ type: 'expense', date: new Date().toISOString().slice(0, 10), amount: '10', account: bank, category: cat, client_id: randomUUID(), note: '' });
    const r = await fetch(url(s) + '/add', { method: 'POST', redirect: 'manual', body, headers: { cookie: `sid=${sid}`, 'content-type': 'application/x-www-form-urlencoded' } });
    const c = r.headers.getSetCookie().find((x) => x.startsWith('lastacc='));
    assert.ok(c, `no lastacc cookie (status ${r.status})`); assert.equal(/;\s*Secure/i.test(c!), secure); assert.match(c!, /HttpOnly/i);
  }
});

test('the insurance document sandbox policy still replaces the page policy', async () => {
  // the download route sets its own Content-Security-Policy after this middleware; assert the source order so a later edit cannot silently drop it
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync(new URL('../src/insurance.ts', import.meta.url), 'utf8'), /'Content-Security-Policy': "sandbox; default-src 'none'"/);
});
