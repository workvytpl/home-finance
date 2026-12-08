import { createHash } from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { addEntry, UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { banner, chip, empty, field, html, icon, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

export type Wallet = {
  memberId: string; name: string; accountId: string;
  balance: number; given: number; logged: number; returned: number;
  /** Latest cash count. expected = wallet balance as of that day; gap = expected - counted (positive = money missing). */
  count: { on: string; amount: number; expected: number; gap: number } | null;
  rule: { amount: number; day: number; fromAccountId: string; fromName: string; active: boolean; due: boolean } | null; // owner only
};

/** Wallets this person may see: owner all active members, a member only their own. Everything derived from entries. */
export async function walletSummary(pool: Db, a: Actor, todayStr = today()): Promise<Wallet[]> {
  const month = todayStr.slice(0, 7);
  const rows = (await pool.query(
    `select m.id member_id, m.name, w.id account_id,
            w.opening_balance_paise + coalesce(sum(e.amount_paise) filter (where t.id is not null), 0) bal,
            coalesce(sum(e.amount_paise) filter (where t.type = 'transfer' and e.amount_paise > 0), 0) given,
            coalesce(-sum(e.amount_paise) filter (where t.type = 'expense'), 0) logged,
            coalesce(-sum(e.amount_paise) filter (where t.type = 'transfer' and e.amount_paise < 0), 0) returned
       from members m join accounts w on w.member_id = m.id and w.kind = 'wallet'
       left join ledger_entries e on e.account_id = w.id
       left join transactions t on t.id = e.transaction_id and t.voided_at is null
      where m.active and ($1 or m.id = $2) group by m.id, w.id order by m.is_admin desc, m.name`,
    [a.isAdmin, a.memberId],
  )).rows;
  const counts = new Map((await pool.query(
    `select distinct on (c.member_id) c.member_id, c.counted_on, c.amount_paise,
            w.opening_balance_paise + coalesce((select sum(e.amount_paise) from ledger_entries e join transactions t on t.id = e.transaction_id
              where e.account_id = w.id and t.voided_at is null and t.txn_date <= c.counted_on), 0) expected
       from cash_counts c join accounts w on w.member_id = c.member_id and w.kind = 'wallet'
      order by c.member_id, c.counted_on desc, c.created_at desc`)).rows.map((r) => [r.member_id, r]));
  const rules = a.isAdmin ? new Map((await pool.query(
    `select r.member_id, r.amount_paise, r.day_of_month, r.from_account_id, r.active, f.name from_name,
            exists (select 1 from allowance_confirmations c where c.member_id = r.member_id and c.month = $1) paid
       from allowance_rules r join accounts f on f.id = r.from_account_id`, [month])).rows.map((r) => [r.member_id, r])) : new Map();
  return rows.map((r) => {
    const c = counts.get(r.member_id), u = rules.get(r.member_id);
    return {
      memberId: r.member_id, name: r.name, accountId: r.account_id, balance: Number(r.bal), given: Number(r.given), logged: Number(r.logged), returned: Number(r.returned),
      count: c ? { on: c.counted_on, amount: c.amount_paise, expected: Number(c.expected), gap: Number(c.expected) - c.amount_paise } : null,
      rule: u ? { amount: u.amount_paise, day: u.day_of_month, fromAccountId: u.from_account_id, fromName: u.from_name, active: u.active,
        due: u.active && !u.paid && Number(todayStr.slice(8)) >= u.day_of_month } : null,
    };
  });
}

/** A member enters the cash they actually hold. Changes no balance. */
export async function addCashCount(pool: Db, a: Actor, amountPaise: number, on = today()): Promise<void> {
  if (!Number.isInteger(amountPaise) || amountPaise < 0 || amountPaise > MAX_PAISE) throw new UserError('Enter the cash you hold, like 1,250.50.');
  await pool.query('insert into cash_counts (member_id, counted_on, amount_paise, created_by) values ($1, $2, $3, $1)', [a.memberId, on, amountPaise]);
}

export async function saveAllowance(pool: Db, a: Actor, memberId: string, amountPaise: number, day: number, fromAccountId: string, active: boolean): Promise<void> {
  if (!a.isAdmin) throw new UserError('Only the owner can set allowances.');
  if (!Number.isInteger(amountPaise) || amountPaise <= 0 || amountPaise > MAX_PAISE) throw new UserError('Enter an amount above zero.');
  if (!Number.isInteger(day) || day < 1 || day > 28) throw new UserError('Choose a day from 1 to 28.');
  const ok = await pool.query(`select 1 from accounts where id = $1 and kind in ('bank', 'cash') and status = 'active'`, [fromAccountId]).catch(() => null);
  const mem = await pool.query('select 1 from members where id = $1 and active', [memberId]).catch(() => null);
  if (!ok?.rowCount || !mem?.rowCount) throw new UserError('Choose a member and an open bank or cash account.');
  await pool.query(
    `insert into allowance_rules (member_id, amount_paise, day_of_month, from_account_id, active) values ($1, $2, $3, $4, $5)
     on conflict (member_id) do update set amount_paise = $2, day_of_month = $3, from_account_id = $4, active = $5`,
    [memberId, amountPaise, day, fromAccountId, active]);
}

/** One tap by the owner turns this month's allowance into a transfer (not an expense). Safe to tap twice: the same month always maps to the same entry. */
export async function confirmAllowance(pool: Db, a: Actor, memberId: string, todayStr = today()): Promise<{ warnings: string[] }> {
  if (!a.isAdmin) throw new UserError('Only the owner can pay allowances.');
  const month = todayStr.slice(0, 7);
  const w = (await walletSummary(pool, a, todayStr)).find((x) => x.memberId === memberId);
  if (!w?.rule || !w.rule.active) throw new UserError('No active allowance for this member.');
  if (!w.rule.due) throw new UserError('This month\'s allowance is not due, or is already paid.');
  const h = createHash('sha1').update(`allowance:${memberId}:${month}`).digest('hex');
  const clientId = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  const r = await addEntry(pool, a, {
    type: 'transfer', date: todayStr, amountPaise: w.rule.amount, accountId: w.rule.fromAccountId, toAccountId: w.accountId,
    note: `Monthly allowance ${month}`, clientId,
  });
  await pool.query('insert into allowance_confirmations (member_id, month, transaction_id) values ($1, $2, $3) on conflict do nothing', [memberId, month, r.id]);
  return { warnings: r.warnings };
}

type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  bad: (res: Response, back: string, msg: string) => void;
  needLogin: RequestHandler;
  needAdmin: RequestHandler;
};

export function registerWallets(app: Express, { pool, page, flash, bad, needLogin, needAdmin }: Ctx) {
  const guard = async (res: Response, back: string, fn: () => Promise<unknown>, ok: string) => {
    try {
      const r = await fn() as { warnings?: string[] } | undefined;
      flash(res, 'ok', [ok, ...(r?.warnings ?? [])].join(' '));
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
    }
    res.redirect(back);
  };

  app.get('/wallets', needLogin, async (_req, res) => {
    const me: Actor = res.locals.me;
    const ws = await walletSummary(pool, me);
    page(res, 'Wallets', html`${ws.length ? ws.map((w) => {
      const own = w.memberId === me.memberId, r = w.rule, c = w.count;
      return html`<article class="sect wcard"><div class="whead"><div class="lead">${icon('wallet')}<h2 class="nm">${w.name}${own ? html` <span class="muted">(you)</span>` : ''}</h2></div>
<div class="wbal"><small>Balance</small><b class="num ${w.balance < 0 ? 'neg' : ''}">${formatPaise(w.balance)}</b></div></div>
<div class="trio"><div><small>Given</small><b>${formatPaise(w.given)}</b></div><div><small>Logged</small><b>${formatPaise(w.logged)}</b></div><div><small>Returned</small><b>${formatPaise(w.returned)}</b></div></div>
${w.balance < 0 ? banner('warn', 'Overspent: more logged than given.') : ''}
<section class="wsec"><h3>Cash in hand</h3>
${c ? html`<p>Counted ${formatPaise(c.amount)} on ${formatDate(c.on)} · ${c.gap > 0 ? html`<b class="neg">Leakage ${formatPaise(c.gap)}</b>` : c.gap < 0 ? html`<b>${formatPaise(-c.gap)} more than recorded</b>` : html`<b class="pos">Matches</b>`}</p>` : html`<p class="muted">No cash count yet.</p>`}
${own ? html`<form method="post" action="/wallets/count">${field({ id: `count-${w.memberId}`, label: 'Count cash in hand (₹)', help: 'A count does not change your balance.' }, html`<input id="count-${w.memberId}" name="amount" inputmode="decimal" placeholder="0" required autocomplete="off">`)}<button class="btn">Save count</button></form>` : ''}</section>
${me.isAdmin ? html`<section class="wsec"><h3>Monthly allowance</h3>
<p>${r ? `${formatPaise(r.amount)} on day ${r.day} from ${r.fromName}` : 'No monthly allowance'}${r && !r.active ? html` ${chip('Off', 'g')}` : ''}${r?.due ? html` ${chip('Due this month', 'warn')}` : ''}</p>
<div class="acts2">${r?.due ? html`<form method="post" action="/wallets/${w.memberId}/confirm"><button class="btn">Pay ${formatPaise(r.amount)} allowance for this month</button></form>` : ''}
<a class="btn sec" href="/add?type=transfer&to=${w.accountId}">${icon('transfer')}Give money</a>
<a class="btn sec" href="/wallets/${w.memberId}/allowance">${icon('edit')}${r ? 'Edit allowance' : 'Set allowance'}</a>
<a class="btn sec" href="/accounts/${w.accountId}/statement">Download statement</a></div></section>` : ''}</article>`;
    }) : empty('No wallets yet', 'Each member gets a wallet when they are added.')}`, { action: { href: '/add', label: 'Add entry' } });
  });

  app.post('/wallets/count', needLogin, (req, res) => {
    const amount = parseRupees(String(req.body.amount ?? ''));
    return guard(res, '/wallets', () => addCashCount(pool, res.locals.me, amount ?? -1), 'Cash count saved.');
  });

  app.post('/wallets/:id/confirm', needAdmin, (req, res) =>
    guard(res, '/wallets', () => confirmAllowance(pool, res.locals.me, String(req.params.id)), 'Allowance paid.'));

  app.get('/wallets/:id/allowance', needAdmin, async (req, res) => {
    const id = String(req.params.id);
    const w = (await walletSummary(pool, res.locals.me)).find((x) => x.memberId === id);
    if (!w) { res.status(404); return void page(res, 'Not found', empty('We could not find this wallet.', undefined, { href: '/wallets', label: 'All wallets' }), {}); }
    const accs = (await pool.query(`select id, name from accounts where kind in ('bank', 'cash') and status = 'active' order by kind, name`)).rows;
    const r = w.rule;
    page(res, `Allowance for ${w.name}`, html`<p class="hint2">Each month the owner taps Pay on the Wallets page once this day has come. Nothing is paid by itself.</p>
<form method="post" action="/wallets/${id}/allowance"><section class="sect">${field({ id: 'amount', label: 'Amount per month (₹)' }, html`<input id="amount" name="amount" inputmode="decimal" value="${r ? (r.amount / 100).toFixed(2) : ''}" required>`)}
${field({ id: 'day', label: 'Day of month (1 to 28)' }, html`<input id="day" name="day" type="number" min="1" max="28" value="${r?.day ?? 1}" required>`)}
${field({ id: 'account', label: 'Paid from' }, html`<select id="account" name="account">${accs.map((a) => html`<option value="${a.id}" ${new Raw(a.id === r?.fromAccountId ? 'selected' : '')}>${a.name}</option>`)}</select>`)}
<label class="opt"><input type="checkbox" name="active" value="1" ${new Raw(!r || r.active ? 'checked' : '')}> Allowance is on</label></section>
<div class="actions"><a class="btn sec" href="/wallets">Cancel</a><button class="btn">Save</button></div></form>`, { back: { href: '/wallets', label: 'Wallets' }, form: true });
  });

  app.post('/wallets/:id/allowance', needAdmin, (req, res) => {
    const b = req.body;
    const id = String(req.params.id);
    return guard(res, '/wallets', () => saveAllowance(pool, res.locals.me, id, parseRupees(String(b.amount ?? '')) ?? 0, Number(b.day), String(b.account ?? ''), b.active === '1'), 'Allowance saved.');
  });
}
