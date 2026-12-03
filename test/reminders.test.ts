import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createMember } from '../src/people.ts';
import { addEntry } from '../src/ledger.ts';
import { access, actOnNotification, can, counts, createReminder, Forbidden, listVisible, NotFound, ReminderError, setSharing, setStatus, topUp } from '../src/reminders.ts';
import type { NewReminder } from '../src/reminders.ts';

let db: TestDb, owner: string, asha: string, ben: string, cara: string;
const me = (memberId: string) => ({ memberId });
const rows = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;
const T0 = '2026-12-03';
const make = (who: string, f: Partial<NewReminder> = {}, today = T0) =>
  createReminder(db, me(who), { name: 'Rent', frequency: 'monthly', start: '2026-12-10', scope: 'private', clientId: randomUUID(), ...f }, today);
const dates = async (id: string) => (await rows(`select due_date d from reminder_occurrences where reminder_id = $1 order by 1`, [id])).map((r) => r.d);
const pendingOf = async (who: string) => (await rows(`select n.id from reminder_notifications n where n.member_id = $1 and n.status = 'pending'`, [who])).map((r) => r.id);

before(async () => {
  db = await testPool();
  owner = await createMember(db, 'Owner', true);
  asha = await createMember(db, 'Asha', false);
  ben = await createMember(db, 'Ben', false);
  cara = await createMember(db, 'Cara', false);
});
after(() => db.end());

test('one-time reminder with no amount, and input checks', async () => {
  const id = await make(asha, { frequency: 'once', start: '2026-12-15' });
  assert.deepEqual(await dates(id), ['2026-12-15']);
  assert.equal((await rows('select amount_paise from reminders where id = $1', [id]))[0].amount_paise, null);
  for (const bad of [{ name: '  ' }, { amountPaise: 0 }, { amountPaise: 1.5 }, { frequency: 'custom', n: 0, unit: 'day' }, { frequency: 'custom', n: 366, unit: 'day' },
    { start: '2025-12-02' }, { end: '2026-12-01' }, { dayOfMonth: 32 }] as Partial<NewReminder>[])
    await assert.rejects(make(asha, bad), ReminderError, JSON.stringify(bad));
  await make(asha, { start: '2025-12-03' }); // exactly 12 months back is allowed
});

test('missed occurrences come back: weekly from 05/01/2026, nobody opens the app until 01/07/2026', async () => {
  const id = await make(asha, { frequency: 'weekly', start: '2026-01-05' }, '2026-01-05');
  assert.deepEqual(await dates(id), ['2026-01-05', '2026-01-12', '2026-01-19']); // today + 15 on the first day
  await topUp(db, '2026-07-01');
  assert.equal((await dates(id)).length, 28); // every Monday up to 16/07/2026
  const c = await counts(db, me(asha), '2026-07-01');
  assert.equal(c.overdue + c.upcoming >= 28, true); // (asha has other reminders too)
  const own = (await rows(`select count(*) filter (where o.due_date < '2026-07-01')::int ov, count(*) filter (where o.due_date >= '2026-07-01')::int up
     from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1`, [id]))[0];
  assert.deepEqual(own, { ov: 26, up: 2 });
});

