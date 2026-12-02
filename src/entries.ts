import { randomUUID } from 'node:crypto';
import type { Express, Response } from 'express';
import type { RequestHandler } from 'express';
import type { Pool } from './db.ts';
import { addEntry, canAdd, canSee, myAccounts, UserError, voidEntry } from './ledger.ts';
import type { Actor, NewEntry } from './ledger.ts';
import { formatDate, formatPaise, parseRupees } from './money.ts';
import { today } from './people.ts';
import { catIcon, html, icon, Raw } from './views.ts';

type Ctx = {
  pool: Pool;
  page: (res: Response, title: string, body: Raw) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  bad: (res: Response, back: string, msg: string) => void;
  needLogin: RequestHandler;
};
const TYPES = ['expense', 'income', 'transfer'] as const;
const sel = (a: boolean) => new Raw(a ? 'selected' : '');

export function registerEntries(app: Express, { pool, page, flash, bad, needLogin }: Ctx) {
  // ---------- add ----------
  app.get('/add', needLogin, async (req, res) => {
    const me: Actor = res.locals.me;
    const type = (TYPES as readonly string[]).includes(String(req.query.type)) ? String(req.query.type) as (typeof TYPES)[number] : 'expense';
    const accs = (await myAccounts(pool, me)).filter((a) => a.status === 'active' && canAdd(a.role) && (type !== 'income' || a.kind !== 'wallet'));
    if (!accs.length) return page(res, 'Add entry', html`<p>You have no account to add entries to. Ask the owner for access.</p>`);
    const last = /^[0-9a-f-]{36}$/.test(String(req.headers.cookie?.match(/lastacc=([^;]+)/)?.[1])) ? req.headers.cookie!.match(/lastacc=([^;]+)/)![1] : '';
    const cats = type === 'transfer' ? [] : (await pool.query('select id, name from categories where type = $1 and active order by name', [type])).rows;
    const members = me.isAdmin && type === 'expense' ? (await pool.query('select id, name from members where active order by name')).rows : [];
    const opts = (skipFirstOnly = false) => accs.map((a, i) => html`<option value="${a.id}" ${sel(skipFirstOnly ? i === 1 : a.id === last)}>${a.name}</option>`);
    page(res, 'Add entry', html`<div class="seg">${TYPES.map((t) => html`<a href="/add?type=${t}" class="${t === type ? 'on' : ''}">${t[0]!.toUpperCase() + t.slice(1)}</a>`)}</div>
<form method="post" action="/add"><input type="hidden" name="type" value="${type}"><input type="hidden" name="client_id" value="${randomUUID()}">
<label>Amount (₹)</label><input class="amt" name="amount" inputmode="decimal" placeholder="0" required autofocus autocomplete="off">
${type === 'transfer'
    ? html`<label>From</label><select name="account">${opts()}</select><label>To</label><select name="to">${opts(accs.length > 1)}</select>`
    : html`<label>${type === 'income' ? 'Into account' : 'Paid from'}</label><select name="account">${opts()}</select>
<label>Category</label><select name="category">${cats.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select>`}
${members.length ? html`<label>Spent by</label><select name="member">${members.map((m) => html`<option value="${m.id}" ${sel(m.id === me.memberId)}>${m.name}</option>`)}</select><div class="muted">Wallet spends are always recorded for the wallet's owner.</div>` : ''}
<label>Date</label><input name="date" type="date" value="${today()}" required>
<label>Note (optional)</label><input name="note" maxlength="200">
<div class="actions"><a class="cancel" href="/entries">Cancel</a><button>Save</button></div></form>`);
  });

  app.post('/add', needLogin, async (req, res) => {
    const b = req.body;
    const type = String(b.type);
    const back = `/add?type=${encodeURIComponent(type)}`;
    if (!(TYPES as readonly string[]).includes(type)) return bad(res, '/add', 'Unknown entry type.');
    const amount = parseRupees(String(b.amount ?? ''));
    if (amount === null || amount <= 0) return bad(res, back, 'Enter an amount like 450 or 1,250.50.');
    const entry: NewEntry = {
      type: type as NewEntry['type'], date: String(b.date ?? ''), amountPaise: amount, accountId: String(b.account ?? ''),
      toAccountId: String(b.to ?? ''), categoryId: String(b.category ?? ''), memberId: b.member ? String(b.member) : undefined,
      note: String(b.note ?? ''), clientId: String(b.client_id ?? ''),
    };
    try {
      const r = await addEntry(pool, res.locals.me, entry);
      res.cookie('lastacc', entry.accountId, { httpOnly: true, sameSite: 'lax', maxAge: 365 * 86400_000 });
      flash(res, 'ok', r.duplicate ? 'Already saved.' : ['Saved.', ...r.warnings].join(' '));
      res.redirect('/entries');
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      bad(res, back, e.message);
    }
  });

  // ---------- list ----------
  app.get('/entries', needLogin, async (req, res) => {
    const me: Actor = res.locals.me;
    const month = /^\d{4}-\d\d$/.test(String(req.query.month)) ? String(req.query.month) : today().slice(0, 7);
    const accs = await myAccounts(pool, me);
    const role = new Map(accs.map((a) => [a.id, a.role]));
    const account = role.has(String(req.query.account)) ? String(req.query.account) : null;
    const rows = (await pool.query(
      `select t.id, t.type, t.txn_date d, t.amount_paise amt, t.note, t.voided_at, t.created_by, c.name cat, c.icon cat_icon, m.name who,
              (select json_agg(json_build_object('id', e.account_id, 'name', a.name, 'amt', e.amount_paise) order by e.amount_paise)
                 from ledger_entries e join accounts a on a.id = e.account_id where e.transaction_id = t.id) lines
         from transactions t join members m on m.id = t.member_id left join categories c on c.id = t.category_id
        where to_char(t.txn_date, 'YYYY-MM') = $1 and ($2 or t.voided_at is null)
          and ($2 or t.created_by = $3 or exists (select 1 from ledger_entries e join accounts a on a.id = e.account_id
                 left join account_access ac on ac.account_id = a.id and ac.member_id = $3
                where e.transaction_id = t.id and (a.member_id = $3 or ac.role = 'view')))
          and ($4::uuid is null or exists (select 1 from ledger_entries e where e.transaction_id = t.id and e.account_id = $4))
        order by t.txn_date desc, t.created_at desc limit 300`,
      [month, me.isAdmin, me.memberId, account],
    )).rows;
    const canVoid = (r: (typeof rows)[number]) =>
      !r.voided_at && (me.isAdmin || (r.created_by === me.memberId && r.lines.every((l: { id: string }) => ['own', 'add_own_edit'].includes(role.get(l.id) ?? ''))));
    page(res, 'Entries', html`<form class="filters" method="get" action="/entries">
<input type="month" name="month" value="${month}" onchange="this.form.submit()">
<select name="account" onchange="this.form.submit()"><option value="">All accounts</option>${accs.filter((a) => canSee(a.role)).map((a) => html`<option value="${a.id}" ${sel(a.id === account)}>${a.name}</option>`)}</select></form>
${rows.length ? '' : html`<p class="muted">No entries this month.</p>`}
${rows.map((r) => {
      const L = r.lines as { name: string; amt: number }[];
      const sign = r.type === 'income' ? '+' : r.type === 'expense' ? '-' : '';
      const where = r.type === 'transfer' ? `${L[0]!.name} → ${L[1]!.name}` : L[0]!.name;
      return html`<div class="card row ${r.voided_at ? 'off' : ''}"><div class="lead">${r.type === 'transfer' ? icon('transfer') : catIcon({ icon: r.cat_icon, type: r.type })}<div><b>${r.type === 'transfer' ? 'Transfer' : r.cat}</b>
<div class="muted">${formatDate(r.d)} · ${where}${r.type === 'expense' ? ` · ${r.who}` : ''}${r.note ? ` · ${r.note}` : ''}${r.voided_at ? ' · voided' : ''}</div></div></div>
<div class="acts"><b class="${r.type === 'income' ? 'pos' : r.type === 'expense' ? 'neg' : ''}">${sign}${formatPaise(r.amt)}</b>
${canVoid(r) ? html`<form class="inline" method="post" action="/entries/${r.id}/void" onsubmit="return confirm('Void this entry? It will stop counting in balances.')"><input type="hidden" name="month" value="${month}"><button class="ib" aria-label="Void entry" title="Void">${icon('ban')}</button></form>` : ''}</div></div>`;
    })}
<a class="fab" href="/add" aria-label="Add entry" title="Add entry">+</a>`);
  });

  app.post('/entries/:id/void', needLogin, async (req, res) => {
    try {
      await voidEntry(pool, res.locals.me, String(req.params.id));
      flash(res, 'ok', 'Entry voided.');
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
    }
    res.redirect(`/entries?month=${encodeURIComponent(String(req.body.month ?? ''))}`);
  });
}
