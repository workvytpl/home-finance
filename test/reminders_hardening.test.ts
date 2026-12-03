// Step 4 (hardening): the acceptance criteria that needed a database-level or stress check of their own.
// Each test name starts with the REM ids it proves. Dates are injected, so nothing here depends on the real clock.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { createMember, today } from '../src/people.ts';
import { addDays } from '../src/recurrence.ts';
import { formatDate } from '../src/money.ts';
import { access, actOnNotification, createReminder, editReminder, Forbidden, listVisible, NotFound, ReminderError, setSharing, setStatus, topUp } from '../src/reminders.ts';
import type { NewReminder } from '../src/reminders.ts';

let db: TestDb, server: Server, base: string, B: string, owner: string, asha: string, ben: string, cara: string, bob: string;
const me = (memberId: string) => ({ memberId });
const rows = async (sql: string, p: unknown[] = []) => (await db.owner.query(sql, p)).rows;
const T0 = '2026-12-03';
const make = (who: string, f: Partial<NewReminder> = {}, today = T0) =>
  createReminder(db, me(who), { name: 'Rent', frequency: 'monthly', start: '2026-12-10', scope: 'private', clientId: randomUUID(), ...f }, today);
const dates = async (id: string) => (await rows(`select due_date d from reminder_occurrences where reminder_id = $1 order by 1`, [id])).map((r) => r.d as string);
const dmy = async (id: string) => (await dates(id)).map(formatDate);

