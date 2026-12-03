// Reminders (docs/REMINDERS_PLAN.md). Rules and database work only; no screens yet.
// Reminders never touch money, and the owner has no special access: "private" is private from everyone but its creator.
import type { Db, Tx } from './db.ts';
import { MAX_PAISE } from './money.ts';
import { addDays, addMonths, datesBetween, FREQUENCIES, WINDOW_DAYS } from './recurrence.ts';
import type { Rule } from './recurrence.ts';

export class ReminderError extends Error {} // bad input, shown to the person
export class NotFound extends Error {} // unknown id, another family's id, or a private one you cannot see -> 404
export class Forbidden extends Error {} // you can see it but may not do this -> 403

export type Role = 'creator' | 'edit' | 'view';
export type Me = { memberId: string };
export type Share = { scope: 'private' | 'all' | 'selected'; allPermission?: 'view' | 'edit'; members?: { memberId: string; permission: 'view' | 'edit' }[] };
export type NewReminder = Share & {
  name: string; amountPaise?: number | null; frequency: keyof typeof FREQUENCIES | 'custom'; n?: number; unit?: 'day' | 'week' | 'month' | 'year';
  start: string; dayOfMonth?: number; end?: string | null; clientId: string;
};
export type Row = { id: string; created_by: string; status: string; share_scope: string; all_permission: string; start_date: string; day_of_month: number;
  interval_n: number; interval_unit: Rule['unit']; end_date: string | null; generated_through: string };

const ACTIONS = { edit: ['creator', 'edit'], status: ['creator', 'edit'], sharing: ['creator'], see: ['creator', 'edit', 'view'] } as const;
/** The permission table (plan 3.7). Own notifications are separate: they need no role, only being the notification's person. */
export const can = (role: Role, action: keyof typeof ACTIONS): boolean => (ACTIONS[action] as readonly Role[]).includes(role);

export const rule = (r: Row): Rule => ({ start: r.start_date, dayOfMonth: r.day_of_month, n: r.interval_n, unit: r.interval_unit, end: r.end_date });

