// Reminder Management screens (docs/REMINDERS_PLAN.md 3.8, 5.1 to 5.3). All rules live in reminders.ts; this file only reads forms and draws pages.
import { randomUUID } from 'node:crypto';
import type { Express, Request, RequestHandler, Response } from 'express';
import type { Db } from './db.ts';
import { formatDate, formatPaise, parseRupees } from './money.ts';
import { today } from './people.ts';
import { addDays, datesBetween, describe, nextDue, WINDOW_DAYS } from './recurrence.ts';
import type { Rule } from './recurrence.ts';
import { access, actOnNotification, can, createReminder, editReminder, Forbidden, listVisible, NotFound, ReminderError, rule, setSharing, setStatus, validate } from './reminders.ts';
import type { NewReminder, Row, Share } from './reminders.ts';
import { banner, chip, empty, field, group, html, icon, Raw, seg } from './views.ts';
import type { Ui2 } from './views.ts';

type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  needLogin: RequestHandler;
};
type Fields = Omit<NewReminder, 'clientId' | 'scope'>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const BACK = { href: '/reminders', label: 'Reminders' };
const PERM = { view: 'View only', edit: 'View and edit' } as const;
const FREQ_LABEL = { once: 'One-time', weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', half_yearly: 'Half-yearly', yearly: 'Yearly', custom: 'Custom' } as const;

/** Reads the schedule part of a form (also used by the live preview). Monthly takes a day and a starting month; the others a first due date. */
function readSchedule(b: Record<string, unknown>): Fields {
  const frequency = str(b.frequency) as Fields['frequency'];
  const amount = str(b.amount);
  const amountPaise = amount ? parseRupees(amount) : null;
  if (amount && amountPaise === null) throw new ReminderError('Enter the amount like 18,500 or 799.50.');
  let start = str(b.start), dayOfMonth: number | undefined;
  if (frequency === 'monthly' && str(b.day) && str(b.month)) {
    dayOfMonth = Number(b.day);
    if (!/^\d{4}-\d\d$/.test(str(b.month)) || !Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) throw new ReminderError('Enter a day from 1 to 31 and a starting month.');
    const last = new Date(Date.UTC(Number(str(b.month).slice(0, 4)), Number(str(b.month).slice(5)), 0)).getUTCDate();
    start = `${str(b.month)}-${String(Math.min(dayOfMonth, last)).padStart(2, '0')}`;
  }
  if (frequency === 'monthly' && !start) throw new ReminderError('Enter the day of the month and a starting month.');
  return { name: str(b.name), amountPaise, frequency, n: Number(b.n), unit: str(b.unit) as Fields['unit'], start, dayOfMonth, end: frequency === 'once' ? null : str(b.end) || null };
}

/** Reads who the reminder is shared with: m_<member id> ticked, p_<member id> the permission. */
function readShare(b: Record<string, unknown>): Share {
  const scope = str(b.scope);
  if (scope !== 'private' && scope !== 'all' && scope !== 'selected') throw new ReminderError('Choose who can see this reminder.');
  const members = Object.keys(b).filter((k) => k.startsWith('m_')).map((k) => k.slice(2)).map((id) => {
    if (!UUID.test(id)) throw new ReminderError('Choose active family members.');
    return { memberId: id, permission: b[`p_${id}`] === 'edit' ? 'edit' as const : 'view' as const };
  });
  return { scope, allPermission: b.all_permission === 'edit' ? 'edit' : 'view', members };
}

const plural = (n: number, w: string, many = `${w}s`) => `${n} ${n === 1 ? w : many}`;
const nextOf = (r: Row, t: string) => nextDue(rule(r), t);
const statusWord = (r: Row, t: string) => r.status === 'paused' ? 'Paused' : r.status === 'archived' ? 'Archived' : r.end_date && r.end_date < t ? 'Ended' : 'Active';
const freqShort = (r: Row) => { const f = (r as unknown as { frequency: keyof typeof FREQ_LABEL }).frequency; return f === 'custom' ? (r.interval_n === 1 ? `Every ${r.interval_unit}` : `Every ${r.interval_n} ${r.interval_unit}s`) : FREQ_LABEL[f]; };
const ord = (n: number) => { const v = n % 100; return n + (['th', 'st', 'nd', 'rd'][(v - 20) % 10] || ['th', 'st', 'nd', 'rd'][v] || 'th'); };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Compact schedule such as "Monthly · 6th"; falls back to the plain frequency label when nothing shorter can be derived. */
const schedule = (r: Row) => {
  const f = (r as unknown as { frequency: string }).frequency;
  return f === 'monthly' && r.day_of_month ? `Monthly · ${ord(r.day_of_month)}` : f === 'weekly' ? `Weekly · ${DAYS[new Date(`${r.start_date}T00:00:00Z`).getUTCDay()]}` : freqShort(r);
};
const sentence = (r: Row) => describe({ frequency: (r as unknown as { frequency: string }).frequency, n: r.interval_n, unit: r.interval_unit, start: r.start_date, dayOfMonth: r.day_of_month, end: r.end_date });

const FORM_JS = new Raw(`<script>(function(){var f=document.getElementById('rf');if(!f)return;
var seq=0,KEYS=['frequency','n','unit','start','day','month','end'];
function sync(){var v=f.elements.frequency?f.elements.frequency.value:'',s=f.elements.scope?f.elements.scope.value:'';
f.querySelectorAll('[data-f]').forEach(function(e){e.hidden=e.dataset.f.split(' ').indexOf(v)<0});
f.querySelectorAll('[data-s]').forEach(function(e){e.hidden=e.dataset.s!==s});
f.querySelectorAll('.mrow').forEach(function(r){var c=r.querySelector('input[type=checkbox]'),x=r.querySelector('select');if(c&&x)x.hidden=!c.checked});
var st=document.querySelector('label[for=start]');if(st)st.textContent=v==='once'?'Date':'First due date';
if(!f.elements.frequency)return;var q=new URLSearchParams();KEYS.forEach(function(k){if(f.elements[k])q.set(k,f.elements[k].value)});if(f.dataset.edit)q.set('edit','1');
var my=++seq;fetch('/reminders/preview?'+q).then(function(r){return r.json()}).then(function(j){if(my!==seq)return;var o=document.getElementById('pv');o.textContent='';
function p(t,c){var e=document.createElement('p');e.textContent=t;if(c)e.className=c;o.appendChild(e)}
if(j.error){p(j.error,'muted');return}p(j.sentence);p('Next dates: '+j.dates.join(' · '),'muted');if(j.overdue)p('This will create '+j.overdue+' overdue item'+(j.overdue>1?'s':'')+'.','warnt')}).catch(function(){})}
f.addEventListener('input',sync);f.addEventListener('change',sync);sync()})()</script>`);

export function registerReminders(app: Express, { pool, page, flash, needLogin }: Ctx) {
  /** Runs a handler; "not found" and "not allowed" become 404 / 403 pages, a bad form goes back with a message. */
  const h = (back: (req: Request) => string, fn: (req: Request, res: Response) => Promise<unknown>, redo?: (req: Request, res: Response) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { await fn(req, res); } catch (e) {
      if (e instanceof NotFound) return void (res.status(404), page(res, 'Not found', empty('We could not find this reminder.', undefined, { href: '/reminders', label: 'Back to reminders' }), {}));
      if (e instanceof Forbidden) return void (res.status(403), page(res, 'Not allowed', empty('You do not have permission to do this.', undefined, { href: '/reminders', label: 'Back to reminders' }), {}));
      if (!(e instanceof ReminderError)) throw e;
      if (redo) { res.locals.flash = `err:${e.message}`; return h(back, redo)(req, res, () => {}); } // show the form again with what was typed
      flash(res, 'err', e.message);
      res.redirect(back(req));
    }
  };
  const me = (res: Response) => ({ memberId: res.locals.me.memberId as string });
  const members = async (res: Response) => (await pool.query('select id, name from members where active and id <> $1 order by name', [res.locals.me.memberId])).rows as { id: string; name: string }[];

  const shareFields = (people: { id: string; name: string }[], cur: { scope: string; all_permission: string; perms: Map<string, string> }) => html`
<fieldset><legend>Who can see it</legend>
<label class="opt"><input type="radio" name="scope" value="private" ${new Raw(cur.scope === 'private' ? 'checked' : '')}> Private (only me)</label>
<label class="opt"><input type="radio" name="scope" value="all" ${new Raw(cur.scope === 'all' ? 'checked' : '')}> All family members</label>
<label class="opt"><input type="radio" name="scope" value="selected" ${new Raw(cur.scope === 'selected' ? 'checked' : '')}> Selected members</label></fieldset>
${field({ id: 'all_permission', label: 'What they can do', attr: ' data-s="all"' }, html`<select id="all_permission" name="all_permission">${Object.entries(PERM).map(([k, v]) => html`<option value="${k}" ${new Raw(cur.all_permission === k ? 'selected' : '')}>${v}</option>`)}</select>`)}
<div data-s="selected">${people.length ? html`<fieldset><legend>Choose members</legend>${people.map((p) => html`<div class="mrow"><label class="opt grow"><input type="checkbox" name="m_${p.id}" ${new Raw(cur.perms.has(p.id) ? 'checked' : '')}> <span class="nm">${p.name}</span></label>
<select name="p_${p.id}" aria-label="What ${p.name} can do">${Object.entries(PERM).map(([k, v]) => html`<option value="${k}" ${new Raw(cur.perms.get(p.id) === k ? 'selected' : '')}>${v}</option>`)}</select></div>`)}</fieldset>`
    : html`<p class="muted">There are no other active members yet.</p>`}</div>`;

  const detailsPart = (v: Record<string, string>) => html`${field({ id: 'name', label: 'Name' }, html`<input id="name" name="name" maxlength="80" required value="${v.name ?? ''}" placeholder="Car insurance renewal">`)}
${field({ id: 'amount', label: 'Expected amount (₹)', optional: true, help: 'Shown on the reminder. No money is recorded.' }, html`<input id="amount" name="amount" inputmode="decimal" autocomplete="off" value="${v.amount ?? ''}">`)}`;

  const schedulePart = (v: Record<string, string>) => html`
${field({ id: 'frequency', label: 'How often' }, html`<select id="frequency" name="frequency">${Object.entries(FREQ_LABEL).map(([k, l]) => html`<option value="${k}" ${new Raw((v.frequency ?? 'monthly') === k ? 'selected' : '')}>${l}</option>`)}</select>`)}
<div data-f="monthly">${field({ id: 'day', label: 'Day of the month (1 to 31)' }, html`<input id="day" name="day" type="number" min="1" max="31" inputmode="numeric" value="${v.day ?? ''}">`)}
${field({ id: 'month', label: 'Starting month' }, html`<input id="month" name="month" type="month" value="${v.month ?? ''}">`)}</div>
<div data-f="custom">${field({ id: 'n', label: 'Repeat every (1 to 365)' }, html`<div class="filters"><input id="n" name="n" type="number" min="1" max="365" inputmode="numeric" value="${v.n ?? '1'}">
<select name="unit" aria-label="Unit">${['day', 'week', 'month', 'year'].map((u) => html`<option value="${u}" ${new Raw(v.unit === u ? 'selected' : '')}>${u}s</option>`)}</select></div>`)}</div>
<div data-f="once weekly quarterly half_yearly yearly custom">${field({ id: 'start', label: 'First due date' }, html`<input id="start" name="start" type="date" value="${v.start ?? ''}">`)}</div>
<div data-f="weekly monthly quarterly half_yearly yearly custom">${field({ id: 'end', label: 'End date', optional: true, help: 'Leave empty to keep repeating.' }, html`<input id="end" name="end" type="date" value="${v.end ?? ''}">`)}</div>`;

  const summaryBox = html`<div class="pvbox" aria-live="polite"><b>Preview</b><div id="pv"><p class="muted">Fill in the dates to see the schedule.</p></div></div>`;
  const actions = (cancel: string) => html`<div class="actions"><a class="btn sec" href="${cancel}">Cancel</a><button class="btn">Save</button></div>`;

  // ---------- list ----------
  app.get('/reminders', needLogin, h(() => '/reminders', async (req, res) => {
    const t = today();
    const tab = ['active', 'paused', 'archived'].includes(String(req.query.status)) ? String(req.query.status) : 'active';
    const list = await listVisible(pool, me(res), tab);
    const tabs = seg([['active', 'Active'], ['paused', 'Paused'], ['archived', 'Archived']].map(([k, l]) => ({ href: `/reminders?status=${k}`, label: l!, on: tab === k })), 'Reminder lists');
    page(res, 'Reminders', html`${tabs}
${list.length ? group(list.map((r) => {
      const nd = r.status === 'active' || r.status === 'paused' ? nextOf(r, t) : null;
      const sw = statusWord(r, t);
      return html`<a class="lrow" href="/reminders/${r.id}"><div class="top"><span class="t1">${r.name}</span>${r.amount_paise ? html`<span class="num">${formatPaise(r.amount_paise)}</span>` : ''}</div>
<div class="t2">${schedule(r)} · ${r.status === 'archived' ? 'Archived' : nd ? html`Next due ${formatDate(nd)}` : 'No more dates'}</div>
<div class="tags">${chip(r.share_scope === 'private' ? 'Private' : html`Shared with ${r.shared} ${r.shared === 1 ? 'person' : 'people'}`, r.share_scope === 'private' ? 'g' : 'navy')}${sw === 'Active' ? '' : chip(sw, sw === 'Paused' ? 'warn' : 'g')}</div></a>`;
    })) : empty(tab === 'active' ? 'No reminders yet' : `No ${tab} reminders`, tab === 'active' ? 'Create your first reminder.' : undefined, tab === 'active' ? { href: '/reminders/new', label: 'New reminder' } : undefined)}`,
      { action: { href: '/reminders/new', label: 'New reminder' } });
  }));

  // ---------- preview (read only, same engine as saving) ----------
  app.get('/reminders/preview', needLogin, (req, res) => {
    try {
      const f = readSchedule({ ...req.query, name: 'x' });
      const t = today();
      const { n, unit, day } = validate(f, t, !req.query.edit); // editing an old reminder keeps its old first date
      const r: Rule = { start: f.start, dayOfMonth: day, n, unit, end: f.end };
      const dates = datesBetween(r, addDays(f.start, -1), '9999-12-31', 5).map(formatDate);
      const overdue = req.query.edit ? 0 : datesBetween(r, addDays(f.start, -1), addDays(t, -1)).length;
      res.json({ sentence: describe({ frequency: f.frequency, n, unit, start: f.start, dayOfMonth: day, end: f.end }), dates, overdue });
    } catch (e) {
      if (!(e instanceof ReminderError)) throw e;
      res.json({ error: e.message });
    }
  });

  // ---------- create ----------
  const typed = (b: Record<string, unknown>) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, str(v)]));
  const shareOf = (b: Record<string, unknown>) => ({ scope: str(b.scope) || 'private', all_permission: b.all_permission === 'edit' ? 'edit' : 'view',
    perms: new Map(Object.keys(b).filter((k) => k.startsWith('m_')).map((k) => [k.slice(2), b[`p_${k.slice(2)}`] === 'edit' ? 'edit' : 'view'] as [string, string])) });
  const newForm = async (res: Response, v: Record<string, string> = {}) => page(res, 'New reminder', html`<form method="post" action="/reminders" id="rf"><input type="hidden" name="client_id" value="${UUID.test(v.client_id ?? '') ? v.client_id : randomUUID()}">
<section class="sect"><h2>Details</h2>${detailsPart(v)}</section>
<section class="sect"><h2>Schedule</h2>${schedulePart(v)}${summaryBox}</section>
<section class="sect"><h2>Sharing</h2>${shareFields(await members(res), shareOf(v))}</section>
${actions('/reminders')}</form>${FORM_JS}`, { back: BACK, form: true });
  app.get('/reminders/new', needLogin, h(() => '/reminders', (_req, res) => newForm(res)));

  app.post('/reminders', needLogin, h(() => '/reminders/new', async (req, res) => {
    const clientId = str(req.body.client_id);
    if (!UUID.test(clientId)) throw new ReminderError('Please try again.');
    const id = await createReminder(pool, me(res), { ...readSchedule(req.body), ...readShare(req.body), clientId }, today());
    flash(res, 'ok', 'Reminder saved.');
    res.redirect(`/reminders/${id}`);
  }, (req, res) => newForm(res, typed(req.body))));

  // ---------- details ----------
  app.get('/reminders/:id', needLogin, h((req) => `/reminders`, async (req, res) => {
    const t = today();
    const id = String(req.params.id);
    const { row, role } = await access(pool, me(res), id);
    const who = (await pool.query(`select m.name, rm.permission from reminder_members rm join members m on m.id = rm.member_id where rm.reminder_id = $1 order by m.name`, [id])).rows;
    const creator = (await pool.query('select name from members where id = $1', [row.created_by])).rows[0]?.name ?? '';
    const hist = (await pool.query(
      `select o.due_date d, n.status s from reminder_occurrences o left join reminder_notifications n on n.occurrence_id = o.id and n.member_id = $2
        where o.reminder_id = $1 and o.skipped_at is null and o.due_date <= $3 order by o.due_date desc limit 10`, [id, res.locals.me.memberId, addDays(t, 15)])).rows;
    const histChip = (d: string, st: string | null) => st === 'completed' ? ['Completed', 'lt'] : st === 'cleared' ? ['Cleared', 'g'] : st !== 'pending' ? ['No notification', 'g'] : d < t ? ['Overdue', 'red'] : d === t ? ['Due today', 'navy'] : ['Upcoming', 'navy'];
    const nd = row.status === 'archived' ? null : nextOf(row, t), r = row as Row & { name: string; amount_paise: number | null };
    const sw = statusWord(row, t);
    const visible = row.share_scope === 'private' ? `Only ${row.created_by === res.locals.me.memberId ? 'you' : creator}` : row.share_scope === 'all' ? `All family members (${PERM[row.all_permission as 'view']})` : `${plural(who.length + 1, 'person', 'people')}`;
    const live = row.status !== 'archived';
    const sharedWith = row.share_scope === 'selected'
      ? html`<details class="share"><summary>Shared with ${visible}</summary>${who.map((w) => html`<div class="kv"><span class="nm">${w.name}</span><span class="muted">${PERM[w.permission as 'view']}</span></div>`)}</details>`
      : html`<div class="kv"><span>${row.share_scope === 'private' ? 'Private' : 'Shared with'}</span><span>${visible}</span></div>`;
    page(res, r.name, html`<div class="acts2">${live && can(role, 'edit') ? html`<a class="btn sec" href="/reminders/${id}/edit">${icon('edit')}Edit</a>` : ''}${live && can(role, 'sharing') ? html`<a class="btn sec" href="/reminders/${id}/sharing">${icon('members')}Sharing</a>` : ''}${live && can(role, 'status') ? html`<form method="post" action="/reminders/${id}/status"><input type="hidden" name="action" value="${row.status === 'paused' ? 'resume' : 'pause'}"><button class="btn sec">${icon(row.status === 'paused' ? 'play' : 'pause')}${row.status === 'paused' ? 'Resume' : 'Pause'}</button></form>` : ''}</div>
<div class="group"><div class="facts">${r.amount_paise ? html`<div><small>Expected amount</small><b>${formatPaise(r.amount_paise)}</b></div>` : ''}<div><small>Next due</small><b class="${r.amount_paise ? 'md' : ''}">${nd ? formatDate(nd) : row.status === 'archived' ? 'Archived' : 'No more dates'}</b></div></div>
<div class="kv"><span>Repeats</span><span>${sentence(row)}</span></div>
${row.end_date ? html`<div class="kv"><span>Ends</span><span>${formatDate(row.end_date)}</span></div>` : ''}
<div class="kv"><span>Status</span>${chip(sw, sw === 'Active' ? 'lt' : sw === 'Paused' ? 'warn' : 'g')}</div>
<div class="kv"><span>Created by</span><span>${creator}</span></div>
${sharedWith}</div>
<h2>Recent dates</h2>${hist.length ? group(hist.map((x) => { const [w, c] = histChip(x.d, x.s)!; return html`<div class="kv"><b>${formatDate(x.d)}</b>${chip(w, c as 'lt')}</div>`; })) : html`<p class="muted plain">No dates yet.</p>`}
${live && can(role, 'status') ? html`<div class="zone"><p>Archiving stops this reminder for everyone it is shared with.</p><a class="btn danger" href="/reminders/${id}/archive">${icon('archive')}Archive this reminder</a></div>` : ''}`, { back: BACK });
  }));

  // ---------- edit ----------
  const editForm = async (res: Response, id: string, over?: Record<string, string>) => {
    const { row, role } = await access(pool, me(res), id);
    if (!can(role, 'edit')) throw new Forbidden('Not allowed');
    if (row.status === 'archived') throw new ReminderError('This reminder is archived.');
    const r = row as Row & { name: string; amount_paise: number | null; frequency: string };
    const v = over ?? { name: r.name, amount: r.amount_paise ? String(r.amount_paise / 100) : '', frequency: r.frequency, day: String(r.day_of_month), month: r.start_date.slice(0, 7), n: String(r.interval_n), unit: r.interval_unit ?? 'day', start: r.start_date, end: r.end_date ?? '' };
    page(res, 'Edit reminder', html`<form method="post" action="/reminders/${id}/edit" id="rf" data-edit="1">
<section class="sect"><h2>Details</h2>${detailsPart(v)}</section>
<section class="sect"><h2>Schedule</h2>${banner('warn', 'Changes to the schedule apply from tomorrow. Earlier and today\'s dates stay as they are.')}${schedulePart(v)}${summaryBox}</section>
${actions(`/reminders/${id}`)}</form>${FORM_JS}`, { back: { href: `/reminders/${id}`, label: 'Reminder' }, form: true });
  };
  app.get('/reminders/:id/edit', needLogin, h((req) => `/reminders/${req.params.id}`, (req, res) => editForm(res, String(req.params.id))));

  app.post('/reminders/:id/edit', needLogin, h((req) => `/reminders/${req.params.id}/edit`, async (req, res) => {
    await editReminder(pool, me(res), String(req.params.id), readSchedule(req.body), today());
    flash(res, 'ok', 'Saved.');
    res.redirect(`/reminders/${req.params.id}`);
  }, (req, res) => editForm(res, String(req.params.id), typed(req.body))));

  // ---------- sharing (creator only) ----------
  app.get('/reminders/:id/sharing', needLogin, h((req) => `/reminders/${req.params.id}`, async (req, res) => {
    const id = String(req.params.id);
    const { row, role } = await access(pool, me(res), id);
    if (!can(role, 'sharing')) throw new Forbidden('Not allowed');
    if (row.status === 'archived') throw new ReminderError('This reminder is archived.');
    const perms = new Map((await pool.query('select member_id, permission from reminder_members where reminder_id = $1', [id])).rows.map((r) => [r.member_id, r.permission] as [string, string]));
    page(res, 'Sharing', html`<form method="post" action="/reminders/${id}/sharing" id="rf"><section class="sect">${shareFields(await members(res), { scope: row.share_scope, all_permission: row.all_permission, perms })}</section>
<p class="hint2">New people get dates due today or later. People you remove lose dates due today or later; their overdue dates and history stay.</p>
${actions(`/reminders/${id}`)}</form>${FORM_JS}`, { back: { href: `/reminders/${id}`, label: 'Reminder' }, form: true });
  }));

  app.post('/reminders/:id/sharing', needLogin, h((req) => `/reminders/${req.params.id}/sharing`, async (req, res) => {
    await setSharing(pool, me(res), String(req.params.id), readShare(req.body), today());
    flash(res, 'ok', 'Sharing saved.');
    res.redirect(`/reminders/${req.params.id}`);
  }));

  // ---------- pause / resume / archive ----------
  app.get('/reminders/:id/archive', needLogin, h((req) => `/reminders/${req.params.id}`, async (req, res) => {
    const id = String(req.params.id);
    const { row, role } = await access(pool, me(res), id);
    if (!can(role, 'status')) throw new Forbidden('Not allowed');
    if (row.status === 'archived') throw new ReminderError('This reminder is already archived.');
    page(res, 'Archive reminder?', html`${banner('warn', 'Archiving stops this reminder for everyone it is shared with. History is kept. This cannot be undone.')}
<div class="actions"><a class="btn sec" href="/reminders/${id}">Cancel</a><form method="post" action="/reminders/${id}/status"><input type="hidden" name="action" value="archive"><input type="hidden" name="confirm" value="yes"><button class="btn danger">Archive</button></form></div>`, { back: { href: `/reminders/${id}`, label: 'Reminder' }, form: true });
  }));

  app.post('/reminders/:id/status', needLogin, h((req) => `/reminders/${req.params.id}`, async (req, res) => {
    const id = String(req.params.id), action = str(req.body.action);
    if (action !== 'pause' && action !== 'resume' && action !== 'archive') throw new ReminderError('Choose pause, resume or archive.');
    if (action === 'archive' && str(req.body.confirm) !== 'yes') {
      await access(pool, me(res), id);
      return res.redirect(`/reminders/${id}/archive`);
    }
    await setStatus(pool, me(res), id, action, today());
    flash(res, 'ok', action === 'pause' ? 'Paused.' : action === 'resume' ? 'Resumed.' : 'Archived.');
    res.redirect(`/reminders/${id}`);
  }));

  // ---------- Notification Centre: the signed-in person's own notifications only ----------
  const dt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const when = (d: Date) => dt.format(d).replace(',', ''); // 03/12/2026 16:38
  const TABS = ['overdue', 'upcoming', 'done'] as const;
  type Tab = typeof TABS[number];
  const tabOf = (v: unknown): Tab | null => (TABS as readonly string[]).includes(String(v)) ? String(v) as Tab : null;
  
  const DOUBLE_TAP = new Raw(`<script>document.addEventListener('submit',function(e){var b=e.target.querySelector('button');if(b)setTimeout(function(){b.disabled=true},0)});window.addEventListener('pageshow',function(){document.querySelectorAll('button:disabled').forEach(function(b){b.disabled=false})})</script>`);
  const act = (id: string, what: 'complete' | 'clear' | 'undo', tab: Tab, label: string, cls = '') =>
    html`<form method="post" action="/notifications/${id}/${what}"><input type="hidden" name="tab" value="${tab}"><button class="btn ${cls}">${label}</button></form>`;

  app.get('/notifications', needLogin, h(() => '/', async (req, res) => {
    const t = today(), mid = me(res).memberId, c = res.locals.me.reminders ?? { overdue: 0, upcoming: 0 };
    const tab = tabOf(req.query.tab) ?? (c.overdue || !c.upcoming ? 'overdue' : 'upcoming');
    const tabs = seg([{ href: '/notifications?tab=overdue', label: 'Overdue', on: tab === 'overdue', count: c.overdue }, { href: '/notifications?tab=upcoming', label: 'Upcoming', on: tab === 'upcoming', count: c.upcoming },
      { href: '/notifications?tab=done', label: 'History', on: tab === 'done' }], 'Notification lists');
    const ui: Ui2 = { action: { href: '/reminders', label: 'Manage reminders', kind: 'sec' } };
    const status = (r: string) => r === 'paused' ? chip('Paused') : r === 'archived' ? chip('Archived') : '';
    const top = (x: { name: string; amount_paise: number | null }) => html`<div class="top"><span class="t1">${x.name}</span>${x.amount_paise ? html`<span class="num">${formatPaise(x.amount_paise)}</span>` : ''}</div>`;

    if (tab === 'done') {
      const list = (await pool.query(
        `select n.id, n.status, n.acted_at, o.due_date, o.skipped_at is null can_undo, r.name, r.amount_paise
           from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id join reminders r on r.id = o.reminder_id
          where n.member_id = $1 and n.status in ('completed', 'cleared') order by n.acted_at desc, n.id limit 50`, [mid])).rows;
      return void page(res, 'Notifications', html`${tabs}<p class="hint2">Showing the latest 50. Cleared means hidden from your lists only.</p>
${list.length ? group(list.map((x) => html`<div class="lrow">${top(x)}
<div class="t2">Due ${formatDate(x.due_date)}</div>
<div class="tags">${chip(x.status === 'completed' ? 'Completed' : 'Cleared', x.status === 'completed' ? 'lt' : 'g')}</div>
<p class="note">${x.status === 'completed' ? 'Completed' : 'Cleared'} on ${when(x.acted_at)}</p>
${x.can_undo ? html`<div class="racts">${act(x.id, 'undo', 'done', 'Undo', 'sec')}</div>` : ''}</div>`))
      : empty('No completed or cleared reminders yet.', 'Reminders you complete or clear will appear here.')}${DOUBLE_TAP}`, ui);
    }

    const list = (await pool.query(
      `select n.id, n.occurrence_id, o.due_date, ($2::date - o.due_date)::int days, r.name, r.amount_paise, r.status rstatus
         from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id join reminders r on r.id = o.reminder_id
        where n.member_id = $1 and n.status = 'pending' and o.skipped_at is null and o.due_date <= $3 and o.due_date ${tab === 'overdue' ? '<' : '>='} $2
        order by o.due_date, r.name, n.id`, [mid, t, addDays(t, WINDOW_DAYS)])).rows;
    // what the others who share each date did: completions only (their cleared items stay theirs)
    const theirs = list.length ? (await pool.query(
      `select n.occurrence_id, m.name, n.acted_at from reminder_notifications n join members m on m.id = n.member_id
        where n.occurrence_id = any($1::uuid[]) and n.member_id <> $2 and n.status = 'completed' order by n.acted_at`, [list.map((x) => x.occurrence_id), mid])).rows : [];
    page(res, 'Notifications', html`${tabs}<p class="hint2">Clear hides a reminder from your lists only.</p>
${list.length ? group(list.map((x) => html`<div class="lrow">${top(x)}
<div class="t2">Due ${formatDate(x.due_date)}</div>
<div class="tags">${tab === 'overdue' ? chip(`${plural(x.days, 'day')} overdue`, 'red') : chip(x.days === 0 ? 'Due today' : `In ${plural(-x.days, 'day')}`, 'navy')}${status(x.rstatus)}</div>
${theirs.filter((o) => o.occurrence_id === x.occurrence_id).map((o) => html`<p class="note">${o.name} marked this as completed on ${when(o.acted_at)}</p>`)}
<div class="racts">${act(x.id, 'complete', tab, 'Mark as completed')}${act(x.id, 'clear', tab, 'Clear', 'sec')}</div></div>`))
      : empty(tab === 'overdue' ? 'No overdue reminders.' : 'No upcoming reminders in the next 15 days.')}${DOUBLE_TAP}`, ui);
  }));

  for (const what of ['complete', 'clear', 'undo'] as const) {
    app.post(`/notifications/:id/${what}`, needLogin, h(() => '/notifications', async (req, res) => {
      const id = String(req.params.id), t = today();
      const r = await actOnNotification(pool, me(res), id, what);
      let msg = r === 'already' ? 'That was already done.' : what === 'complete' ? 'Marked as completed. You can undo it under History.' : what === 'clear' ? 'Cleared. You can undo it under History.' : 'Restored.';
      if (what === 'undo' && r === 'done') {
        const due: string = (await pool.query('select o.due_date from reminder_notifications n join reminder_occurrences o on o.id = n.occurrence_id where n.id = $1 and n.member_id = $2', [id, me(res).memberId])).rows[0].due_date;
        msg = due < t ? 'Restored to Overdue.' : due <= addDays(t, WINDOW_DAYS) ? 'Restored to Upcoming.' : `Restored. It will show under Upcoming from ${formatDate(addDays(due, -WINDOW_DAYS))}.`;
      }
      flash(res, 'ok', msg);
      res.redirect(`/notifications?tab=${tabOf(req.body.tab) ?? 'overdue'}`);
    }));
  }
}
