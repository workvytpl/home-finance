import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { canAdd, INV_MINE, INV_SEE, myAccounts, UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { chip, empty, field, group, html, icon, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

export const KINDS = { fd: 'Fixed deposit', mutual_fund: 'Mutual fund', stock: 'Stock', gold: 'Gold', ppf: 'PPF / NPS', insurance: 'Insurance policy (maturity)', other: 'Other' } as const;

export type Returns = { current: number; valued: boolean; gain: number; pctBp: number | null };

/**
 * Current value = the latest value typed in, plus money put in (minus taken out) after that date; with no value yet, invested − withdrawn.
 * Gain = current + withdrawn − invested. pctBp = gain ÷ invested in hundredths of a percent (1250 = 12.50%), rounded half away from zero.
 */
export function returns(invested: number, withdrawn: number, value: { paise: number; netAfter: number } | null): Returns {
  const current = value ? value.paise + value.netAfter : invested - withdrawn;
  const gain = current + withdrawn - invested;
  let pctBp: number | null = null;
  if (invested > 0) {
    const num = BigInt(gain) * 10000n, den = BigInt(invested), half = den / 2n;
    pctBp = Number(num >= 0n ? (num + half) / den : -((-num + half) / den));
  }
  return { current, valued: !!value, gain, pctBp };
}
export const formatPct = (bp: number | null): string => (bp === null ? '—' : `${bp > 0 ? '+' : bp < 0 ? '-' : ''}${(Math.abs(bp) / 100).toFixed(2)}%`);

export type Investment = Returns & { id: string; name: string; kind: keyof typeof KINDS; status: string; note: string | null; invested: number; withdrawn: number; valueOn: string | null; mine: boolean };

/** Investments this person may see (owner all), each with totals derived from non-voided entries. */
export async function listInvestments(pool: Db, a: Actor, id: string | null = null): Promise<Investment[]> {
  const rows = (await pool.query(
    `select i.id, i.name, i.kind, i.status, i.note, v.as_of, v.value_paise, ${INV_MINE} mine,
            coalesce(sum(t.amount_paise) filter (where t.subtype = 'put_in'), 0) invested,
            coalesce(sum(t.amount_paise) filter (where t.subtype = 'take_out'), 0) withdrawn,
            coalesce(sum(case t.subtype when 'put_in' then t.amount_paise else -t.amount_paise end) filter (where t.txn_date > v.as_of), 0) net_after
       from investments i
       left join lateral (select as_of, value_paise from investment_values where investment_id = i.id order by as_of desc limit 1) v on true
       left join transactions t on t.investment_id = i.id and t.voided_at is null
      where ${INV_SEE} and ($1::uuid is null or i.id = $1)
      group by i.id, v.as_of, v.value_paise order by i.status, i.name`,
    [id, a.isAdmin, a.memberId],
  )).rows;
  return rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, status: r.status, note: r.note, mine: r.mine, valueOn: r.as_of,
    invested: Number(r.invested), withdrawn: Number(r.withdrawn),
    ...returns(Number(r.invested), Number(r.withdrawn), r.as_of ? { paise: Number(r.value_paise), netAfter: Number(r.net_after) } : null),
  }));
}

/** Totals over a list. */
export function totalReturns(list: Investment[]): Returns & { invested: number; withdrawn: number } {
  const invested = list.reduce((s, i) => s + i.invested, 0), withdrawn = list.reduce((s, i) => s + i.withdrawn, 0);
  const current = list.reduce((s, i) => s + i.current, 0);
  return { invested, withdrawn, ...returns(invested, withdrawn, { paise: current, netAfter: 0 }) };
}

export async function createInvestment(pool: Db, a: Actor, name: string, kind: string, note: string): Promise<string> {
  if (!name.trim()) throw new UserError('Enter a name.');
  if (!(kind in KINDS)) throw new UserError('Choose a type.');
  if (!a.isAdmin && !(await myAccounts(pool, a)).some((x) => canAdd(x.role) && x.kind !== 'wallet')) throw new UserError('You need a bank or cash account you can add entries to.');
  return (await pool.query('insert into investments (name, kind, note, created_by) values ($1, $2, $3, $4) returning id',
    [name.trim().slice(0, 80), kind, note.trim().slice(0, 200) || null, a.memberId])).rows[0].id;
}

