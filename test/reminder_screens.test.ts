import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { createMember } from '../src/people.ts';
import { today } from '../src/people.ts';
import { addDays } from '../src/recurrence.ts';
import { createReminder } from '../src/reminders.ts';

let db: TestDb, server: Server, base: string, B: string;
const ids: Record<string, string> = {}; // member ids by name
type Client = { get(u: string): Promise<{ status: number; loc: string | null; text: string }>; post(u: string, b?: Record<string, string>): Promise<{ status: number; loc: string | null; text: string }> };
const who: Record<string, Client> = {};
const T = today();
const rows = async (sql: string, p: unknown[] = []) => (await db.owner.query(sql, p)).rows;

async function login(name: string, memberId: string, familyId: string): Promise<Client> {
  const u = (await db.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${name}@x.test`, familyId])).rows[0].id;
  await db.owner.query('update members set user_id = $1 where id = $2', [u, memberId]);
  const sid = newToken();
  await db.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid), u, familyId]);
  const go = async (url: string, init: RequestInit = {}) => {
    const r = await fetch(base + url, { redirect: 'manual', ...init, headers: { cookie: `sid=${sid}`, ...init.headers } });
    return { status: r.status, loc: r.headers.get('location'), text: await r.text() };
  };
  return { get: (u) => go(u), post: (u, b = {}) => go(u, { method: 'POST', body: new URLSearchParams(b), headers: { 'content-type': 'application/x-www-form-urlencoded' } }) };
}
const form = (extra: Record<string, string> = {}) => ({ client_id: randomUUID(), name: 'Car insurance', amount: '18,500', frequency: 'yearly', start: addDays(T, 20), end: '', scope: 'private', ...extra });
const make = async (by: string, f: Record<string, string> = {}) => {
  const r = await who[by]!.post('/reminders', form(f));
  assert.equal(r.status, 302, r.text.slice(0, 200));
  return r.loc!.split('/').pop()!;
};

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha', 'ben', 'cara', 'dan']) ids[n] = await createMember(db, n, n === 'owner');
  B = (await db.owner.query(`insert into families (name) values ('Family B') returning id`)).rows[0].id;
  ids.bob = await createMember(db.inFamily(B), 'bob', true);
  server = createApp({ pool: db.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  for (const n of ['owner', 'asha', 'ben', 'cara', 'dan']) who[n] = await login(n, ids[n]!, db.familyId);
  who.bob = await login('bob', ids.bob!, B);
});
after(async () => { server.close(); await db.end(); });

test('login is needed, the menu has a Reminders link, the bottom bar is unchanged, the empty state is clear', async () => {
  const anon = await fetch(`${base}/reminders`, { redirect: 'manual' });
  assert.equal(anon.status, 302);
  const r = await who.dan!.get('/reminders');
  assert.equal(r.status, 200);
  assert.match(r.text, /href="\/reminders"[^>]*>.*Reminders/s);
  assert.match(r.text, /Create your first reminder/);
  const bar = r.text.split('<nav class="tabs"')[1]!.split('</nav>')[0]!;
  assert.equal((bar.match(/<a /g) ?? []).length, 5);
  for (const tab of ['paused', 'archived']) assert.match((await who.dan!.get(`/reminders?status=${tab}`)).text, new RegExp(`No ${tab} reminders`));
});

test('create: saved with amount in rupees, sentence, next date, private; double tap makes one', async () => {
  const f = form({ name: 'Car <b>insurance</b>', amount: '18,500' });
  const [a, b] = await Promise.all([who.asha!.post('/reminders', f), who.asha!.post('/reminders', f)]);
  assert.equal(a.loc, b.loc);
  const d = await who.asha!.get(a.loc!);
  assert.match(d.text, /₹18,500\.00/);
  assert.match(d.text, /Every year on \d+ \w+, starting/);
  assert.match(d.text, /Private/);
  assert.match(d.text, /Car &#60;b&#62;insurance/); // escaped
  assert.equal((await rows(`select 1 from reminders where client_id = $1`, [f.client_id])).length, 1);
  const list = await who.asha!.get('/reminders');
  assert.match(list.text, /₹18,500\.00/);
  assert.match(list.text, /Next due \d\d\/\d\d\/\d{4}/);
  assert.match(list.text, /Private/);
  assert.match(list.text, /Active/);
});

test('every frequency can be created, monthly by day and month', async () => {
  const month = addDays(T, 40).slice(0, 7);
  for (const f of [{ frequency: 'once' }, { frequency: 'weekly' }, { frequency: 'monthly', day: '31', month, start: '' }, { frequency: 'quarterly' }, { frequency: 'half_yearly' },
    { frequency: 'yearly' }, { frequency: 'custom', n: '10', unit: 'day' }, { frequency: 'custom', n: '2', unit: 'week', end: addDays(T, 400) }] as Record<string, string>[]) await make('asha', f);
  const m = (await rows(`select start_date, day_of_month from reminders where frequency = 'monthly'`))[0];
  assert.equal(m.day_of_month, 31);
  assert.equal(m.start_date.slice(0, 7), month);
});

test('bad forms show the form again with the message and what was typed, and create nothing', async () => {
  const before = (await rows('select count(*)::int n from reminders'))[0].n;
  for (const bad of [{ name: ' ' }, { name: 'x'.repeat(81) }, { amount: 'abc' }, { amount: '0' }, { frequency: 'custom', n: '366', unit: 'day' }, { frequency: 'custom', n: '0', unit: 'day' },
    { frequency: 'nope' }, { start: addDays(T, -400) }, { start: 'junk' }, { end: addDays(T, 1), start: addDays(T, 10), frequency: 'weekly' }, { scope: 'everyone' }, { client_id: 'x' },
    { scope: 'selected', ['m_' + ids.asha]: 'on' }, { scope: 'selected', ['m_' + ids.bob]: 'on' }, { scope: 'selected', 'm_not-an-id': 'on' }] as Record<string, string>[]) {
    const r = await who.asha!.post('/reminders', form({ name: 'Keep me', amount: '123', ...bad }));
    assert.equal(r.status, 200, JSON.stringify(bad));
    assert.match(r.text, /class="bn bad" role="alert"/, JSON.stringify(bad));
    assert.match(r.text, /<form method="post" action="\/reminders" id="rf">/);
    assert.match(r.text, bad.name === undefined ? /value="Keep me"/ : /id="name"/, JSON.stringify(bad));
    if (!bad.amount) assert.match(r.text, /name="amount"[^>]*value="123"/);
  }
  assert.equal((await rows('select count(*)::int n from reminders'))[0].n, before);
  // the edit form keeps typed values too (and a person who cannot edit still gets 404 / 403, not the form)
  const mine = await make('asha', { name: 'Edit me' });
  const e = await who.asha!.post(`/reminders/${mine}/edit`, { name: 'Typed name', amount: 'abc', frequency: 'yearly', start: addDays(T, 20) });
  assert.equal(e.status, 200);
  assert.match(e.text, /Enter the amount like/);
  assert.match(e.text, /value="Typed name"/);
  assert.equal((await who.ben!.post(`/reminders/${mine}/edit`, { name: 'x', amount: 'abc', frequency: 'yearly', start: addDays(T, 20) })).status, 404);
  assert.equal((await rows('select name from reminders where id = $1', [mine]))[0].name, 'Edit me');
});

test('backdated first date up to 12 months is kept and creates overdue items; the preview says how many', async () => {
  const q = new URLSearchParams({ frequency: 'weekly', start: addDays(T, -21) });
  assert.equal((await fetch(`${base}/reminders/preview?${q}`, { redirect: 'manual' })).status, 302); // no login: no data
  const j = JSON.parse((await who.asha!.get(`/reminders/preview?${q}`)).text);
  assert.equal(j.overdue, 3);
  assert.equal(j.dates.length, 5);
  assert.match(j.sentence, /^Every \w+day, starting /);
  const id = await make('asha', { frequency: 'weekly', start: addDays(T, -21), name: 'Backdated' });
  const c = (await rows(`select count(*)::int n from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and o.due_date < $2`, [id, T]))[0].n;
  assert.equal(c, 3);
  assert.match(JSON.parse((await who.asha!.get(`/reminders/preview?frequency=weekly&start=${addDays(T, -400)}`)).text).error, /12 months/);
  const m = JSON.parse((await who.asha!.get('/reminders/preview?frequency=monthly&day=31&month=2027-01')).text);
  assert.equal(m.sentence, 'On the 31st of every month, starting 31/01/2027.');
});

test('permissions on every action: creator, View only, View and edit, outsider, owner of a private one, other family', async () => {
  const shared = await make('asha', { name: 'Shared bill', scope: 'selected', ['m_' + ids.ben]: 'on', ['p_' + ids.ben]: 'view', ['m_' + ids.cara]: 'on', ['p_' + ids.cara]: 'edit' });
  const priv = await make('asha', { name: 'Private gift' });
  const all = async (c: string, id: string) => [(await who[c]!.get(`/reminders/${id}`)).status, (await who[c]!.get(`/reminders/${id}/edit`)).status, (await who[c]!.get(`/reminders/${id}/sharing`)).status,
    (await who[c]!.get(`/reminders/${id}/archive`)).status, (await who[c]!.post(`/reminders/${id}/edit`, form({ name: 'Hacked' }))).status,
    (await who[c]!.post(`/reminders/${id}/sharing`, { scope: 'all' })).status, (await who[c]!.post(`/reminders/${id}/status`, { action: 'pause' })).status];
  assert.deepEqual(await all('ben', shared), [200, 403, 403, 403, 403, 403, 403]); // View only
  assert.deepEqual(await all('dan', shared), [404, 404, 404, 404, 404, 404, 404]); // not shared with
  assert.deepEqual(await all('owner', priv), [404, 404, 404, 404, 404, 404, 404]); // the owner has no special access
  assert.deepEqual(await all('ben', priv), [404, 404, 404, 404, 404, 404, 404]);
  assert.deepEqual(await all('bob', shared), [404, 404, 404, 404, 404, 404, 404]); // another family
  assert.equal((await rows('select name, status, share_scope from reminders where id = $1', [shared]))[0].name, 'Shared bill'); // none of the rejected posts changed anything
  const edit = await all('cara', shared); // View and edit: edit and status work, sharing and archive page do not... archive page is allowed (status right)
  assert.deepEqual(edit.slice(0, 3), [200, 200, 403]);
  assert.equal(edit[3], 200);
  assert.equal(edit[4], 302);
  assert.equal(edit[5], 403);
  assert.equal(edit[6], 302);
  assert.equal((await rows('select share_scope from reminders where id = $1', [shared]))[0].share_scope, 'selected');
  // nobody else sees the private one in a list or in Home
  for (const c of ['owner', 'ben', 'cara', 'dan']) assert.doesNotMatch((await who[c]!.get('/reminders')).text, /Private gift/);
  assert.doesNotMatch((await who.owner!.get('/reminders?status=paused')).text, /Private gift/);
  // the shared one shows to its people with a count
  assert.match((await who.ben!.get('/reminders?status=paused')).text, /Shared with 2 people/);
});

test('lifecycle: pause, resume, archive needs confirmation and is final', async () => {
  const id = await make('asha', { name: 'Life', frequency: 'weekly', start: T });
  await who.asha!.post(`/reminders/${id}/status`, { action: 'pause' });
  assert.match((await who.asha!.get('/reminders?status=paused')).text, /Life/);
  assert.doesNotMatch((await who.asha!.get('/reminders')).text, /Life/);
  assert.match((await who.asha!.get(`/reminders/${id}`)).text, /Paused/);
  await who.asha!.post(`/reminders/${id}/status`, { action: 'resume' });
  assert.match((await who.asha!.get('/reminders')).text, /Life/);
  const r = await who.asha!.post(`/reminders/${id}/status`, { action: 'archive' }); // no confirmation
  assert.equal(r.loc, `/reminders/${id}/archive`);
  assert.equal((await rows('select status from reminders where id = $1', [id]))[0].status, 'active');
  assert.match((await who.asha!.get(`/reminders/${id}/archive`)).text, /stops this reminder for everyone it is shared with/);
  await who.asha!.post(`/reminders/${id}/status`, { action: 'archive', confirm: 'yes' });
  assert.match((await who.asha!.get('/reminders?status=archived')).text, /Life/);
  assert.equal((await rows('select count(*)::int n from reminder_occurrences where reminder_id = $1 and skipped_at is null and due_date > $2', [id, T]))[0].n, 0);
  for (const act of ['resume', 'pause']) await who.asha!.post(`/reminders/${id}/status`, { action: act });
  assert.equal((await rows('select status from reminders where id = $1', [id]))[0].status, 'archived');
  assert.equal((await who.asha!.get(`/reminders/${id}/edit`)).status, 302); // archived: no more editing
  assert.equal((await who.asha!.post(`/reminders/${id}/status`, { action: 'bogus' })).status, 302);
});

test('edit: name and amount at once, a new schedule from tomorrow, sharing only by the creator', async () => {
  const id = await make('asha', { name: 'Edit me', frequency: 'weekly', start: T, scope: 'selected', ['m_' + ids.cara]: 'on', ['p_' + ids.cara]: 'edit' });
  const before = (await rows('select due_date::text d from reminder_occurrences where reminder_id = $1 order by 1', [id])).map((r) => r.d);
  assert.equal(before[0], T);
  const g = await who.cara!.get(`/reminders/${id}/edit`);
  assert.match(g.text, /value="Edit me"/);
  await who.cara!.post(`/reminders/${id}/edit`, { ...form({ name: 'Renamed', amount: '799.50', frequency: 'weekly', start: T }), });
  const r1 = (await rows('select name, amount_paise from reminders where id = $1', [id]))[0];
  assert.deepEqual(r1, { name: 'Renamed', amount_paise: 79950 });
  assert.deepEqual((await rows('select due_date::text d from reminder_occurrences where reminder_id = $1 and skipped_at is null order by 1', [id])).map((r) => r.d), before); // schedule unchanged: nothing moved
  // new schedule: monthly on the 1st starting next month
  const next = addDays(T, 40).slice(0, 7);
  await who.asha!.post(`/reminders/${id}/edit`, { name: 'Renamed', amount: '799.50', frequency: 'monthly', day: '1', month: next });
  const live = (await rows('select due_date::text d from reminder_occurrences where reminder_id = $1 and skipped_at is null order by 1', [id])).map((r) => r.d);
  assert.ok(live.includes(T)); // today's date stays
  assert.ok(live.every((d) => d <= T || d >= `${next}-01`), live.join());
  // sharing: creator changes it, the notified people change with it
  await who.asha!.post(`/reminders/${id}/sharing`, { scope: 'selected', ['m_' + ids.ben]: 'on', ['p_' + ids.ben]: 'view' });
  assert.equal((await who.cara!.get(`/reminders/${id}`)).status, 404);
  assert.equal((await who.ben!.get(`/reminders/${id}`)).status, 200);
  assert.match((await who.ben!.get(`/reminders/${id}`)).text, /View only/);
  assert.equal((await who.asha!.get(`/reminders/${id}/sharing`)).status, 200);
});

test('reminder screens never write money tables', async () => {
  const snap = async () => JSON.stringify(await Promise.all(['transactions', 'ledger_entries', 'accounts'].map((t) => rows(`select * from ${t} order by 1`))));
  const before = await snap();
  const id = await make('asha', { name: 'No money', amount: '500', frequency: 'weekly', start: T });
  for (const act of ['pause', 'resume']) await who.asha!.post(`/reminders/${id}/status`, { action: act });
  await who.asha!.post(`/reminders/${id}/status`, { action: 'archive', confirm: 'yes' });
  assert.equal(await snap(), before);
});

test('a direct service call and the screens agree on the same reminder', async () => {
  const id = await createReminder(db, { memberId: ids.cara! }, { name: 'Direct', frequency: 'once', start: addDays(T, 3), scope: 'all', allPermission: 'view', clientId: randomUUID() }, T);
  assert.match((await who.dan!.get('/reminders')).text, /Direct/);
  assert.match((await who.dan!.get('/reminders')).text, /Shared with \d+ people/);
  assert.equal((await who.dan!.get(`/reminders/${id}/edit`)).status, 403);
});
