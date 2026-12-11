import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { resetIpLimits } from '../src/limits.ts';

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
const inviteLink = () => /\/invite\/([^"]+)"/.exec(mails.at(-1)!.html)![1]!;
const answer = (token: string, a: 'join' | 'decline', cookie: string) => form(`/invite/${token}`, { answer: a }, cookie);
const bank = async (fam: string, name: string) => (await one(`insert into accounts (family_id, name, kind, opening_date) values ($1, $2, 'bank', '2026-01-01') returning id`, [fam, name])).id as string;

test('existing login invited: nothing changes until they accept; then they join with the chosen access, no password step', async () => {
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
  assert.deepEqual([mails[0]!.to, mails[0]!.subject], ['b@x.test', 'Family invitation']);
  assert.match(mails[0]!.html, /invited to join the family <b>Alpha<\/b>/);
  const t = inviteLink();
  // not a member yet: not in Switch family, no access, Members page says pending
  const bId = await userId('b@x.test');
  assert.equal((await one(`select count(*)::int n from members where family_id = $1 and user_id = $2`, [alpha, bId])).n, 0);
  assert.ok(!(await (await get('/families', b)).text()).includes('Alpha'));
  assert.match(await (await get('/members', a)).text(), /Invite pending/);
  // signed out, the link asks to log in with that email and comes back to the invite afterwards
  assert.match(await (await get(`/invite/${t}`)).text(), new RegExp(`href="/login\\?next=/invite/${t}"`));
  const login = await form('/login', { email: 'b@x.test', password: 'secret-pass-1', next: `/invite/${t}` });
  assert.equal(login.headers.get('location'), `/invite/${t}`);
  // signed in as someone else: cannot answer
  assert.match(await (await get(`/invite/${t}`, a)).text(), /different email/);
  assert.equal((await answer(t, 'join', a)).headers.get('location'), `/invite/${t}`);
  assert.equal((await one(`select count(*)::int n from members where family_id = $1 and user_id = $2`, [alpha, bId])).n, 0);
  // the right person sees Join / No thanks, and joins
  assert.match(await (await get(`/invite/${t}`, b)).text(), /Join Alpha/);
  assert.equal((await answer(t, 'join', b)).headers.get('location'), '/');
  assert.equal((await one('select password_hash h from users where email = $1', ['b@x.test'])).h, before);
  const m = await one(`select id, name, active from members where family_id = $1 and user_id = $2`, [alpha, bId]);
  assert.deepEqual([m.name, m.active], ['Bela in Alpha', true]);
  assert.equal((await one(`select count(*)::int n from accounts where member_id = $1 and kind = 'wallet'`, [m.id])).n, 1);
  assert.deepEqual((await pool.owner.query('select account_id, role from account_access where member_id = $1', [m.id])).rows, [{ account_id: hdfc, role: 'add' }]);
  assert.match(await (await get('/', b)).text(), /HDFC/); // the session moved to Alpha
  // B's own family is untouched and both families are in the list
  assert.equal((await one('select count(*)::int n from members where family_id = $1', [beta])).n, 1);
  assert.equal((await one('select count(*)::int n from account_access where account_id = $1', [betaBank])).n, 0);
  const fams = await (await get('/families', b)).text();
  assert.ok(fams.includes('Alpha') && fams.includes('Beta'));
  // the link works once; inviting the same person again: already in
  assert.equal((await get(`/invite/${t}`, b)).status, 404);
  const again = await form('/members/invite', { name: 'X', email: 'b@x.test' }, a);
  assert.equal(again.headers.get('location'), '/members');
  assert.equal(mails.length, 1);
  assert.equal((await one('select count(*)::int n from members where family_id = $1', [alpha])).n, 2);
});

test('No thanks: the invitation ends and nothing is joined; signing up never joins an inviting family by itself', async () => {
  const k = await signUp('k@x.test');
  await form('/family', { family: 'Kilo', name: 'Kiran' }, k);
  const l = await signUp('l@x.test');
  await form('/members/invite', { name: 'Lata', email: 'l@x.test' }, k);
  const t = inviteLink();
  assert.equal((await answer(t, 'decline', l)).headers.get('location'), '/');
  assert.equal((await one(`select count(*)::int n from members where user_id = $1`, [await userId('l@x.test')])).n, 0);
  assert.equal((await get(`/invite/${t}`, l)).status, 404);
  // an invite to an address with no login yet: signing up separately does not join; the invite link still works afterwards
  await form('/members/invite', { name: 'Mira', email: 'm@x.test' }, k);
  const tm = inviteLink();
  const m = await signUp('m@x.test');
  assert.equal((await get('/', m)).headers.get('location'), '/welcome');
  assert.match(await (await get(`/invite/${tm}`, m)).text(), /Join Kilo/);
  await answer(tm, 'join', m);
  assert.equal((await get('/', m)).status, 200);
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
  await answer(inviteLink(), 'join', g);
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

test('the 60-second wait and the email caps still apply to inviting an existing login, and someone who left comes back only by accepting', async () => {
  const h = await signUp('h@x.test'), i = await signUp('i@x.test');
  await signUp('j@x.test');
  await form('/family', { family: 'Hotel', name: 'Hari' }, h);
  const hotel = await famId('Hotel'), iId = await userId('i@x.test');
  await form('/members/invite', { name: 'Ila', email: 'i@x.test' }, h);
  await answer(inviteLink(), 'join', i);
  const ila = (await one('select id from members where family_id = $1 and user_id = $2', [hotel, iId])).id;
  await form('/families/leave', {}, i);
  assert.equal((await one('select active from members where id = $1', [ila])).active, false);
  // invited back: the same member row, still inactive until accepted
  mails.length = 0;
  await form('/members/invite', { name: 'Ila', email: 'i@x.test' }, h);
  assert.equal(mails.length, 1);
  process.env.RESEND_SECONDS = '60';
  assert.equal((await one('select active from members where id = $1', [ila])).active, false);
  const again = await form(`/members/${ila}/resend`, {}, h); // inside the 60-second wait
  assert.match(decodeURIComponent(again.headers.getSetCookie().join(';')), /Please wait 60 seconds/);
  assert.equal(mails.length, 1);
  await answer(inviteLink(), 'join', i);
  assert.equal((await one('select active from members where id = $1', [ila])).active, true);
  assert.equal((await one('select count(*)::int n from members where family_id = $1 and user_id = $2', [hotel, iId])).n, 1);
  // hourly cap: no email; the owner is told
  process.env.RESEND_SECONDS = '0';
  const sent = (await one(`select count(*)::int n from email_log where sent_at > now() - interval '1 hour'`)).n;
  process.env.MAX_EMAILS_PER_HOUR = String(sent);
  const capped = await form('/members/invite', { name: 'Jai', email: 'j@x.test' }, h);
  assert.match(decodeURIComponent(capped.headers.getSetCookie().join(';')), /Too many emails/);
  assert.equal(mails.length, 1);
});