async function tx<T>(db: Db, fn: (c: Tx) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query('begin');
    const r = await fn(c);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** The reminder and the caller's role, or NotFound when it does not exist or the caller may not see it (404, never 403, so a private one is not even revealed). */
export async function access(db: Db | Tx, me: Me, id: string, lock = false): Promise<{ row: Row; role: Role }> {
  const bad = !/^[0-9a-f-]{36}$/i.test(id);
  const r = bad ? null : (await db.query(
    `select r.*, case when r.created_by = $2 then 'creator'
                      when r.share_scope = 'all' then r.all_permission
                      else (select rm.permission from reminder_members rm where rm.reminder_id = r.id and rm.member_id = $2) end as role
       from reminders r
      where r.id = $1 and exists (select 1 from members m where m.id = $2 and m.active)
        and (r.created_by = $2 or r.share_scope = 'all' or (r.share_scope = 'selected' and exists (select 1 from reminder_members rm where rm.reminder_id = r.id and rm.member_id = $2)))
      ${lock ? 'for update of r' : ''}`, [id, me.memberId])).rows[0];
  if (!r) throw new NotFound('Reminder not found');
  return { row: r, role: r.role };
}
async function need(db: Db | Tx, me: Me, id: string, action: keyof typeof ACTIONS, lock = false) {
  const a = await access(db, me, id, lock);
  if (!can(a.role, action)) throw new Forbidden('Not allowed');
  return a;
}

/** Reminders this person may see (creator, or shared with them), with their role and how many people it is shared with. Same visibility test as access(). */
export async function listVisible(db: Db, me: Me, status?: string): Promise<(Row & { name: string; amount_paise: number | null; frequency: string; role: Role; shared: number })[]> {
  return (await db.query(
    `select r.*, case when r.created_by = $1 then 'creator' when r.share_scope = 'all' then r.all_permission
        else (select rm.permission from reminder_members rm where rm.reminder_id = r.id and rm.member_id = $1) end as role,
        case r.share_scope when 'selected' then (select count(*)::int from reminder_members rm where rm.reminder_id = r.id)
          when 'all' then (select count(*)::int - 1 from members m where m.active) else 0 end as shared
       from reminders r
      where exists (select 1 from members m where m.id = $1 and m.active) and ($2::text is null or r.status = $2)
        and (r.created_by = $1 or r.share_scope = 'all' or (r.share_scope = 'selected' and exists (select 1 from reminder_members rm where rm.reminder_id = r.id and rm.member_id = $1)))
      order by r.created_at, r.id`, [me.memberId, status ?? null])).rows;
}

/** Active people who should get a notification: the creator plus everyone the reminder is shared with. */
const RECIPIENTS = `select m.id from members m join reminders r on r.id = $1
  where m.active and (m.id = r.created_by or r.share_scope = 'all'
    or (r.share_scope = 'selected' and exists (select 1 from reminder_members rm where rm.reminder_id = r.id and rm.member_id = m.id)))`;

/** Creates every missing due date from the cursor up to today + 15 (or the end date) and one notification per recipient. Needs the reminder row locked. */
async function generate(c: Tx, id: string, today: string): Promise<void> {
  const r: Row = (await c.query('select * from reminders where id = $1', [id])).rows[0];
  if (r.status !== 'active') return;
  const upTo = r.end_date && r.end_date < addDays(today, WINDOW_DAYS) ? r.end_date : addDays(today, WINDOW_DAYS);
  if (r.generated_through >= upTo) return;
  const dates = datesBetween(rule(r), r.generated_through, upTo); // capped at 1000 per run; the next request continues
  const capped = dates.length === 1000;
  for (const d of dates) {
    const occ = (await c.query(`insert into reminder_occurrences (reminder_id, due_date) values ($1, $2)
      on conflict (reminder_id, due_date) do update set skipped_at = null where reminder_occurrences.skipped_at is not null returning id`, [id, d])).rows[0];
    if (occ) await c.query(`insert into reminder_notifications (occurrence_id, member_id) select $2, x.id from (${RECIPIENTS}) x on conflict (occurrence_id, member_id) do nothing`, [id, occ.id]);
  }
  await c.query('update reminders set generated_through = $2 where id = $1', [id, capped ? dates[dates.length - 1] : upTo]);
}

/** The cheap check done on a page request: top up every active reminder of this family that is behind. Usually writes nothing. Safe to run in parallel. */
export async function topUp(db: Db, today: string): Promise<void> {
  const ids = (await db.query(
    `select id from reminders where status = 'active' and generated_through < $1 and (end_date is null or generated_through < end_date)`, [addDays(today, WINDOW_DAYS)])).rows;
  for (const { id } of ids) await tx(db, async (c) => {
    await c.query('select 1 from reminders where id = $1 for update', [id]); // a parallel top-up waits here, then finds nothing left to do
    await generate(c, id, today);
  });
}

/** Checks the fields of a reminder and returns the cleaned values. `backdate` = check the 12-month limit on the first due date. */
export function validate(f: Omit<NewReminder, 'clientId' | 'scope'>, today: string, backdate = true) {
  const name = f.name.trim();
  if (!name || name.length > 80) throw new ReminderError('Enter a name, up to 80 characters.');
  if (f.amountPaise != null && (!Number.isInteger(f.amountPaise) || f.amountPaise <= 0 || f.amountPaise > MAX_PAISE)) throw new ReminderError('Enter an amount above zero, or leave it empty.');
  if (f.frequency !== 'custom' && !(f.frequency in FREQUENCIES)) throw new ReminderError('Choose how often it repeats.');
  const preset = f.frequency === 'custom' ? { n: f.n ?? 0, unit: f.unit } : FREQUENCIES[f.frequency];
  const n = preset.n, unit = preset.unit ?? null;
  if (f.frequency === 'custom' && (!Number.isInteger(n) || n < 1 || n > 365 || !unit || !['day', 'week', 'month', 'year'].includes(unit))) throw new ReminderError('Repeat every 1 to 365 days, weeks, months or years.');
  if (!/^\d{4}-\d\d-\d\d$/.test(f.start) || addDays(f.start, 0) !== f.start) throw new ReminderError('Enter the first due date.');
  if (backdate && f.start < addMonths(today, -12)) throw new ReminderError('The first due date can be at most 12 months in the past.');
  if (f.end && f.end < f.start) throw new ReminderError('The end date cannot be before the first due date.');
  const day = f.dayOfMonth ?? Number(f.start.slice(8));
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new ReminderError('Enter a day of the month from 1 to 31.');
  return { name, n, unit, day };
}

export async function createReminder(db: Db, me: Me, f: NewReminder, today: string): Promise<string> {
  const { name, n, unit, day } = validate(f, today);
  return tx(db, async (c) => {
    const row = (await c.query(
      `insert into reminders (created_by, name, amount_paise, frequency, interval_n, interval_unit, start_date, day_of_month, end_date, generated_through, client_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict (family_id, client_id) do nothing returning id`,
      [me.memberId, name, f.amountPaise ?? null, f.frequency, n, unit, f.start, day, f.end ?? null, addDays(f.start, -1), f.clientId])).rows[0];
    if (!row) { // double tap on Save (same person), or somebody else's client id (refused, never a crash)
      const same = (await c.query('select id from reminders where client_id = $1 and created_by = $2', [f.clientId, me.memberId])).rows[0];
      if (!same) throw new ReminderError('Please try again.');
      return same.id;
    }
    await writeSharing(c, row.id, me, f);
    await c.query('select 1 from reminders where id = $1 for update', [row.id]);
    await generate(c, row.id, today);
    return row.id;
  });
}

async function writeSharing(c: Tx, id: string, me: Me, s: Share): Promise<void> {
  const members = s.scope === 'selected' ? s.members ?? [] : [];
  if (members.some((m) => m.memberId === me.memberId)) throw new ReminderError('You are already included as the creator.');
  await c.query('update reminders set share_scope = $2, all_permission = $3, updated_at = now() where id = $1', [id, s.scope, s.allPermission ?? 'view']);
  await c.query('delete from reminder_members where reminder_id = $1', [id]);
  for (const m of members) {
    if (!(await c.query('select 1 from members where id = $1 and active', [m.memberId])).rowCount) throw new ReminderError('Choose active family members.');
    await c.query('insert into reminder_members (reminder_id, member_id, permission) values ($1, $2, $3)', [id, m.memberId, m.permission]);
  }
}

/** Creator only. New people get items due today or later; removed people lose unactioned items due today or later (their overdue items and history stay). */
export async function setSharing(db: Db, me: Me, id: string, s: Share, today: string): Promise<void> {
  await tx(db, async (c) => {
    await need(c, me, id, 'sharing', true);
    await writeSharing(c, id, me, s);
    const keep = (await c.query(RECIPIENTS, [id])).rows.map((r) => r.id);
    await c.query(`insert into reminder_notifications (occurrence_id, member_id)
      select o.id, x from reminder_occurrences o, unnest($2::uuid[]) x where o.reminder_id = $1 and o.due_date >= $3 and o.skipped_at is null
      on conflict (occurrence_id, member_id) do update set status = 'pending' where reminder_notifications.status = 'withdrawn'`, [id, keep, today]);
    await c.query(`update reminder_notifications n set status = 'withdrawn' from reminder_occurrences o
      where n.occurrence_id = o.id and o.reminder_id = $1 and o.due_date >= $3 and n.status = 'pending' and n.member_id <> all($2::uuid[])`, [id, keep, today]);
  });
}

/** Creator or View & Edit. Name and amount apply at once. A changed schedule applies from tomorrow: today and earlier stay as they are, later unactioned dates of the old schedule are hidden. */
export async function editReminder(db: Db, me: Me, id: string, f: Omit<NewReminder, 'clientId' | 'scope'>, today: string): Promise<void> {
  const { name, n, unit, day } = validate(f, today, false);
  await tx(db, async (c) => {
    const { row } = await need(c, me, id, 'edit', true);
    if (row.status === 'archived') throw new ReminderError('This reminder is archived.');
    const old = (await c.query('select frequency from reminders where id = $1', [id])).rows[0].frequency;
    const same = old === f.frequency && row.interval_n === n && row.interval_unit === unit && row.start_date === f.start && row.day_of_month === day && row.end_date === (f.end ?? null);
    if (!same && f.start < addMonths(today, -12)) throw new ReminderError('The first due date can be at most 12 months in the past.');
    await c.query(`update reminders set name = $2, amount_paise = $3, updated_at = now() where id = $1`, [id, name, f.amountPaise ?? null]);
    if (same) return;
    await c.query(`update reminders set frequency = $2, interval_n = $3, interval_unit = $4, start_date = $5, day_of_month = $6, end_date = $7, generated_through = $8 where id = $1`,
      [id, f.frequency, n, unit, f.start, day, f.end ?? null, today]);
    await c.query('update reminder_occurrences set skipped_at = now() where reminder_id = $1 and due_date > $2 and skipped_at is null', [id, today]);
    await generate(c, id, today);
  });
}

/** Pause, resume or archive. Creator or View & Edit. Archive is final. Skipped dates are hidden, never deleted. */
export async function setStatus(db: Db, me: Me, id: string, to: 'pause' | 'resume' | 'archive', today: string): Promise<void> {
  await tx(db, async (c) => {
    const { row } = await need(c, me, id, 'status', true);
    if (row.status === 'archived') throw new ReminderError('This reminder is archived.');
    if (to === 'resume' && row.status === 'active') return;
    if (to === 'resume') {
      // the paused days are never back-filled: start again from today (generate() brings back the dates the pause hid)
      await c.query(`update reminders set status = 'active', generated_through = $2, updated_at = now() where id = $1`, [id, addDays(today, -1)]);
      await generate(c, id, today);
      return;
    }
    if (row.status === 'active') await generate(c, id, today); // earlier dates exist before it stops
    await c.query('update reminders set status = $2, updated_at = now() where id = $1', [id, to === 'pause' ? 'paused' : 'archived']);
    await c.query('update reminder_occurrences set skipped_at = now() where reminder_id = $1 and due_date > $2 and skipped_at is null', [id, today]);
  });
}

/** Complete, clear or undo the caller's OWN notification. 'already' = a double tap that changed nothing. Someone else's notification is NotFound. */
export async function actOnNotification(db: Db, me: Me, id: string, action: 'complete' | 'clear' | 'undo'): Promise<'done' | 'already'> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFound('Not found');
  return tx(db, async (c) => {
    const [from, to, log] = action === 'undo' ? [['completed', 'cleared'], 'pending', 'undone'] : [['pending'], action === 'complete' ? 'completed' : 'cleared', action === 'complete' ? 'completed' : 'cleared'];
    const hit = (await c.query(
      `update reminder_notifications n set status = $4, acted_at = case when $4 = 'pending' then null else now() end
        where n.id = $1 and n.member_id = $2 and n.status = any($3::text[])
          and exists (select 1 from reminder_occurrences o where o.id = n.occurrence_id and o.skipped_at is null) returning n.id`, [id, me.memberId, from, to])).rowCount;
    if (hit) { await c.query('insert into reminder_actions (notification_id, action) values ($1, $2)', [id, log]); return 'done'; }
    if (!(await c.query('select 1 from reminder_notifications where id = $1 and member_id = $2', [id, me.memberId])).rowCount) throw new NotFound('Not found');
    return 'already';
  });
}

