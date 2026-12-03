import type { Db } from './db.ts';
import { LimitError, locked, reserveEmail, settings, tooSoon } from './limits.ts';
import { hashToken, newToken } from './auth.ts';
import type { Mailer } from './mail.ts';
import { addedEmail, inviteEmail } from './views.ts';

export const today = (): string =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // YYYY-MM-DD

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
  memberId: string, email: string, invitedBy: string,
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
  await send(email, 'Your VeeduPay invite', inviteEmail(name, `${appUrl}/invite/${token}`));
}

/** Account access chosen on the invite form: one entry per account the person may use. */
export type Access = { accountId: string; role: string }[];
export const grant = async (db: { query: Db['query'] }, memberId: string, access: Access): Promise<void> => {
  for (const a of access) await db.query('insert into account_access (member_id, account_id, role) values ($1, $2, $3) on conflict do nothing', [memberId, a.accountId, a.role]);
};

/** The email already has a login: add that person to this family at once (or bring back one who left), with their
 *  account access and a "you were added" email. No password step. Same wait and caps as invites: when refused
 *  (LimitError) nothing is added. The caller has already checked the person is not an active member here. */
export async function addExistingUser(
  pool: Db, send: Mailer, appUrl: string, familyName: string,
  userId: string, email: string, name: string, access: Access,
): Promise<void> {
  await locked(pool, `invite:${email}`, async (tx) => {
    const recent = await tx.query(`select 1 from email_log where to_email = $1 and kind in ('invite', 'added') and sent_at > now() - make_interval(secs => $2)`, [email, settings().resendSeconds]);
    if (recent.rowCount) throw new LimitError(`Please wait ${settings().resendSeconds} seconds before sending another email to this address.`);
    if (!(await reserveEmail(tx, email, 'added'))) throw new LimitError('Too many emails have been sent. Try again later.');
    let id = (await tx.query('update members set active = true where user_id = $1 returning id', [userId])).rows[0]?.id; // came back after leaving
    if (!id) {
      id = (await tx.query('insert into members (name, user_id) values ($1, $2) returning id', [name, userId])).rows[0].id;
      await tx.query(`insert into accounts (name, kind, member_id, opening_date) values ($1, 'wallet', $2, $3)`, [`${name} wallet`, id, today()]);
    }
    await grant(tx, id, access);
  });
  await send(email, `You were added to ${familyName}`, addedEmail(name, familyName, appUrl));
}
