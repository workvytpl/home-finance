import express from 'express';
import { fileURLToPath } from 'node:url';
import type { NextFunction, Request, Response } from 'express';
import { familyDb, inFamily, requestDb } from './db.ts';
import type { Pool } from './db.ts';
import type { Mailer } from './mail.ts';
import { hashPassword, hashToken, newToken, verifyPassword, weakPassword } from './auth.ts';
import { createMember, grant, sendInvite, today } from './people.ts';
import { formatPaise, parseRupees } from './money.ts';
import { balances, canSee, dashboard, myAccounts, UserError } from './ledger.ts';
import { createCardReminder } from './cards.ts';
import { bars, COLORS, donut } from './charts.ts';
import { registerEntries } from './entries.ts';
import { registerWallets } from './wallets.ts';
import { registerProfile } from './profile.ts';
import { registerSignup } from './signup.ts';
import { myFamilies, registerFamilies } from './families.ts';
import { failed, LimitError, settings, succeeded, tooManyFails } from './limits.ts';
import { registerReminders } from './reminder_screens.ts';
import { refresh } from './reminders.ts';
import { registerSummary } from './summary.ts';
import { homeBudget, registerBudgets } from './budget_screens.ts';
import { listInvestments, registerInvestments, totalReturns } from './investments.ts';
import { listLoans, loanOverview, outstanding, registerLoans } from './loans.ts';
import { facilityUsed, registerFacilities } from './facilities.ts';
import { registerInsurance } from './insurance.ts';
import { registerClaims } from './claims.ts';
import { registerStatement } from './statement.ts';
import { registerImport } from './importer.ts';
import { registerMigration } from './migration_screens.ts';
import { catIcon, chip, empty, field, group, html, icon, iconPicker, layout, PICKABLE, Raw } from './views.ts';
import { csrfGuard } from './csrf.ts';
import type { Ui2 } from './views.ts';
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

