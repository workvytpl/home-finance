// Browser script: node shots.mjs <outdir>. Needs the app from seed-and-serve.ts on :3199 and `playwright-core` on NODE_PATH. Synthetic data only.
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';
const out = process.argv[2] ?? '.';
const B = 'http://localhost:3199';
const sizes = (process.env.SIZES ?? '320,360,390,414,768,1024,1280').split(',').map(Number);
const ids = await (await fetch(`${B}/__ids`)).json();
const open = (sel) => async (p) => { for (const el of await p.$$(sel)) await el.evaluate((n) => { n.open = true; }); };
const shots = [
  { name: 'budget-default', who: 'owner', pre: '/__select/owner/clear', path: '/budgets' },
  { name: 'account-selector', who: 'owner', pre: '/__select/owner/clear', path: '/budgets', act: open('details.asel') },
  { name: 'mode-all', who: 'owner', pre: '/__select/owner/all', path: '/budgets?area=expense' },
  { name: 'mode-mine', who: 'owner', pre: '/__select/owner/mine', path: '/budgets?area=expense' },
  { name: 'mode-custom-selector', who: 'owner', pre: '/__select/owner/custom', path: '/budgets', act: open('details.asel') },
  { name: 'summary-collapsed', who: 'owner', pre: '/__select/owner/custom', path: '/budgets' },
  { name: 'summary-expanded', who: 'owner', pre: '/__select/owner/all', path: '/budgets', act: open('details#acctsum') },
  { name: 'expense-breakdown', who: 'owner', pre: '/__select/owner/custom', path: '/budgets?area=expense', act: open('.bsel details.barea') },
  { name: 'investment-breakdown', who: 'owner', pre: '/__select/owner/custom', path: '/budgets?area=investment', act: open('.bsel details.barea') },
  { name: 'loan-breakdown', who: 'owner', pre: '/__select/owner/custom', path: '/budgets?area=loan', act: open('.bsel details.barea') },
  { name: 'unbudgeted-breakdown', who: 'owner', pre: '/__select/owner/all', path: '/budgets?area=expense#area-expense', act: open('.bsel details.barea') },
  { name: 'drill-down', who: 'owner', pre: '/__select/owner/custom', path: `/entries?month=MONTH&account=${ids.hdfc}&budget=expense&category=${ids.groceries}` },
  { name: 'restricted-member', who: 'member', pre: '/__select/member/clear', path: '/budgets', act: open('details#acctsum') },
  { name: 'add-access-only-member', who: 'addonly', pre: '/__select/addonly/clear', path: '/budgets' },
  { name: 'archived-account-listed', who: 'owner', pre: '/__select/owner/all', path: '/budgets', act: open('details.asel') },
  { name: 'empty-zero-spending', who: 'empty', pre: '/__select/empty/clear', path: '/budgets', act: open('details#acctsum') },
];
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const month = new Date().toISOString().slice(0, 7);
const report = [];
for (const w of sizes) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const s of shots) {
    await page.goto(`${B}/__login/${s.who}`); await page.goto(B + s.pre);
    await page.goto(B + s.path.replace('MONTH', month));
    if (s.act) await s.act(page);
    await page.screenshot({ path: `${out}/${s.name}-${w}.png`, fullPage: true });
    const m = await page.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
      h1: document.querySelectorAll('h1').length, small: [...document.querySelectorAll('main a.btn,main button.btn,main input:not([type=hidden]),main select,main summary,main .seg a')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.height < 43.5; }).map((e) => e.outerHTML.slice(0, 60)) }));
    report.push({ name: s.name, w, ...m });
  }
  await ctx.close();
}
// Interaction checks at 390: keyboard reaches the selector and opens it, Apply saves a custom choice, the drill-down Back link returns to the same month and area with the choice kept.
const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
const page = await ctx.newPage();
const extra = {};
await page.goto(`${B}/__login/owner`); await page.goto(`${B}/__select/owner/clear`);
await page.goto(`${B}/budgets?area=loan`);
await page.keyboard.press('Tab'); for (let i = 0; i < 40; i++) { const t = await page.evaluate(() => document.activeElement?.closest('details.asel') ? 'selector' : ''); if (t) break; await page.keyboard.press('Tab'); }
extra.focusReachesSelector = await page.evaluate(() => !!document.activeElement?.closest('details.asel'));
extra.focusOutline = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return `${s.outlineStyle} ${s.outlineWidth}`; });
await page.keyboard.press('Enter');
extra.opensWithKeyboard = await page.evaluate(() => document.querySelector('details.asel').open);
await page.check('input[value=custom]'); await page.uncheck('input[name=acc] >> nth=0');
await page.click('details.asel .actions .btn:not(.sec)');
await page.waitForURL(/\/budgets\?month=.*&area=loan/);
extra.afterApplyUrl = page.url(); extra.afterApplyLabel = await page.textContent('details.asel > summary b');
await page.goto(`${B}/entries?month=${month}&account=${ids.hdfc}&budget=loan`);
await page.click('a.back'); extra.backUrl = page.url(); extra.backLabel = await page.textContent('details.asel > summary b');
// 200% zoom equivalent: 320 and 390 CSS px wide at device scale 2 is the same layout as 640 and 780 at 100%; check 160 and 195 wide viewports (the layout seen at 200% on a 320 / 390 screen)
for (const w of [160, 195]) { const c2 = await browser.newContext({ viewport: { width: w, height: 800 } }); const p2 = await c2.newPage(); await p2.goto(`${B}/__login/owner`); await p2.goto(`${B}/__select/owner/custom`); await p2.goto(`${B}/budgets`);
  extra[`overflowAtZoom200Equiv${w * 2}`] = await p2.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth); await p2.screenshot({ path: `${out}/zoom-200-${w * 2}.png`, fullPage: true }); await c2.close(); }
await browser.close();
writeFileSync(`${out}/browser-checks.json`, JSON.stringify({ report, extra }, null, 1));
console.log(JSON.stringify(extra), 'overflow:', report.filter((r) => r.overflowX).length, 'small targets:', report.filter((r) => r.small.length).length);
