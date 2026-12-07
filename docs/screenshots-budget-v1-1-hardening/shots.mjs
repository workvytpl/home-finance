// node shots.mjs <outdir>. Needs the app from seed-and-serve.ts on :3199 and playwright-core on NODE_PATH. Synthetic data only.
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { MEASURE } from './measure.mjs';
const out = process.argv[2] ?? '.'; mkdirSync(out, { recursive: true });
const B = 'http://localhost:3199';
const sizes = (process.env.SIZES ?? '320,360,390,414,768,1024,1280').split(',').map(Number);
const ids = await (await fetch(`${B}/__ids`)).json();
const month = new Date().toISOString().slice(0, 7);
const open = (sel) => async (p) => { for (const el of await p.$$(sel)) await el.evaluate((n) => { n.open = true; }); };
const both = (...fs) => async (p) => { for (const f of fs) await f(p); };
const G = ['/__grant'];
const shots = [
  { name: '01-budget-default-all', who: 'owner', pre: ['/__select/owner/clear'], path: '/budgets' },
  { name: '02-selector-open-all', who: 'owner', pre: ['/__select/owner/clear'], path: '/budgets', act: open('details.asel') },
  { name: '03-selector-saved-mine', who: 'owner', pre: ['/__select/owner/mine'], path: '/budgets?area=expense', act: open('details.asel') },
  { name: '04-selector-saved-custom', who: 'owner', pre: ['/__select/owner/custom'], path: '/budgets', act: open('details.asel') },
  { name: '05-summary-expanded', who: 'owner', pre: ['/__select/owner/all'], path: '/budgets', act: open('details#acctsum') },
  { name: '06-expense-breakdown-custom', who: 'owner', pre: ['/__select/owner/custom'], path: '/budgets?area=expense', act: open('.bsel details.barea') },
  { name: '07-investment-breakdown', who: 'owner', pre: ['/__select/owner/custom'], path: '/budgets?area=investment', act: open('.bsel details.barea') },
  { name: '08-loan-breakdown', who: 'owner', pre: ['/__select/owner/custom'], path: '/budgets?area=loan', act: open('.bsel details.barea') },
  { name: '09-unbudgeted-and-overspent', who: 'owner', pre: ['/__select/owner/all'], path: '/budgets?area=expense#area-expense', act: open('.bsel details.barea') },
  { name: '10-long-name-large-inr', who: 'owner', pre: ['/__select/owner/all'], path: '/budgets?area=expense', act: both(open('details.asel'), open('.bsel details.barea'), open('details#acctsum')) },
  { name: '11-archived-account-listed', who: 'owner', pre: ['/__select/owner/all'], path: '/budgets', act: open('details.asel') },
  { name: '12-drilldown', who: 'owner', pre: ['/__select/owner/custom'], path: `/entries?month=MONTH&account=${ids.hdfc}&budget=expense&category=${ids.groceries}` },
  { name: '13-drilldown-long-name-large-inr', who: 'owner', pre: ['/__select/owner/all'], path: `/entries?month=MONTH&account=${ids.long}&budget=all` },
  { name: '14-restricted-member', who: 'member', pre: [...G, '/__select/member/clear'], path: '/budgets', act: both(open('details.asel'), open('details#acctsum')) },
  { name: '15-restricted-member-breakdown', who: 'member', pre: [...G, '/__select/member/clear'], path: '/budgets?area=expense', act: open('.bsel details.barea') },
  { name: '16-add-only-member', who: 'addonly', pre: ['/__select/addonly/clear'], path: '/budgets' },
  { name: '17-revoked-permission', who: 'member', pre: [...G, '/__select/member/hdfc', '/__revoke'], path: '/budgets', act: open('details.asel') },
  { name: '18-empty-no-spending', who: 'empty', pre: ['/__select/empty/clear'], path: '/budgets', act: open('details#acctsum') },
  { name: '19-error-invalid-selection', who: 'owner', pre: ['/__select/owner/clear'], path: '/budgets', act: async (p) => { await p.evaluate(() => { document.querySelector('details.asel').open = true; }); await p.check('input[value=custom]'); for (const c of await p.$$('input[name=acc]')) await c.uncheck(); await Promise.all([p.waitForURL(/\/budgets\?/), p.click('details.asel .actions .btn:not(.sec)')]); } },
  { name: '20-error-page-expired-csrf', who: 'owner', pre: ['/__select/owner/clear'], path: '/budgets', act: async (p) => { await p.evaluate(() => { document.querySelector('details.asel').open = true; document.querySelector('details.asel form input[name=_csrf]').remove(); }); await Promise.all([p.waitForLoadState(), p.click('details.asel .actions .btn:not(.sec)')]); } },
  { name: '21-budget-switched-off', who: 'paused', pre: [], path: '/budgets' },
  { name: '22-budget-scheduled', who: 'sched', pre: [], path: '/budgets' },
];
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const report = [];
for (const w of sizes) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const s of shots) {
    await page.goto(`${B}/__login/${s.who}`); for (const u of s.pre) await page.goto(B + u);
    await page.goto(B + s.path.replace('MONTH', month));
    if (s.act) await s.act(page);
    await page.screenshot({ path: `${out}/${s.name}-${w}.png`, fullPage: true });
    const m = await page.evaluate(MEASURE);
    report.push({ name: s.name, w, url: page.url().replace(B, ''), status: null, ...m });
  }
  await ctx.close();
}
await browser.close();
writeFileSync(`${out}/browser-checks.json`, JSON.stringify(report, null, 1));
const f = (k) => report.filter(k);
console.log('screenshots', report.length, '| horizontal overflow', f((r) => r.overflowX).length, '| content under nav', f((r) => r.contentEndsAboveNav === false).length,
  '| small targets', f((r) => r.small.length).length, '| text contrast fails', f((r) => r.textFailCount).length, '| min gfx', Math.min(...report.filter((r) => r.minGfxRatio != null).map((r) => r.minGfxRatio)));
