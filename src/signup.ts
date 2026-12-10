import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import type { Mailer } from './mail.ts';
import { hashPassword, hashToken, newToken, weakPassword } from './auth.ts';
import { ipAllowed, locked, reserveEmail, settings, tooSoon } from './limits.ts';
import { field, html, Raw, wordmark } from './views.ts';
import type { Ui2 } from './views.ts';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const verifyEmail = (link: string, minutes: number): string => html`<div style="font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1F2937;max-width:480px">
<p>${new Raw(wordmark)}</p><p>Open the link to confirm your email and choose a password. It works once and expires in ${minutes} minutes. If you did not ask for this, ignore this email.</p>
<p><a href="${link}" style="background:#0B2A55;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Confirm my email</a></p>
<p>Rgds,<br>VeeduPay Team</p></div>`.s;

/**
 * Sign-up step 1: email only. Nothing is revealed about whether the address is already registered, and nothing is
 * sent for a registered address, within the wait of the last link, or past the email caps.
 * The password is chosen only after the link proves the person owns the address, so nobody can squat on someone else's.
 */
export async function requestSignup(db: Db, send: Mailer, appUrl: string, email: string): Promise<void> {
  await db.query(`delete from users where email_verified_at is null and created_at < now() - interval '7 days'`); // abandoned sign-ups
  await db.query(`delete from email_log where sent_at < now() - interval '30 days'`);
  const token = newToken();
  const ok = await locked(db, `signup:${email}`, async (tx) => {
    let u = (await tx.query('select id, email_verified_at from users where email = $1', [email])).rows[0];
    if (u?.email_verified_at) return false;
    if (u && (await tooSoon(tx, 'email_verifications', 'user_id', u.id))) return false;
    if (!(await reserveEmail(tx, email, 'verify'))) return false;
    // '!' can never match a password: the account cannot be used until the link sets one
    u ??= (await tx.query(`insert into users (email, password_hash) values ($1, '!') returning id`, [email])).rows[0];
    await tx.query('update email_verifications set used_at = now() where user_id = $1 and used_at is null', [u.id]);
    await tx.query(`insert into email_verifications (user_id, token_hash, expires_at) values ($1, $2, now() + make_interval(mins => $3))`,
      [u.id, hashToken(token), settings().linkMinutes]);
    return true;
  });
  if (ok) await send(email, 'Account Activation', verifyEmail(`${appUrl}/verify/${token}`, settings().linkMinutes));
}

export const verificationValid = async (db: Db, token: string): Promise<boolean> =>
  !!(await db.query('select 1 from email_verifications where token_hash = $1 and used_at is null and expires_at > now()', [hashToken(token)])).rowCount;

/** Sign-up step 2: the link is used once (marked used in the same statement that checks it), the email counts as verified,
 *  the password is set, and any invite sent to this address is attached. Returns the user id, or null if the link is not valid. */