type Reply = { status: number; loc: string | null; text: string };
async function login(name: string, memberId: string, familyId: string) {
  const u = (await db.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${name}@h.test`, familyId])).rows[0].id;
  await db.owner.query('update members set user_id = $1 where id = $2', [u, memberId]);
  const sid = newToken();
  await db.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid), u, familyId]);
  const go = async (url: string, init: RequestInit = {}): Promise<Reply> => {
    const r = await fetch(base + url, { redirect: 'manual', ...init, headers: { cookie: `sid=${sid}`, ...init.headers } });
    return { status: r.status, loc: r.headers.get('location'), text: await r.text() };
  };
  return { get: (u: string) => go(u), post: (u: string, b: Record<string, string> = {}) => go(u, { method: 'POST', body: new URLSearchParams(b), headers: { 'content-type': 'application/x-www-form-urlencoded' } }) };
}
const who: Record<string, Awaited<ReturnType<typeof login>>> = {};

before(async () => {
  db = await testPool();
  owner = await createMember(db, 'Owner', true);
  asha = await createMember(db, 'Asha', false);
  ben = await createMember(db, 'Ben', false);
  cara = await createMember(db, 'Cara', false);
  B = (await db.owner.query(`insert into families (name) values ('Family B') returning id`)).rows[0].id;
  bob = await createMember(db.inFamily(B), 'Bob', true);
  server = createApp({ pool: db.app, send: async () => {}, appUrl: 'http://h.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  who.asha = await login('asha', asha, db.familyId);
  who.ben = await login('ben', ben, db.familyId);
  who.owner = await login('owner', owner, db.familyId);
});
after(async () => { server.close(); await db.end(); });

// ---------- REM-02 to REM-08, REM-31: what is actually stored, not just what the engine computes ----------
test('REM-02/03/04/05/06/07/08/31: stored dates for every frequency, read after the app has been "opened" much later', async () => {
  const cases: [string, Partial<NewReminder>, string, string, string[]][] = [
    // [label, reminder, created on, first opened on, expected DD/MM/YYYY]
    ['REM-02 weekly Monday', { frequency: 'weekly', start: '2026-12-07' }, '2026-12-03', '2027-01-11', ['07/12/2026', '14/12/2026', '21/12/2026', '28/12/2026', '04/01/2027', '11/01/2027', '18/01/2027', '25/01/2027']],
    ['REM-03 monthly on the 2nd', { frequency: 'monthly', start: '2026-12-02' }, '2026-12-01', '2027-05-20', ['02/12/2026', '02/01/2027', '02/02/2027', '02/03/2027', '02/04/2027', '02/05/2027', '02/06/2027']],
    ['REM-04 monthly on the 31st (the spec example)', { frequency: 'monthly', start: '2027-01-31' }, '2027-01-01', '2027-05-20', ['31/01/2027', '28/02/2027', '31/03/2027', '30/04/2027', '31/05/2027']],
    ['REM-04/31 31st in a leap year', { frequency: 'monthly', start: '2028-01-31' }, '2028-01-01', '2028-04-20', ['31/01/2028', '29/02/2028', '31/03/2028', '30/04/2028']],
    ['REM-05 quarterly from 05/03', { frequency: 'quarterly', start: '2026-03-05' }, '2026-03-01', '2027-02-20', ['05/03/2026', '05/06/2026', '05/09/2026', '05/12/2026', '05/03/2027']],
    ['REM-05 half-yearly 10 March and 10 September', { frequency: 'half_yearly', start: '2026-03-10' }, '2026-03-01', '2027-02-25', ['10/03/2026', '10/09/2026', '10/03/2027']],
    ['REM-06 yearly 1 March', { frequency: 'yearly', start: '2026-03-01' }, '2026-02-20', '2028-02-20', ['01/03/2026', '01/03/2027', '01/03/2028']],
    ['REM-31 yearly on 29 February', { frequency: 'yearly', start: '2028-02-29', dayOfMonth: 29 }, '2028-02-01', '2032-02-20', ['29/02/2028', '28/02/2029', '28/02/2030', '28/02/2031', '29/02/2032']],
    ['REM-07 custom every 10 days', { frequency: 'custom', n: 10, unit: 'day', start: '2026-12-25' }, '2026-12-20', '2027-01-15', ['25/12/2026', '04/01/2027', '14/01/2027', '24/01/2027']],
    ['REM-07 custom every 2 weeks', { frequency: 'custom', n: 2, unit: 'week', start: '2026-12-07' }, '2026-12-01', '2027-01-04', ['07/12/2026', '21/12/2026', '04/01/2027', '18/01/2027']],
    ['REM-07 custom every 2 months from the 31st', { frequency: 'custom', n: 2, unit: 'month', start: '2026-12-31' }, '2026-12-01', '2027-05-01', ['31/12/2026', '28/02/2027', '30/04/2027']],
    ['REM-07 custom every 3 years from 29/02', { frequency: 'custom', n: 3, unit: 'year', start: '2028-02-29' }, '2028-02-01', '2034-02-20', ['29/02/2028', '28/02/2031', '28/02/2034']],
    ['REM-08 end date is inclusive', { frequency: 'monthly', start: '2027-01-31', end: '2027-04-30' }, '2027-01-01', '2028-01-01', ['31/01/2027', '28/02/2027', '31/03/2027', '30/04/2027']],
    ['REM-08 end date one day early', { frequency: 'monthly', start: '2027-01-31', end: '2027-04-29' }, '2027-01-01', '2028-01-01', ['31/01/2027', '28/02/2027', '31/03/2027']],
  ];
  for (const [label, f, created, opened, want] of cases) {
    const id = await make(asha, f, created);
    await topUp(db, opened);
    assert.deepEqual(await dmy(id), want, label);
  }
});

test('REM-04/31/32: opening the app every week for 18 months gives exactly the same dates as opening it once', async () => {
  const every = await make(asha, { frequency: 'monthly', start: '2027-01-31' }, '2027-01-01');
  for (let d = '2027-01-01'; d < '2028-07-01'; d = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8) + 7)).toISOString().slice(0, 10)) await topUp(db, d);
  const once = await make(ben, { frequency: 'monthly', start: '2027-01-31' }, '2027-01-01');
  await topUp(db, '2028-06-30');
  const a = await dates(every), b = await dates(once);
  assert.deepEqual(a.slice(0, b.length), b.slice(0, a.length));
  assert.equal(new Set(a).size, a.length);
  assert.deepEqual(a.slice(0, 6), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30']);
  assert.ok(a.includes('2028-02-29'));
  // exactly one notification per occurrence for the creator
  assert.equal((await rows(`select count(*)::int n from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1`, [every]))[0].n, a.length);
});

// ---------- REM-25: concurrency ----------
test('REM-25: 12 parallel top-ups across 3 reminders, plus a pause in the middle, leave no duplicate and no half-made item', async () => {
  const a = await make(asha, { frequency: 'weekly', start: '2027-02-01', scope: 'all' }, '2027-01-01');
  const b = await make(ben, { frequency: 'monthly', start: '2027-02-15', scope: 'selected', members: [{ memberId: cara, permission: 'view' }] }, '2027-01-01');
  const c = await make(cara, { frequency: 'custom', n: 3, unit: 'day', start: '2027-02-01' }, '2027-01-01');
  await Promise.all([...Array.from({ length: 6 }, () => topUp(db, '2027-04-01')), setStatus(db, me(cara), c, 'pause', '2027-03-01'), ...Array.from({ length: 6 }, () => topUp(db, '2027-04-01'))]);
  for (const id of [a, b, c]) {
    const d = await dates(id);
    assert.equal(new Set(d).size, d.length, 'no duplicate date');
  }
  // every live occurrence has exactly one notification per recipient; nothing is missing or doubled
  const bad = await rows(`select o.id from reminder_occurrences o join reminders r on r.id = o.reminder_id
    where r.id = any($1::uuid[]) and o.skipped_at is null
      and (select count(*) from reminder_notifications n where n.occurrence_id = o.id and n.status <> 'withdrawn')
        <> case r.share_scope when 'all' then (select count(*) from members where active and family_id = r.family_id) when 'selected' then 2 else 1 end`, [[a, b, c]]);
  assert.deepEqual(bad, []);
  assert.equal((await rows('select status from reminders where id = $1', [c]))[0].status, 'paused');
  assert.deepEqual(await rows(`select 1 from reminder_occurrences where reminder_id = $1 and due_date > '2027-03-01' and skipped_at is null`, [c]), []);
});

test('REM-25: ten parallel taps on one notification: one change, one log row, the rest say "already done"', async () => {
  const id = await make(asha, { frequency: 'once', start: T0 });
  const n = (await rows(`select n.id from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1`, [id]))[0].id;
  const mixed = await Promise.all(Array.from({ length: 10 }, (_, i) => actOnNotification(db, me(asha), n, i % 2 ? 'complete' : 'clear')));
  assert.equal(mixed.filter((r) => r === 'done').length, 1);
  assert.equal((await rows('select count(*)::int c from reminder_actions where notification_id = $1', [n]))[0].c, 1);
  const undo = await Promise.all(Array.from({ length: 10 }, () => actOnNotification(db, me(asha), n, 'undo')));
  assert.equal(undo.filter((r) => r === 'done').length, 1);
  assert.deepEqual((await rows('select action from reminder_actions where notification_id = $1 order by action', [n])).length, 2);
  assert.equal((await rows('select status from reminder_notifications where id = $1', [n]))[0].status, 'pending');
});

test('REM-14/15/25: two people act at the same moment on their own copies; neither disturbs the other', async () => {
  const id = await make(asha, { frequency: 'once', start: T0, scope: 'selected', members: [{ memberId: ben, permission: 'view' }, { memberId: cara, permission: 'view' }] });
  const of = async (m: string) => (await rows(`select n.id from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2`, [id, m]))[0].id as string;
  await Promise.all([actOnNotification(db, me(asha), await of(asha), 'complete'), actOnNotification(db, me(ben), await of(ben), 'clear'), actOnNotification(db, me(cara), await of(cara), 'complete')]);
  const s = await rows(`select m.name, n.status from reminder_notifications n join members m on m.id = n.member_id join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 order by m.name`, [id]);
  assert.deepEqual(s.map((r) => `${r.name}:${r.status}`), ['Asha:completed', 'Ben:cleared', 'Cara:completed']);
});

test('REM-25: changing sharing while the app tops up never leaves a person with a notification they should not have', async () => {
  const id = await make(asha, { frequency: 'weekly', start: '2027-06-01', scope: 'selected', members: [{ memberId: ben, permission: 'view' }] }, '2027-05-25');
  await Promise.all([topUp(db, '2027-07-01'), setSharing(db, me(asha), id, { scope: 'selected', members: [{ memberId: cara, permission: 'view' }] }, '2027-07-01'), topUp(db, '2027-07-01')]);
  await topUp(db, '2027-07-01');
  const bad = await rows(`select m.name, o.due_date from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id join members m on m.id = n.member_id
    where o.reminder_id = $1 and o.due_date >= '2027-07-01' and n.status = 'pending' and n.member_id = $2`, [id, ben]);
  assert.deepEqual(bad, []); // Ben was removed: no pending item from today on
  const cc = await rows(`select 1 from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and o.due_date >= '2027-07-01' and n.member_id = $2 and n.status = 'pending'`, [id, cara]);
  assert.ok(cc.length >= 2);
});

// ---------- REM-12/13/26/27: members who leave, people who are not allowed ----------
test('REM-26/27: a member who leaves loses access at once, gets nothing new, keeps their history, and returns to their own reminders', async () => {
  const id = await make(cara, { frequency: 'weekly', start: '2027-09-06', scope: 'selected', members: [{ memberId: ben, permission: 'edit' }, { memberId: asha, permission: 'view' }] }, '2027-09-06');
  const priv = await make(ben, { name: 'Ben private', frequency: 'once', start: '2027-09-10' }, '2027-09-06');
  const bens = (await rows(`select n.id from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2 order by o.due_date limit 1`, [id, ben]))[0].id;
  await actOnNotification(db, me(ben), bens, 'complete');
  await db.owner.query('update members set active = false where id = $1', [ben]);
  await assert.rejects(access(db, me(ben), id), NotFound);
  await assert.rejects(access(db, me(ben), priv), NotFound);
  await assert.rejects(setStatus(db, me(ben), id, 'pause', '2027-09-06'), NotFound);
  assert.deepEqual(await listVisible(db, me(ben)), []);
  await topUp(db, '2027-10-20');
  assert.equal((await rows(`select count(*)::int c from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2 and o.due_date > '2027-09-20'`, [id, ben]))[0].c, 0, 'no new items for someone who left');
  assert.equal((await rows('select status from reminder_notifications where id = $1', [bens]))[0].status, 'completed'); // history kept
  assert.equal((await rows('select count(*)::int c from reminder_actions where notification_id = $1', [bens]))[0].c, 1);
  await assert.rejects(access(db, me(owner), priv), NotFound);
  await db.owner.query('update members set active = true where id = $1', [ben]);
  assert.equal((await access(db, me(ben), priv)).role, 'creator');
});

test('REM-27/decision 9: when the creator leaves, a shared reminder carries on for the others; only the creator could ever change sharing', async () => {
  const id = await make(asha, { name: 'Creator leaves', frequency: 'weekly', start: '2027-11-01', scope: 'selected', members: [{ memberId: ben, permission: 'edit' }, { memberId: cara, permission: 'view' }] }, '2027-11-01');
  const priv = await make(asha, { name: 'Asha private', frequency: 'once', start: '2027-11-20' }, '2027-11-01');
  await db.owner.query('update members set active = false where id = $1', [asha]);
  await topUp(db, '2027-12-01'); // keeps generating for the people still here
  assert.ok((await dates(id)).includes('2027-12-13'));
  await editReminder(db, me(ben), id, { name: 'Renamed by Ben', frequency: 'weekly', start: '2027-11-01', amountPaise: null }, '2027-12-01');
  await setStatus(db, me(ben), id, 'pause', '2027-12-01');
  await assert.rejects(setSharing(db, me(ben), id, { scope: 'all' }, '2027-12-01'), Forbidden);
  await assert.rejects(setStatus(db, me(cara), id, 'resume', '2027-12-01'), Forbidden);
  for (const m of [ben, cara, owner]) await assert.rejects(access(db, me(m), priv), NotFound, 'the private one stays hidden from everyone');
  await db.owner.query('update members set active = true where id = $1', [asha]);
  assert.equal((await access(db, me(asha), priv)).role, 'creator');
});

// ---------- HTTP: hostile input, 500s, escaping ----------
test('REM-27: forms with foreign, inactive or malformed member ids are refused with a message, never a crash, and create or change nothing', async () => {
  const before = (await rows('select count(*)::int c from reminders'))[0].c;
  const f = (extra: Record<string, string>) => ({ client_id: randomUUID(), name: 'Hostile', frequency: 'once', start: '2027-12-20', scope: 'selected', ...extra });
  for (const extra of [{ [`m_${bob}`]: 'on' }, { 'm_not-a-uuid': 'on' }, { [`m_${asha}`]: 'on' }, { [`m_${randomUUID()}`]: 'on' }]) {
    const r = await who.asha!.post('/reminders', f(extra));
    assert.equal(r.status, 200, `${Object.keys(extra)[0]} -> ${r.status}`); // the form is shown again with a message
    assert.match(r.text, /class="err"|Choose active family members|already included/);
  }
  assert.equal((await rows('select count(*)::int c from reminders'))[0].c, before);
  const id = await make(asha, { frequency: 'once', start: '2027-12-20', scope: 'selected', members: [{ memberId: ben, permission: 'view' }] }, '2027-12-01');
  const share = (await rows('select share_scope from reminders where id = $1', [id]))[0].share_scope;
  const r = await who.asha!.post(`/reminders/${id}/sharing`, { scope: 'selected', [`m_${bob}`]: 'on' });
  assert.equal(r.status, 302);
  assert.equal((await rows('select share_scope from reminders where id = $1', [id]))[0].share_scope, share);
  assert.deepEqual((await rows('select member_id from reminder_members where reminder_id = $1', [id])).map((x) => x.member_id), [ben]);
});

test('REM-25/27: reusing someone else\'s client id is a polite error, not a crash', async () => {
  const cid = randomUUID();
  await make(asha, { frequency: 'once', start: '2027-12-20', clientId: cid }, '2027-12-01');
  const r = await who.ben!.post('/reminders', { client_id: cid, name: 'Clash', frequency: 'once', start: '2027-12-21', scope: 'private' });
  assert.notEqual(r.status, 500);
  assert.equal((await rows(`select count(*)::int c from reminders where name = 'Clash'`))[0].c, 0);
});

test('REM-27: odd ids and actions on every reminder route answer 404 or a message, never 500', async () => {
  for (const id of ['x', '00000000-0000-0000-0000-000000000000', "1' or '1'='1", randomUUID()]) {
    for (const p of [`/reminders/${encodeURIComponent(id)}`, `/reminders/${encodeURIComponent(id)}/edit`, `/reminders/${encodeURIComponent(id)}/sharing`, `/reminders/${encodeURIComponent(id)}/archive`]) assert.equal((await who.ben!.get(p)).status, 404, p);
    for (const p of [`/reminders/${encodeURIComponent(id)}/status`, `/reminders/${encodeURIComponent(id)}/sharing`, `/reminders/${encodeURIComponent(id)}/edit`, `/notifications/${encodeURIComponent(id)}/complete`, `/notifications/${encodeURIComponent(id)}/undo`])
      assert.equal((await who.ben!.post(p, { action: 'pause', scope: 'private', name: 'x', frequency: 'once', start: '2027-12-20' })).status, 404, p);
  }
  for (const q of ['', '?status=nonsense', '?status[]=a&status[]=b']) assert.equal((await who.ben!.get(`/reminders${q}`)).status, 200);
  for (const q of ['?tab=nonsense', '?tab[]=a', '?tab=done&tab=overdue']) assert.equal((await who.ben!.get(`/notifications${q}`)).status, 200);
  assert.equal((await who.ben!.get('/reminders/preview?frequency[]=x&n[]=1&start[]=2')).status, 200);
  assert.equal((await who.ben!.get('/reminders/preview')).status, 200);
});

test('REM-30: a name full of HTML and a very long name are escaped and fit on every page', async () => {
  const evil = `<img src=x onerror=alert(1)>"'&</script>`;
  const long = 'W'.repeat(80);
  const a = await make(asha, { name: evil, frequency: 'weekly', start: '2026-12-01', scope: 'all', amountPaise: 12345 }, '2026-12-01');
  await make(asha, { name: long, frequency: 'weekly', start: '2026-12-01', scope: 'all' }, '2026-12-01');
  await assert.rejects(make(asha, { name: 'W'.repeat(81) }), ReminderError);
  for (const p of ['/reminders', `/reminders/${a}`, `/reminders/${a}/edit`, '/notifications?tab=overdue', '/notifications?tab=upcoming', '/']) {
    const t = (await who.ben!.get(p)).text;
    assert.equal(t.includes('<img src=x'), false, p);
    assert.equal(t.includes('onerror=alert(1)>'), false, p);
  }
  assert.match((await who.ben!.get('/reminders')).text, new RegExp(long));
  await who.ben!.post(`/notifications/${(await rows(`select n.id from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2 order by o.due_date limit 1`, [a, ben]))[0].id}/complete`);
  assert.equal((await who.asha!.get('/notifications?tab=overdue')).text.includes('<img src=x'), false); // the "Ben completed" line too
});

