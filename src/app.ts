import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { Pool } from './db.ts';
import type { Mailer } from './mail.ts';
import { hashPassword, hashToken, newToken, verifyPassword } from './auth.ts';
import { createMember, sendInvite, today } from './people.ts';
import { formatDate, formatPaise, parseRupees } from './money.ts';
import { html, layout, Raw } from './views.ts';
import type { Me } from './views.ts';

const ROLES = { view: 'View only', add: 'Add entries', add_own_edit: 'Add and edit own' } as const;
const TYPES = ['income', 'expense', 'investment', 'loan'] as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const cookies = (req: Request): Record<string, string> =>
  Object.fromEntries(
    (req.headers.cookie ?? '').split(';').map((c) => c.trim()).filter(Boolean).map((c) => {
      const i = c.indexOf('=');
      return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))];
    }),
  );

export function createApp(deps: { pool: Pool; send: Mailer; appUrl: string }) {
  const { pool, send, appUrl } = deps;
  const secure = appUrl.startsWith('https');
  const app = express();
  app.disable('x-powered-by');
  app.use(express.urlencoded({ extended: false }));

  const cookieOpts = { httpOnly: true, sameSite: 'lax', secure } as const;
  const flash = (res: Response, kind: 'ok' | 'err', msg: string) =>
    res.cookie('flash', `${kind}:${msg}`, { ...cookieOpts, maxAge: 60_000 });
  const page = (res: Response, title: string, body: Raw) =>
    res.send(layout(res.locals.me, title, body, res.locals.flash, res.req.path));
  const bad = (res: Response, back: string, msg: string) => {
    flash(res, 'err', msg);
    res.redirect(back);
  };
  const startSession = async (res: Response, userId: string) => {
    const token = newToken();
    await pool.query(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + interval '30 days')`, [hashToken(token), userId]);
    res.cookie('sid', token, { ...cookieOpts, maxAge: 30 * 86400_000 });
  };

  // who is logged in + one-shot flash message
  app.use(async (req, res, next) => {
    const c = cookies(req);
    if (c.flash) {
      res.locals.flash = c.flash;
      res.clearCookie('flash');
    }
    if (c.sid) {
      const r = (await pool.query(
        `select u.id user_id, m.id member_id, m.name, m.is_admin
           from sessions s join users u on u.id = s.user_id join members m on m.user_id = u.id
          where s.token_hash = $1 and s.expires_at > now() and m.active`,
        [hashToken(c.sid)],
      )).rows[0];
      if (r) res.locals.me = { userId: r.user_id, memberId: r.member_id, name: r.name, isAdmin: r.is_admin } satisfies Me;
    }
    next();
  });
  const needLogin = (_: Request, res: Response, next: NextFunction) => (res.locals.me ? next() : res.redirect('/login'));
  const needAdmin = (req: Request, res: Response, next: NextFunction) =>
    !res.locals.me ? res.redirect('/login') : res.locals.me.isAdmin ? next()
      : void res.status(403).send(layout(res.locals.me, 'Not allowed', html`<p>Only the owner can open this page.</p>`));

  // ---------- login / invite ----------
  app.get('/login', (req, res) =>
    res.locals.me ? res.redirect('/') : page(res, 'Log in', html`
<form method="post" action="/login"><label>Email</label><input name="email" type="email" required autocomplete="username">
<label>Password</label><input name="password" type="password" required autocomplete="current-password"><button>Log in</button></form>
<p class="muted">Sign-up is by invite only. Ask the owner to invite you.</p>`));

  app.post('/login', async (req, res) => {
    const row = (await pool.query(
      `select u.id, u.password_hash from users u join members m on m.user_id = u.id
        where u.email = $1 and u.email_verified_at is not null and m.active`,
      [String(req.body.email ?? '').trim().toLowerCase()],
    )).rows[0];
    if (!row || !(await verifyPassword(String(req.body.password ?? ''), row.password_hash))) return bad(res, '/login', 'Wrong email or password.');
    await startSession(res, row.id);
    res.redirect('/');
  });

  app.post('/logout', async (req, res) => {
    const sid = cookies(req).sid;
    if (sid) await pool.query('delete from sessions where token_hash = $1', [hashToken(sid)]);
    res.clearCookie('sid');
    res.redirect('/login');
  });

  const findInvite = async (token: string) =>
    (await pool.query(
      `select i.id, i.email, i.member_id, m.name from invites i join members m on m.id = i.member_id
        where i.token_hash = $1 and i.accepted_at is null and i.expires_at > now()`,
      [hashToken(token)],
    )).rows[0];

  app.get('/invite/:token', async (req, res) => {
    const inv = await findInvite(String(req.params.token));
    if (!inv) return void res.status(404).send(layout(undefined, 'Invite not valid', html`<p>This invite link is invalid, used or expired. Ask the owner to send a new one.</p>`));
    page(res, 'Set your password', html`<p>Welcome ${inv.name}. Your email <b>${inv.email}</b> is confirmed by opening this link.</p>
<form method="post"><label>Password (at least 8 characters)</label><input name="password" type="password" minlength="8" required autocomplete="new-password">
<label>Repeat password</label><input name="password2" type="password" minlength="8" required autocomplete="new-password"><button>Create my login</button></form>`);
  });

  app.post('/invite/:token', async (req, res) => {
    const back = `/invite/${encodeURIComponent(String(req.params.token))}`;
    const pw = String(req.body.password ?? '');
    if (pw.length < 8 || pw !== req.body.password2) return bad(res, back, 'Passwords must match and be at least 8 characters.');
    const hash = await hashPassword(pw);
    const c = await pool.connect();
    let userId: string;
    try {
      await c.query('begin');
      const inv = (await c.query(
        `select id, email, member_id from invites where token_hash = $1 and accepted_at is null and expires_at > now() for update`,
        [hashToken(String(req.params.token))],
      )).rows[0];
      if (!inv) { await c.query('rollback'); return bad(res, back, 'This invite is no longer valid.'); }
      userId = (await c.query(`insert into users (email, password_hash, email_verified_at) values ($1, $2, now()) returning id`, [inv.email, hash])).rows[0].id;
      await c.query('update members set user_id = $1 where id = $2', [userId, inv.member_id]);
      await c.query('update invites set accepted_at = now() where id = $1', [inv.id]);
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      if ((e as { code?: string }).code === '23505') return bad(res, back, 'This email already has a login.');
      throw e;
    } finally {
      c.release();
    }
    await startSession(res, userId);
    res.redirect('/');
  });

  // ---------- home: accounts I can see ----------
  app.get('/', needLogin, async (_req, res) => {
    const me: Me = res.locals.me;
    const rows = (await pool.query(
      `select a.name, a.kind, a.opening_balance_paise p, a.opening_date d,
              case when a.member_id = $1 then 'own' else ac.role end role
         from accounts a left join account_access ac on ac.account_id = a.id and ac.member_id = $1
        where a.status = 'active' and ($2 or a.member_id = $1 or ac.member_id is not null)
        order by a.kind, a.name`,
      [me.memberId, me.isAdmin],
    )).rows;
    page(res, `Hello, ${me.name}`, html`${rows.map((a) => html`<div class="card row"><div><b>${a.name}</b>
<div class="muted">${a.kind}${a.role && a.role !== 'own' ? ` · ${ROLES[a.role as keyof typeof ROLES]}` : ''} · opening ${formatDate(a.d)}</div></div>
<div class="${a.p < 0 ? 'neg' : ''}">${formatPaise(a.p)}</div></div>`)}
<p class="muted">Amounts shown are opening balances. Adding income, expenses and transfers comes in the next module.</p>`);
  });

  // ---------- members (owner) ----------
  app.get('/members', needAdmin, async (_req, res) => {
    const rows = (await pool.query(
      `select m.id, m.name, m.is_admin, m.user_id, u.email,
              (select email from invites i where i.member_id = m.id and i.accepted_at is null order by expires_at desc limit 1) pending_email
         from members m left join users u on u.id = m.user_id order by m.is_admin desc, m.name`,
    )).rows;
    page(res, 'Members', html`${rows.map((m) => html`<div class="card row"><div><b>${m.name}</b> ${m.is_admin ? html`<span class="tag">Owner</span>` : ''}
<div class="muted">${m.email ?? m.pending_email ?? ''} · ${m.user_id ? 'Active' : 'Invite pending'}</div></div>
${m.user_id ? '' : html`<form class="inline" method="post" action="/members/${m.id}/resend"><button class="link">Resend invite</button></form>`}</div>`)}
<h2>Invite a member</h2><form method="post" action="/members/invite"><label>Name</label><input name="name" maxlength="80" required>
<label>Email</label><input name="email" type="email" required><button>Send invite</button></form>
<p class="muted">Each member also gets their own wallet. Give access to bank and cash accounts under Accounts.</p>`);
  });

  app.post('/members/invite', needAdmin, async (req, res) => {
    const name = String(req.body.name ?? '').trim().slice(0, 80);
    const email = String(req.body.email ?? '').trim().toLowerCase();
    if (!name || !EMAIL.test(email)) return bad(res, '/members', 'Enter a name and a valid email.');
    const taken = await pool.query(
      `select 1 from users where email = $1 union all select 1 from invites where email = $1 and accepted_at is null and expires_at > now()`, [email]);
    if (taken.rowCount) return bad(res, '/members', 'That email already has a login or a pending invite.');
    const id = await createMember(pool, name, false);
    try {
      await sendInvite(pool, send, appUrl, id, email, res.locals.me.memberId);
    } catch {
      return bad(res, '/members', `${name} was added but the email could not be sent. Use "Resend invite".`);
    }
    flash(res, 'ok', `Invite sent to ${email}.`);
    res.redirect('/members');
  });

  app.post('/members/:id/resend', needAdmin, async (req, res) => {
    const email = (await pool.query(
      `select i.email from invites i join members m on m.id = i.member_id
        where m.id = $1 and m.user_id is null and i.accepted_at is null order by i.expires_at desc limit 1`, [String(req.params.id)])).rows[0]?.email;
    if (!email) return bad(res, '/members', 'Nothing to resend.');
    try {
      await sendInvite(pool, send, appUrl, String(req.params.id), email, res.locals.me.memberId);
      flash(res, 'ok', `Invite sent again to ${email}.`);
    } catch {
      flash(res, 'err', 'The email could not be sent.');
    }
    res.redirect('/members');
  });

  // ---------- accounts (owner) ----------
  app.get('/accounts', needAdmin, async (_req, res) => {
    const rows = (await pool.query('select id, name, kind, opening_balance_paise p, opening_date d, status from accounts order by kind, name')).rows;
    page(res, 'Accounts', html`${rows.map((a) => html`<div class="card row"><div><b>${a.name}</b> ${a.status === 'closed' ? html`<span class="muted">(closed)</span>` : ''}
<div class="muted">${a.kind} · opening ${formatDate(a.d)}</div></div><div>${formatPaise(a.p)} ·
<a href="/accounts/${a.id}">Manage</a></div></div>`)}
<h2>New account</h2><form method="post" action="/accounts"><label>Name</label><input name="name" maxlength="80" required>
<label>Type</label><select name="kind"><option value="bank">Bank account</option><option value="cash">Cash</option></select>
<label>Opening balance (₹, can be negative)</label><input name="opening" inputmode="decimal" value="0" required>
<label>Opening date</label><input name="date" type="date" value="${today()}" required><button>Create account</button></form>`);
  });

  app.post('/accounts', needAdmin, async (req, res) => {
    const name = String(req.body.name ?? '').trim().slice(0, 80);
    const opening = parseRupees(String(req.body.opening ?? ''));
    const date = String(req.body.date ?? '');
    if (!name || !['bank', 'cash'].includes(req.body.kind) || opening === null || !/^\d{4}-\d\d-\d\d$/.test(date))
      return bad(res, '/accounts', 'Check the name, amount (like 1,25,000.50) and date.');
    try {
      await pool.query('insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, $2, $3, $4)', [name, req.body.kind, opening, date]);
    } catch {
      return bad(res, '/accounts', 'That date is not valid.');
    }
    flash(res, 'ok', 'Account created.');
    res.redirect('/accounts');
  });

  app.get('/accounts/:id', needAdmin, async (req, res) => {
    const acc = (await pool.query('select * from accounts where id = $1', [String(req.params.id)]).catch(() => null))?.rows[0];
    if (!acc) return void res.status(404).send(layout(res.locals.me, 'Not found', html`<p>No such account.</p>`));
    const members = (await pool.query(
      `select m.id, m.name, ac.role from members m left join account_access ac on ac.member_id = m.id and ac.account_id = $1
        where not m.is_admin order by m.name`, [acc.id])).rows;
    page(res, acc.name, html`<p class="muted">${acc.kind} · opening ${formatPaise(acc.opening_balance_paise)} on ${formatDate(acc.opening_date)} · ${acc.status}</p>
${acc.kind === 'wallet' ? html`<p>This is a member's own wallet. Only that member (and you) can use it.</p>` : html`
<h2>Who can use this account</h2><form method="post" action="/accounts/${acc.id}/access">
${members.length ? members.map((m) => html`<label>${m.name}</label><select name="role_${m.id}"><option value="">No access</option>${
  Object.entries(ROLES).map(([k, v]) => html`<option value="${k}" ${m.role === k ? new Raw('selected') : ''}>${v}</option>`)}</select>`)
  : html`<p class="muted">No members yet. Invite someone first.</p>`}<button>Save access</button></form>
<form method="post" action="/accounts/${acc.id}/status"><input type="hidden" name="status" value="${acc.status === 'active' ? 'closed' : 'active'}">
<button>${acc.status === 'active' ? 'Close account' : 'Reopen account'}</button></form>`}
<p><a href="/accounts">← All accounts</a></p>`);
  });

  const walletGuard = async (id: string) =>
    (await pool.query(`select 1 from accounts where id = $1 and kind <> 'wallet'`, [id]).catch(() => null))?.rowCount === 1;

  app.post('/accounts/:id/access', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    if (!(await walletGuard(id))) return bad(res, '/accounts', 'Not a bank or cash account.');
    const members = (await pool.query('select id from members where not is_admin')).rows;
    for (const m of members) {
      const role = req.body[`role_${m.id}`];
      if (role in ROLES) await pool.query(
        `insert into account_access (member_id, account_id, role) values ($1, $2, $3)
         on conflict (member_id, account_id) do update set role = excluded.role`, [m.id, id, role]);
      else await pool.query('delete from account_access where member_id = $1 and account_id = $2', [m.id, id]);
    }
    flash(res, 'ok', 'Access saved.');
    res.redirect(`/accounts/${id}`);
  });

  app.post('/accounts/:id/status', needAdmin, async (req, res) => {
    if (!(await walletGuard(String(req.params.id))) || !['active', 'closed'].includes(req.body.status)) return bad(res, '/accounts', 'Cannot change this account.');
    await pool.query('update accounts set status = $1 where id = $2', [req.body.status, String(req.params.id)]);
    res.redirect(`/accounts/${String(req.params.id)}`);
  });

  // ---------- categories (owner) ----------
  app.get('/categories', needAdmin, async (_req, res) => {
    const rows = (await pool.query('select id, name, type, active from categories order by type, name')).rows;
    page(res, 'Categories', html`${TYPES.map((t) => html`<h2>${t[0]!.toUpperCase() + t.slice(1)}</h2>${
      rows.filter((c) => c.type === t).map((c) => html`<div class="card row">
<form class="inline" method="post" action="/categories/${c.id}/rename"><input name="name" value="${c.name}" maxlength="80" style="width:12rem" ${new Raw(c.active ? '' : 'disabled')}> <button class="link">Rename</button></form>
<form class="inline" method="post" action="/categories/${c.id}/toggle"><button class="link">${c.active ? 'Hide' : 'Show again'}</button></form></div>`)}`)}
<h2>Add a category</h2><form method="post" action="/categories"><label>Type</label><select name="type">${TYPES.map((t) => html`<option>${t}</option>`)}</select>
<label>Name</label><input name="name" maxlength="80" required><button>Add</button></form>`);
  });

  const catErr = (res: Response, e: unknown) =>
    bad(res, '/categories', (e as { code?: string }).code === '23505' ? 'That category already exists.' : 'Could not save.');

  app.post('/categories', needAdmin, async (req, res) => {
    const name = String(req.body.name ?? '').trim().slice(0, 80);
    if (!name || !(TYPES as readonly string[]).includes(req.body.type)) return bad(res, '/categories', 'Enter a name and type.');
    try {
      await pool.query('insert into categories (type, name) values ($1, $2)', [req.body.type, name]);
    } catch (e) {
      return catErr(res, e);
    }
    res.redirect('/categories');
  });

  app.post('/categories/:id/rename', needAdmin, async (req, res) => {
    const name = String(req.body.name ?? '').trim().slice(0, 80);
    if (!name) return bad(res, '/categories', 'Name cannot be empty.');
    try {
      await pool.query('update categories set name = $1 where id = $2', [name, String(req.params.id)]);
    } catch (e) {
      return catErr(res, e);
    }
    res.redirect('/categories');
  });

  app.post('/categories/:id/toggle', needAdmin, async (req, res) => {
    await pool.query('update categories set active = not active where id = $1', [String(req.params.id)]);
    res.redirect('/categories');
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).send(layout(res.locals.me, 'Something went wrong', html`<p>Please try again.</p>`));
  });
  return app;
}