export async function completeSignup(db: Db, token: string, password: string): Promise<string | null> {
  const hash = await hashPassword(password);
  const c = await db.connect();
  try {
    await c.query('begin');
    const r = await c.query(
      `update email_verifications set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning user_id`, [hashToken(token)]);
    if (!r.rowCount) { await c.query('rollback'); return null; }
    const uid: string = r.rows[0].user_id;
    await c.query('update users set password_hash = $2, email_verified_at = now() where id = $1 and email_verified_at is null', [uid, hash]);
    // Invites sent to this address are not joined here: the person joins a family only by accepting its invite link.
    await c.query('commit');
    return uid;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Creates a family with the person as its owner (own wallet and the starter categories included). Refused past the cap. */
export async function createFamily(db: Db, userId: string, familyName: string, yourName: string): Promise<string> {
  const fname = familyName.trim().slice(0, 80), mname = yourName.trim().slice(0, 80);
  if (!fname || !mname) throw new SignupError('Enter a family name and your first name.');
  try {
    return (await db.query('select create_family($1, $2, $3, $4) id', [userId, fname, mname, settings().maxFamilies])).rows[0].id;
  } catch (e) {
    const m = (e as Error).message;
    if (m.includes('family limit')) throw new SignupError(`You can create at most ${settings().maxFamilies} families.`);
    if (m.includes('not verified')) throw new SignupError('Confirm your email first.');
    throw e;
  }
}
export class SignupError extends Error {}

type Ctx = {
  pool: Db; send: Mailer; appUrl: string;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  bad: (res: Response, back: string, msg: string) => void;
  needUser: RequestHandler;
  startSession: (res: Response, userId: string, familyId: string | null) => Promise<void>;
};

export function registerSignup(app: Express, { pool, send, appUrl, page, flash, bad, needUser, startSession }: Ctx) {
  app.get('/signup', (_req, res) => page(res, 'Sign up', html`<p class="hint2">Enter your email. We send a link to confirm it and choose a password.</p>
<form method="post"><section class="sect">${field({ id: 'email', label: 'Email' }, html`<input id="email" name="email" type="email" required autocomplete="username">`)}<button class="btn">Send link</button></section></form>
<div class="lnks"><a href="/login">Back to log in</a></div>`, { form: true }));

  app.post('/signup', async (req, res) => {
    const email = String(req.body.email ?? '').trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 200) return bad(res, '/signup', 'Enter a valid email.');
    // The same answer whatever happens, so the page never says whether an address is registered.
    if (ipAllowed(req.ip ?? '')) await requestSignup(pool, send, appUrl, email).catch((e) => console.error('sign-up email failed', e));
    flash(res, 'ok', `If this address can be used, a link is on its way. It expires in ${settings().linkMinutes} minutes.`);
    res.redirect('/login');
  });

  app.get('/verify/:token', async (req, res) => {
    if (!(await verificationValid(pool, String(req.params.token)))) return bad(res, '/signup', 'This link is invalid, used or expired. Sign up again to get a new one.');
    page(res, 'Choose a password', html`<p class="hint2">Your email is confirmed by opening this link.</p>
<form method="post"><section class="sect">${field({ id: 'password', label: 'Password', help: 'At least 8 characters.' }, html`<input id="password" name="password" type="password" minlength="8" required autocomplete="new-password">`)}
${field({ id: 'password2', label: 'Repeat password' }, html`<input id="password2" name="password2" type="password" minlength="8" required autocomplete="new-password">`)}<button class="btn">Create my login</button></section></form>`, { form: true });
  });

  app.post('/verify/:token', async (req, res) => {
    const token = String(req.params.token), pw = String(req.body.password ?? '');
    const weak = pw !== req.body.password2 ? 'Passwords must match.' : weakPassword(pw);
    if (weak) return bad(res, `/verify/${encodeURIComponent(token)}`, weak);
    const uid = await completeSignup(pool, token, pw);
    if (!uid) return bad(res, '/signup', 'This link is invalid, used or expired. Sign up again to get a new one.');
    await startSession(res, uid, null); // a new login has no family yet: the welcome page offers to create one
    res.redirect('/');
  });

  // ---------- a person who is not in any family yet ----------
  app.get('/welcome', needUser, (_req, res) =>
    res.locals.me ? res.redirect('/') : page(res, 'Welcome', html`<h2>Create a family</h2>
<form method="post" action="/family"><section class="sect">${field({ id: 'family', label: 'Family name' }, html`<input id="family" name="family" maxlength="80" required placeholder="Our Family" autocomplete="off">`)}
${field({ id: 'fname', label: 'Your first name' }, html`<input id="fname" name="name" maxlength="80" required>`)}<button class="btn">Create family</button></section></form>
<h2>Or join by invitation</h2><p class="hint2">If someone invites this email address, open the link in their email to join.</p>
<form method="post" action="/logout"><button class="btn sec">Log out</button></form>`, { form: true }));

  app.post('/family', needUser, async (req, res) => {
    try {
      const fid = await createFamily(pool, res.locals.user.userId, String(req.body.family ?? ''), String(req.body.name ?? ''));
      await pool.query('update sessions set family_id = $1 where token_hash = $2', [fid, res.locals.sessionHash]);
      flash(res, 'ok', 'Family created.');
      res.redirect('/');
    } catch (e) {
      if (e instanceof SignupError) return bad(res, res.locals.me ? '/families' : '/welcome', e.message);
      throw e;
    }
  });
}