// ---------- REM-29 / REM-33: the money regression, over every table that is not a reminder table ----------
test('REM-29/33: through the real screens, no table outside the reminder tables changes (except login sessions)', async () => {
  const tables = (await rows(`select tablename t from pg_tables where schemaname = 'public' and tablename not like 'reminder%' and tablename not in ('sessions', 'users', 'email_log', 'schema_migrations', 'migrations') order by 1`)).map((r) => r.t as string);
  assert.ok(tables.includes('transactions') && tables.includes('ledger_entries') && tables.includes('accounts') && tables.includes('loans') && tables.includes('investments'));
  const snap = async () => JSON.stringify(await Promise.all(tables.map(async (t) => [t, await rows(`select * from ${t} order by 1, 2`)])));
  const before = await snap();
  const id = await make(asha, { name: 'Money safe', amountPaise: 250000, frequency: 'weekly', start: '2026-11-23', scope: 'all', allPermission: 'edit' }, '2026-11-23');
  await topUp(db, T0);
  const nid = async (m: string, k = 0) => (await rows(`select n.id from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2 order by o.due_date offset $3 limit 1`, [id, m, k]))[0].id as string;
  for (const a of ['complete', 'clear', 'undo', 'complete', 'undo']) await who.asha!.post(`/notifications/${await nid(asha)}/${a}`);
  await who.ben!.post(`/notifications/${await nid(ben, 1)}/clear`);
  await who.asha!.post(`/reminders/${id}/edit`, { name: 'Money safe 2', amount: '999', frequency: 'weekly', start: '2026-11-23', end: '' });
  await who.asha!.post(`/reminders/${id}/sharing`, { scope: 'private' });
  for (const a of ['pause', 'resume']) await who.asha!.post(`/reminders/${id}/status`, { action: a });
  await who.asha!.post(`/reminders/${id}/status`, { action: 'archive', confirm: 'yes' });
  for (const p of ['/', '/entries', '/wallets', '/investments', '/loans', '/notifications', '/reminders']) assert.equal((await who.owner!.get(p)).status, 200, p);
  assert.equal(await snap(), before);
});

test('REM-13 (UI): editing a reminder whose first date is over a year old shows its schedule, not a false "12 months" error', async () => {
  const start = addDays(today(), -430);
  const id = await make(asha, { frequency: 'yearly', start }, addDays(start, -1)); // made 14 months ago
  const q = new URLSearchParams({ name: 'x', frequency: 'yearly', start, end: '' });
  const edit = JSON.parse((await who.asha!.get(`/reminders/preview?${q}&edit=1`)).text);
  assert.equal(edit.error, undefined);
  assert.match(edit.sentence, /Every year/);
  assert.match(JSON.parse((await who.asha!.get(`/reminders/preview?${q}`)).text).error, /12 months/); // a NEW reminder still gets the limit
  assert.equal((await who.asha!.post(`/reminders/${id}/edit`, { name: 'Renamed', frequency: 'yearly', start, end: '' })).status, 302);
  assert.equal((await rows('select name from reminders where id = $1', [id]))[0].name, 'Renamed');
});
