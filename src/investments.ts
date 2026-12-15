import type { Express, Request, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { canAdd, INV_MINE, INV_SEE, myAccounts, UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import { formatDate, formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { change } from './budgets.ts';
import { cleanNote, editHistory, hidden, historyBlock, noteBlock, onlyOwner, recordEdit, STALE, UUID_RE, validDate } from './record_edit.ts';
import { banner, chip, empty, field, group, html, Raw } from './views.ts';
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

/** Kinds that have a maturity date and amount. */
export const MATURITY_KINDS = ['fd', 'ppf', 'insurance', 'other'];
export type Details = { institution: string | null; startDate: string | null; maturityDate: string | null; expectedBp: number | null; maturityPaise: number | null; targetPaise: number | null; reference: string | null };
export type Investment = Returns & Details & { id: string; name: string; kind: keyof typeof KINDS; status: string; note: string | null; invested: number; withdrawn: number; valueOn: string | null; mine: boolean; ver: string; categoryId: string | null };

/** Investments this person may see (owner all), each with totals derived from non-voided entries. */
export async function listInvestments(pool: Db, a: Actor, id: string | null = null): Promise<Investment[]> {
  const rows = (await pool.query(
    `select i.id, i.name, i.kind, i.status, i.note, i.institution, i.start_date, i.maturity_date, i.expected_return_bp, i.maturity_paise, i.target_paise, i.reference, i.category_id, i.updated_at::text ver, v.as_of, v.value_paise, ${INV_MINE} mine,
            coalesce(sum(t.amount_paise) filter (where t.subtype = 'put_in'), 0) invested,
            coalesce(sum(t.amount_paise) filter (where t.subtype = 'take_out'), 0)
              + coalesce((select sum(r.amount_paise) from insurance_receipts r join insurance_policies ip on ip.id = r.policy_id join transactions rt on rt.id = r.transaction_id
                           where ip.investment_id = i.id and r.kind = 'maturity' and rt.voided_at is null), 0) withdrawn,
            coalesce(sum(case t.subtype when 'put_in' then t.amount_paise else -t.amount_paise end) filter (where t.txn_date > v.as_of), 0) net_after
       from investments i
       left join lateral (select as_of, value_paise from investment_values where investment_id = i.id order by as_of desc limit 1) v on true
       left join transactions t on t.investment_id = i.id and t.voided_at is null
      where ${INV_SEE} and ($1::uuid is null or i.id = $1)
      group by i.id, v.as_of, v.value_paise order by i.status, i.name`,
    [id, a.isAdmin, a.memberId],
  )).rows;
  return rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind, status: r.status, note: r.note, mine: r.mine, valueOn: r.as_of, ver: r.ver, categoryId: r.category_id,
    institution: r.institution, startDate: r.start_date, maturityDate: r.maturity_date, expectedBp: r.expected_return_bp, maturityPaise: r.maturity_paise === null ? null : Number(r.maturity_paise), targetPaise: r.target_paise === null ? null : Number(r.target_paise), reference: r.reference,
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

export type DetailsIn = { institution?: string; start?: string; maturity?: string; ret?: string; maturityAmt?: string; target?: string; reference?: string };
/** "7.25" -> 725 (hundredths of a percent), whole integers only. */
export function parsePct(s: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s.trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0) : null;
}
export const showPct = (bp: number) => `${(bp / 100).toFixed(2)}%`;

/** Checks the optional details; blank = not given. Maturity details only for kinds that have them. */
export function parseDetails(kind: string, d: DetailsIn): Details {
  const t = (v?: string, max = 120) => v?.trim().slice(0, max) || null;
  const startDate = t(d.start), maturityDate = t(d.maturity);
  if (startDate && !validDate(startDate)) throw new UserError('Enter a valid start date, or leave it blank.');
  if (maturityDate && !validDate(maturityDate)) throw new UserError('Enter a valid maturity date, or leave it blank.');
  if (startDate && maturityDate && maturityDate < startDate) throw new UserError('The maturity date cannot be before the start date.');
  let expectedBp: number | null = null;
  if (d.ret?.trim()) { expectedBp = parsePct(d.ret); if (expectedBp === null || expectedBp > 100000) throw new UserError('Enter the expected return as a percentage, like 7.25.'); }
  let maturityPaise: number | null = null;
  if (d.maturityAmt?.trim()) { maturityPaise = parseRupees(d.maturityAmt); if (maturityPaise === null || maturityPaise < 0 || maturityPaise > MAX_PAISE) throw new UserError('Enter the maturity amount, like 1,25,000.'); }
  let targetPaise: number | null = null;
  if (d.target?.trim()) { targetPaise = parseRupees(d.target); if (targetPaise === null || targetPaise <= 0 || targetPaise > MAX_PAISE) throw new UserError('Enter the target amount, like 5,00,000, or leave it blank.'); }
  if ((maturityDate || maturityPaise !== null) && !MATURITY_KINDS.includes(kind)) throw new UserError('Maturity details apply to a fixed deposit, PPF / NPS, insurance policy or other. Clear them or change the type.');
  return { institution: t(d.institution), startDate, maturityDate, expectedBp, maturityPaise, targetPaise, reference: t(d.reference) };
}

export async function createInvestment(pool: Db, a: Actor, name: string, kind: string, note: string, extra: DetailsIn & { categoryId?: string } = {}): Promise<string> {
  if (!name.trim()) throw new UserError('Enter a name.');
  if (!(kind in KINDS)) throw new UserError('Choose a type.');
  if (!a.isAdmin && !(await myAccounts(pool, a)).some((x) => canAdd(x.role) && x.kind !== 'wallet')) throw new UserError('You need a bank or cash account you can add entries to.');
  const d = parseDetails(kind, extra);
  const cat = a.isAdmin && extra.categoryId ? extra.categoryId : null; // the budget category is the owner's to set
  if (cat && !(await pool.query(`select 1 from categories where id = $1 and type = 'investment' and active`, [cat]).catch(() => null))?.rowCount) throw new UserError('Choose an investment category.');
  return (await pool.query(
    `insert into investments (name, kind, note, created_by, institution, start_date, maturity_date, expected_return_bp, maturity_paise, reference, category_id, target_paise) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
    [name.trim().slice(0, 80), kind, cleanNote(note), a.memberId, d.institution, d.startDate, d.maturityDate, d.expectedBp, d.maturityPaise, d.reference, cat, d.targetPaise])).rows[0].id;
}

export type InvEdit = DetailsIn & { name?: string; kind?: string; note?: string; categoryId?: string; reason?: string };
const INV_LABELS = { target: 'target amount', name: 'name', kind: 'type', institution: 'institution', start: 'start date', maturity: 'maturity date', ret: 'expected return', maturityAmt: 'maturity amount', reference: 'reference', note: 'notes', category: 'budget category' };

/** Months of put-ins whose budget category would change if the investment's category became `cat`. */
export async function investmentCategoryImpact(pool: Db, id: string, cat: string | null): Promise<{ month: string; n: number; paise: number }[]> {
  if (!UUID_RE.test(id)) return [];
  return (await pool.query(
    `select to_char(t.txn_date, 'YYYY-MM') as month, count(*)::int as n, sum(t.amount_paise) as paise from transactions t join investments i on i.id = t.investment_id
      where t.investment_id = $1 and t.subtype = 'put_in' and t.voided_at is null and coalesce(i.category_id, t.category_id) is distinct from coalesce($2::uuid, t.category_id)
      group by 1 order by 1`, [id, cat])).rows.map((r) => ({ month: r.month, n: r.n, paise: Number(r.paise) }));
}

/**
 * Owner-only edit of an investment's details. The invested amount, money in and out, accounts and value history are never touched here.
 * A stale `ver` is refused; a category change that moves put-ins needs `confirmed`. One transaction under the family's budget lock. Returns false when nothing changed.
 */
export async function updateInvestment(pool: Db, a: Actor, id: string, ver: string, f: InvEdit, confirmed = false): Promise<boolean> {
  onlyOwner(a, 'an investment');
  if (!UUID_RE.test(id)) throw new UserError('Investment not found.');
  return change(pool, undefined, async (q) => {
    const cur = (await q('select *, updated_at::text ver from investments where id = $1 for update', [id])).rows[0];
    if (!cur) throw new UserError('Investment not found.');
    if (cur.ver !== ver) throw new UserError(STALE);
    const name = (f.name ?? cur.name).trim().slice(0, 80), kind = f.kind ?? cur.kind;
    if (!name) throw new UserError('Enter a name.');
    if (!(kind in KINDS)) throw new UserError('Choose a type.');
    if (kind !== cur.kind && cur.status === 'closed') throw new UserError('A closed investment keeps its type. Reopen it first.');
    const d = parseDetails(kind, {
      institution: f.institution ?? cur.institution ?? '', start: f.start ?? cur.start_date ?? '', maturity: f.maturity ?? cur.maturity_date ?? '', reference: f.reference ?? cur.reference ?? '',
      ret: f.ret ?? (cur.expected_return_bp === null ? '' : (cur.expected_return_bp / 100).toFixed(2)), maturityAmt: f.maturityAmt ?? (cur.maturity_paise === null ? '' : String(Number(cur.maturity_paise) / 100)), target: f.target ?? (cur.target_paise === null ? '' : String(Number(cur.target_paise) / 100)) });
    const note = f.note === undefined ? cur.note : cleanNote(f.note);
    const cat = f.categoryId === undefined ? cur.category_id : f.categoryId || null;
    const catChanged = (cat ?? null) !== (cur.category_id ?? null);
    if (catChanged) {
      if (cat && !(await q(`select 1 from categories where id = $1 and type = 'investment' and active`, [cat])).rowCount) throw new UserError('Choose an investment category.');
      const moved = (await q(`select 1 from transactions t where t.investment_id = $1 and t.subtype = 'put_in' and t.voided_at is null and coalesce($2::uuid, t.category_id) is distinct from coalesce($3::uuid, t.category_id)`, [id, cur.category_id, cat])).rowCount;
      if (moved && !confirmed) throw new UserError('Confirm the budget category change first.');
    }
    const rn = (v: unknown) => (v === undefined ? null : v);
    const changed = await recordEdit(q, a, 'investment', id,
      { name: cur.name, kind: cur.kind, institution: cur.institution, start: cur.start_date, maturity: cur.maturity_date, ret: cur.expected_return_bp, maturityAmt: rn(cur.maturity_paise) === null ? null : Number(cur.maturity_paise), target: cur.target_paise === null ? null : Number(cur.target_paise), reference: cur.reference, note: cur.note, category: cur.category_id },
      { name, kind, institution: d.institution, start: d.startDate, maturity: d.maturityDate, ret: d.expectedBp, maturityAmt: d.maturityPaise, target: d.targetPaise, reference: d.reference, note, category: cat }, f.reason);
    if (!changed) return false;
    await q(`update investments set name = $2, kind = $3, institution = $4, start_date = $5, maturity_date = $6, expected_return_bp = $7, maturity_paise = $8, reference = $9, note = $10, category_id = $11, target_paise = $12, updated_at = clock_timestamp() where id = $1`,
      [id, name, kind, d.institution, d.startDate, d.maturityDate, d.expectedBp, d.maturityPaise, d.reference, note, cat, d.targetPaise]);
    return true;
  });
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

  const invCats = async () => (await pool.query(`select id, name from categories where type = 'investment' and active order by name`)).rows;
  const reasonField = () => field({ id: 'reason', label: 'Reason for this change', help: 'Kept in the edit history. Up to 300 characters.' }, html`<input id="reason" name="reason" maxlength="300" required>`);
  const sel = (on: boolean) => new Raw(on ? 'selected' : '');
  const detailFields = (v: Partial<Details> & { note?: string | null } = {}) => html`${field({ id: 'institution', label: 'Institution', optional: true }, html`<input id="institution" name="institution" maxlength="120" value="${v.institution ?? ''}" placeholder="Bank, AMC or insurer">`)}
${field({ id: 'start', label: 'Start date', optional: true }, html`<input id="start" name="start" type="date" value="${v.startDate ?? ''}">`)}
${field({ id: 'maturity', label: 'Maturity date', optional: true, help: 'For a fixed deposit, PPF / NPS, insurance policy or other.' }, html`<input id="maturity" name="maturity" type="date" value="${v.maturityDate ?? ''}">`)}
${field({ id: 'ret', label: 'Expected return (% a year)', optional: true }, html`<input id="ret" name="ret" inputmode="decimal" autocomplete="off" value="${v.expectedBp == null ? '' : (v.expectedBp / 100).toFixed(2)}" placeholder="7.25">`)}
${field({ id: 'target', label: 'Target amount (₹)', optional: true, help: 'Your own goal. Nothing is calculated from it.' }, html`<input id="target" name="target" inputmode="decimal" autocomplete="off" value="${v.targetPaise == null ? '' : v.targetPaise / 100}">`)}
${field({ id: 'maturityAmt', label: 'Maturity amount (₹)', optional: true }, html`<input id="maturityAmt" name="maturityAmt" inputmode="decimal" autocomplete="off" value="${v.maturityPaise == null ? '' : v.maturityPaise / 100}">`)}
${field({ id: 'reference', label: 'Policy, folio or reference number', optional: true }, html`<input id="reference" name="reference" maxlength="120" value="${v.reference ?? ''}">`)}
${field({ id: 'note', label: 'Notes', optional: true, help: 'Up to 1,000 characters.' }, html`<textarea id="note" name="note" maxlength="1000" rows="3">${v.note ?? ''}</textarea>`)}`;
  const catField = (cats: { id: string; name: string }[], cur = '') => cats.length ? field({ id: 'category', label: 'Budget category', optional: true, help: 'When set, every money put in counts under this category in the family budget, instead of the category chosen on each entry.' },
    html`<select id="category" name="category"><option value="">Use each entry's own category</option>${cats.map((c) => html`<option value="${c.id}" ${sel(c.id === cur)}>${c.name}</option>`)}</select>`) : '';
  const kindField = (cur = '') => field({ id: 'kind', label: 'Type' }, html`<select id="kind" name="kind">${Object.entries(KINDS).map(([k, v]) => html`<option value="${k}" ${sel(k === cur)}>${v}</option>`)}</select>`);

  app.get('/investments/new', needLogin, async (_req, res) =>
    page(res, 'New investment', html`<form method="post" action="/investments"><section class="sect">${field({ id: 'name', label: 'Name' }, html`<input id="name" name="name" maxlength="80" required autofocus placeholder="LIC Jeevan Anand, SBI FD">`)}
${kindField()}${detailFields()}${res.locals.me.isAdmin ? catField(await invCats()) : ''}</section>
<p class="hint2">Money you put in comes from Add entry (Invest). Interest or dividends you receive: record them as Take out, so they count as the return and not as income.</p>
<div class="actions"><a class="btn sec" href="/investments">Cancel</a><button class="btn">Save</button></div></form>`, { back: { href: '/investments', label: 'Investments' }, form: true }));

  const extras = (b: Record<string, unknown>) => ({ institution: String(b.institution ?? ''), start: String(b.start ?? ''), maturity: String(b.maturity ?? ''), ret: String(b.ret ?? ''), maturityAmt: String(b.maturityAmt ?? ''), target: String(b.target ?? ''), reference: String(b.reference ?? '') });

  app.post('/investments', needLogin, async (req, res) => {
    try {
      const id = await createInvestment(pool, res.locals.me, String(req.body.name ?? ''), String(req.body.kind ?? ''), String(req.body.note ?? ''), { ...extras(req.body), categoryId: String(req.body.category ?? '') });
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
    const i = (await listInvestments(pool, res.locals.me, UUID_RE.test(id) ? id : null))[0];
    if (!i) { res.status(404); return void page(res, 'Not found', empty('We could not find this investment.', undefined, { href: '/investments', label: 'All investments' }), {}); }
    const vals = (await pool.query('select as_of, value_paise from investment_values where investment_id = $1 order by as_of desc', [id])).rows;
    const txns = (await pool.query(
      `select t.txn_date d, t.subtype, t.amount_paise amt, m.name who, t.note from transactions t join members m on m.id = t.created_by
        where t.investment_id = $1 and t.voided_at is null order by t.txn_date desc, t.created_at desc limit 100`, [id])).rows;
    const admin = res.locals.me.isAdmin, hist = admin ? await editHistory(pool, id) : [];
    const catName = i.categoryId ? (await pool.query('select name from categories where id = $1', [i.categoryId])).rows[0]?.name : null;
    const kv = (k: string, v: unknown) => v === null || v === undefined || v === '' ? '' : html`<div class="kv"><span>${k}</span><b>${v}</b></div>`;
    page(res, i.name, html`<div class="tags plain">${chip(KINDS[i.kind], 'navy')}${i.status === 'closed' ? chip('Closed') : ''}${i.valued ? '' : chip('Value not updated', 'warn')}</div>
<section class="sect hero"><small>Current value${i.valued ? ` (as of ${formatDate(i.valueOn!)})` : ' (not updated)'}</small><b class="big num">${formatPaise(i.current)}</b></section>
<div class="group"><div class="kv"><span>Invested</span><b class="num">${formatPaise(i.invested)}</b></div>
<div class="kv"><span>Taken out (incl. interest)</span><b class="num">${formatPaise(i.withdrawn)}</b></div>
<div class="kv"><span>Gain or loss</span>${gainTxt(i)}</div></div>
${i.institution || i.startDate || i.maturityDate || i.expectedBp !== null || i.maturityPaise !== null || i.targetPaise !== null || i.reference || catName ? group([kv('Institution', i.institution), kv('Reference', i.reference), kv('Start date', i.startDate && formatDate(i.startDate)), kv('Maturity date', i.maturityDate && formatDate(i.maturityDate)),
  kv('Expected return', i.expectedBp !== null && showPct(i.expectedBp)), kv('Maturity amount', i.maturityPaise !== null && formatPaise(i.maturityPaise)), kv('Target amount', i.targetPaise !== null && formatPaise(i.targetPaise)), kv('Budget category', catName)]) : ''}
${admin ? html`<div class="acts2"><a class="btn sec" href="/investments/${i.id}/edit">Edit investment</a></div>` : ''}
${noteBlock(i.note, i.mine)}
${i.mine ? html`<div class="acts2">${i.status === 'active' ? html`<a class="btn sec" href="/add?type=investment&inv=${i.id}&sub=put_in">Put in</a>` : ''}<a class="btn sec" href="/add?type=investment&inv=${i.id}&sub=take_out">Take out</a></div>
<h2>Update current value</h2><form method="post" action="/investments/${i.id}/value"><section class="sect">${field({ id: 'value', label: 'Value today (₹)' }, html`<input id="value" name="value" inputmode="decimal" required autocomplete="off">`)}
${field({ id: 'vdate', label: 'As of' }, html`<input id="vdate" name="date" type="date" value="${today()}" max="${today()}" required>`)}<button class="btn">Save value</button></section></form>` : ''}
<h2>Value history</h2>${vals.length ? group(vals.map((v) => html`<div class="kv"><span>${formatDate(v.as_of)}</span><b class="num">${formatPaise(v.value_paise)}</b></div>`)) : html`<p class="muted plain">No value entered yet.</p>`}
<h2>Money in and out</h2>${txns.length ? group(txns.map((x) => html`<div class="lrow"><div class="top"><span class="t1">${x.subtype === 'put_in' ? 'Put in' : 'Taken out'}</span><span class="num">${formatPaise(x.amt)}</span></div><div class="t2">${formatDate(x.d)} · ${x.who}${x.note ? ` · ${x.note}` : ''}</div></div>`)) : html`<p class="muted plain">Nothing recorded yet.</p>`}
${historyBlock(hist, INV_LABELS)}
${i.mine ? html`<div class="zone"><form method="post" action="/investments/${i.id}/status"><input type="hidden" name="status" value="${i.status === 'active' ? 'closed' : 'active'}"><button class="btn ${i.status === 'active' ? 'danger' : 'sec'}">${i.status === 'active' ? 'Mark as closed' : 'Reopen'}</button></form></div>` : ''}`, { back: { href: '/investments', label: 'Investments' } });
  });

  const notFound = (res: Response) => { res.status(404); return void page(res, 'Not found', empty('We could not find this investment.', undefined, { href: '/investments', label: 'All investments' }), {}); };
  const ownerOnly = (res: Response, id: string) => { flash(res, 'err', 'Only the owner can edit an investment.'); res.redirect(`/investments/${id}`); };

  app.get('/investments/:id/edit', needLogin, async (req, res) => {
    const id = String(req.params.id);
    if (!res.locals.me.isAdmin) return ownerOnly(res, id);
    const i = (await listInvestments(pool, res.locals.me, UUID_RE.test(id) ? id : null))[0];
    if (!i) return notFound(res);
    page(res, 'Edit investment', html`<form method="post" action="/investments/${i.id}/edit"><input type="hidden" name="v" value="${i.ver}"><section class="sect">
${field({ id: 'name', label: 'Name' }, html`<input id="name" name="name" maxlength="80" required value="${i.name}">`)}
${i.status === 'closed' ? field({ id: 'kind', label: 'Type', help: 'A closed investment keeps its type.' }, html`<input id="kind" value="${KINDS[i.kind]}" readonly><input type="hidden" name="kind" value="${i.kind}">`) : kindField(i.kind)}
${detailFields(i)}${catField(await invCats(), i.categoryId ?? '')}${reasonField()}</section>
<h2>Cannot be changed here</h2><div class="group"><div class="kv"><span>Invested so far</span><b class="num">${formatPaise(i.invested)}</b></div><div class="kv"><span>Taken out</span><b class="num">${formatPaise(i.withdrawn)}</b></div></div>
<p class="hint2">Money put in and taken out, the accounts used and the value history stay as recorded. A wrong entry is corrected by voiding it.</p>
<div class="actions"><a class="btn sec" href="/investments/${i.id}">Cancel</a><button class="btn">Save</button></div></form>`, { back: { href: `/investments/${i.id}`, label: i.name }, form: true });
  });

  app.post('/investments/:id/edit', needLogin, async (req, res) => {
    const id = String(req.params.id), b = req.body, v = String(b.v ?? ''), me = res.locals.me;
    if (!me.isAdmin) return ownerOnly(res, id);
    const fields: InvEdit = { name: String(b.name ?? ''), kind: String(b.kind ?? ''), note: String(b.note ?? ''), reason: String(b.reason ?? ''), ...extras(b), ...(b.category !== undefined ? { categoryId: String(b.category) } : {}) };
    try {
      const i = (await listInvestments(pool, me, UUID_RE.test(id) ? id : null))[0];
      if (!i) return notFound(res);
      const newCat = fields.categoryId === undefined ? i.categoryId : fields.categoryId || null;
      const impact = newCat !== i.categoryId && b.confirm !== '1' ? await investmentCategoryImpact(pool, id, newCat) : [];
      if (impact.length) {
        const names = new Map((await pool.query(`select id, name from categories where type = 'investment'`)).rows.map((c) => [c.id, c.name]));
        const total = impact.reduce((s, x) => s + x.paise, 0), n = impact.reduce((s, x) => s + x.n, 0);
        const post: Record<string, string> = { v, confirm: '1' };
        for (const [k, x] of Object.entries(b)) if (['name', 'kind', 'note', 'institution', 'start', 'maturity', 'ret', 'maturityAmt', 'target', 'reference', 'category', 'reason'].includes(k)) post[k] = String(x);
        return void page(res, 'Confirm category change', html`<p class="hint2">${i.name}: the budget category changes from <b>${i.categoryId ? names.get(i.categoryId) : "each entry's own category"}</b> to <b>${newCat ? names.get(newCat) : "each entry's own category"}</b>.</p>
${banner('warn', `${n} amount${n === 1 ? '' : 's'} put in (${formatPaise(total)}) will count under a different category in every month, past ones included. Carry-over for the categories involved is recalculated. No transaction is changed.`)}
${group(impact.map((x) => html`<div class="kv"><span>${x.month.split('-').reverse().join('/')} · ${x.n} put-in${x.n === 1 ? '' : 's'}</span><b class="num">${formatPaise(x.paise)}</b></div>`))}
<form method="post" action="/investments/${id}/edit">${hidden(post)}<div class="actions"><a class="btn sec" href="/investments/${id}">Cancel</a><button class="btn">Confirm change</button></div></form>`, { back: { href: `/investments/${id}`, label: i.name } });
      }
      const changed = await updateInvestment(pool, me, id, v, fields, b.confirm === '1');
      flash(res, 'ok', changed ? 'Saved.' : 'Nothing was changed.');
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
      return res.redirect(`/investments/${id}/edit`);
    }
    res.redirect(`/investments/${id}`);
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
