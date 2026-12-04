// Reminders step 3: Notification Centre, header bell, Home card, global top-up. Everything goes through the real pages.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { formatDate } from '../src/money.ts';
import { createMember, today } from '../src/people.ts';
import { addDays, datesBetween } from '../src/recurrence.ts';
import { createReminder } from '../src/reminders.ts';
import { html, layout } from '../src/views.ts';

let db: TestDb, server: Server, base: string, B: string;
const ids: Record<string, string> = {};
type Res = { status: number; loc: string | null; text: string; flash: string };
type Client = { get(u: string): Promise<Res>; post(u: string, b?: Record<string, string>): Promise<Res> };
const who: Record<string, Client> = {};
const T = today();
const rows = async (sql: string, p: unknown[] = []) => (await db.owner.query(sql, p)).rows;
const me = (n: string) => ({ memberId: ids[n]! });

/** A person's browser: one session cookie. `memberIds` lets one login belong to two families. */
async function login(name: string, memberIds: string[], familyId: string): Promise<Client> {
  const u = (await db.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${name}@x.test`, familyId])).rows[0].id;
  for (const m of memberIds) await db.owner.query('update members set user_id = $1 where id = $2', [u, m]);
  const sid = newToken();
  await db.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid), u, familyId]);
  const go = async (url: string, init: RequestInit = {}): Promise<Res> => {
    const r = await fetch(base + url, { redirect: 'manual', ...init, headers: { cookie: `sid=${sid}`, ...init.headers } });
    const flash = decodeURIComponent(r.headers.getSetCookie().find((c) => c.startsWith('flash='))?.split(';')[0]!.slice(6) ?? '');
    return { status: r.status, loc: r.headers.get('location'), text: await r.text(), flash };
  };
  return { get: (u) => go(u), post: (u, b = {}) => go(u, { method: 'POST', body: new URLSearchParams(b), headers: { 'content-type': 'application/x-www-form-urlencoded' } }) };
}

const bell = (t: string) => Number(/aria-label="Notifications, (\d+) pending"/.exec(t)![1]);
const home = async (c: Client, q = '') => {
  const t = (await c.get(`/${q}`)).text;
  const n = (tab: string) => Number(new RegExp(`href="/notifications\\?tab=${tab}"[^>]*>.*?<b>(\\d+)</b>`, 's').exec(t)![1]);
  return { overdue: n('overdue'), upcoming: n('upcoming'), bell: bell(t), text: t };
};
const cards = (t: string) => (t.match(/\/notifications\/[0-9a-f-]{36}\/complete"/g) ?? []).length;
const dueOrder = (t: string) => [...t.matchAll(/Due (\d\d\/\d\d\/\d{4})/g)].map((m) => m[1]);
const nid = async (reminder: string, member: string, due: string) => (await rows(
  `select n.id from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2 and o.due_date = $3`, [reminder, ids[member], due]))[0].id as string;
const status = async (id: string) => (await rows('select status from reminder_notifications where id = $1', [id]))[0].status as string;
const make = (by: string, f: Record<string, unknown> = {}) =>
  createReminder(db, me(by), { name: 'Rent', frequency: 'monthly', start: addDays(T, 5), scope: 'private', clientId: randomUUID(), ...f } as never, T);

let bill: string; // weekly Mobile bill: asha creates, shares with ben (and the dual login), from 14 days ago

before(async () => {
  db = await testPool();
  for (const n of ['owner', 'asha', 'ben', 'cara', 'dan', 'dualA']) ids[n] = await createMember(db, n, n === 'owner');
  B = (await db.owner.query(`insert into families (name) values ('Family B') returning id`)).rows[0].id;
  ids.bob = await createMember(db.inFamily(B), 'bob', true);
  ids.dualB = await createMember(db.inFamily(B), 'dualB', false);
  server = createApp({ pool: db.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  for (const n of ['owner', 'asha', 'ben', 'cara', 'dan']) who[n] = await login(n, [ids[n]!], db.familyId);
  who.bob = await login('bob', [ids.bob!], B);
  who.dual = await login('dual', [ids.dualA!, ids.dualB!], db.familyId);
  bill = await make('asha', { name: 'Mobile bill', amountPaise: 79900, frequency: 'weekly', start: addDays(T, -14), scope: 'selected', members: [{ memberId: ids.ben, permission: 'view' }, { memberId: ids.dualA, permission: 'view' }] });
});
after(async () => { server.close(); await db.end(); });

test('Centre: login needed, empty states say the exact words, Manage Reminders link, bell before the avatar with no badge at zero', async () => {
  assert.equal((await fetch(`${base}/notifications`, { redirect: 'manual' })).status, 302);
  const o = (await who.dan!.get('/notifications?tab=overdue')).text;
  assert.match(o, /No overdue reminders\./);
  assert.match((await who.dan!.get('/notifications?tab=upcoming')).text, /No upcoming reminders in the next 15 days\./);
  assert.match((await who.dan!.get('/notifications?tab=done')).text, /No completed or cleared reminders yet\./);
  assert.match(o, />Manage reminders<\/a>/);
  assert.match(o, /Overdue (<span class="ct">)?0/); assert.match(o, /Upcoming (<span class="ct">)?0/);
  assert.match(o, /aria-label="Notifications, 0 pending"[^>]*>(<svg[^]*?<\/svg>)<\/a><details class="me">/); // directly before the avatar menu, no badge
  assert.equal((await who.dan!.get('/notifications?tab=bogus')).status, 200); // unknown tab falls back
});

test('Overdue: oldest first with days overdue; Upcoming: soonest first, Due today, every weekly date; text labels not colour only', async () => {
  const o = (await who.ben!.get('/notifications?tab=overdue')).text;
  assert.deepEqual(dueOrder(o), [formatDate(addDays(T, -14)), formatDate(addDays(T, -7))]);
  assert.match(o, /14 days overdue/); assert.match(o, /7 days overdue/);
  assert.match(o, /₹799\.00/); assert.match(o, /Mark as completed/); assert.match(o, />Clear</);
  const u = (await who.ben!.get('/notifications?tab=upcoming')).text;
  assert.deepEqual(dueOrder(u), [T, addDays(T, 7), addDays(T, 14)].map(formatDate)); // a weekly reminder shows every date in the window
  assert.match(u, /Due today/); assert.match(u, /In 7 days/); assert.match(u, /Upcoming (<span class=\"ct\">)?\d/);
  assert.equal(cards(o), 2); assert.equal(cards(u), 3);
});

test('each person is independent: one member completes, clears and undoes, the other is untouched; others see Completed (with time) but never Cleared', async () => {
  const [a14, b7, b14] = [await nid(bill, 'asha', addDays(T, -14)), await nid(bill, 'ben', addDays(T, -7)), await nid(bill, 'ben', addDays(T, -14))];
  const [before, benBefore] = [await home(who.asha!), await home(who.ben!)];
  assert.deepEqual([before.overdue, before.upcoming, before.bell], [2, 3, 5]);
  // Ben completes the older of his two... the -7 one
  const r = await who.ben!.post(`/notifications/${b7}/complete`, { tab: 'overdue' });
  assert.equal(r.loc, '/notifications?tab=overdue'); assert.match(r.flash, /Marked as completed/);
  assert.deepEqual(await home(who.asha!).then((h) => [h.overdue, h.upcoming]), [2, 3]); // Asha unchanged
  assert.deepEqual(await home(who.ben!).then((h) => [h.overdue, h.upcoming]), [1, 3]);
  const seen = (await who.asha!.get('/notifications?tab=overdue')).text;
  assert.match(seen, /ben marked this as completed on \d\d\/\d\d\/\d{4} \d\d:\d\d/);
  assert.equal(cards(seen), 2); // still hers to act on
  // Asha clears her -14 one: Ben still has it pending and is not told
  await who.asha!.post(`/notifications/${a14}/clear`, { tab: 'overdue' });
  assert.equal(await status(a14), 'cleared'); assert.equal(await status(b14), 'pending');
  const benSees = (await who.ben!.get('/notifications?tab=overdue')).text;
  assert.equal(cards(benSees), 1); assert.doesNotMatch(benSees, /asha (marked|cleared)/); assert.doesNotMatch(benSees, /Cleared/);
  // Completed tab: own history, labelled
  const ad = (await who.asha!.get('/notifications?tab=done')).text, bd = (await who.ben!.get('/notifications?tab=done')).text;
  assert.match(ad, /<span class="tag sm g">Cleared<\/span>/); assert.match(ad, /Cleared on \d\d\/\d\d\/\d{4} \d\d:\d\d/); assert.doesNotMatch(ad, /ben marked/); assert.doesNotMatch(ad, /Completed on/);
  assert.match(bd, /<span class="tag sm lt">Completed<\/span>/); assert.match(bd, /Completed on \d\d\/\d\d\/\d{4} \d\d:\d\d/); assert.doesNotMatch(bd, /<span class="tag sm g">Cleared/); assert.match(bd, />Undo</);
  // Undo puts it back where today's date says; the other person is untouched again
  const u = await who.ben!.post(`/notifications/${b7}/undo`, { tab: 'done' });
  assert.equal(u.loc, '/notifications?tab=done'); assert.equal(u.flash, 'ok:Restored to Overdue.');
  assert.deepEqual(await home(who.ben!).then((h) => [h.overdue, h.upcoming]), [benBefore.overdue, benBefore.upcoming]);
  assert.equal(await status(a14), 'cleared');
  await who.asha!.post(`/notifications/${a14}/undo`, { tab: 'done' });
  assert.equal(await status(a14), 'pending');
  assert.deepEqual((await rows(`select action from reminder_actions where notification_id = $1 order by acted_at, action`, [a14])).map((x) => x.action), ['cleared', 'undone']);
});

test('undo lands by date: overdue, upcoming, or hidden until it enters the window', async () => {
  const up = await nid(bill, 'ben', addDays(T, 7));
  await who.ben!.post(`/notifications/${up}/complete`);
  assert.equal((await who.ben!.post(`/notifications/${up}/undo`)).flash, 'ok:Restored to Upcoming.');
  const od = await nid(bill, 'ben', addDays(T, -7));
  await who.ben!.post(`/notifications/${od}/clear`);
  assert.equal((await who.ben!.post(`/notifications/${od}/undo`)).flash, 'ok:Restored to Overdue.');
  // a date beyond the window (can exist after an old date moves): restored, but counted only once it is within 15 days
  const far = (await rows(`insert into reminder_occurrences (family_id, reminder_id, due_date) values ($1, $2, $3) returning id`, [db.familyId, bill, addDays(T, 30)]))[0].id;
  const fn = (await rows(`insert into reminder_notifications (family_id, occurrence_id, member_id, status, acted_at) values ($1, $2, $3, 'completed', now()) returning id`, [db.familyId, far, ids.ben]))[0].id;
  const before = await home(who.ben!);
  const r = await who.ben!.post(`/notifications/${fn}/undo`);
  assert.equal(r.flash, `ok:Restored. It will show under Upcoming from ${formatDate(addDays(T, 15))}.`);
  assert.equal(await status(fn), 'pending');
  const after = await home(who.ben!);
  assert.deepEqual([after.overdue, after.upcoming, after.bell], [before.overdue, before.upcoming, before.bell]);
  await rows('delete from reminder_actions where notification_id = $1', [fn]); await rows('delete from reminder_notifications where id = $1', [fn]); await rows('delete from reminder_occurrences where id = $1', [far]);
});

test('bell, Home card and Centre always show the same numbers, and the Home month filter does not change them', async () => {
  for (const n of ['asha', 'ben', 'dan', 'owner']) {
    const h = await home(who[n]!), o = cards((await who[n]!.get('/notifications?tab=overdue')).text), u = cards((await who[n]!.get('/notifications?tab=upcoming')).text);
    assert.deepEqual([h.overdue, h.upcoming, h.bell], [o, u, o + u], n);
    assert.deepEqual(await home(who[n]!, '?month=2020-01').then((x) => [x.overdue, x.upcoming, x.bell]), [o, u, o + u], `${n} with an old month`);
  }
  const t = (await home(who.ben!)).text;
  assert.ok(t.indexOf('aria-label="Reminders"') < t.indexOf('type="month"')); // card sits above the month filter
  assert.match(t, /Next 15 days/);
  const b = (await who.ben!.get('/notifications?tab=overdue')).text;
  assert.match(b, /Overdue (<span class=\"ct\">)?\d/); assert.match(b, /Upcoming (<span class=\"ct\">)?\d/); // labels carry the same counts
});

test('private reminders stay private in the Centre, the bell and Home, even from the owner', async () => {
  const p = await make('asha', { name: 'Secret gift', frequency: 'once', start: addDays(T, -2) });
  assert.ok(p);
  for (const n of ['owner', 'ben', 'cara']) {
    for (const tab of ['overdue', 'upcoming', 'done']) assert.doesNotMatch((await who[n]!.get(`/notifications?tab=${tab}`)).text, /Secret gift/, n);
  }
  assert.match((await who.asha!.get('/notifications?tab=overdue')).text, /Secret gift/);
});

test('same login in two families: switching changes the bell, Home and Centre', async () => {
  const wA = await make('asha', { name: 'Water bill', frequency: 'weekly', start: addDays(T, -7), scope: 'selected', members: [{ memberId: ids.dualA, permission: 'view' }] });
  assert.ok(wA);
  await createReminder(db.inFamily(B), { memberId: ids.dualB! }, { name: 'B only', frequency: 'once', start: addDays(T, -1), scope: 'private', clientId: randomUUID() }, T);
  const a = await home(who.dual!);
  assert.deepEqual([a.overdue, a.upcoming], [3, 6]); // Mobile bill (2 + 3) and Water bill (1 + 3)
  assert.equal(a.bell, 9);
  assert.equal((await who.dual!.post('/families/switch', { id: B })).loc, '/');
  const b = await home(who.dual!);
  assert.deepEqual([b.overdue, b.upcoming, b.bell], [1, 0, 1]);
  assert.match((await who.dual!.get('/notifications?tab=overdue')).text, /B only/);
  assert.doesNotMatch((await who.dual!.get('/notifications?tab=overdue')).text, /Mobile bill/);
  await who.dual!.post('/families/switch', { id: db.familyId });
  assert.deepEqual(await home(who.dual!).then((x) => [x.overdue, x.upcoming]), [3, 6]);
});

test('long inactivity: the next page, any page, brings back every missed date; parallel first visits create no duplicates', async () => {
  const start = addDays(T, -120);
  const id = await make('cara', { name: 'Weekly chit', frequency: 'weekly', start });
  const rule = { start, dayOfMonth: Number(start.slice(8)), n: 1, unit: 'week' as const };
  const want = datesBetween(rule, addDays(start, -1), addDays(T, 15));
  const gap = async () => { // as if nobody had opened the app for 70 days
    await rows(`delete from reminder_notifications where occurrence_id in (select id from reminder_occurrences where reminder_id = $1 and due_date > $2)`, [id, addDays(T, -71)]);
    await rows(`delete from reminder_occurrences where reminder_id = $1 and due_date > $2`, [id, addDays(T, -71)]);
    await rows(`update reminders set generated_through = $2 where id = $1`, [id, want.filter((d) => d <= addDays(T, -71)).at(-1)]);
  };
  const have = async () => (await rows(`select due_date d from reminder_occurrences where reminder_id = $1 order by 1`, [id])).map((r) => r.d);
  await gap();
  assert.ok((await have()).length < want.length);
  const h = await home(who.cara!, '?month=2020-01'); // any page, even Home on an old month
  assert.deepEqual(await have(), want);
  assert.deepEqual([h.overdue, h.upcoming], [want.filter((d) => d < T).length, want.filter((d) => d >= T).length]);
  await gap();
  const out = await Promise.all(['/', '/entries', '/notifications', '/reminders', '/summary', '/wallets', '/', '/notifications?tab=upcoming'].map((u) => who.cara!.get(u)));
  assert.ok(out.every((r) => r.status === 200), out.map((r) => r.status).join());
  assert.deepEqual(await have(), want);
  assert.equal((await rows(`select count(*)::int n from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1`, [id]))[0].n, want.length);
  assert.equal((await who.cara!.get('/reminders/preview?frequency=weekly&start=' + start)).status, 200); // preview stays light
});

test('only your own notification can be changed: others, the owner, other families, bad ids, no login', async () => {
  const mine = await nid(bill, 'asha', T), his = await nid(bill, 'ben', T);
  for (const [n, id] of [['asha', his], ['owner', his], ['cara', his], ['bob', his], ['ben', randomUUID()], ['ben', 'not-an-id']] as const)
    for (const a of ['complete', 'clear', 'undo']) assert.equal((await who[n]!.post(`/notifications/${id}/${a}`)).status, 404, `${n} ${a}`);
  assert.equal(await status(his), 'pending');
  const anon = await fetch(`${base}/notifications/${mine}/complete`, { method: 'POST', redirect: 'manual' });
  assert.equal(anon.status, 403); assert.equal(await status(mine), 'pending'); // a token-less post is refused before anything else
  const anon2 = await fetch(`${base}/notifications/${mine}/complete`, { method: 'POST', redirect: 'manual', body: new URLSearchParams() });
  assert.equal(anon2.status, 302); assert.equal(anon2.headers.get('location'), '/login'); assert.equal(await status(mine), 'pending');
  // a wrong tab value is ignored
  assert.equal((await who.asha!.post(`/notifications/${mine}/undo`, { tab: '<x>' })).loc, '/notifications?tab=overdue');
});

test('double tap: two parallel Completes change one row and log one action; the second says already done', async () => {
  const id = await nid(bill, 'ben', addDays(T, 14));
  const [a, b] = await Promise.all([who.ben!.post(`/notifications/${id}/complete`, { tab: 'upcoming' }), who.ben!.post(`/notifications/${id}/complete`, { tab: 'upcoming' })]);
  assert.deepEqual([a.flash, b.flash].sort(), ['ok:Marked as completed. You can undo it under History.', 'ok:That was already done.']);
  assert.equal((await rows(`select count(*)::int n from reminder_actions where notification_id = $1 and action = 'completed'`, [id]))[0].n, 1);
  assert.match((await who.ben!.get('/notifications?tab=upcoming')).text, /<script>document\.addEventListener\('submit'/); // buttons lock after the first tap
});

test('the bell: 99+ cap, full count in the label, no bell when logged out; the header keeps its parts in order', () => {
  const me = { userId: 'u', familyId: 'f', memberId: 'm', name: 'Asha', isAdmin: false, familyName: 'A very long family name indeed' };
  const page = (r?: { overdue: number; upcoming: number }) => layout({ ...me, reminders: r }, 'T', html`x`);
  const big = page({ overdue: 60, upcoming: 50 });
  assert.match(big, /aria-label="Notifications, 110 pending"/); assert.match(big, /<b>99\+<\/b>/);
  assert.match(page({ overdue: 2, upcoming: 3 }), /<b>5<\/b>/);
  assert.match(page({ overdue: 0, upcoming: 0 }), /<a class="bell"[^>]*><svg[^]*?<\/svg><\/a>/); // no badge at zero
  assert.doesNotMatch(page(), /<a class="bell"/);
  assert.doesNotMatch(layout(undefined, 'T', html`x`), /<a class="bell"/);
  const bar = big.split('<div class="bar">')[1]!.split('</header>')[0]!;
  assert.deepEqual(['class="wm"', 'class="fam"', 'class="bell"', 'class="av"'].map((k) => bar.indexOf(k)).every((v, i, a) => v > (a[i - 1] ?? -1)), true);
});

test('reminder pages and actions leave every money table untouched', async () => {
  const snap = async () => JSON.stringify(await Promise.all(['transactions', 'ledger_entries', 'accounts', 'investments', 'investment_values', 'loans', 'allowance_rules', 'cash_counts']
    .map(async (t) => (await rows(`select * from ${t} order by 1, 2`)))));
  const before = await snap();
  const id = await nid(bill, 'ben', addDays(T, 7));
  for (const a of ['complete', 'undo', 'clear', 'undo']) await who.ben!.post(`/notifications/${id}/${a}`);
  for (const u of ['/', '/notifications', '/notifications?tab=done']) await who.ben!.get(u);
  assert.equal(await snap(), before);
});
