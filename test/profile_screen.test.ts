// UI redesign phase 7: Profile screen show the same maths and keep the same rules.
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
  server = createApp({ pool: db.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  const u = (await db.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ('owner@x.test', 'x', now(), $1) returning id`, [db.familyId])).rows[0].id;
  await db.owner.query('update members set user_id = $1 where id = $2', [u, ids.owner]);
  sid.owner = newToken();
  await db.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid.owner!), u, db.familyId]);
});
after(async () => { server.close(); await db.end(); });

test('profile shows the saved values, email is read-only, and saving keeps the same rules', async () => {
  let p = (await go('owner', '/profile')).text;
  assert.match(p, /value="Owner"/); assert.match(p, /value="owner@x.test"[^>]*readonly/);
  assert.doesNotMatch(p, /name="email"/);
  assert.equal((await go('owner', '/profile', { name: 'Owner', phone: '+91 98765 43210', dob: '25/12/1990' })).status, 302);
  assert.deepEqual((await one(`select phone, date_of_birth::text dob from users where email = 'owner@x.test'`)), { phone: '+91 98765 43210', dob: '1990-12-25' });
  p = (await go('owner', '/profile')).text;
  assert.match(p, /value="\+91 98765 43210"/); assert.match(p, /value="25\/12\/1990"/);
  const r = await go('owner', '/profile', { name: 'Owner', phone: '', dob: 'abc' });
  assert.equal(r.status, 302);
  assert.equal((await one(`select date_of_birth::text dob from users where email = 'owner@x.test'`)).dob, '1990-12-25', 'a bad date saves nothing');
});
