import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import type { Mailer } from './mail.ts';
import { hashPassword, hashToken, newToken, verifyPassword } from './auth.ts';
import { formatDate } from './money.ts';
import { field, html, Raw, wordmark } from './views.ts';
import type { Ui2 } from './views.ts';
import { failed, ipAllowed, locked, reserveEmail, settings, succeeded, tooManyFails, tooSoon } from './limits.ts';

export class ProfileError extends Error {}

/** "25/12/1990" -> "1990-12-25"; null if not a real past date. */
export function parseDate(s: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[3]!, +m[2]! - 1, +m[1]!));
  const ok = d.getUTCDate() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCFullYear() === +m[3]!;
  return ok && d <= new Date() && +m[3]! >= 1900 ? d.toISOString().slice(0, 10) : null;
}

/** Edits only the member whose id is given (name here) and that member's own login (phone, date of birth) (the caller passes the logged-in member, never an id from the form). */
export async function updateProfile(pool: Db, memberId: string, name: string, phone: string, dob: string): Promise<void> {
  name = name.trim();
  phone = phone.trim();
  if (!name || name.length > 80) throw new ProfileError('Enter your first name.');
  if (phone && !/^\+?[0-9 -]{7,20}$/.test(phone)) throw new ProfileError('Phone number looks wrong. Use digits, like 98765 43210.');
  const iso = dob.trim() ? parseDate(dob) : null;
  if (dob.trim() && !iso) throw new ProfileError('Date of birth must be a real date like 25/12/1990.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    // name is per family; phone and date of birth are per person (one value in every family)
    await c.query('update members set name = $2 where id = $1', [memberId, name]);
    await c.query('update users set phone = $2, date_of_birth = $3 where id = (select user_id from members where id = $1)', [memberId, phone || null, iso]);
    await c.query(`update accounts set name = $2 where member_id = $1 and kind = 'wallet'`, [memberId, `${name} wallet`]);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

async function sendResetLink(send: Mailer, to: string, link: string): Promise<void> {
  await send(to, 'Password Reset', html`<div style="font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1F2937;max-width:480px">
<p>${new Raw(wordmark)}</p><p>Open the link to choose a new password. It works once and expires in ${settings().linkMinutes} minutes. If you did not ask for this, ignore this email.</p>
<p><a href="${link}" style="background:#0B2A55;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Reset password</a></p>
<p>Rgds,<br>VeeduPay Team</p></div>`.s);
}

/** Does nothing visible for unknown emails (the caller gives the same answer either way).
 *  Sends nothing within the wait of the last link or past the email caps. */
export async function requestReset(pool: Db, send: Mailer, appUrl: string, email: string): Promise<void> {
  const u = (await pool.query(
    `select u.id, u.email from users u where u.email = $1 and u.email_verified_at is not null`, [email.trim().toLowerCase()])).rows[0];
  if (!u) return;
  const token = newToken();
  const ok = await locked(pool, `reset:${u.id}`, async (tx) => {
    if (await tooSoon(tx, 'password_resets', 'user_id', u.id) || !(await reserveEmail(tx, u.email, 'reset'))) return false;
    await tx.query('update password_resets set used_at = now() where user_id = $1 and used_at is null', [u.id]);
    await tx.query(`insert into password_resets (user_id, token_hash, expires_at) values ($1, $2, now() + make_interval(mins => $3))`,
      [u.id, hashToken(token), settings().linkMinutes]);
    return true;
  });
  if (ok) await sendResetLink(send, u.email, `${appUrl}/reset/${token}`);
}

export const resetValid = async (pool: Db, token: string): Promise<boolean> =>
  !!(await pool.query('select 1 from password_resets where token_hash = $1 and used_at is null and expires_at > now()', [hashToken(token)])).rowCount;

/** Sets the new password if the link is valid, marking it used in the same statement. Logs the user out everywhere. */
export async function resetPassword(pool: Db, token: string, pw: string): Promise<boolean> {
  if (pw.length < 8) throw new ProfileError('Password must be at least 8 characters.');
  const hash = await hashPassword(pw);
  const c = await pool.connect();
  try {
    await c.query('begin');
    const r = await c.query(
      `update password_resets set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning user_id`, [hashToken(token)]);
    if (!r.rowCount) { await c.query('rollback'); return false; }
    await c.query('update users set password_hash = $2 where id = $1', [r.rows[0].user_id, hash]);
    await c.query('delete from sessions where user_id = $1', [r.rows[0].user_id]);
    await c.query('commit');
    return true;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

/** Signed in: checks the current password, sets the new one, and logs out every other device (this one stays signed in). */
export async function changePassword(pool: Db, userId: string, sessionHash: string, current: string, pw: string, pw2: string): Promise<void> {
  const key = `user:${userId}`;
  if (tooManyFails([key])) throw new ProfileError(`Too many wrong tries. Wait ${settings().loginWaitMinutes} minutes.`);
  const hash = (await pool.query('select password_hash from users where id = $1', [userId])).rows[0]?.password_hash as string | undefined;
  if (!hash || !(await verifyPassword(current, hash))) { failed([key]); throw new ProfileError('Your current password is not right.'); }
  succeeded(key);
  if (pw.length < 8) throw new ProfileError('The new password must be at least 8 characters.');
  if (pw !== pw2) throw new ProfileError('The new passwords do not match.');
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('update users set password_hash = $2 where id = $1', [userId, await hashPassword(pw)]);
    await c.query('delete from sessions where user_id = $1 and token_hash <> $2', [userId, sessionHash]);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

type Ctx = {
  pool: Db; send: Mailer; appUrl: string;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  bad: (res: Response, back: string, msg: string) => unknown;
  needLogin: RequestHandler;
};

export function registerProfile(app: Express, { pool, send, appUrl, page, flash, bad, needLogin }: Ctx) {
  app.get('/profile', needLogin, async (_req, res) => {
    const m = (await pool.query(
      `select m.name, u.phone, u.date_of_birth::text dob, u.email from members m join users u on u.id = m.user_id where m.id = $1`, [res.locals.me.memberId])).rows[0];
    page(res, 'My profile', html`<form method="post" action="/profile"><h2>${res.locals.me.familyName}</h2><section class="sect">${field({ id: 'name', label: 'First name', help: 'Shown to this family only.' }, html`<input id="name" name="name" value="${m.name}" maxlength="80" required autocomplete="given-name">`)}</section>
<h2>Personal details</h2><section class="sect">${field({ id: 'phone', label: 'Phone number', optional: true, help: 'The same in all your families.' }, html`<input id="phone" name="phone" type="tel" value="${m.phone ?? ''}" maxlength="20" autocomplete="tel">`)}
${field({ id: 'dob', label: 'Date of birth', optional: true, help: 'DD/MM/YYYY. The same in all your families.' }, html`<input id="dob" name="dob" value="${m.dob ? formatDate(m.dob) : ''}" placeholder="25/12/1990" inputmode="numeric" maxlength="10" autocomplete="bday">`)}
${field({ id: 'email', label: 'Email', help: 'Your sign-in email. It cannot be changed here.' }, html`<input id="email" value="${m.email}" readonly aria-readonly="true">`)}</section>
<button class="btn">Save</button></form>
<form method="post" action="/profile/password"><h2>Change password</h2><section class="sect">${field({ id: 'current', label: 'Current password' }, html`<input id="current" name="current" type="password" required autocomplete="current-password">`)}
${field({ id: 'npw', label: 'New password', help: 'At least 8 characters. Your other phones and computers are logged out.' }, html`<input id="npw" name="password" type="password" minlength="8" required autocomplete="new-password">`)}
${field({ id: 'npw2', label: 'Repeat new password' }, html`<input id="npw2" name="password2" type="password" minlength="8" required autocomplete="new-password">`)}</section>
<button class="btn">Change password</button></form>`, { form: true });
  });

  app.post('/profile/password', needLogin, async (req, res) => {
    try {
      await changePassword(pool, res.locals.me.userId, res.locals.sessionHash, String(req.body.current ?? ''), String(req.body.password ?? ''), String(req.body.password2 ?? ''));
    } catch (e) {
      if (e instanceof ProfileError) return bad(res, '/profile', e.message);
      throw e;
    }
    flash(res, 'ok', 'Password changed. You were logged out on your other devices.');
    res.redirect('/profile');
  });

  app.post('/profile', needLogin, async (req, res) => {
    try {
      await updateProfile(pool, res.locals.me.memberId, String(req.body.name ?? ''), String(req.body.phone ?? ''), String(req.body.dob ?? ''));
    } catch (e) {
      if (e instanceof ProfileError) return bad(res, '/profile', e.message);
      throw e;
    }
    flash(res, 'ok', 'Profile saved.');
    res.redirect('/profile');
  });

  app.get('/forgot', (_req, res) => page(res, 'Forgot password', html`<p class="hint2">Enter your email. If it has a login, we send a link to choose a new password.</p>
<form method="post"><section class="sect">${field({ id: 'email', label: 'Email' }, html`<input id="email" name="email" type="email" required autocomplete="username">`)}<button class="btn">Send reset link</button></section></form>
<div class="lnks"><a href="/login">Back to log in</a></div>`, { form: true }));

  app.post('/forgot', async (req, res) => {
    // Same answer whether or not the email exists; a mail failure must not reveal it either.
    if (ipAllowed(req.ip ?? '', 'reset')) await requestReset(pool, send, appUrl, String(req.body.email ?? '')).catch((e) => console.error('reset email failed', e));
    flash(res, 'ok', `If that email has a login, a reset link is on its way. It expires in ${settings().linkMinutes} minutes.`);
    res.redirect('/login');
  });

  app.get('/reset/:token', async (req, res) => {
    if (!(await resetValid(pool, String(req.params.token)))) return bad(res, '/forgot', 'This reset link is invalid, used or expired. Ask for a new one.');
    page(res, 'Choose a new password', html`<form method="post"><section class="sect">${field({ id: 'password', label: 'New password', help: 'At least 8 characters.' }, html`<input id="password" name="password" type="password" minlength="8" required autocomplete="new-password">`)}
${field({ id: 'password2', label: 'Repeat password' }, html`<input id="password2" name="password2" type="password" minlength="8" required autocomplete="new-password">`)}<button class="btn">Save password</button></section></form>`, { form: true });
  });

  app.post('/reset/:token', async (req, res) => {
    const back = `/reset/${encodeURIComponent(String(req.params.token))}`;
    const pw = String(req.body.password ?? '');
    if (pw !== req.body.password2) return bad(res, back, 'Passwords must match.');
    try {
      if (!(await resetPassword(pool, String(req.params.token), pw))) return bad(res, '/forgot', 'This reset link is invalid, used or expired. Ask for a new one.');
    } catch (e) {
      if (e instanceof ProfileError) return bad(res, back, e.message);
      throw e;
    }
    flash(res, 'ok', 'Password changed. Log in with your new password.');
    res.redirect('/login');
  });
}
