import { familyDb } from './db.ts';
import type { Db, Pool } from './db.ts';
import { hashToken, newToken } from './auth.ts';
import type { Mailer } from './mail.ts';
import { inviteEmail } from './views.ts';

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

/** Replaces any open invite for the member with a fresh 7-day one and emails the link. */
export async function sendInvite(
  pool: Db, send: Mailer, appUrl: string,
  memberId: string, email: string, invitedBy: string,
): Promise<void> {
  const token = newToken();
  await pool.query('update invites set expires_at = now() where member_id = $1 and accepted_at is null', [memberId]);
  await pool.query(
    `insert into invites (email, member_id, token_hash, expires_at, invited_by)
     values ($1, $2, $3, now() + interval '7 days', $4)`,
    [email, memberId, hashToken(token), invitedBy],
  );
  const name = (await pool.query('select name from members where id = $1', [memberId])).rows[0].name;
  await send(email, 'Your HMS invite', inviteEmail(name, `${appUrl}/invite/${token}`));
}

/** First start: make the single admin member and invite them by email. Safe to run every start.
 *  Takes the owner's pool (it must see all families); the work itself is done inside the first family. */
export async function ensureAdmin(owner: Pool, send: Mailer, appUrl: string, name: string, email: string): Promise<void> {
  const fam = (await owner.query('select id from families order by created_at, id limit 1')).rows[0]?.id;
  if (!fam) return; // migration 009 always makes one; step 3 removes this whole function
  const pool = familyDb(owner, fam);
  let admin = (await pool.query('select id, user_id from members where is_admin')).rows[0];
  if (!admin) admin = { id: await createMember(pool, name, true), user_id: null };
  if (admin.user_id) return;
  const open = await pool.query('select 1 from invites where member_id = $1 and accepted_at is null and expires_at > now()', [admin.id]);
  if (!open.rowCount) await sendInvite(pool, send, appUrl, admin.id, email.toLowerCase(), admin.id);
}
