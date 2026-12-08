// node shots.mjs <outdir>. Needs the app from seed-and-serve.ts on :3199 and playwright-core on NODE_PATH. Synthetic data only.
// Every screen of Phases 2 to 5 (and the small changes of the hardening pass) at 7 widths, with the in-page measurements of measure.mjs.
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { MEASURE } from './measure.mjs';
const out = process.argv[2] ?? '.'; mkdirSync(out, { recursive: true });
const B = 'http://localhost:3199';
const sizes = (process.env.SIZES ?? '320,360,390,414,768,1024,1280').split(',').map(Number);
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const id = await (await fetch(`${B}/__ids`)).json();
const T = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10), M = T.slice(0, 7), Y = M.slice(0, 4), MO = M.slice(5);
const dmy = (d) => `${String(d).padStart(2, '0')}/${MO}/${Y}`;
export const csvFixture = () => Buffer.from(['Date,Description,Debit,Credit,Reference,Category',
  `${dmy(3)},Electricity bill,1850.00,,E-1,`,                 // same reference as an imported entry: Already imported
  `${dmy(4)},Interest credit,,125.50,,Interest`,               // same date, amount and description, no reference: Likely duplicate
  `${dmy(2)},Supermarket,4200.00,,,Groceries`,                 // only date and amount match a typed entry: ticked, with a check note
  `${dmy(8)},Mobile recharge,399.00,,R-77,Not a category I have`, // needs a category
  `${dmy(8)},Cash deposit,,5000.00,R-78,`,                      // money in, needs a category
  `${dmy(9)},Kumaraswamy-Venkatachalapathy Cooperative Credit Society Limited standing instruction for the quarterly premium,99999.99,,R-79,Groceries`, // long text
  `32/${MO}/${Y},Bad date,10.00,,R-80,`].join('\r\n') + '\r\n');