async function mine(pool: Db, a: Actor, id: string): Promise<void> {
  if (!(await pool.query(`select 1 from investments i where i.id = $1 and ${INV_MINE}`, [id, a.isAdmin, a.memberId]).catch(() => null))?.rowCount) throw new UserError('You cannot change this investment.');
}

/** Same date again replaces that day's value; other dates stay as history. */
export async function setValue(pool: Db, a: Actor, id: string, valuePaise: number, on: string): Promise<void> {
  await mine(pool, a, id);
  if (!Number.isInteger(valuePaise) || valuePaise < 0 || valuePaise > MAX_PAISE) throw new UserError('Enter the current value, like 1,25,000.');
  if (!/^\d{4}-\d\d-\d\d$/.test(on) || Number.isNaN(Date.parse(on)) || on > today()) throw new UserError('Enter a valid date, not in the future.');
  await pool.query(
    `insert into investment_values (investment_id, as_of, value_paise, created_by) values ($1, $2, $3, $4)
     on conflict (investment_id, as_of) do update set value_paise = $3, created_by = $4, created_at = now()`, [id, on, valuePaise, a.memberId]);
}

export async function setStatus(pool: Db, a: Actor, id: string, status: 'active' | 'closed'): Promise<void> {
  await mine(pool, a, id);
  await pool.query('update investments set status = $2 where id = $1', [id, status]);
}

type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  needLogin: RequestHandler;
};

