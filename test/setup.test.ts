import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { ensureAdmin } from '../src/people.ts';
import type { Pool } from '../src/db.ts';

let pool: Pool, server: Server, base: string;
const mails: { to: string; html: string }[] = [];
const send = async (to: string, _s: string, h: string) => void mails.push({ to, html: h });
const linkIn = (h: string) => /href="([^"]*\/invite\/[^"]+)"/.exec(h)![1]!;

before(async () => {
  pool = await testPool();
  await ensureAdmin(pool, send, 'http://x.test', 'Owner', 'Owner@Example.com');
  server = createApp({ pool, send, appUrl: 'http://x.test' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
after(async () => {
  server.close();
  await pool.end();
});

/** Tiny browser: keeps cookies, does not follow redirects. */
function browser() {
  const jar = new Map<string, string>();
  return async (path: string, form?: Record<string, string>) => {
    const r = await fetch(path.startsWith('http') ? path : base + path, {
      method: form ? 'POST' : 'GET', redirect: 'manual',
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form && new URLSearchParams(form),
    });
    for (const c of r.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const [k, ...v] = kv!.split('=');
      v.join('=') ? jar.set(k!, v.join('=')) : jar.delete(k!);
    }
    return { status: r.status, loc: r.headers.get('location'), text: await r.text() };
  };
}
const accept = async (b: ReturnType<typeof browser>, mail: { html: string }, pw: string) => {
  const link = linkIn(mail.html).replace('http://x.test', '');
  assert.equal((await b(link)).status, 200);
  assert.equal((await b(link, { password: pw, password2: pw })).loc, '/');
};

test('login needs an invite; invited admin and member work; roles are enforced', async () => {
  const owner = browser();
  assert.equal((await owner('/')).loc, '/login'); // not logged in
  assert.equal((await owner('/invite/made-up-token')).status, 404); // no invite, no sign-up
  assert.equal((await owner('/login', { email: 'owner@example.com', password: 'whatever1' })).loc, '/login'); // not accepted yet

  assert.equal(mails.length, 1);
  assert.equal(mails[0]!.to, 'owner@example.com');
  await accept(owner, mails[0]!, 'owner-pass-1');
  assert.match((await owner('/members')).text, /Owner/);

  // owner creates a bank account with a big opening balance and invites a member
  await owner('/accounts', { name: 'HDFC', kind: 'bank', opening: '99,99,99,999.99', date: '2026-04-01' });
  assert.equal((await pool.query(`select opening_balance_paise p from accounts where name = 'HDFC'`)).rows[0].p, 99999999999);
  await owner('/accounts', { name: 'Box', kind: 'cash', opening: '0' });
  const boxId = (await pool.query(`select id from accounts where name = 'Box'`)).rows[0].id;
  await owner(`/accounts/${boxId}/edit`, { name: 'Cash box', opening: '-50.5' }); // opening balance editable after create
  assert.deepEqual((await pool.query(`select name, opening_balance_paise p from accounts where id = $1`, [boxId])).rows[0], { name: 'Cash box', p: -5050 });
  await owner('/members/invite', { name: 'Asha', email: 'asha@example.com' });
  assert.equal((await pool.query(`select count(*)::int n from accounts where kind = 'wallet'`)).rows[0].n, 2); // wallet per member
  const asha = browser();
  await accept(asha, mails[1]!, 'asha-pass-1');

  // member: sees own wallet only, no owner pages
  let home = (await asha('/')).text;
  assert.match(home, /Asha wallet/);
  assert.doesNotMatch(home, /HDFC/);
  assert.equal((await asha('/members')).status, 403);
  assert.equal((await asha('/accounts', { name: 'X', kind: 'cash', opening: '0', date: '2026-04-01' })).status, 403);

  // owner grants view access -> member now sees the account
  const accId = (await pool.query(`select id from accounts where name = 'HDFC'`)).rows[0].id;
  const memId = (await pool.query(`select id from members where name = 'Asha'`)).rows[0].id;
  await owner(`/accounts/${accId}/access`, { [`role_${memId}`]: 'view' });
  home = (await asha('/')).text;
  assert.match(home, /HDFC/);
  assert.match(home, /View only/);
  assert.match(home, /₹99,99,99,999\.99/);

  // used invite cannot be reused; wrong password rejected
  assert.equal((await browser()(linkIn(mails[1]!.html).replace('http://x.test', ''))).status, 404);
  assert.equal((await browser()('/login', { email: 'asha@example.com', password: 'nope' })).loc, '/login');
});

test('database blocks a second admin and a wallet without a member', async () => {
  await assert.rejects(pool.query(`insert into members (name, is_admin) values ('Two', true)`));
  await assert.rejects(pool.query(`insert into accounts (name, kind, opening_date) values ('w', 'wallet', now())`));
});

test('categories: starter list, add, duplicate refused, hide', async () => {
  const owner = browser();
  await owner('/login', { email: 'owner@example.com', password: 'owner-pass-1' });
  await owner('/categories', { type: 'expense', name: 'Tuition' });
  await owner('/categories', { type: 'expense', name: 'Tuition' }); // duplicate
  const n = await pool.query(`select count(*)::int n from categories where name = 'Tuition'`);
  assert.equal(n.rows[0].n, 1);
  await owner('/categories', { type: 'expense', name: 'Pets', icon: 'gift' });
  await owner('/categories', { type: 'expense', name: 'Games', icon: '<script>' }); // not in the built-in set
  const icons = (await pool.query(`select name, icon from categories where name in ('Pets', 'Games', 'Fuel') order by name`)).rows;
  assert.deepEqual(icons, [{ name: 'Fuel', icon: 'fuel' }, { name: 'Games', icon: null }, { name: 'Pets', icon: 'gift' }]);
  const id = (await pool.query(`select id from categories where name = 'Fuel'`)).rows[0].id;
  await owner(`/categories/${id}/toggle`, {});
  assert.equal((await pool.query(`select active from categories where id = $1`, [id])).rows[0].active, false);
});