/** This person's pending items in this family: overdue (before today, no limit) and upcoming (today up to today + 15). Skipped dates are hidden. $1 member, $2 today, $3 today + 15. */
const PENDING = `select count(*) filter (where o.due_date < $2)::int overdue, count(*) filter (where o.due_date >= $2)::int upcoming
       from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id
      where n.member_id = $1 and n.status = 'pending' and o.skipped_at is null and o.due_date <= $3`;
const args = (me: Me, today: string) => [me.memberId, today, addDays(today, WINDOW_DAYS)];
export async function counts(db: Db, me: Me, today: string): Promise<{ overdue: number; upcoming: number }> {
  return (await db.query(PENDING, args(me, today))).rows[0];
}

/** Runs on every page request: the top-up check and this person's counts in one round trip. Writes only when a reminder is behind (then it tops up and counts again). */
export async function refresh(db: Db, me: Me, today: string): Promise<{ overdue: number; upcoming: number }> {
  const r = (await db.query(`select (select row_to_json(p) from (${PENDING}) p) c,
    exists (select 1 from reminders where status = 'active' and generated_through < $3 and (end_date is null or generated_through < end_date)) behind`, args(me, today))).rows[0];
  if (!r.behind) return r.c;
  await topUp(db, today);
  return counts(db, me, today);
}
