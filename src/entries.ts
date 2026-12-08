import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { checkToken } from './csrf.ts';
import type { Express, Response } from 'express';
import type { RequestHandler } from 'express';
import { inFamily } from './db.ts';
import type { Db } from './db.ts';
import { addEntry, canAdd, canSee, canViewEntry, myAccounts, UserError, voidEntry } from './ledger.ts';
import type { Actor, NewEntry } from './ledger.ts';
import { formatDate, formatPaise, parseRupees } from './money.ts';
import { today } from './people.ts';
import { INV_MINE, LOAN_MINE } from './ledger.ts';
import { budgetLine, entryBudgetHtml } from './budget_screens.ts';
import { COUNTED, LINES } from './budgets.ts';
import { banner, catIcon, empty, field, group, html, icon, Raw, seg } from './views.ts';
import type { Ui2 } from './views.ts';

type Ctx = {
  pool: Db;
  page: (res: Response, title: string, body: Raw, ui2?: Ui2) => unknown;
  flash: (res: Response, kind: 'ok' | 'err', msg: string) => unknown;
  bad: (res: Response, back: string, msg: string) => void;
  needLogin: RequestHandler;
  receiptsDir: string;
};
const TYPES = ['expense', 'income', 'transfer', 'investment', 'loan'] as const;
const LABEL = { expense: 'Expense', income: 'Income', transfer: 'Transfer', investment: 'Invest', loan: 'Loan' } as const;
const sel = (a: boolean) => new Raw(a ? 'selected' : '');

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;
/** Real file type from the first bytes, never from the name the browser claims. */
function sniff(b: Buffer): keyof typeof MIME | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}
/** Refreshes the budget block when the category, loan, kind of entry or date changes. Without scripts the "Update budget" button does the same with a page reload. */
const BIND_JS = `<script>(function(){var f=document.querySelector('form[action="/add"]'),b=document.getElementById('bind');if(!f||!b||!window.fetch)return;var q=0;
function u(){var e=f.elements,p=new URLSearchParams({type:e.type.value,category:e.category?e.category.value:'',loan:e.loan?e.loan.value:'',inv:e.investment?e.investment.value:'',sub:e.subtype?e.subtype.value:'',date:e.date.value}),n=++q;
fetch('/budgets/hint?'+p).then(function(r){return r.ok?r.text():''}).then(function(t){if(n===q)b.innerHTML=t}).catch(function(){})}
['category','loan','investment','subtype','date'].forEach(function(n){var x=f.elements[n];if(x)x.addEventListener('change',u)})})()</script>`;
const MAX_RECEIPT = 2 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_RECEIPT, files: 1 } }).single('receipt');

