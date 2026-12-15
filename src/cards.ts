import { randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import { UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { nextEmiDate } from './loans.ts';
import { today } from './people.ts';
import { createReminder, ReminderError } from './reminders.ts';
import { UUID_RE } from './record_edit.ts';

/**
 * Credit cards (VTT-26 Phase 2b) are accounts of kind 'card'. Outstanding = minus the balance; available = limit minus outstanding (only with a limit).
 * A purchase is an ordinary expense from the card. Paying the card is a transfer in from a bank or cash account, which the budget never counts.
 */
export const outstandingOf = (balance: number) => Math.max(0, -balance);
export const availableOf = (limit: number | null, balance: number) => (limit === null ? null : limit + balance);

/** An ordinary private monthly reminder for the payment due day. It never posts money. One live reminder per card. */
export async function createCardReminder(pool: Db, a: Actor, id: string): Promise<string> {
  if (!a.isAdmin) throw new UserError('Only the owner can set this up.');
  if (!UUID_RE.test(id)) throw new UserError('Account not found.');
  const c = (await pool.query(`select name, kind, status, due_day, due_reminder_id from accounts where id = $1`, [id])).rows[0];
  if (!c || c.kind !== 'card') throw new UserError('Account not found.');
  if (c.due_day === null) throw new UserError('Set the payment due day on the card first.');
  if (c.status !== 'active') throw new UserError('That account is closed.');
  if (c.due_reminder_id && (await pool.query(`select 1 from reminders where id = $1 and status = 'active'`, [c.due_reminder_id])).rowCount) throw new UserError('This card already has a payment reminder.');
  const now = today();
  const rid = await createReminder(pool, { memberId: a.memberId }, { name: `Pay card: ${String(c.name).slice(0, 65)}`, frequency: 'monthly', start: nextEmiDate(c.due_day, now), dayOfMonth: c.due_day, scope: 'private', clientId: randomUUID() }, now)
    .catch((e) => { if (e instanceof ReminderError) throw new UserError(e.message); throw e; });
  await pool.query('update accounts set due_reminder_id = $2 where id = $1', [id, rid]);
  return rid;
}
