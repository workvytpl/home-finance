import type { Express, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { LOAN_MINE, UserError } from './ledger.ts';
import { addMonths } from './ledger.ts';
import { AREAS, budgetMonth, cancelScheduledBudget, budgetStatus, CARRY, coverage, disableBudget, lastChange, monthIncome, pctBp, planAsOf, savePlan } from './budgets.ts';
import type { Area, Carry, Coverage, Line } from './budgets.ts';
import { formatPaise, MAX_PAISE, parseRupees } from './money.ts';
import { today } from './people.ts';
import { banner, catIcon, chip, empty, field, group, html, Raw } from './views.ts';
import type { Ui2 } from './views.ts';

type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  needLogin: RequestHandler;
  needAdmin: RequestHandler;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const label = (ym: string) => `${MONTHS[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;
const AREA_NAME: Record<Area, string> = { expense: 'Expenses', investment: 'Investments', loan: 'Loan repayments' };
const AREA_NOTE: Record<Area, string> = { expense: 'Money spent', investment: 'Money put in (not taken out)', loan: 'Repayments of loans you took' };
const CARRY_NAME: Record<Carry, string> = { reset: 'Start fresh each month', unused: 'Carry unused money forward', unused_overspend: 'Carry unused money and overspending' };
const pct = (bp: number) => `${Math.round(bp / 10) / 10}%`;
const left = (r: number) => (r >= 0 ? `Left ${formatPaise(r)}` : `Over by ${formatPaise(-r)}`);
/** Bar: purely visual and capped at full; the words next to it carry the meaning. */
const bar = (bp: number | null, cls = '') => bp === null ? '' : html`<div class="pbar ${bp > 10000 ? 'over' : ''} ${cls}" role="img" aria-label="${pct(bp)} used"><i style="width:${Math.min(100, bp / 100)}%"></i></div>`;

const heroHtml = (cov: Coverage) => cov.kind === 'none'
  ? html`<section class="sect hero"><small>Monthly budget coverage</small><b class="big">No budget allocated</b><p class="hint2">Income is compared with the budget once at least one category has an amount.</p></section>`
  : html`<section class="sect hero"><small>Monthly budget coverage</small><b class="big num">${formatPaise(cov.income)} <span class="of">received of ${formatPaise(cov.target)} needed</span></b>
${bar(cov.coverageBp, 'cov')}<p class="t2 covtxt">${pct(cov.coverageBp)} covered · ${cov.shortfall > 0 ? html`${formatPaise(cov.shortfall)} still needed (${pct(cov.shortfallBp)})` : cov.surplus > 0 ? html`${formatPaise(cov.surplus)} more than needed (${pct(cov.surplusBp)})` : 'Exactly covered'}</p>
<p class="hint2">Counts income only, not account balances or borrowed money.</p></section>`;

/** Home: the coverage block and a three-row summary for the chosen month. Empty (nothing at all) when the budget is off for that month. Sums only, same for owner and members. */
export async function homeBudget(pool: Db, month: string): Promise<Raw | ''> {
  const m = await budgetMonth(pool, month);
  if (m.state === 'off') return '';
  const cov = coverage(m.target, await monthIncome(pool, month));
  return html`<section class="bhome">${heroHtml(cov)}
<div class="shead"><h2>Family budget</h2><a class="blink" href="/budgets?month=${month}">View budget <span aria-hidden="true">›</span></a></div>
${group(m.areas.map((a) => {
    const t = a.totals, none = t.effective === 0 && t.totalActual === 0, bp = pctBp(t.totalActual, t.effective);
    return html`<div class="lrow bline"><div class="top"><span class="t1">${AREA_NAME[a.area]}</span><span class="num ${t.remaining < 0 ? 'neg' : ''}">${none ? 'No amounts set' : `${formatPaise(t.totalActual)} of ${formatPaise(t.effective)}`}</span></div>
${none ? '' : html`<div class="t2">${left(t.remaining)}</div>`}${bar(bp)}</div>`;
  }))}</section>`;
}


const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type EntryQ = { type?: string; sub?: string; category?: string; loan?: string; date?: string };
export type BudgetLine = { name: string; month: string; budgeted: boolean; effective: number; carry: number; used: number; remaining: number; pctBp: number | null };

/**
 * The budget that an entry being typed would count toward, for its date's month. Only expenses, investment put-ins and repayments of loans taken
 * count (same rule as the totals); anything else, an unbudgeted month or a hidden loan gives null. Sums only: no accounts, people or notes.
 */
export async function budgetLine(pool: Db, me: { isAdmin: boolean; memberId: string }, q: EntryQ): Promise<BudgetLine | { noCategory: true } | null> {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date ?? '') ? q.date! : today();
  const month = date.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  let cat = q.category ?? '';
  if (q.type === 'investment' && q.sub === 'take_out') return null; // contributions only
  if (q.type === 'loan') {
    if (q.sub !== 'repayment' || !UUID_RE.test(q.loan ?? '')) return null;
    const l = (await pool.query(`select l.category_id, l.direction from loans l where l.id = $1 and ${LOAN_MINE}`, [q.loan, me.isAdmin, me.memberId])).rows[0];
    if (!l || l.direction !== 'taken') return null; // loans given are never counted
    if (!l.category_id) return { noCategory: true };
    cat = l.category_id;
  } else if (q.type !== 'expense' && q.type !== 'investment') return null;
  if (!UUID_RE.test(cat)) return null;
  const m = await budgetMonth(pool, month);
  if (m.state === 'off') return null;
  const ln = m.areas.flatMap((a) => a.lines).find((x) => x.categoryId === cat);
  if (ln) return { name: ln.name, month, budgeted: true, effective: ln.effective, carry: ln.carry, used: ln.actual, remaining: ln.remaining, pctBp: ln.pctBp };
  const name = (await pool.query('select name from categories where id = $1', [cat])).rows[0]?.name;
  return name ? { name, month, budgeted: false, effective: 0, carry: 0, used: 0, remaining: 0, pctBp: null } : null;
}

/** The block under the category or loan field on Add entry (and the fragment the page refreshes). Empty when nothing applies. */
export async function entryBudgetHtml(pool: Db, me: { isAdmin: boolean; memberId: string }, q: EntryQ): Promise<Raw | ''> {
  const b = await budgetLine(pool, me, q);
  if (!b) return '';
  if ('noCategory' in b) return html`<div class="bind"><div class="bh">Budget</div><p class="hint2 tight">This loan has no budget category, so its repayments show as not budgeted. The owner can set one on the loan.</p></div>`;
  if (!b.budgeted) return html`<div class="bind"><div class="bh">Budget for ${b.name} · ${label(b.month)}</div><p class="hint2 tight">No amount is set for this category in ${label(b.month)}. It counts under Not budgeted.</p></div>`;
  return html`<div class="bind"><div class="bh">Budget for ${b.name} · ${label(b.month)}</div>
<dl class="bkv"><div><dt>Allocated</dt><dd>${formatPaise(b.effective)}</dd></div><div><dt>Used so far</dt><dd>${formatPaise(b.used)}</dd></div><div><dt>${b.remaining >= 0 ? 'Left' : 'Over by'}</dt><dd class="${b.remaining < 0 ? 'neg' : ''}">${formatPaise(Math.abs(b.remaining))}</dd></div></dl>
${bar(b.pctBp)}<p class="hint2 tight">${b.carry !== 0 ? `Allocated includes ${formatPaise(Math.abs(b.carry))} ${b.carry > 0 ? 'carried in' : 'of overspending taken off'}. ` : ''}Before this entry. It never stops you from saving.</p></div>`;
}

export function registerBudgets(app: Express, { pool, page, flash, needLogin, needAdmin }: Ctx) {
  // ---------- the live block on Add entry: a small HTML fragment, sums only, same visibility as the Budget page ----------
  app.get('/budgets/hint', needLogin, async (req, res) => {
    const q = req.query, me = res.locals.me;
    const frag = await entryBudgetHtml(pool, me, { type: String(q.type ?? ''), sub: String(q.sub ?? ''), category: String(q.category ?? ''), loan: String(q.loan ?? ''), date: String(q.date ?? '') }).catch(() => null);
    res.set('Cache-Control', 'no-store').type('html').send(frag ? frag.s : '');
  });

  // ---------- the budget for a month: everyone in the family, sums only ----------
  app.get('/budgets', needLogin, async (req, res) => {
    const me = res.locals.me;
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month)) ? String(req.query.month) : today().slice(0, 7);
    const m = await budgetMonth(pool, month);
    const st = await budgetStatus(pool);
    const picker = html`<form method="get" action="/budgets" class="month"><label class="sr" for="month">Month</label><input id="month" type="month" name="month" value="${month}" onchange="this.form.submit()"><noscript><button class="btn sec">Show</button></noscript></form>`;
    const ui: Ui2 = me.isAdmin ? { action: { href: '/budgets/settings', label: 'Manage budget', kind: 'sec' } } : {};
    if (m.state === 'off') {
      const any = (await pool.query('select 1 from budget_periods where cancelled_at is null limit 1')).rowCount;
      const title = !any ? 'Budgeting is not set up' : st.on && st.start! > month ? `The budget starts in ${label(st.start!)}` : 'No budget in this month';
      const text = !any ? (me.isAdmin ? 'Set a monthly amount for each category and see what is left as the month goes on.' : 'The owner has not set up a family budget yet.')
        : st.on && st.start! > month ? 'Earlier months are not created.' : 'The budget was off in this month.';
      return void page(res, 'Budget', html`${picker}${empty(title, text, me.isAdmin && !st.on ? { href: '/budgets/settings', label: 'Set up budget' } : undefined)}`, ui);
    }
    const income = await monthIncome(pool, month), cov = coverage(m.target, income);
    const t = m.totals;
    const hero = heroHtml(cov);
    const kv = (k: string, v: string, cls = '') => html`<div class="kv"><span>${k}</span><b class="num ${cls}">${v}</b></div>`;
    const areaBlock = (a: (typeof m.areas)[number]) => html`<h2>${AREA_NAME[a.area]}</h2><p class="hint2 tight">${AREA_NOTE[a.area]}</p>
${a.lines.length || a.unbudgeted.length ? group([...a.lines.map((l) => lineRow(l)),
      ...a.unbudgeted.map((u) => html`<div class="lrow"><div class="top"><span class="t1">${u.name}</span><span class="num">${formatPaise(u.actual)}</span></div><div class="t2">${chip('Not budgeted', 'g')} Counted in the totals</div></div>`),
      html`<div class="kv"><span>${AREA_NAME[a.area]} total</span><b class="num">${formatPaise(a.totals.totalActual)} of ${formatPaise(a.totals.effective)}</b></div>`])
      : html`<p class="muted plain">Nothing budgeted here yet.</p>`}`;
    page(res, 'Budget', html`${picker}${hero}
${group([kv('Monthly amounts', formatPaise(t.base)), kv('Carried in', formatPaise(t.carry)), kv('Available this month', formatPaise(t.effective)), kv('Spent or put in (all)', formatPaise(t.totalActual)), kv(t.remaining >= 0 ? 'Left' : 'Over by', formatPaise(Math.abs(t.remaining)), t.remaining < 0 ? 'neg' : '')])}
${t.unbudgetedActual ? html`<p class="hint2">Includes ${formatPaise(t.unbudgetedActual)} in categories without a budget.</p>` : ''}
${m.areas.map(areaBlock)}
<p class="hint2">These are family totals. Everyone in the family sees the same sums; they do not show who paid or from which account.</p>`, ui);
  });

  const lineRow = (l: Line) => html`<div class="lrow bline"><div class="top"><div class="lead">${catIcon({ icon: l.icon, type: l.area })}<span class="t1">${l.name}</span></div><span class="num ${l.remaining < 0 ? 'neg' : ''}">${formatPaise(l.actual)} of ${formatPaise(l.effective)}</span></div>
<div class="t2">${l.effective <= 0 && l.carry < 0 ? `Over by ${formatPaise(-l.remaining)}. ${formatPaise(-l.carry)} of overspending came from last month.` : left(l.remaining)}${l.pctBp === null ? '' : ` · ${pct(l.pctBp)} used`}${l.carry !== 0 && l.effective > 0 ? ` · includes ${formatPaise(l.carry)} ${l.carry > 0 ? 'carried in' : 'overspending taken off'}` : ''}</div>${bar(l.pctBp)}</div>`;

  // ---------- owner: set up and change ----------
  type Cat = { id: string; name: string; type: Area; icon: string | null; active: boolean };
  const categories = async (plan: Map<string, { active: boolean }>): Promise<Cat[]> => (await pool.query(
    `select id, name, type, icon, active from categories where type in ('expense', 'investment', 'loan') order by name`)).rows.filter((c: Cat) => c.active || plan.get(c.id)?.active);

  type Vals = Record<string, string>;
  const settingsPage = async (res: Response, vals?: Vals, error?: string) => {
    const st = await budgetStatus(pool);
    const plan = await planAsOf(pool, st.eff);
    const cats = await categories(plan);
    const rev = (await lastChange(pool)) ?? '';
    const v = (c: Cat, k: 'amt' | 'carry') => vals ? (vals[`${k}_${c.id}`] ?? '') : k === 'amt' ? (plan.get(c.id)?.active ? String(plan.get(c.id)!.base / 100) : '') : (plan.get(c.id)?.mode ?? 'reset');
    const start = vals?.start ?? st.cur;
    res.status(error ? 400 : 200);
    page(res, st.on ? 'Manage budget' : 'Set up budget', html`${error ? banner('bad', error) : ''}
<form method="post" action="/budgets/settings"><input type="hidden" name="step" value="review"><input type="hidden" name="rev" value="${rev}">
<section class="sect"><h2>Who sees what</h2><p class="hint2 tight">Everyone in the family sees the budget totals for each category, including spending on accounts they cannot open. They never see who paid, which account, or any entry details.</p></section>
${st.on ? html`<p class="hint2">${st.eff === st.cur ? `This is the first budget month, so changes apply to ${label(st.cur)}.` : `Changes apply from ${label(st.eff)}. Earlier months keep what they had.`}</p>`
      : html`<section class="sect"><h2>Start</h2>${field({ id: 'start', label: 'First budget month', help: 'This month includes entries already made in it. Earlier months are not created.' },
        html`<select id="start" name="start"><option value="${st.cur}" ${new Raw(start === st.cur ? 'selected' : '')}>${label(st.cur)} (this month)</option><option value="${addMonths(st.cur, 1)}" ${new Raw(start !== st.cur ? 'selected' : '')}>${label(addMonths(st.cur, 1))} (next month)</option></select>`)}</section>`}
${AREAS.map((area) => { const cs = cats.filter((c) => c.type === area), n = cs.filter((c) => v(c, 'amt') !== '').length;
  return html`<details class="barea" ${new Raw(area === 'expense' || (vals && n) ? 'open' : '')}><summary><span>${AREA_NAME[area]}<br><span class="sub">${cs.length} categories · ${n} with an amount</span></span></summary>${cs.length ? cs.map((c) => html`<div class="bcat">
${field({ id: `amt_${c.id}`, label: `${c.name}${c.active ? '' : ' (hidden)'}: monthly amount (₹)`, help: 'Leave empty for no budget. 0 is a budget of zero.' },
        html`<input id="amt_${c.id}" name="amt_${c.id}" inputmode="decimal" autocomplete="off" value="${v(c, 'amt')}">`)}
${field({ id: `carry_${c.id}`, label: `${c.name}: leftovers` },
        html`<select id="carry_${c.id}" name="carry_${c.id}">${CARRY.map((k) => html`<option value="${k}" ${new Raw(v(c, 'carry') === k ? 'selected' : '')}>${CARRY_NAME[k]}</option>`)}</select>`)}</div>`)
      : html`<p class="muted plain">No ${AREA_NAME[area].toLowerCase()} categories. The owner can add them on the Categories page.</p>`}</details>`; })}
<div class="actions"><a class="btn sec" href="/budgets">Cancel</a><button class="btn">Review changes</button></div></form>
${st.on ? html`<p class="lnks"><a href="/budgets/disable">${st.start! > st.cur ? 'Cancel the scheduled budget' : 'Switch the budget off'}</a></p>` : ''}`, { back: { href: '/budgets', label: 'Budget' }, form: true });
  };

  app.get('/budgets/settings', needAdmin, async (_req, res) => settingsPage(res));

  const readForm = (body: Record<string, unknown>) => {
    const vals: Vals = {};
    for (const [k, v] of Object.entries(body)) if (/^(amt|carry)_[0-9a-f-]{36}$/i.test(k) || k === 'start' || k === 'rev') vals[k] = String(v ?? '').slice(0, 40);
    return vals;
  };
  const items = (vals: Vals) => {
    const out: { categoryId: string; basePaise: number | null; carry: Carry }[] = [];
    for (const k of Object.keys(vals)) {
      if (!k.startsWith('amt_')) continue;
      const id = k.slice(4), raw = vals[k]!.trim(), carry = vals[`carry_${id}`] as Carry;
      if (!(CARRY as readonly string[]).includes(carry)) throw new UserError('Choose how leftovers carry forward.');
      let base: number | null = null;
      if (raw) {
        const n = parseRupees(raw);
        if (n === null || n > MAX_PAISE) throw new UserError('Enter amounts like 5000 or 1250.50.');
        if (n < 0) throw new UserError('Amounts cannot be negative.');
        base = n;
      }
      out.push({ categoryId: id, basePaise: base, carry });
    }
    return out;
  };

  app.post('/budgets/settings', needAdmin, async (req, res) => {
    const vals = readForm(req.body), step = String(req.body.step);
    const me = res.locals.me;
    try {
      const st = await budgetStatus(pool);
      const list = items(vals);
      if (step === 'edit') return void (await settingsPage(res, vals));
      const start = st.on ? undefined : vals.start;
      if (step === 'save') {
        const r = await savePlan(pool, me, { start, items: list }, vals.rev || null);
        flash(res, 'ok', r.changed || start ? `Budget saved. It applies from ${label(r.effective)}.` : 'Nothing to change.');
        return void res.redirect('/budgets');
      }
      // review: show what will change before anything is written
      const effective = st.on ? st.eff : (start === st.cur ? st.cur : addMonths(st.cur, 1));
      const plan = await planAsOf(pool, effective);
      const cats = new Map((await categories(plan)).map((c) => [c.id, c]));
      const changes = list.flatMap((it) => {
        const c = cats.get(it.categoryId), cur = plan.get(it.categoryId);
        if (!c) throw new UserError('Choose a category.');
        const same = it.basePaise === null ? !cur?.active : cur?.active && cur.base === it.basePaise && cur.mode === it.carry;
        return same ? [] : [{ c, it, was: cur?.active ? cur : null }];
      });
      const total = (a: Area) => list.filter((it) => it.basePaise !== null && cats.get(it.categoryId)?.type === a).reduce((s, it) => s + it.basePaise!, 0);
      const hidden = [...Object.entries(vals)].map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`);
      return void page(res, 'Review budget', html`${!changes.length && !start ? banner('warn', 'Nothing has changed.') : ''}
<p class="hint2">${start ? `The budget starts in ${label(start)}.` : ''} Changes apply from ${label(effective)}. Earlier months keep what they had.</p>
${changes.length ? group(changes.map(({ c, it, was }) => html`<div class="lrow"><div class="top"><span class="t1">${c.name}</span><span class="num">${it.basePaise === null ? 'Stopped' : formatPaise(it.basePaise)}</span></div>
<div class="t2">${AREA_NAME[c.type]} · ${it.basePaise === null ? `was ${formatPaise(was!.base)}` : `${CARRY_NAME[it.carry]}${was ? ` · was ${formatPaise(was.base)}` : ' · new'}`}</div></div>`)) : ''}
<h2>Monthly total after saving</h2>${group([...AREAS.map((a) => html`<div class="kv"><span>${AREA_NAME[a]}</span><b class="num">${formatPaise(total(a))}</b></div>`), html`<div class="kv"><span>All areas</span><b class="num">${formatPaise(AREAS.reduce((s, a) => s + total(a), 0))}</b></div>`])}
<p class="hint2">Totals are for the categories on the form.</p>
<form method="post" action="/budgets/settings">${hidden}<div class="actions"><button class="btn sec" name="step" value="edit">Back to edit</button><button class="btn" name="step" value="save">Save budget</button></div></form>`,
        { back: { href: '/budgets/settings', label: 'Manage budget' }, form: true });
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      await settingsPage(res, vals, e.message);
    }
  });

  app.get('/budgets/disable', needAdmin, async (_req, res) => {
    const st = await budgetStatus(pool);
    if (!st.on) return void res.redirect('/budgets/settings');
    const sched = st.start! > st.cur; // scheduled: it has not started, so it can be cancelled
    page(res, sched ? 'Cancel the scheduled budget' : 'Switch the budget off', html`<section class="sect"><p>${sched
      ? `The budget is set to start in ${label(st.start!)}. Cancelling removes the schedule and the amounts you typed for it. No entries, balances or earlier budgets change. You can set it up again at any time.`
      : `The budget will stop after ${label(st.cur)}. Past months stay as they are. If you switch it on again later it starts fresh, with nothing carried over.`}</p></section>
<form method="post" action="/budgets/disable"><input type="hidden" name="rev" value="${(await lastChange(pool)) ?? ''}"><div class="actions"><a class="btn sec" href="/budgets/settings">Keep the budget</a><button class="btn danger">${sched ? 'Cancel scheduled budget' : 'Switch off'}</button></div></form>`,
      { back: { href: '/budgets/settings', label: 'Manage budget' }, form: true });
  });
  app.post('/budgets/disable', needAdmin, async (req, res) => {
    try {
      const st = await budgetStatus(pool), rev = String(req.body.rev ?? '') || null;
      if (st.on && st.start! > st.cur) { await cancelScheduledBudget(pool, res.locals.me, rev); flash(res, 'ok', 'The scheduled budget is cancelled.'); }
      else { await disableBudget(pool, res.locals.me, rev); flash(res, 'ok', 'The budget is off after this month.'); }
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      flash(res, 'err', e.message);
    }
    res.redirect('/budgets');
  });
}
