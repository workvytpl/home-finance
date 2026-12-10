import type { Db } from './db.ts';
import { LimitError, locked, reserveEmail, settings, tooSoon } from './limits.ts';
import { hashToken, newToken } from './auth.ts';
import type { Mailer } from './mail.ts';
import { familyInviteEmail, inviteEmail } from './views.ts';

export const today = (now = new Date()): string =>
  now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // YYYY-MM-DD

/** Creates a member and their wallet account (one per member). Returns member id. */
export async function createMember(pool: Db, name: string, isAdmin: boolean): Promise<string> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const id = (await c.query('insert into members (name, is_admin) values ($1, $2) returning id', [name, isAdmin])).rows[0].id;
    await c.query(
      `insert into accounts (name, kind, member_id, opening_date) values ($1, 'wallet', $2, $3)`,
      [`${name} wallet`, id, today()],
    );
    await c.query('commit');
    return id;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

/** Replaces any open invite for the member with a fresh 7-day one and emails the link.
 *  Refused (LimitError, nothing sent) within the wait of the last link or when the email caps are reached. */
export async function sendInvite(
  pool: Db, send: Mailer, appUrl: string,
  memberId: string, email: string, invitedBy: string, familyName?: string, // familyName: the address already has a login, so the email asks to accept
): Promise<void> {
  const token = newToken();
  await locked(pool, `invite:${memberId}`, async (tx) => {
    if (await tooSoon(tx, 'invites', 'member_id', memberId)) throw new LimitError(`Please wait ${settings().resendSeconds} seconds before sending another link.`);
    if (!(await reserveEmail(tx, email, 'invite'))) throw new LimitError('Too many emails have been sent. Try again later.');
    await tx.query('update invites set expires_at = now() where member_id = $1 and accepted_at is null', [memberId]);
    await tx.query(
      `insert into invites (email, member_id, token_hash, expires_at, invited_by)
       values ($1, $2, $3, now() + interval '7 days', $4)`,
      [email, memberId, hashToken(token), invitedBy],
    );
  });
  const name = (await pool.query('select name from members where id = $1', [memberId])).rows[0].name;
  const link = `${appUrl}/invite/${token}`;
  await (familyName === undefined ? send(email, 'Account Activation', inviteEmail(name, link)) : send(email, 'Family invitation', familyInviteEmail(name, familyName, link)));
}

/** Account access chosen on the invite form: one entry per account the person may use. */
export type Access = { accountId: string; role: string }[];
export const grant = async (db: { query: Db['query'] }, memberId: string, access: Access): Promise<void> => {
  for (const a of access) await db.query('insert into account_access (member_id, account_id, role) values ($1, $2, $3) on conflict do nothing', [memberId, a.accountId, a.role]);
};