export function registerInvestments(app: Express, { pool, page, flash, needLogin }: Ctx) {
  const guard = async (res: Response, back: string, fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); flash(res, 'ok', ok); } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
    }
    res.redirect(back);
  };
  const gainCls = (g: number) => (g > 0 ? 'pos' : g < 0 ? 'neg' : '');
  const gainTxt = (r: Returns) => html`<b class="${gainCls(r.gain)}">${r.gain > 0 ? '+' : ''}${formatPaise(r.gain)} (${formatPct(r.pctBp)})</b>`;

  app.get('/investments', needLogin, async (_req, res) => {
    const list = await listInvestments(pool, res.locals.me);
    const t = totalReturns(list);
    page(res, 'Investments', html`${list.length ? html`<section class="sect hero"><small>Current value</small><b class="big num">${formatPaise(t.current)}</b>
<div class="trio two"><div><small>Invested</small><b>${formatPaise(t.invested)}</b></div><div><small>Gain or loss</small>${gainTxt(t)}</div></div></section>
${group(list.map((i) => html`<a class="lrow" href="/investments/${i.id}"><div class="top"><span class="t1">${i.name}</span><span class="num">${formatPaise(i.current)}</span></div>
<div class="t2">${KINDS[i.kind]} · Invested ${formatPaise(i.invested)}</div><div class="t2">Gain or loss ${gainTxt(i)}</div>
${i.status === 'closed' || !i.valued ? html`<div class="tags">${i.status === 'closed' ? chip('Closed') : ''}${i.valued ? '' : chip('Value not updated', 'warn')}</div>` : ''}</a>`))}`
      : empty('No investments yet', 'Add one to track what you put in and what it is worth.', { href: '/investments/new', label: 'New investment' })}`, { action: { href: '/investments/new', label: 'New investment' } });
  });

  app.get('/investments/new', needLogin, (_req, res) =>
    page(res, 'New investment', html`<form method="post" action="/investments"><section class="sect">${field({ id: 'name', label: 'Name' }, html`<input id="name" name="name" maxlength="80" required autofocus placeholder="LIC Jeevan Anand, SBI FD">`)}
${field({ id: 'kind', label: 'Type' }, html`<select id="kind" name="kind">${Object.entries(KINDS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>`)}
${field({ id: 'note', label: 'Note', optional: true }, html`<input id="note" name="note" maxlength="200">`)}</section>
<p class="hint2">Money you put in comes from Add entry (Invest). Interest or dividends you receive: record them as Take out, so they count as the return and not as income.</p>
<div class="actions"><a class="btn sec" href="/investments">Cancel</a><button class="btn">Save</button></div></form>`, { back: { href: '/investments', label: 'Investments' }, form: true }));

  app.post('/investments', needLogin, async (req, res) => {
    try {
      const id = await createInvestment(pool, res.locals.me, String(req.body.name ?? ''), String(req.body.kind ?? ''), String(req.body.note ?? ''));
      flash(res, 'ok', 'Investment added.');
      res.redirect(`/investments/${id}`);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      res.redirect('/investments/new');
    }
  });

  app.get('/investments/:id', needLogin, async (req, res) => {
    const id = String(req.params.id);
    const i = (await listInvestments(pool, res.locals.me, /^[0-9a-f-]{36}$/i.test(id) ? id : null))[0];
    if (!i) { res.status(404); return void page(res, 'Not found', empty('We could not find this investment.', undefined, { href: '/investments', label: 'All investments' }), {}); }
    const vals = (await pool.query('select as_of, value_paise from investment_values where investment_id = $1 order by as_of desc', [id])).rows;
    const txns = (await pool.query(
      `select t.txn_date d, t.subtype, t.amount_paise amt, m.name who, t.note from transactions t join members m on m.id = t.created_by
        where t.investment_id = $1 and t.voided_at is null order by t.txn_date desc, t.created_at desc limit 100`, [id])).rows;
    page(res, i.name, html`<div class="tags plain">${chip(KINDS[i.kind], 'navy')}${i.status === 'closed' ? chip('Closed') : ''}${i.valued ? '' : chip('Value not updated', 'warn')}</div>${i.note ? html`<p class="hint2">${i.note}</p>` : ''}
<section class="sect hero"><small>Current value${i.valued ? ` (as of ${formatDate(i.valueOn!)})` : ' (not updated)'}</small><b class="big num">${formatPaise(i.current)}</b></section>
<div class="group"><div class="kv"><span>Invested</span><b class="num">${formatPaise(i.invested)}</b></div>
<div class="kv"><span>Taken out (incl. interest)</span><b class="num">${formatPaise(i.withdrawn)}</b></div>
<div class="kv"><span>Gain or loss</span>${gainTxt(i)}</div></div>
${i.mine ? html`<div class="acts2">${i.status === 'active' ? html`<a class="btn sec" href="/add?type=investment&inv=${i.id}&sub=put_in">Put in</a>` : ''}<a class="btn sec" href="/add?type=investment&inv=${i.id}&sub=take_out">Take out</a></div>
<h2>Update current value</h2><form method="post" action="/investments/${i.id}/value"><section class="sect">${field({ id: 'value', label: 'Value today (₹)' }, html`<input id="value" name="value" inputmode="decimal" required autocomplete="off">`)}
${field({ id: 'vdate', label: 'As of' }, html`<input id="vdate" name="date" type="date" value="${today()}" max="${today()}" required>`)}<button class="btn">Save value</button></section></form>` : ''}
<h2>Value history</h2>${vals.length ? group(vals.map((v) => html`<div class="kv"><span>${formatDate(v.as_of)}</span><b class="num">${formatPaise(v.value_paise)}</b></div>`)) : html`<p class="muted plain">No value entered yet.</p>`}
<h2>Money in and out</h2>${txns.length ? group(txns.map((x) => html`<div class="lrow"><div class="top"><span class="t1">${x.subtype === 'put_in' ? 'Put in' : 'Taken out'}</span><span class="num">${formatPaise(x.amt)}</span></div><div class="t2">${formatDate(x.d)} · ${x.who}${x.note ? ` · ${x.note}` : ''}</div></div>`)) : html`<p class="muted plain">Nothing recorded yet.</p>`}
${i.mine ? html`<div class="zone"><form method="post" action="/investments/${i.id}/status"><input type="hidden" name="status" value="${i.status === 'active' ? 'closed' : 'active'}"><button class="btn ${i.status === 'active' ? 'danger' : 'sec'}">${i.status === 'active' ? 'Mark as closed' : 'Reopen'}</button></form></div>` : ''}`, { back: { href: '/investments', label: 'Investments' } });
  });

  app.post('/investments/:id/value', needLogin, (req, res) => {
    const id = String(req.params.id);
    return guard(res, `/investments/${id}`, () => setValue(pool, res.locals.me, id, parseRupees(String(req.body.value ?? '')) ?? -1, String(req.body.date ?? '')), 'Value saved.');
  });

  app.post('/investments/:id/status', needLogin, (req, res) => {
    const id = String(req.params.id);
    return guard(res, `/investments/${id}`, () => setStatus(pool, res.locals.me, id, req.body.status === 'closed' ? 'closed' : 'active'), 'Saved.');
  });
}