export function createApp(deps: { pool: Pool; send: Mailer; appUrl: string; receiptsDir: string }) {
  const { pool: raw, send, appUrl } = deps; // raw: the app-role pool, only for the lookups that happen before a family is known
  const pool = requestDb(raw); // everything else goes through this, scoped to the request's active family
  const secure = appUrl.startsWith('https');
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // behind Coolify's proxy: req.ip is the visitor's address (the app port itself is never published)
  app.locals.secure = secure;
  // Browser protections on every response. Pages use inline styles and a few inline scripts, so those two are allowed; nothing is loaded from another site.
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
      ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}), // https only: on plain http a browser would ignore it, and a wrong one is hard to undo
    });
    next();
  });
  // Inter font files come from the @fontsource/inter package, served by the app itself (no outside requests). File names never change, so cache for a year.
  app.use('/fonts', express.static(fileURLToPath(new URL('../node_modules/@fontsource/inter/files', import.meta.url)), { maxAge: '365d', immutable: true, index: false }));
  app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }); // money pages stay out of browser caches; a route may set its own
  app.use(express.urlencoded({ extended: false, limit: '512kb', parameterLimit: 12000 })); // the import preview posts one field per ticked row (5,000 rows at most)
  app.use(csrfGuard(appUrl));
  app.get('/healthz', async (_req, res) => { // for the Docker/Coolify health check: app up and database reachable
    try { await raw.query('select 1'); res.type('text').send('ok'); } catch { res.status(503).type('text').send('database down'); }
  });

  const cookieOpts = { httpOnly: true, sameSite: 'lax', secure } as const;
  const flash = (res: Response, kind: 'ok' | 'err', msg: string) =>
    res.cookie('flash', `${kind}:${msg}`, { ...cookieOpts, maxAge: 60_000 });
  const page = (res: Response, title: string, body: Raw, ui2: Ui2 = {}) =>
    res.send(layout(res.locals.me, title, body, res.locals.flash, res.req.path, ui2));
  const bad = (res: Response, back: string, msg: string) => {
    flash(res, 'err', msg);
    res.redirect(back);
  };
  const startSession = async (res: Response, userId: string, familyId: string | null) => {
    const token = newToken();
    await raw.query('select session_start($1, $2, $3)', [hashToken(token), userId, familyId]);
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
      // The session says which family is active. The member row is read inside that family only.
      const s = (await raw.query('select user_id, family_id from session_lookup($1)', [hashToken(c.sid)])).rows[0];
      if (s) {
        const member = async (f: string | null) => f ? (await familyDb(raw, f).query('select id, name, is_admin from members where user_id = $1 and active', [s.user_id])).rows[0] : undefined;
        let fid: string | null = s.family_id, r = await member(fid);
        // No family yet, or no longer a member of it (left, removed): fall back to the last family used, else the welcome page.
        if (!r) { fid = (await raw.query('select login_family($1) id', [s.user_id])).rows[0].id; r = await member(fid); }
        if (r && fid !== s.family_id) await raw.query('select session_set_family($2, $1)', [fid, hashToken(c.sid)]);
        res.locals.user = { userId: s.user_id };
        res.locals.sessionHash = hashToken(c.sid);
        if (r) {
          const families = await myFamilies(raw, s.user_id);
          const me: Me = { userId: s.user_id, familyId: fid!, memberId: r.id, name: r.name, isAdmin: r.is_admin, familyName: families.find((f) => f.family_id === fid)?.name ?? '', families };
          // Page loads only (not form posts, receipt files or the live preview): top up reminder dates and count this person's pending ones for the bell and Home.
          if (req.method === 'GET' && !/^\/(receipts\/|reminders\/preview)/.test(req.path)) {
            try { me.reminders = await refresh(familyDb(raw, fid!), me, today()); } catch (e) { console.error('reminder check failed', e); }
          }
          res.locals.me = me;
          return inFamily(fid!, next);
        }
      }
    }
    next();
  });
  const needLogin = (_: Request, res: Response, next: NextFunction) => (res.locals.me ? next() : res.redirect(res.locals.user ? '/welcome' : '/login'));
  const needUser = (_: Request, res: Response, next: NextFunction) => (res.locals.user ? next() : res.redirect('/login'));
  const needAdmin = (req: Request, res: Response, next: NextFunction) =>
    !res.locals.me ? res.redirect(res.locals.user ? '/welcome' : '/login') : res.locals.me.isAdmin ? next()
      : void res.status(403).send(layout(res.locals.me, 'Not allowed', empty('Only the owner can open this page.', undefined, { href: '/', label: 'Go to Home' })));

  // ---------- login / invite ----------
  // After logging in, go back to the invite that sent the person here (only an invite path, so this can never send anyone to another site).
  const backTo = (v: unknown) => (/^\/invite\/[\w-]{20,100}$/.test(String(v ?? '')) ? String(v) : '/');
  app.get('/login', (req, res) =>
    res.locals.user ? res.redirect(backTo(req.query.next)) : page(res, 'Log in', html`
<form method="post" action="/login">${backTo(req.query.next) !== '/' ? html`<input type="hidden" name="next" value="${backTo(req.query.next)}">` : ''}<section class="sect">${field({ id: 'email', label: 'Email' }, html`<input id="email" name="email" type="email" required autocomplete="username">`)}
${field({ id: 'password', label: 'Password' }, html`<input id="password" name="password" type="password" required autocomplete="current-password">`)}<button class="btn">Log in</button></section></form>
<div class="lnks"><a href="/forgot">Forgot password?</a><a href="/signup">New here? Sign up</a></div>`, { form: true }));

  const unknownHash = hashPassword(newToken()); // checked for unknown emails too, so the answer takes the same time either way
  app.post('/login', async (req, res) => {
    const email = String(req.body.email ?? '').trim().toLowerCase(), keys = [`email:${email}`, `ip:${req.ip}`];
    const login = backTo(req.body.next) === '/' ? '/login' : `/login?next=${backTo(req.body.next)}`;
    if (tooManyFails(keys)) return bad(res, login, `Too many wrong tries. Wait ${settings().loginWaitMinutes} minutes, or use Forgot password.`);
    const row = (await raw.query(
      `select id, password_hash, family_id from login_lookup($1)`, [email])).rows[0];
    const ok = await verifyPassword(String(req.body.password ?? ''), row?.password_hash ?? await unknownHash);
    if (!row || !ok) { failed(keys); return bad(res, login, 'Wrong email or password.'); }
    succeeded(keys[0]!);
    await startSession(res, row.id, row.family_id);
    res.redirect(backTo(req.body.next));
  });

  app.post('/logout', async (req, res) => {
    const sid = cookies(req).sid;
    if (sid) await pool.query('select session_end($1)', [hashToken(sid)]);
    res.clearCookie('sid');
    res.redirect('/login');
  });

  const findInvite = async (token: string) =>
    (await raw.query('select * from find_invite($1)', [hashToken(token)])).rows[0];

  const inviteGone = (res: Response) => void res.status(404).send(layout(res.locals.me, 'Invite not valid', empty('This invite link is invalid, used or expired.', 'Ask the owner to send a new one.', { href: '/login', label: 'Log in' })));
  // An invite to an address that already has a login is accepted (or declined) by that login only: nobody joins a family without agreeing.
  const loginFor = async (email: string) => (await raw.query('select id from users where email = $1 and email_verified_at is not null', [String(email).toLowerCase()])).rows[0]?.id as string | undefined;

  app.get('/invite/:token', async (req, res) => {
    const token = String(req.params.token), inv = await findInvite(token);
    if (!inv) return inviteGone(res);
    const owner = await loginFor(inv.email);
    if (owner) {
      const family = (await familyDb(raw, inv.family_id).query('select name from families')).rows[0]?.name ?? '';
      if (res.locals.user?.userId !== owner) return page(res, 'Family invitation', html`<p class="hint2">This invitation to <b>${family}</b> is for <b class="brk">${inv.email}</b>. ${res.locals.user ? 'You are logged in with a different email. Log out, then log in with that email to answer it.' : 'Log in with that email to accept or decline it.'}</p>
${res.locals.user ? html`<form method="post" action="/logout"><button class="btn">Log out</button></form>` : html`<a class="btn" href="/login?next=/invite/${encodeURIComponent(token)}">Log in</a>`}`);
      return page(res, `Join ${family}?`, html`<p class="hint2">You were invited to join <b>${family}</b> as <b>${inv.name}</b>. If you join, the owner of that family can see the entries you add there, and you get your own wallet in it. Your other families do not change.</p>
<form method="post"><input type="hidden" name="answer" value="join"><button class="btn">Join ${family}</button></form>
<form method="post" class="inl8"><input type="hidden" name="answer" value="decline"><button class="btn sec">No thanks</button></form>`);
    }
    page(res, 'Set your password', html`<p class="hint2">Welcome ${inv.name}. Your email <b class="brk">${inv.email}</b> is confirmed by opening this link.</p>
<form method="post"><section class="sect">${field({ id: 'password', label: 'Password', help: 'At least 8 characters. Avoid common passwords.' }, html`<input id="password" name="password" type="password" minlength="8" required autocomplete="new-password">`)}
${field({ id: 'password2', label: 'Repeat password' }, html`<input id="password2" name="password2" type="password" minlength="8" required autocomplete="new-password">`)}<button class="btn">Create my login</button></section></form>`, { form: true });
  });

  app.post('/invite/:token', async (req, res) => {
    const token = String(req.params.token), back = `/invite/${encodeURIComponent(token)}`;
    const found = await findInvite(token);
    if (!found) return bad(res, back, 'This invite is no longer valid.');
    const owner = await loginFor(found.email);
    if (owner) { // an existing login answers the invitation
      if (res.locals.user?.userId !== owner) return res.redirect(back);
      const c = await familyDb(raw, found.family_id).connect();
      try {
        await c.query('begin');
        const inv = (await c.query('select id, member_id from invites where token_hash = $1 and accepted_at is null and expires_at > now() for update', [hashToken(token)])).rows[0];
        if (!inv) { await c.query('rollback'); return bad(res, '/', 'This invite is no longer valid.'); }
        if (req.body.answer !== 'join') {
          await c.query('update invites set expires_at = now() where id = $1', [inv.id]);
          await c.query('commit');
          flash(res, 'ok', 'Invitation declined. Nothing was changed.');
          return res.redirect('/');
        }
        // the member row is new (user_id empty) or this person's own row from before they left
        const m = await c.query('update members set user_id = $1, active = true where id = $2 and (user_id is null or user_id = $1) returning id', [owner, inv.member_id]);
        if (!m.rowCount) { await c.query('rollback'); return bad(res, '/', 'This invite is no longer valid.'); }
        await c.query('update invites set accepted_at = now() where id = $1', [inv.id]);
        await c.query('commit');
      } catch (e) {
        await c.query('rollback');
        if ((e as { code?: string }).code === '23505') return bad(res, '/', 'You are already a member of that family.');
        throw e;
      } finally {
        c.release();
      }
      await raw.query('select session_set_family($2, $1)', [found.family_id, res.locals.sessionHash]);
      await raw.query('update users set last_family_id = $1 where id = $2', [found.family_id, owner]);
      flash(res, 'ok', 'You joined the family.');
      return res.redirect('/');
    }
    const pw = String(req.body.password ?? '');
    const weak = pw !== req.body.password2 ? 'Passwords must match.' : weakPassword(pw);
    if (weak) return bad(res, back, weak);
    const hash = await hashPassword(pw);
    const c = await familyDb(raw, found.family_id).connect();
    let userId: string;
    try {
      await c.query('begin');
      const inv = (await c.query(
        `select id, email, member_id from invites where token_hash = $1 and accepted_at is null and expires_at > now() for update`,
        [hashToken(token)],
      )).rows[0];
      if (!inv) { await c.query('rollback'); return bad(res, back, 'This invite is no longer valid.'); }
      // an abandoned, unverified sign-up for this address is taken over; a verified login is not (that person logs in instead)
      // (two plain statements instead of one upsert: an upsert reads EXCLUDED.password_hash, and hms_app may not read that column)
      let u = await c.query(`update users set password_hash = $2, email_verified_at = now() where email = $1 and email_verified_at is null returning id`, [inv.email, hash]);
      if (!u.rowCount) u = await c.query(`insert into users (email, password_hash, email_verified_at) values ($1, $2, now()) on conflict (email) do nothing returning id`, [inv.email, hash]);
      if (!u.rowCount) { await c.query('rollback'); return bad(res, back, 'This email already has a login.'); }
      userId = u.rows[0].id;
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
    await startSession(res, userId, found.family_id);
    res.redirect('/');
  });

  // ---------- home: accounts I can see ----------
  app.get('/', needLogin, async (req, res) => {
    const me: Me = res.locals.me;
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month)) ? String(req.query.month) : today().slice(0, 7);
    const d = await dashboard(pool, me, month);
    const accs = (await myAccounts(pool, me)).filter((a) => a.status === 'active');
    const bal = await balances(pool, accs.map((a) => a.id));
    const invTotal = totalReturns(await listInvestments(pool, me));
    const loans = outstanding(await listLoans(pool, me));
    const metric = (label: string, ic: 'income' | 'expense' | 'investment' | 'loan', v: number, soon = '') =>
      html`<div class="m"><span class="k">${icon(ic)}${label}</span><b>${formatPaise(v)}</b>${soon ? html`<small>${soon}</small>` : ''}</div>`;
    const topCat = d.categories[0]?.total ?? 1;
    const loanSection = async (who: Me, m: string) => {
      const o = await loanOverview(pool, who, m);
      const fac = await facilityUsed(pool, who);
      if (!(o.owe || o.owed || o.paidPrincipal || o.paidInterest || o.receivedPrincipal || o.receivedInterest || fac)) return '';
      const split = (p: number, i: number) => `${formatPaise(p + i)} (principal ${formatPaise(p)}, interest ${formatPaise(i)})`;
      const kv = (k: string, v: string) => html`<div class="kv"><span>${k}</span><b class="num">${v}</b></div>`;
      return html`<section><h2>Loans this month</h2>${group([kv('You owe at month end', formatPaise(o.owe)), kv('Owed to you at month end', formatPaise(o.owed)), kv('Paid this month', split(o.paidPrincipal, o.paidInterest)), kv('Received this month', split(o.receivedPrincipal, o.receivedInterest))].concat(fac ? [kv('Credit facilities used (CC / OD)', formatPaise(fac)), kv('Total you owe, loans and facilities', formatPaise(o.owe + fac))] : []))}
<p class="hint2">Loan figures are loans only; credit facilities are shown on their own line and added only in the total. Outstanding is the principal still to repay at the end of the month. Interest never reduces it.</p></section>`;
    };
    const rem = me.reminders;
    const noEntries = d.income + d.expense + Math.max(0, d.investment) === 0;
    page(res, `Hello, ${me.name}`, html`<div class="dash">
<div class="top-blk">${rem ? html`<div class="strip" role="group" aria-label="Reminders">
<a class="${rem.overdue ? 'late' : ''}" href="/notifications?tab=overdue"><span class="k">Overdue</span><b>${rem.overdue}</b></a>
<a href="/notifications?tab=upcoming"><span class="k">Next 15 days</span><b>${rem.upcoming}</b></a></div>` : ''}
<form method="get" action="/" class="month"><label class="sr" for="month">Month</label><input id="month" type="month" name="month" value="${month}" onchange="this.form.submit()"><noscript><button class="btn sec">Show</button></noscript></form>
${await homeBudget(pool, month)}
<div class="metrics${[d.income, d.expense, d.investment, loans.taken].some((v) => formatPaise(v).length > 12) ? ' stack' : ''}">${metric('Income', 'income', d.income)}${metric('Expense', 'expense', d.expense)}
${metric('Investment', 'investment', d.investment, `Value now ${formatPaise(invTotal.current)}`)}${metric('Loan', 'loan', loans.taken, `You owe. Owed to you ${formatPaise(loans.given)}`)}</div>
<p class="hint2">Totals come from entries you can see. Transfers are not counted as income or expense. Interest on loans counts as expense (paid) or income (received).</p></div>
${await loanSection(me, month)}
<section><h2>Where the month went</h2><div class="sect">${noEntries ? html`<p class="muted plain">No entries in this month.</p>` : donut([
      { label: 'Income', value: d.income, color: COLORS.income }, { label: 'Expense', value: d.expense, color: COLORS.expense },
      { label: 'Investment', value: Math.max(0, d.investment), color: COLORS.investment }])}</div></section>
<section><h2>Last 6 months</h2><div class="sect">${bars(d.series)}</div></section>
<section><h2>Expense by category</h2><div class="sect">${d.categories.length ? d.categories.map((c) => html`<div class="hbar"><div class="t">${catIcon({ icon: c.icon, type: 'expense' })}<span class="nm">${c.name}</span><b>${formatPaise(c.total)}</b></div>
<div class="tr"><i style="width:${Math.max(2, Math.round((c.total / topCat) * 100))}%"></i></div></div>`) : html`<p class="muted plain">No expenses in this month.</p>`}</div></section>
<section><h2>Accounts</h2>${group(accs.map((a) => {
      const b = bal.get(a.id) ?? 0;
      return html`<div class="lrow acc"><div class="lead">${icon(a.kind as 'bank')}<div class="who2"><span class="t1">${a.name}</span>
<div class="t2">${a.kind === 'credit' ? 'CC / OD' : a.kind === 'card' ? 'Credit card' : a.kind}${a.role && a.role in ROLES ? ` · ${ROLES[a.role as keyof typeof ROLES]}` : ''}</div></div></div>
<span class="num ${canSee(a.role) && b < 0 ? 'neg' : ''}">${canSee(a.role) ? formatPaise(b) : '—'}</span></div>`;
    }))}</section></div>`, { action: { href: '/add', label: 'Add entry' }, wide: true });
  });

  // ---------- members (owner) ----------
  app.get('/members', needAdmin, async (_req, res) => {
    const rows = (await pool.query(
      `select m.id, m.name, m.is_admin, m.user_id, m.active, u.email,
              (select email from invites i where i.member_id = m.id and i.accepted_at is null order by expires_at desc limit 1) pending_email
         from members m left join users u on u.id = m.user_id order by m.is_admin desc, m.name`,
    )).rows;
    const accs = (await pool.query(`select id, name from accounts where kind <> 'wallet' and status = 'active' order by name`)).rows;
    page(res, 'Members', html`${group(rows.map((m) => html`<div class="lrow"><div class="top"><span class="t1">${m.name}</span><span class="tags">${m.is_admin ? chip('Owner', 'navy') : ''}${m.user_id && m.active ? chip('Active') : m.pending_email ? chip('Invite pending', 'warn') : chip('Not in the family')}</span></div>
${m.email ?? m.pending_email ? html`<div class="t2 brk">${m.email ?? m.pending_email}</div>` : ''}
${m.user_id && m.active ? '' : html`<form class="inl8" method="post" action="/members/${m.id}/resend"><button class="btn sec sm">Resend invite</button></form>`}</div>`))}
<h2>Invite a member</h2><form method="post" action="/members/invite"><section class="sect">${field({ id: 'iname', label: 'Name', help: 'Shown in this family only.' }, html`<input id="iname" name="name" maxlength="80" required autocomplete="off">`)}
${field({ id: 'iemail', label: 'Email' }, html`<input id="iemail" name="email" type="email" required autocomplete="off">`)}
${accs.length ? html`<h3 class="sub">Accounts they can use</h3>${accs.map((a) => field({ id: `role_${a.id}`, label: a.name }, html`<select id="role_${a.id}" name="role_${a.id}"><option value="">No access</option>${
  Object.entries(ROLES).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>`))}` : ''}</section>
<p class="hint2">The person gets an email link and joins only when they accept it. Someone new also sets a password. Each member gets their own wallet.</p>
<button class="btn">Send invite</button></form>`, { form: true });
  });

  app.post('/members/invite', needAdmin, async (req, res) => {
    const name = String(req.body.name ?? '').trim().slice(0, 80);
    const email = String(req.body.email ?? '').trim().toLowerCase();
    if (!name || !EMAIL.test(email)) return bad(res, '/members', 'Enter a name and a valid email.');
    // only this family's own bank and cash accounts can be granted (the family lock hides all others)
    const access = (await pool.query(`select id from accounts where kind <> 'wallet' and status = 'active'`)).rows
      .filter((a) => req.body[`role_${a.id}`] in ROLES).map((a) => ({ accountId: a.id as string, role: String(req.body[`role_${a.id}`]) }));
    const user = (await raw.query('select id from users where email = $1 and email_verified_at is not null', [email])).rows[0];
    if (user && (await pool.query('select 1 from members where user_id = $1 and active', [user.id])).rowCount) return bad(res, '/members', 'That person is already in this family.');
    if ((await pool.query(`select 1 from invites where email = $1 and accepted_at is null and expires_at > now()`, [email])).rowCount)
      return bad(res, '/members', 'That email already has a pending invite.');
    // Everyone gets a link and joins only by accepting it. Someone who left before gets their old member row (and wallet) back when they accept.
    const id = (user && (await pool.query('select id from members where user_id = $1', [user.id])).rows[0]?.id) || await createMember(pool, name, false);
    await grant(pool, id, access);
    try {
      await sendInvite(pool, send, appUrl, id, email, res.locals.me.memberId, user ? res.locals.me.familyName : undefined);
    } catch (e) {
      return bad(res, '/members', `The invite for ${name} was saved but the email was not sent${e instanceof LimitError ? ` (${e.message})` : ''}. Use "Resend invite".`);
    }
    flash(res, 'ok', `Invite sent to ${email}.`);
    res.redirect('/members');
  });

  app.post('/members/:id/resend', needAdmin, async (req, res) => {
    const email = (await pool.query(
      `select i.email from invites i join members m on m.id = i.member_id
        where m.id = $1 and (m.user_id is null or not m.active) and i.accepted_at is null order by i.expires_at desc limit 1`, [String(req.params.id)])).rows[0]?.email;
    if (!email) return bad(res, '/members', 'Nothing to resend.');
    try {
      await sendInvite(pool, send, appUrl, String(req.params.id), email, res.locals.me.memberId);
      flash(res, 'ok', `Invite sent again to ${email}.`);
    } catch (e) {
      flash(res, 'err', e instanceof LimitError ? e.message : 'The email could not be sent.');
    }
    res.redirect('/members');
  });

  // ---------- accounts (owner) ----------
  const actions = (cancel: string) => html`<div class="actions"><a class="btn sec" href="${cancel}">Cancel</a><button class="btn">Save</button></div>`;
  const KIND_H: Record<string, string> = { bank: 'Bank accounts', cash: 'Cash', wallet: 'Member wallets', credit: 'CC / OD facilities', card: 'Credit cards' };
  app.get('/accounts', needAdmin, async (_req, res) => {
    const rows = (await pool.query('select id, name, kind, status from accounts order by kind, name')).rows;
    const bal = await balances(pool);
    for (const r of rows) r.p = bal.get(r.id) ?? 0;
    const facIds = new Map<string, string>((await pool.query('select account_id, id from credit_facilities')).rows.map((r) => [r.account_id, r.id]));
    const kinds = [...new Set(rows.map((r) => r.kind as string))];
    page(res, 'Accounts', html`${kinds.map((k) => html`<h2>${KIND_H[k] ?? k}</h2>${group(rows.filter((a) => a.kind === k).map((a) => html`<a class="lrow acc" href="${a.kind === 'credit' ? '/facilities/' + facIds.get(a.id) : '/accounts/' + a.id}"><div class="lead">${icon(a.kind === 'credit' ? 'bank' : a.kind)}<div class="who2"><span class="t1">${a.name}</span>
<div class="t2">${a.kind === 'wallet' ? 'Wallet' : a.kind === 'cash' ? 'Cash' : a.kind === 'credit' ? 'CC / OD (negative = used)' : a.kind === 'card' ? 'Credit card (negative = owed)' : 'Bank'}${a.status === 'closed' ? html` ${chip('Closed')}` : ''}</div></div></div><span class="num ${a.p < 0 ? 'neg' : ''}">${formatPaise(a.p)}</span></a>`))}`)}`, { action: { href: '/accounts/new', label: 'New account' } });
  });

  /** Credit card only: an optional limit and an optional payment due day. Anything else must be blank. */
  const cardFields = (b: Record<string, unknown>, isCard: boolean): { limit: number | null; dueDay: number | null } | string => {
    const l = String(b.limit ?? '').trim(), d = String(b.dueDay ?? '').trim();
    if (!isCard) return l || d ? 'A credit limit and due day apply to a credit card only.' : { limit: null, dueDay: null };
    const limit = l ? parseRupees(l) : null, dueDay = d ? (/^\d{1,2}$/.test(d) ? Number(d) : NaN) : null;
    if (l && (limit === null || limit <= 0)) return 'Enter the credit limit as an amount above zero, like 1,00,000, or leave it blank.';
    if (d && !(dueDay! >= 1 && dueDay! <= 31)) return 'Enter the due day of the month, from 1 to 31.';
    return { limit, dueDay };
  };

  app.get('/accounts/new', needAdmin, (_req, res) =>
    page(res, 'New account', html`<form method="post" action="/accounts"><section class="sect">${field({ id: 'name', label: 'Name' }, html`<input id="name" name="name" maxlength="80" required autofocus>`)}
${field({ id: 'kind', label: 'Type' }, html`<select id="kind" name="kind"><option value="bank">Bank account</option><option value="cash">Cash</option><option value="card">Credit card</option></select>`)}
${field({ id: 'opening', label: 'Opening balance (₹)', help: 'Can be negative. For a credit card, enter the amount already owed as a negative number, like -5000.' }, html`<input id="opening" name="opening" inputmode="decimal" value="0" required autocomplete="off">`)}
${field({ id: 'limit', label: 'Credit limit (₹)', optional: true, help: 'Credit card only. Leave blank if you do not want to track it.' }, html`<input id="limit" name="limit" inputmode="decimal" autocomplete="off">`)}
${field({ id: 'dueDay', label: 'Payment due day of the month', optional: true, help: 'Credit card only. 1 to 31; used for a monthly reminder.' }, html`<input id="dueDay" name="dueDay" inputmode="numeric" maxlength="2">`)}</section>
${actions('/accounts')}</form>`, { back: { href: '/accounts', label: 'Accounts' }, form: true }));

  app.post('/accounts', needAdmin, async (req, res) => {
    const name = String(req.body.name ?? '').trim().slice(0, 80);
    const opening = parseRupees(String(req.body.opening ?? ''));
    if (!name || !['bank', 'cash', 'card'].includes(req.body.kind) || opening === null)
      return bad(res, '/accounts/new', 'Enter a name and an amount like 1,25,000.50.');
    const card = cardFields(req.body, req.body.kind === 'card');
    if (typeof card === 'string') return bad(res, '/accounts/new', card);
    await pool.query('insert into accounts (name, kind, opening_balance_paise, opening_date, credit_limit_paise, due_day) values ($1, $2, $3, $4, $5, $6)', [name, req.body.kind, opening, today(), card.limit, card.dueDay]);
    flash(res, 'ok', 'Account created.');
    res.redirect('/accounts');
  });

  app.get('/accounts/:id', needAdmin, async (req, res) => {
    const acc = (await pool.query('select * from accounts where id = $1', [String(req.params.id)]).catch(() => null))?.rows[0];
    if (!acc) return void res.status(404).send(layout(res.locals.me, 'Not found', empty('We could not find this account.', undefined, { href: '/accounts', label: 'All accounts' })));
    const members = (await pool.query(
      `select m.id, m.name, ac.role from members m left join account_access ac on ac.member_id = m.id and ac.account_id = $1
        where not m.is_admin order by m.name`, [acc.id])).rows;
    const cardBal = acc.kind === 'card' ? (await balances(pool, [acc.id])).get(acc.id) ?? 0 : 0;
    page(res, acc.name, html`<div class="tags plain">${chip(acc.kind === 'wallet' ? 'Wallet' : acc.kind === 'cash' ? 'Cash' : acc.kind === 'card' ? 'Credit card' : 'Bank', 'navy')}${acc.status === 'closed' ? chip('Closed') : ''}</div>
${acc.kind === 'wallet' ? html`<p class="hint2">This is a member's own wallet (${formatPaise(acc.opening_balance_paise)} opening). Only that member and you can use it.</p>
<div class="acts2"><a class="btn sec" href="/accounts/${acc.id}/statement">Download statement</a></div>` : html`
${acc.kind === 'card' ? html`<section class="sect hero"><small>Outstanding</small><b class="big num">${formatPaise(Math.max(0, -cardBal))}</b></section>
<div class="group">${acc.credit_limit_paise === null ? html`<div class="kv"><span>Credit limit</span><b>Not set</b></div>` : html`<div class="kv"><span>Credit limit</span><b class="num">${formatPaise(Number(acc.credit_limit_paise))}</b></div><div class="kv"><span>Available credit</span><b class="num ${Number(acc.credit_limit_paise) + cardBal < 0 ? 'neg' : ''}">${formatPaise(Number(acc.credit_limit_paise) + cardBal)}</b></div>`}
<div class="kv"><span>Payment due day</span><b>${acc.due_day ?? 'Not set'}</b></div></div>
${acc.due_day !== null && acc.status === 'active' ? html`<form method="post" action="/accounts/${acc.id}/due-reminder"><div class="acts2"><button class="btn sec">Remind me to pay each month</button></div></form>` : ''}
<p class="hint2">Purchases are entered as expenses from this card and count in their category once. Pay the card with a transfer from a bank or cash account: it reduces what you owe and is not counted again. Enter interest and fees as expenses on the card.</p>` : ''}
<form method="post" action="/accounts/${acc.id}/edit"><section class="sect">${field({ id: 'name', label: 'Name' }, html`<input id="name" name="name" value="${acc.name}" maxlength="80" required>`)}
${field({ id: 'opening', label: 'Opening balance (₹)', help: 'Can be negative.' }, html`<input id="opening" name="opening" inputmode="decimal" value="${(acc.opening_balance_paise / 100).toFixed(2)}" required autocomplete="off">`)}
${acc.kind === 'card' ? html`${field({ id: 'limit', label: 'Credit limit (₹)', optional: true }, html`<input id="limit" name="limit" inputmode="decimal" autocomplete="off" value="${acc.credit_limit_paise === null ? '' : Number(acc.credit_limit_paise) / 100}">`)}${field({ id: 'dueDay', label: 'Payment due day of the month', optional: true, help: '1 to 31.' }, html`<input id="dueDay" name="dueDay" inputmode="numeric" maxlength="2" value="${acc.due_day ?? ''}">`)}` : ''}<button class="btn">Save</button></section></form>
<div class="acts2"><a class="btn sec" href="/accounts/${acc.id}/statement">Download statement</a><a class="btn sec" href="/accounts/${acc.id}/import">Import entries</a></div>
<h2>Who can use this account</h2><form method="post" action="/accounts/${acc.id}/access"><section class="sect">
${members.length ? members.map((m) => field({ id: `role_${m.id}`, label: m.name }, html`<select id="role_${m.id}" name="role_${m.id}"><option value="">No access</option>${
  Object.entries(ROLES).map(([k, v]) => html`<option value="${k}" ${m.role === k ? new Raw('selected') : ''}>${v}</option>`)}</select>`))
  : html`<p class="muted plain">No members yet. Invite someone first.</p>`}${members.length ? html`<button class="btn">Save access</button>` : ''}</section></form>
<div class="zone"><form method="post" action="/accounts/${acc.id}/status"><input type="hidden" name="status" value="${acc.status === 'active' ? 'closed' : 'active'}">
<button class="btn ${acc.status === 'active' ? 'danger' : 'sec'}">${acc.status === 'active' ? 'Close account' : 'Reopen account'}</button></form></div>`}`, { back: { href: '/accounts', label: 'Accounts' } });
  });

  app.post('/accounts/:id/edit', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    const name = String(req.body.name ?? '').trim().slice(0, 80);
    const opening = parseRupees(String(req.body.opening ?? ''));
    if (!(await walletGuard(id)) || !name || opening === null) return bad(res, `/accounts/${id}`, 'Enter a name and an amount like 1,25,000.50.');
    const isCard = (await pool.query(`select 1 from accounts where id = $1 and kind = 'card'`, [id])).rowCount === 1;
    const card = cardFields(req.body, isCard);
    if (typeof card === 'string') return bad(res, `/accounts/${id}`, card);
    await pool.query('update accounts set name = $1, opening_balance_paise = $2, credit_limit_paise = $4, due_day = $5 where id = $3', [name, opening, id, card.limit, card.dueDay]);
    flash(res, 'ok', 'Account saved.');
    res.redirect(`/accounts/${id}`);
  });

  const walletGuard = async (id: string) =>
    (await pool.query(`select 1 from accounts where id = $1 and kind <> 'wallet'`, [id]).catch(() => null))?.rowCount === 1;

  app.post('/accounts/:id/due-reminder', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    try { await createCardReminder(pool, res.locals.me, id); flash(res, 'ok', 'Reminder set. You will be reminded each month; the payment is still entered by hand.'); } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
    }
    res.redirect(`/accounts/${id}`);
  });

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
    const rows = (await pool.query('select id, name, type, icon, active from categories order by type, name')).rows;
    page(res, 'Categories', html`${TYPES.map((t) => html`<h2>${t[0]!.toUpperCase() + t.slice(1)}</h2>${
      rows.filter((c) => c.type === t).length ? group(rows.filter((c) => c.type === t).map((c) => html`<div class="lrow cat ${c.active ? '' : 'hid'}"><div class="lead">${catIcon(c)}<span class="t1">${c.name}</span>${c.active ? '' : chip('Hidden')}</div>
<div class="cacts"><a class="btn sec sm" href="/categories/${c.id}" aria-label="Edit ${c.name}">Edit</a>
<form method="post" action="/categories/${c.id}/toggle"><button class="btn sec sm" aria-label="${c.active ? 'Hide' : 'Show'} ${c.name}">${c.active ? 'Hide' : 'Show'}</button></form></div></div>`))
      : html`<p class="muted plain">No ${t} categories.</p>`}`)}`, { action: { href: '/categories/new', label: 'New category' } });
  });

  app.get('/categories/new', needAdmin, (_req, res) =>
    page(res, 'New category', html`<form method="post" action="/categories"><section class="sect">${field({ id: 'type', label: 'Type' }, html`<select id="type" name="type">${TYPES.map((t) => html`<option>${t}</option>`)}</select>`)}
${field({ id: 'name', label: 'Name' }, html`<input id="name" name="name" maxlength="80" required autofocus>`)}${iconPicker(null)}</section>${actions('/categories')}</form>`, { back: { href: '/categories', label: 'Categories' }, form: true }));

  app.get('/categories/:id', needAdmin, async (req, res) => {
    const c = (await pool.query('select id, name, type, icon from categories where id = $1', [String(req.params.id)]).catch(() => null))?.rows[0];
    if (!c) return void res.status(404).send(layout(res.locals.me, 'Not found', empty('We could not find this category.', undefined, { href: '/categories', label: 'All categories' })));
    page(res, 'Rename category', html`<div class="tags plain">${chip(html`${c.type}`, 'navy')}</div><form method="post" action="/categories/${c.id}/rename"><section class="sect">
${field({ id: 'name', label: 'Name' }, html`<input id="name" name="name" value="${c.name}" maxlength="80" required autofocus>`)}${iconPicker(c.icon)}</section>${actions('/categories')}</form>`, { back: { href: '/categories', label: 'Categories' }, form: true });
  });

  const pickIcon = (v: unknown) => ((PICKABLE as readonly string[]).includes(String(v)) ? String(v) : null);
  const catErr = (res: Response, e: unknown) =>
    bad(res, '/categories', (e as { code?: string }).code === '23505' ? 'That category already exists.' : 'Could not save.');

  app.post('/categories', needAdmin, async (req, res) => {
    const name = String(req.body.name ?? '').trim().slice(0, 80);
    if (!name || !(TYPES as readonly string[]).includes(req.body.type)) return bad(res, '/categories', 'Enter a name and type.');
    try {
      await pool.query('insert into categories (type, name, icon) values ($1, $2, $3)', [req.body.type, name, pickIcon(req.body.icon)]);
    } catch (e) {
      return catErr(res, e);
    }
    res.redirect('/categories');
  });

  app.post('/categories/:id/rename', needAdmin, async (req, res) => {
    const name = String(req.body.name ?? '').trim().slice(0, 80);
    if (!name) return bad(res, '/categories', 'Name cannot be empty.');
    try {
      await pool.query('update categories set name = $1, icon = $2 where id = $3', [name, pickIcon(req.body.icon), String(req.params.id)]);
    } catch (e) {
      return catErr(res, e);
    }
    res.redirect('/categories');
  });

  app.post('/categories/:id/toggle', needAdmin, async (req, res) => {
    await pool.query('update categories set active = not active where id = $1', [String(req.params.id)]);
    res.redirect('/categories');
  });

  registerEntries(app, { pool, page, flash, bad, needLogin, receiptsDir: deps.receiptsDir });

  registerInvestments(app, { pool, page, flash, needLogin });
  registerFamilies(app, { pool, page, bad, flash, needLogin });
  registerSignup(app, { pool, send, appUrl, page, bad, flash, needUser, startSession });
  registerProfile(app, { pool, send, appUrl, page, flash, bad, needLogin });
  registerLoans(app, { pool, page, flash, needLogin });
  registerFacilities(app, { pool, page, flash, needAdmin });
  registerClaims(app, { pool, page, flash, needAdmin }); // before the insurance routes: /insurance/medical and /insurance/convert are not policy ids
  registerInsurance(app, { pool, page, flash, needLogin, needAdmin, receiptsDir: deps.receiptsDir });
  registerStatement(app, { pool, page, flash, needAdmin });
  registerImport(app, { pool, page, flash, needAdmin, receiptsDir: deps.receiptsDir });
  registerMigration(app, { raw, page, flash, needLogin, receiptsDir: deps.receiptsDir });
  registerReminders(app, { pool, page, flash, needLogin });
  registerSummary(app, { pool, page, needLogin });
  registerBudgets(app, { pool, page, flash, needLogin, needAdmin });
  registerWallets(app, { pool, page, flash, bad, needLogin, needAdmin });

  // Unknown URL: a branded page instead of Express's plain "Cannot GET" (plan decision D6)
  app.use((_req: Request, res: Response) =>
    void res.status(404).send(layout(res.locals.me, 'Page not found', empty('We could not find that page.', undefined, { href: '/', label: 'Go to Home' }))));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).send(layout(res.locals.me, 'Something went wrong', empty('Something went wrong on our side.', 'Please try again in a moment.', { href: '/', label: 'Go to Home' })));
  });
  return app;
}
