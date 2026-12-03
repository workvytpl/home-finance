import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { addExistingUser } from '../src/people.ts';
import { LimitError, resetIpLimits } from '../src/limits.ts';

let pool: TestDb, server: Server, base: string;
const mails: { to: string; subject: string; html: string }[] = [];
const send = async (to: string, subject: string, html: string) => void mails.push({ to, subject, html });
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
beforeEach(() => { mails.length = 0; resetIpLimits(); process.env.RESEND_SECONDS = '0'; delete process.env.MAX_EMAILS_PER_HOUR; });

async function signUp(email: string) {
  await form('/signup', { email });
  const t = /\/verify\/([^"]+)"/.exec(mails.at(-1)!.html)![1]!;
  return cookieOf(await form(`/verify/${t}`, { password: 'secret-pass-1', password2: 'secret-pass-1' }));
}
const famId = async (name: string) => (await one('select id from families where name = $1', [name])).id as string;
const userId = async (email: string) => (await one('select id from users where email = $1', [email])).id as string;
const bank = async (fam: string, name: string) => (await one(`insert into accounts (family_id, name, kind, opening_date) values ($1, $2, 'bank', '2026-01-01') returning id`, [fam, name])).id as string;

test('existing login invited: added at once with chosen access, no password step, emailed, shows in Switch family', async () => {
  const a = await signUp('a@x.test'), b = await signUp('b@x.test');
  await form('/family', { family: 'Alpha', name: 'Anil' }, a);
  await form('/family', { family: 'Beta', name: 'Bela' }, b);
  const alpha = await famId('Alpha'), beta = await famId('Beta');
  const hdfc = await bank(alpha, 'HDFC'), betaBank = await bank(beta, 'Beta Bank');
  const before = (await one('select password_hash h from users where email = $1', ['b@x.test'])).h;
  mails.length = 0;

  const r = await form('/members/invite', { name: 'Bela in Alpha', email: 'b@x.test', [`role_${hdfc}`]: 'add' }, a);
  assert.equal(r.headers.get('location'), '/members');
  assert.equal(mails.length, 1);
  assert.equal(mails[0]!.to, 'b@x.test');
  assert.match(mails[0]!.html, /added to the family <b>Alpha<\/b>/);
  assert.ok(!mails[0]!.html.includes('/invite/')); // no invite link, no password step
  assert.equal((await one('select count(*)::int n from invites where email = $1', ['b@x.test'])).n, 0);
  assert.equal((await one('select password_hash h from users where email = $1', ['b@x.test'])).h, before);
  // membership, own wallet, and the access chosen, only in Alpha
  const m = await one(`select id, name, active from members where family_id = $1 and user_id = $2`, [alpha, await userId('b@x.test')]);
  assert.deepEqual([m.name, m.active], ['Bela in Alpha', true]);
  assert.equal((await one(`select count(*)::int n from accounts where member_id = $1 and kind = 'wallet'`, [m.id])).n, 1);
  assert.deepEqual((await pool.owner.query('select account_id, role from account_access where member_id = $1', [m.id])).rows, [{ account_id: hdfc, role: 'add' }]);
  // B's own family is untouched and B now sees Alpha in the Switch family list
  assert.equal((await one('select count(*)::int n from members where family_id = $1', [beta])).n, 1);
  assert.equal((await one('select count(*)::int n from account_access where account_id = $1', [betaBank])).n, 0);
  const fams = await (await get('/families', b)).text();
  assert.ok(fams.includes('Alpha') && fams.includes('Beta'));
  assert.equal((await form('/families/switch', { id: alpha }, b)).headers.get('location'), '/');
  assert.match(await (await get('/', b)).text(), /HDFC/);
  // inviting the same person again: already in
  const again = await form('/members/invite', { name: 'X', email: 'b@x.test' }, a);
  assert.equal(again.headers.get('location'), '/members');
  assert.equal(mails.length, 1);
  assert.equal((await one('select count(*)::int n from members where family_id = $1', [alpha])).n, 2);
});

test('an email with no login still gets the 7-day invite link, with access', async () => {
  const a = await signUp('c@x.test');
  await form('/family', { family: 'Gamma', name: 'Chitra' }, a);
  const gamma = await famId('Gamma'), acc = await bank(gamma, 'SBI');
  mails.length = 0;
  await form('/members/invite', { name: 'Newbie', email: 'new@x.test', [`role_${acc}`]: 'view' }, a);
  assert.match(mails[0]!.html, /\/invite\//);
  assert.equal((await one(`select count(*)::int n from account_access where account_id = $1`, [acc])).n, 1);
  assert.equal((await one(`select count(*)::int n from users where email = 'new@x.test'`)).n, 0);
});

test('a family owner cannot read or change another family\'s members', async () => {
  const a = await signUp('d@x.test'), e = await signUp('e@x.test');
  await form('/family', { family: 'Delta', name: 'Dev' }, a);
  await form('/family', { family: 'Eps', name: 'Esha' }, e);
  const delta = await famId('Delta'), eps = await famId('Eps');
  mails.length = 0;
  await form('/members/invite', { name: 'Secret Pending', email: 'pend@x.test' }, e);
  const epsMember = (await one(`select id from members where family_id = $1 and name = 'Secret Pending'`, [eps])).id;
  assert.ok(!(await (await get('/members', a)).text()).includes('Secret Pending'));
  const mailsBefore = mails.length;
  await form(`/members/${epsMember}/resend`, {}, a); // another family's member id
  assert.equal(mails.length, mailsBefore);
  // at the database: Delta's handle sees and changes nothing of Eps
  const d = pool.inFamily(delta);
  assert.equal((await d.query('select * from members where family_id = $1', [eps])).rowCount, 0);
  assert.equal((await d.query(`update members set name = 'hacked' where family_id = $1`, [eps])).rowCount, 0);
  await assert.rejects(d.query(`insert into members (family_id, name, user_id) values ($1, 'x', $2)`, [eps, await userId('d@x.test')]));
  assert.equal((await one(`select count(*)::int n from members where name = 'hacked'`)).n, 0);
});

test('phone and date of birth are one value for the person across families; first name stays per family', async () => {
  const f = await signUp('f@x.test'), g = await signUp('g@x.test');
  await form('/family', { family: 'Fam F', name: 'Farah' }, f);
  await form('/family', { family: 'Fam G', name: 'Gita' }, g);
  await form('/members/invite', { name: 'Gita at F', email: 'g@x.test' }, f);
  const famF = await famId('Fam F'), famG = await famId('Fam G');
  await form('/families/switch', { id: famF }, g);
  await form('/profile', { name: 'Gitu', phone: '98765 43210', dob: '01/02/1980' }, g);
  await form('/families/switch', { id: famG }, g);
  const page = await (await get('/profile', g)).text();
  assert.match(page, /value="98765 43210"/);
  assert.match(page, /value="01\/02\/1980"/);
  assert.match(page, /value="Gita"/); // own name in Fam G unchanged
  const names = (await pool.owner.query(`select family_id, name from members where user_id = $1 order by name`, [await userId('g@x.test')])).rows;
  assert.deepEqual(names.map((r) => r.name), ['Gita', 'Gitu']);
});

test('the 60-second wait and the email caps still apply to adding an existing login', async () => {
  const h = await signUp('h@x.test'), i = await signUp('i@x.test'), j = await signUp('j@x.test');
  await form('/family', { family: 'Hotel', name: 'Hari' }, h);
  const hotel = await famId('Hotel');
  const db = pool.inFamily(hotel), iId = await userId('i@x.test'), jId = await userId('j@x.test');
  const members = async () => (await one('select count(*)::int n from members where family_id = $1', [hotel])).n;
  // wait: a second email to the same address inside 60 seconds is refused and changes nothing
  process.env.RESEND_SECONDS = '60';
  await addExistingUser(db, send, 'http://x.test', 'Hotel', iId, 'i@x.test', 'Ila', []);
  await pool.owner.query(`update members set active = false where user_id = $1`, [iId]);
  await assert.rejects(addExistingUser(db, send, 'http://x.test', 'Hotel', iId, 'i@x.test', 'Ila', []), LimitError);
  assert.equal((await one('select active from members where user_id = $1', [iId])).active, false);
  // hourly cap: nothing is added once reached
  process.env.RESEND_SECONDS = '0';
  const sent = (await one(`select count(*)::int n from email_log where sent_at > now() - interval '1 hour'`)).n;
  process.env.MAX_EMAILS_PER_HOUR = String(sent);
  const n = await members();
  await assert.rejects(addExistingUser(db, send, 'http://x.test', 'Hotel', jId, 'j@x.test', 'Jai', []), LimitError);
  assert.equal(await members(), n);
  void j;
});