const noRequired = (p) => p.evaluate(() => { document.querySelectorAll('[required]').forEach((e) => e.removeAttribute('required')); document.querySelectorAll('form').forEach((f) => f.setAttribute('novalidate', '')); });
const submit = (p, sel = 'form .actions .btn:not(.sec), main form button.btn:not(.sec):not(.danger)') => Promise.all([p.waitForLoadState(), p.click(sel)]);
const upload = (name, buf = csvFixture()) => async (p) => { await p.setInputFiles('#file', { name, mimeType: 'text/csv', buffer: buf }); await submit(p); };
const shots = [
  // Phase 2: Home loan overview, loans with interest, facilities
  { name: 'p2-01-home-loan-overview', who: 'owner', path: '/' }, { name: 'p2-02-home-previous-month', who: 'owner', path: `/?month=${new Date(Date.UTC(+Y, +MO - 2, 1)).toISOString().slice(0, 7)}` },
  { name: 'p2-03-home-member', who: 'member', path: '/' }, { name: 'p2-04-home-empty-family', who: 'none', path: '/' },
  { name: 'p2-05-loan-detail-interest', who: 'owner', path: `/loans/${id.home}` }, { name: 'p2-06-loan-given-interest-received', who: 'owner', path: `/loans/${id.friend}` }, { name: 'p2-07-loan-long-name-large-inr', who: 'owner', path: `/loans/${id.long}` },
  { name: 'p2-08-repayment-form', who: 'owner', path: `/add?type=loan&loan=${id.home}&sub=repayment` },
  { name: 'p2-09-repayment-form-error', who: 'owner', path: `/add?type=loan&loan=${id.home}&sub=repayment`, act: async (p) => { await noRequired(p); await p.fill('#amount', '1000'); await p.fill('#interest', '5000').catch(() => {}); await submit(p, 'form button.btn:not(.sec)'); } },
  { name: 'p2-10-facilities-list', who: 'owner', path: '/facilities' }, { name: 'p2-11-facilities-empty', who: 'none', path: '/facilities' },
  { name: 'p2-12-facility-detail', who: 'owner', path: `/facilities/${id.fac_axis}` }, { name: 'p2-13-facility-confirm-open', who: 'owner', path: `/facilities/${id.fac_axis}`, act: async (p) => { await p.locator('details.acc > summary').first().click().catch(() => {}); } },
  { name: 'p2-14-facility-day-by-day', who: 'owner', path: `/facilities/${id.fac_axis}/days?period=2026-10-01` }, { name: 'p2-15-facility-over-limit-long-name', who: 'owner', path: `/facilities/${id.fac_custom}` }, { name: 'p2-16-facility-day-by-day-custom', who: 'owner', path: `/facilities/${id.fac_custom}/days?period=2026-07-01` },
  { name: 'p2-17-facility-new', who: 'owner', path: '/facilities/new' }, { name: 'p2-18-facility-new-error', who: 'owner', path: '/facilities/new', act: async (p) => { await noRequired(p); await submit(p); } },
  { name: 'p2-19-facility-edit', who: 'owner', path: `/facilities/${id.fac_axis}/edit` },
  // Phase 3: insurance
  { name: 'p3-01-insurance-list', who: 'owner', path: '/insurance' }, { name: 'p3-02-insurance-empty', who: 'none', path: '/insurance' }, { name: 'p3-03-insurance-member', who: 'member', path: '/insurance' },
  { name: 'p3-04-policy-health-due', who: 'owner', path: `/insurance/${id.pol_star}` }, { name: 'p3-05-policy-savings-split', who: 'owner', path: `/insurance/${id.pol_lic}` }, { name: 'p3-06-policy-term-claim', who: 'owner', path: `/insurance/${id.pol_term}` },
  { name: 'p3-07-policy-long-name-large-inr', who: 'owner', path: `/insurance/${id.pol_long}` }, { name: 'p3-08-policy-lapsed', who: 'owner', path: `/insurance/${id.pol_lapsed}` }, { name: 'p3-09-policy-member-restricted', who: 'member', path: `/insurance/${id.pol_star}` },
  { name: 'p3-10-policy-new', who: 'owner', path: '/insurance/new' }, { name: 'p3-11-policy-new-error', who: 'owner', path: '/insurance/new', act: async (p) => { await noRequired(p); await submit(p); } }, { name: 'p3-12-policy-edit', who: 'owner', path: `/insurance/${id.pol_star}/edit` },
  // Phase 4: statement export, import
  { name: 'p4-01-statement-bank', who: 'owner', path: `/accounts/${id.bank}/statement` }, { name: 'p4-02-statement-wallet', who: 'owner', path: `/accounts/${id.wallet}/statement` }, { name: 'p4-03-statement-credit', who: 'owner', path: `/accounts/${id.axisAcc}/statement` },
  { name: 'p4-04-statement-error', who: 'owner', path: `/accounts/${id.bank}/statement/download?range=custom&format=csv&from=2026-12-31&to=2026-01-01`, act: async () => {} },
  { name: 'p4-05-statement-member-refused', who: 'member', path: `/accounts/${id.bank}/statement` }, { name: 'p4-06-account-wallet-link', who: 'owner', path: `/accounts/${id.wallet}` }, { name: 'p4-07-account-bank-actions-long-name', who: 'owner', path: `/accounts/${id.longBank}` },
  { name: 'p4-08-wallets-owner-statement-link', who: 'owner', path: '/wallets' }, { name: 'p4-09-wallets-member', who: 'member', path: '/wallets' },
  { name: 'p4-10-import-upload', who: 'owner', path: `/accounts/${id.bank}/import` }, { name: 'p4-11-import-upload-error', who: 'owner', path: `/accounts/${id.bank}/import`, act: async (p) => { await noRequired(p); await submit(p); } },
  { name: 'p4-12-import-preview-tiers-and-categories', who: 'owner', path: `/accounts/${id.bank}/import`, act: upload('statement.csv') },
  { name: 'p4-13-import-match-columns', who: 'owner', path: `/accounts/${id.bank}/import`, act: upload('odd.csv', Buffer.from('When,What,How much\r\n01/01/2026,x,5\r\n')) },
  { name: 'p4-14-imports-list', who: 'owner', path: '/imports' }, { name: 'p4-15-imports-empty', who: 'none', path: '/imports' },
  { name: 'p4-16-import-batch-detail', who: 'owner', path: '/imports', act: async (p) => { await Promise.all([p.waitForLoadState(), p.click('a.lrow')]); } },
  { name: 'p4-17-import-credit-account', who: 'owner', path: `/accounts/${id.axisAcc}/import` },
  // Phase 5: migration
  { name: 'p5-01-migration-home', who: 'owner', path: '/migration' }, { name: 'p5-02-migration-member-refused', who: 'member', path: '/migration' }, { name: 'p5-03-migration-single-family', who: 'none', path: '/migration' },
  { name: 'p5-04-migration-export-error', who: 'owner', path: '/migration', act: async (p) => { await noRequired(p); await p.fill('#passphrase', 'short'); await p.fill('#passphrase2', 'different'); await p.fill('#password', 'x'); await Promise.all([p.waitForLoadState(), p.click('text=Download encrypted package')]); } },
  { name: 'p5-05-migration-import-wrong-passphrase', who: 'owner', path: '/migration', act: async (p) => { await noRequired(p); await p.setInputFiles('#package', { name: 'x.vpmig', mimeType: 'application/octet-stream', buffer: Buffer.from('not a package') }); await p.fill('#ipass', 'whatever passphrase'); await Promise.all([p.waitForLoadState(), p.click('text=Check the package')]); } },
  // wording change of the pass
  { name: 'h-01-budget-total-commitments', who: 'owner', path: '/budgets' },
  // follow-ups: balance check in the import preview, facility reminder
  { name: 'h-02-import-preview-balance-check', who: 'owner', path: `/accounts/${id.bank}/import`, act: upload('with-balance.csv', Buffer.from(['Date,Description,Debit,Credit,Reference,Balance', `${dmy(5)},Rent,1000.00,,B-1,9000.00`, `${dmy(6)},Pay,,2500.00,B-2,11500.00`, `${dmy(7)},Shop,300.00,,B-3,11250.00`].join('\r\n') + '\r\n')) },
  { name: 'h-03-import-preview-balance-credit', who: 'owner', path: `/accounts/${id.axisAcc}/import`, act: upload('cc.csv', Buffer.from(['Date,Description,Debit,Credit,Reference,Balance', `${dmy(5)},Fuel,500.00,,C-1,500.00`].join('\r\n') + '\r\n')) },
  { name: 'h-04-facility-reminder', who: 'owner', path: `/facilities/${id.fac_custom}`, act: async (p) => { const b = p.getByRole('button', { name: 'Remind me before the due date' }); if (await b.count()) await Promise.all([p.waitForLoadState(), b.click()]); } },
];
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const report = [];
for (const w of sizes) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  let errs = []; // console errors and page errors: a blocked inline script or font shows up here as a Content Security Policy message
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); }); page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  for (const s of shots) {
    if (only && !only.test(s.name)) continue;
    errs = [];
    await page.goto(`${B}/__login/${s.who}`);
    await page.goto(B + s.path);
    if (s.act) await s.act(page);
    await page.screenshot({ path: `${out}/${s.name}-${w}.jpg`, fullPage: true, type: 'jpeg', quality: 72 });
    const m = await page.evaluate(MEASURE);
    report.push({ name: s.name, w, consoleErrors: errs.filter((e) => !/status of 40[34]|status of 500/.test(e)), url: page.url().replace(B, ''), status: await page.evaluate(() => document.title), ...m });
  }
  await ctx.close();
}
await browser.close();
writeFileSync(`${out}/browser-checks.json`, JSON.stringify(report, null, 1));
const f = (k) => report.filter(k), fin = (a) => a.filter((x) => Number.isFinite(x));
console.log('screenshots', report.length, '| console or CSP errors', f((r) => r.consoleErrors.length).length, '| horizontal overflow', f((r) => r.overflowX).length, '| content under nav', f((r) => r.contentEndsAboveNav === false).length,
  '| screens with a target under 44px', f((r) => r.small.length).length, '| screens with text contrast fails', f((r) => r.textFailCount).length, '| min text ratio', Math.min(...fin(report.map((r) => r.minTextRatio ?? 99))), '| min gfx', Math.min(...fin(report.map((r) => r.minGfxRatio ?? 99))));