test('end date: nothing is generated after it', async () => {
  const id = await make(asha, { start: '2027-01-31', end: '2027-04-30' }, '2027-01-31');
  await topUp(db, '2028-06-01');
  assert.deepEqual(await dates(id), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
});

test('parallel top-ups and a double tap on Save create no duplicates', async () => {
  const f = { name: 'Phone', frequency: 'weekly', start: '2026-12-07', scope: 'all', clientId: randomUUID() } as const;
  const [a, b] = await Promise.all([createReminder(db, me(asha), f, T0), createReminder(db, me(asha), f, T0)]);
  assert.equal(a, b);
  assert.equal((await rows('select 1 from reminders where client_id = $1', [f.clientId])).length, 1);
  await Promise.all(Array.from({ length: 6 }, () => topUp(db, '2027-02-01')));
  const d = await dates(a);
  assert.equal(new Set(d).size, d.length);
  assert.equal(d.length, 11); // 07/12/2026 .. 15/02/2027 every Monday... up to 01/02 + 15 = 16/02
  const n = (await rows(`select count(*)::int c, count(distinct (occurrence_id, member_id))::int u from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1`, [a]))[0];
  assert.equal(n.c, n.u);
  assert.equal(n.c, d.length * 4); // owner, asha, ben, cara
});

test('private: nobody else, the owner included, can see it or get anything from it', async () => {
  const id = await make(ben, { name: 'Private gift' });
  for (const who of [asha, owner, cara]) {
    await assert.rejects(access(db, me(who), id), NotFound);
    await assert.rejects(setStatus(db, me(who), id, 'pause', T0), NotFound);
    await assert.rejects(setSharing(db, me(who), id, { scope: 'all' }, T0), NotFound);
    assert.equal((await listVisible(db, me(who))).some((r) => r.id === id), false);
    assert.equal((await rows(`select 1 from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2`, [id, who])).length, 0);
  }
  assert.equal((await access(db, me(ben), id)).role, 'creator');
  await assert.rejects(access(db, me(ben), 'not-an-id'), NotFound);
});

test('selected people: exactly those and the creator; a new member of "all" gets only later items', async () => {
  const id = await make(asha, { frequency: 'once', start: '2026-12-10', scope: 'selected', members: [{ memberId: ben, permission: 'view' }] });
  assert.deepEqual((await rows('select member_id from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 order by 1', [id])).map((r) => r.member_id).sort(), [asha, ben].sort());
  await assert.rejects(make(asha, { scope: 'selected', members: [{ memberId: asha, permission: 'view' }] }), ReminderError);
  const all = await make(asha, { frequency: 'weekly', start: '2026-12-07', scope: 'all' });
  const dora = await createMember(db, 'Dora', false);
  assert.equal((await pendingOf(dora)).length, 0); // not given the older items
  await topUp(db, '2027-01-20');
  const got = (await rows(`select o.due_date d from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2`, [all, dora])).map((r) => r.d);
  assert.ok(got.length > 0 && got.every((d) => d > '2026-12-18'));
  await db.owner.query('update members set active = false where id = $1', [dora]);
  await topUp(db, '2027-03-20');
  assert.equal((await rows('select 1 from reminder_notifications where member_id = $1 and occurrence_id in (select id from reminder_occurrences where due_date > $2)', [dora, '2027-02-05'])).length, 0);
});

test('permissions: View only cannot change; View and Edit can edit status but not sharing; only the creator changes sharing', async () => {
  assert.deepEqual((['edit', 'status', 'sharing', 'see'] as const).map((a) => ['creator', 'edit', 'view'].map((r) => can(r as 'view', a))),
    [[true, true, false], [true, true, false], [true, false, false], [true, true, true]]);
  const id = await make(asha, { scope: 'selected', members: [{ memberId: ben, permission: 'view' }, { memberId: cara, permission: 'edit' }] });
  const before = (await rows('select * from reminders where id = $1', [id]))[0];
  await assert.rejects(setStatus(db, me(ben), id, 'pause', T0), Forbidden);
  await assert.rejects(setSharing(db, me(ben), id, { scope: 'all' }, T0), Forbidden);
  await assert.rejects(setSharing(db, me(cara), id, { scope: 'all' }, T0), Forbidden);
  await assert.rejects(setSharing(db, me(owner), id, { scope: 'all' }, T0), NotFound); // the owner is not special
  assert.deepEqual((await rows('select * from reminders where id = $1', [id]))[0], before);
  await setStatus(db, me(cara), id, 'pause', T0);
  assert.equal((await rows('select status from reminders where id = $1', [id]))[0].status, 'paused');
});

test('each person has their own notification: complete, clear, undo, double tap, someone else\'s id', async () => {
  const id = await make(asha, { frequency: 'once', start: '2026-12-03', scope: 'selected', members: [{ memberId: ben, permission: 'view' }] });
  const n = async (who: string) => (await rows(`select n.id, n.status from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2`, [id, who]))[0];
  const a = await n(asha), b = await n(ben);
  assert.equal(await actOnNotification(db, me(asha), a.id, 'complete'), 'done');
  assert.equal(await actOnNotification(db, me(asha), a.id, 'complete'), 'already');
  assert.equal((await n(ben)).status, 'pending');
  await assert.rejects(actOnNotification(db, me(asha), b.id, 'complete'), NotFound);
  await assert.rejects(actOnNotification(db, me(owner), b.id, 'clear'), NotFound);
  assert.equal((await n(ben)).status, 'pending');
  await actOnNotification(db, me(asha), a.id, 'undo');
  assert.equal((await n(asha)).status, 'pending');
  await actOnNotification(db, me(asha), a.id, 'clear');
  assert.equal((await n(asha)).status, 'cleared');
  await actOnNotification(db, me(asha), a.id, 'undo');
  assert.deepEqual((await rows('select action from reminder_actions where notification_id = $1 order by acted_at, action', [a.id])).map((r) => r.action).sort(), ['cleared', 'completed', 'undone', 'undone']);
  const before = await counts(db, me(ben), T0);
  await actOnNotification(db, me(asha), a.id, 'complete');
  assert.deepEqual(await counts(db, me(ben), T0), before);
});

test('pause hides future dates and keeps overdue; resume does not back-fill; archive is final', async () => {
  const id = await make(cara, { frequency: 'weekly', start: '2026-11-23' }, '2026-11-23'); // Mondays; 23/11 and 30/11 are overdue by 03/12
  await topUp(db, T0);
  const open = async (t: string) => (await rows(`select o.due_date d from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2 and n.status = 'pending' and o.skipped_at is null and o.due_date <= $3 order by 1`, [id, cara, t])).map((r) => r.d);
  assert.deepEqual(await open('2027-12-31'), ['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']);
  await setStatus(db, me(cara), id, 'pause', T0);
  assert.deepEqual(await open('2027-12-31'), ['2026-11-23', '2026-11-30']);
  await topUp(db, '2027-06-01'); // paused: nothing is generated
  assert.equal((await dates(id)).length, 4);
  await setStatus(db, me(cara), id, 'resume', '2027-06-02');
  const d = await dates(id);
  assert.equal(new Set(d).size, d.length);
  assert.deepEqual(d.filter((x) => x > '2026-12-14' && x < '2027-06-02'), []); // the paused months are not back-filled
  assert.deepEqual((await open('2027-12-31')).slice(2, 4), ['2027-06-07', '2027-06-14']); // schedule continues from the original Mondays
  await setStatus(db, me(cara), id, 'archive', '2027-06-02');
  assert.deepEqual(await open('2027-12-31'), ['2026-11-23', '2026-11-30']); // overdue stays
  await topUp(db, '2028-06-01');
  assert.equal((await dates(id)).length, d.length); // nothing new, ever
  await assert.rejects(setStatus(db, me(cara), id, 'resume', '2028-06-01'), ReminderError);
});

test('sharing change: new people get items from today on, removed people keep overdue and history', async () => {
  const id = await make(asha, { frequency: 'weekly', start: '2026-11-23', scope: 'selected', members: [{ memberId: ben, permission: 'view' }] }, '2026-11-23');
  await topUp(db, T0);
  const of = async (who: string) => (await rows(`select o.due_date d, n.status s from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2 order by 1`, [id, who])).map((r) => `${r.d}:${r.s}`);
  await setSharing(db, me(asha), id, { scope: 'selected', members: [{ memberId: cara, permission: 'view' }] }, T0);
  assert.deepEqual(await of(cara), ['2026-12-07:pending', '2026-12-14:pending']); // no past items
  assert.deepEqual(await of(ben), ['2026-11-23:pending', '2026-11-30:pending', '2026-12-07:withdrawn', '2026-12-14:withdrawn']);
  await assert.rejects(access(db, me(ben), id), NotFound); // lost sight of it
  await setSharing(db, me(asha), id, { scope: 'selected', members: [{ memberId: ben, permission: 'view' }] }, T0);
  assert.equal((await of(ben))[2], '2026-12-07:pending'); // added back
});

test('reminders never change money: balances and ledger rows are identical after every action', async () => {
  const cat = (await rows(`select id from categories where type = 'expense' limit 1`))[0].id;
  const bank = (await rows(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Bank', 'bank', 500000, '2026-01-01') returning id`))[0].id;
  await addEntry(db, { memberId: owner, isAdmin: true }, { type: 'expense', date: '2026-12-02', amountPaise: 12345, accountId: bank, categoryId: cat, clientId: randomUUID() });
  const snap = async () => JSON.stringify(await Promise.all(['transactions', 'ledger_entries', 'accounts', 'investments', 'investment_values', 'loans', 'allowance_rules', 'cash_counts']
    .map(async (t) => (await rows(`select * from ${t} order by 1, 2`)))));
  const before = await snap();
  const id = await make(asha, { amountPaise: 99900, frequency: 'weekly', start: '2026-11-23', scope: 'all' }, '2026-11-23');
  await topUp(db, T0);
  for (const a of ['complete', 'clear', 'undo', 'complete'] as const) await actOnNotification(db, me(asha), (await pendingOrDone(id)), a);
  await setSharing(db, me(asha), id, { scope: 'private' }, T0);
  await setStatus(db, me(asha), id, 'pause', T0);
  await setStatus(db, me(asha), id, 'resume', T0);
  await setStatus(db, me(asha), id, 'archive', T0);
  assert.equal(await snap(), before);
  const src = readFileSync(new URL('../src/reminders.ts', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  for (const word of ['addEntry', 'transactions', 'ledger_entries', "from './ledger.ts'", 'accounts']) assert.equal(src.includes(word), false, word);
});
async function pendingOrDone(reminderId: string) {
  return (await rows(`select n.id from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where o.reminder_id = $1 and n.member_id = $2 order by o.due_date limit 1`, [reminderId, asha]))[0].id;
}