export function registerEntries(app: Express, { pool, page, flash, bad, needLogin, receiptsDir }: Ctx) {
  // ---------- add ----------
  app.get('/add', needLogin, async (req, res) => {
    const me: Actor = res.locals.me;
    const type = (TYPES as readonly string[]).includes(String(req.query.type)) ? String(req.query.type) as (typeof TYPES)[number] : 'expense';
    const accs = (await myAccounts(pool, me)).filter((a) => a.status === 'active' && canAdd(a.role) && ((type !== 'income' && type !== 'investment' && type !== 'loan') || a.kind !== 'wallet'));
    if (!accs.length) return page(res, 'Add entry', empty('You have no account to add entries to.', 'Ask the owner for access.'), { back: { href: '/entries', label: 'Entries' }, form: true });
    const last = /^[0-9a-f-]{36}$/.test(String(req.headers.cookie?.match(/lastacc=([^;]+)/)?.[1])) ? req.headers.cookie!.match(/lastacc=([^;]+)/)![1] : '';
    const cats = type === 'transfer' || type === 'loan' ? [] : (await pool.query('select id, name from categories where type = $1 and active order by name', [type])).rows;
    const invs = type !== 'investment' ? [] : (await pool.query(`select i.id, i.name from investments i where $1::text is null and i.status = 'active' and ${INV_MINE} order by i.name`, [null, me.isAdmin, me.memberId])).rows;
    const loans = type !== 'loan' ? [] : (await pool.query(`select l.id, l.counterparty, l.direction from loans l where $1::text is null and l.status = 'active' and ${LOAN_MINE} order by l.counterparty`, [null, me.isAdmin, me.memberId])).rows;
    const wantLoan = String(req.query.loan ?? '');
    const wantInv = String(req.query.inv ?? req.query.investment ?? '');
    const wantCat = String(req.query.category ?? ''), wantSub = String(req.query.subtype ?? req.query.sub ?? ''), wantDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date)) ? String(req.query.date) : today();
    const wantAcc = String(req.query.account ?? '');
    const first = { category: wantCat || cats[0]?.id || '', loan: wantLoan || loans[0]?.id || '', inv: wantInv || invs[0]?.id || '' };
    const budget = await entryBudgetHtml(pool, me, { type, sub: wantSub, category: first.category, loan: first.loan, inv: first.inv, date: wantDate }); // what the page shows without scripts; the script refreshes it on change
    const bindDiv = html`<div id="bind" aria-live="polite">${budget}</div>`;
    const members = me.isAdmin && type === 'expense' ? (await pool.query('select id, name from members where active order by name')).rows : [];
    const want = String(req.query.to ?? '');
    const opts = (isTo = false) => accs.map((a, i) => html`<option value="${a.id}" ${sel(isTo ? (accs.some((x) => x.id === want) ? a.id === want : i === 1) : a.id === (wantAcc || last))}>${a.name}</option>`);
    const sl = (id: string, label: string, control: Raw, o: { optional?: boolean; help?: string } = {}) => field({ id, label, ...o }, control);
    page(res, 'Add entry', html`${seg(TYPES.map((t) => ({ href: `/add?type=${t}`, label: LABEL[t], on: t === type })), 'Entry type')}
<form method="post" action="/add" enctype="multipart/form-data"><input type="hidden" name="type" value="${type}"><input type="hidden" name="client_id" value="${randomUUID()}">
<section class="sect">${sl('amount', 'Amount (₹)', html`<div class="amtbox"><span class="cur" aria-hidden="true">₹</span><input id="amount" class="amt" name="amount" inputmode="decimal" placeholder="0" required autofocus autocomplete="off" value="${String(req.query.amount ?? '').slice(0, 20)}"></div>`)}
${type === 'transfer'
    ? html`${sl('account', 'From', html`<select id="account" name="account">${opts()}</select>`)}${sl('to', 'To', html`<select id="to" name="to">${opts(true)}</select>`)}`
    : html`${type === 'investment' ? (invs.length
      ? html`${sl('investment', 'Investment', html`<select id="investment" name="investment">${invs.map((i) => html`<option value="${i.id}" ${sel(i.id === wantInv)}>${i.name}</option>`)}</select>`)}
${sl('subtype', 'What happened', html`<select id="subtype" name="subtype"><option value="put_in">Put in (money leaves the account)</option><option value="take_out" ${sel(wantSub === 'take_out')}>Take out (maturity, interest, dividend)</option></select>`)}`
      : banner('warn', html`No investment yet. <a href="/investments/new">Add one first</a>.`)) : ''}${type === 'loan' ? (loans.length
      ? html`${sl('loan', 'Loan', html`<select id="loan" name="loan">${loans.map((l) => html`<option value="${l.id}" ${sel(l.id === wantLoan)}>${l.counterparty} (${l.direction === 'taken' ? 'you owe' : 'owes you'})</option>`)}</select>`)}
${sl('subtype', 'What happened', html`<select id="subtype" name="subtype"><option value="disburse">Loan money (received or given out)</option><option value="repayment" ${sel(wantSub === 'repayment')}>Repayment</option></select>`)}
${sl('interest', 'Interest part (₹)', html`<input id="interest" name="interest" inputmode="decimal" autocomplete="off" value="${String(req.query.interest ?? '').slice(0, 20)}">`, { optional: true, help: 'Repayments only. The part of the amount above that is interest. The rest reduces the loan. Leave blank for principal only.' })}${bindDiv}`
      : banner('warn', html`No loan yet. <a href="/loans/new">Add one first</a>.`)) : ''}${sl('account', type === 'income' ? 'Into account' : type === 'investment' || type === 'loan' ? 'Account' : 'Paid from', html`<select id="account" name="account">${opts()}</select>`)}
${type === 'loan' ? '' : sl('category', 'Category', html`<select id="category" name="category">${cats.map((c) => html`<option value="${c.id}" ${sel(c.id === wantCat)}>${c.name}</option>`)}</select>`)}${type === 'income' || type === 'loan' ? '' : bindDiv}`}
${members.length ? sl('member', 'Spent by', html`<select id="member" name="member">${members.map((m) => html`<option value="${m.id}" ${sel(m.id === me.memberId)}>${m.name}</option>`)}</select>`, { help: "Wallet spends are always recorded for the wallet's owner." }) : ''}
${sl('date', 'Date', html`<input id="date" name="date" type="date" value="${wantDate}" required>`)}
${sl('note', 'Note', html`<input id="note" name="note" maxlength="200" value="${String(req.query.note ?? '').slice(0, 200)}">`, { optional: true })}
${sl('receipt', 'Receipt photo', html`<input id="receipt" name="receipt" type="file" accept="image/*">`, { optional: true, help: 'JPEG, PNG or WebP, up to 2 MB.' })}</section>
${new Raw(`<script>document.querySelector('[name=receipt]').onchange=async function(){var f=this.files[0];if(!f||!f.type.startsWith('image/'))return;var b=await createImageBitmap(f),k=Math.min(1,1600/Math.max(b.width,b.height)),c=document.createElement('canvas');c.width=b.width*k;c.height=b.height*k;c.getContext('2d').drawImage(b,0,0,c.width,c.height);c.toBlob(function(x){var d=new DataTransfer();d.items.add(new File([x],'receipt.jpg',{type:'image/jpeg'}));this.files=d.files}.bind(this),'image/jpeg',.7)}</script>`)}
${type === 'transfer' || type === 'income' ? '' : html`<noscript><p><button class="btn sec" formmethod="get" formaction="/add" formnovalidate>Update budget</button></p></noscript>${new Raw(BIND_JS)}`}
<div class="actions"><a class="btn sec" href="/entries">Cancel</a><button class="btn">Save</button></div></form>`, { back: { href: '/entries', label: 'Entries' }, form: true });
  });

  app.post('/add', needLogin, (req, res, next) =>
    upload(req, res, (err) => (err ? bad(res, '/add', err.code === 'LIMIT_FILE_SIZE' ? 'Photo is too large (max 2 MB).' : 'Could not read the upload.') : checkToken(req, res, () => inFamily(res.locals.me.familyId, next)))), // the upload stream drops the request's family, so set it again
  async (req, res) => {
    const b = req.body;
    const type = String(b.type);
    const back = `/add?type=${encodeURIComponent(type)}`;
    if (!(TYPES as readonly string[]).includes(type)) return bad(res, '/add', 'Unknown entry type.');
    const amount = parseRupees(String(b.amount ?? ''));
    if (amount === null || amount <= 0) return bad(res, back, 'Enter an amount like 450 or 1,250.50.');
    const interest = type === 'loan' && b.subtype === 'repayment' && String(b.interest ?? '').trim() ? parseRupees(String(b.interest)) : 0;
    if (interest === null || interest < 0) return bad(res, back, 'Enter the interest like 450 or 1,250.50, or leave it blank.');
    const entry: NewEntry = {
      interestPaise: interest,
      type: type as NewEntry['type'], date: String(b.date ?? ''), amountPaise: amount, accountId: String(b.account ?? ''),
      toAccountId: String(b.to ?? ''), investmentId: String(b.investment ?? ''), loanId: String(b.loan ?? ''),
      subtype: type === 'loan' ? (b.subtype === 'repayment' ? 'repayment' : 'disburse') : b.subtype === 'take_out' ? 'take_out' : 'put_in', categoryId: String(b.category ?? ''), memberId: b.member ? String(b.member) : undefined,
      note: String(b.note ?? ''), clientId: String(b.client_id ?? ''),
    };
    let saved: string | null = null;
    if (req.file) {
      const kind = sniff(req.file.buffer);
      if (!kind) return bad(res, back, 'The photo must be a JPEG, PNG or WebP image.');
      saved = `${randomUUID()}.${kind}`;
      await mkdir(receiptsDir, { recursive: true });
      await writeFile(path.join(receiptsDir, saved), req.file.buffer);
      entry.receiptPath = saved;
    }
    try {
      const r = await addEntry(pool, res.locals.me, entry);
      if (saved && r.duplicate) await unlink(path.join(receiptsDir, saved)).catch(() => {}); // double tap: keep the first photo only
      res.cookie('lastacc', entry.accountId, { httpOnly: true, sameSite: 'lax', secure: !!req.app.locals.secure, maxAge: 365 * 86400_000 });
      let note = ''; // the budget line for this entry's month; the entry is already saved, so a failure here changes nothing
      if (!r.duplicate) {
        const l = await budgetLine(pool, res.locals.me, { type: entry.type, sub: entry.subtype, category: entry.categoryId, loan: entry.loanId, inv: entry.investmentId, date: entry.date }).catch(() => null);
        if (l && !('noCategory' in l) && l.budgeted) note = `${l.name}: ${l.remaining >= 0 ? `${formatPaise(l.remaining)} left of ${formatPaise(l.effective)}` : `over budget by ${formatPaise(-l.remaining)}`} for ${l.month.split('-').reverse().join('/')}.`;
      }
      flash(res, 'ok', r.duplicate ? 'Already saved.' : ['Saved.', ...r.warnings, note].filter(Boolean).join(' '));
      res.redirect('/entries');
    } catch (e) {
      if (saved) await unlink(path.join(receiptsDir, saved)).catch(() => {});
      if (!(e instanceof UserError)) throw e;
      bad(res, back, e.message);
    }
  });

  app.get('/receipts/:id', needLogin, async (req, res) => {
    const id = String(req.params.id);
    const file = (await pool.query('select receipt_path from transactions where id = $1', [id]).catch(() => null))?.rows[0]?.receipt_path;
    if (!file || !(await canViewEntry(pool, res.locals.me, id))) return void res.status(404).send('Not found');
    res.set({ 'Content-Type': MIME[path.extname(file).slice(1) as keyof typeof MIME], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600' });
    res.sendFile(path.resolve(receiptsDir, path.basename(file)));
  });

  // ---------- list ----------
  app.get('/entries', needLogin, async (req, res) => {
    const me: Actor = res.locals.me;
    const month = /^\d{4}-\d\d$/.test(String(req.query.month)) ? String(req.query.month) : today().slice(0, 7);
    const accs = await myAccounts(pool, me);
    const role = new Map(accs.map((a) => [a.id, a.role]));
    const account = role.has(String(req.query.account)) ? String(req.query.account) : null;
    // Drill-down from the Budget page: only entries the budget counts, for one area (or all) and optionally one category. Same rule text as the budget itself.
    const bq = String(req.query.budget ?? '');
    const budget = bq === 'all' || bq === 'expense' || bq === 'investment' || bq === 'loan' ? bq : null;
    const cq = String(req.query.category ?? '');
    const bcat = budget && (cq === 'none' || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cq)) ? cq : null;
    // A filter that was asked for but cannot be honoured (no access to that account, unknown budget area or category) returns nothing, never the viewer's whole list.
    const badFilter = (!!req.query.account && !account) || (!!bq && !budget) || (!!budget && !!cq && !bcat);
    const bcatName = bcat && bcat !== 'none' ? (await pool.query('select name from categories where id = $1', [bcat])).rows[0]?.name ?? null : null;
    const rows = badFilter ? [] : (await pool.query(
      `select t.id, t.type, t.txn_date d, t.amount_paise amt, t.note, t.voided_at, t.created_by, c.name cat, c.icon cat_icon, m.name who, (select name from investments where id = t.investment_id) inv, (select counterparty from loans where id = t.loan_id) loan, t.subtype, t.receipt_path is not null has_receipt,
              (select json_agg(json_build_object('id', e.account_id, 'name', a.name, 'amt', e.amount_paise) order by e.amount_paise)
                 from ledger_entries e join accounts a on a.id = e.account_id where e.transaction_id = t.id) lines
         from transactions t join members m on m.id = t.member_id left join categories c on c.id = t.category_id left join loans l on l.id = t.loan_id left join investments iv on iv.id = t.investment_id
        where to_char(t.txn_date, 'YYYY-MM') = $1 and ($2 or t.voided_at is null)
          and ($5::text is null or (${COUNTED} and exists (select 1 from ${LINES} x where x.amt > 0 and ($5 = 'all' or x.area = $5)
               and ($6::text is null or ($6 = 'none' and x.cat is null) or x.cat::text = $6))))
          and ($2 or t.created_by = $3 or exists (select 1 from ledger_entries e join accounts a on a.id = e.account_id
                 left join account_access ac on ac.account_id = a.id and ac.member_id = $3
                where e.transaction_id = t.id and (a.member_id = $3 or ac.role = 'view')))
          and ($4::uuid is null or exists (select 1 from ledger_entries e where e.transaction_id = t.id and e.account_id = $4))
        order by t.txn_date desc, t.created_at desc limit 301`,
      [month, me.isAdmin, me.memberId, account, budget, bcat],
    )).rows;
    const more = rows.length > 300; // never let a long list quietly disagree with a budget figure
    if (more) rows.length = 300;
    const canVoid = (r: (typeof rows)[number]) =>
      !r.voided_at && (me.isAdmin || (r.created_by === me.memberId && r.lines.every((l: { id: string }) => ['own', 'add_own_edit'].includes(role.get(l.id) ?? ''))));
    const canAddAny = accs.some((a) => a.status === 'active' && canAdd(a.role));
    const AREA = { all: 'All areas', expense: 'Expenses', investment: 'Investments', loan: 'Loan repayments' } as const;
    const backUi: Ui2 = budget ? { back: { href: `/budgets?month=${month}${budget === 'all' ? '' : `&area=${budget}`}`, label: 'Budget' } } : { action: { href: '/add', label: 'Add entry' } };
    page(res, 'Entries', html`${budget ? html`<p class="hint2">Showing entries the budget counts: ${AREA[budget]}${bcat ? ` · ${bcat === 'none' ? 'no category' : bcatName ?? 'category'}` : ''}. <a href="/entries?month=${month}${account ? `&account=${account}` : ''}">Show all entries</a></p>` : ''}<form class="filters" method="get" action="/entries">
${budget ? html`<input type="hidden" name="budget" value="${budget}">` : ''}${bcat ? html`<input type="hidden" name="category" value="${bcat}">` : ''}<div class="f"><label class="sr" for="fm">Month</label><input id="fm" type="month" name="month" value="${month}" onchange="this.form.submit()"></div>
<div class="f"><label class="sr" for="fa">Account</label><select id="fa" name="account" onchange="this.form.submit()"><option value="">All accounts</option>${accs.filter((a) => canSee(a.role)).map((a) => html`<option value="${a.id}" ${sel(a.id === account)}>${a.name}</option>`)}</select></div><noscript><button class="btn sec">Show</button></noscript></form>
${rows.length ? group(rows.map((r) => {
      const L = r.lines as { name: string; amt: number }[];
      const sign = r.type === 'income' || ((r.type === 'investment' || r.type === 'loan') && L[0]!.amt > 0) ? '+' : r.type === 'expense' || r.type === 'investment' || r.type === 'loan' ? '-' : '';
      const where = r.type === 'transfer' ? `${L[0]!.name} → ${L[1]!.name}` : L[0]!.name;
      const title = r.type === 'transfer' ? 'Transfer' : r.type === 'loan' ? (r.subtype === 'repayment' ? 'Loan repayment' : 'Loan money') : r.cat;
      return html`<div class="lrow ent ${r.voided_at ? 'voided' : ''}"><div class="top"><div class="lead">${r.type === 'transfer' ? icon('transfer') : catIcon({ icon: r.cat_icon, type: r.type })}<div class="who2"><span class="t1">${title}</span>${r.inv || r.loan ? html` <span class="tag">${r.inv ?? r.loan}</span>` : ''}</div></div>
<span class="num ${r.type === 'income' ? 'pos' : r.type === 'expense' ? 'neg' : ''}">${sign}${formatPaise(r.amt)}</span></div>
<div class="t2">${formatDate(r.d)} · ${where}${r.type === 'expense' ? ` · ${r.who}` : ''}${r.note ? ` · ${r.note}` : ''}</div>
${r.voided_at || r.has_receipt || canVoid(r) ? html`<div class="eacts">${r.voided_at ? html`<span class="tag sm g">Voided</span>` : ''}${r.has_receipt ? html`<a class="btn sec sm" href="/receipts/${r.id}" target="_blank">${icon('paperclip')}Receipt</a>` : ''}
${canVoid(r) ? html`<form class="inline" method="post" action="/entries/${r.id}/void" onsubmit="return confirm('Void this entry? It will stop counting in balances.')"><input type="hidden" name="month" value="${month}"><button class="btn danger sm">${icon('ban')}Void entry</button></form>` : ''}</div>` : ''}</div>`;
    })) : account || budget || badFilter ? empty('No entries match this filter', 'Try another month or account.') : empty('No entries this month.', undefined, canAddAny ? { href: '/add', label: 'Add entry' } : undefined)}${more ? html`<p class="hint2">Showing the latest 300 entries. Choose an account or a shorter list to see the rest.</p>` : ''}`, backUi);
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
