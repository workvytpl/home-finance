// Browser script: node shots.mjs <outdir>. Needs the app from seed-and-serve.ts on :3199 and `playwright` installed anywhere on NODE_PATH.
import { chromium } from 'playwright';
const out = process.argv[2] ?? '.';
const B = 'http://localhost:3199';
const sizes = (process.env.SIZES ?? '320,360,390,414,768,1024,1280').split(',').map((w) => [Number(w), 800]);
const ids = await (await fetch(`${B}/__ids`)).json();
const shots = [
  ['owner', '/budgets', 'budget-owner'], ['member', '/budgets', 'budget-member'], ['owner', '/budgets/settings', 'settings-owner'],
  ['empty', '/budgets', 'budget-off-owner'], ['empty', '/budgets/settings', 'setup-first-time'],
  ['owner', '/', 'home-owner'], ['member', '/', 'home-member'], ['empty', '/', 'home-budget-off'],
  ['history', '/budgets', 'history-current'], ['history', '/budgets?month=MONTH-1', 'history-last-month'], ['history', '/budgets?month=MONTH-2', 'history-two-months-ago'], ['history', '/budgets?month=MONTH-3', 'history-first-month'], ['history', '/budgets?month=MONTH-4', 'history-before-start'],
  ['owner', `/add?type=expense&category=${ids.groceries}`, 'add-expense-block'], ['owner', `/add?type=expense&category=${ids.fuel}`, 'add-expense-block-over'], ['owner', `/add?type=expense&category=${ids.utilities}`, 'add-expense-block-unbudgeted'],
  ['owner', `/add?type=investment&sub=put_in&category=${ids.mutual}`, 'add-investment-putin'], ['owner', `/add?type=investment&sub=take_out&category=${ids.mutual}`, 'add-investment-takeout'],
  ['owner', `/add?type=loan&sub=repayment&loan=${ids.loan}`, 'add-loan-repayment'], ['owner', `/add?type=loan&sub=disburse&loan=${ids.loan}`, 'add-loan-money-in'],
  ['member', `/add?type=expense&category=${ids.groceries}`, 'add-expense-block-member'],
  ['scheduled', '/budgets', 'scheduled-budget-page'], ['scheduled', '/budgets/settings', 'scheduled-settings'], ['scheduled', '/budgets/disable', 'scheduled-cancel-confirm'],
  ['owner', '/add?type=expense', 'add-expense'], ['member', '/add?type=expense', 'add-expense-member'], ['owner', '/add?type=income', 'add-income'],
];
const browser = await chromium.launch({ channel: 'chrome' });
const report = [];
const mo = (n) => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() - n, 1); return d.toISOString().slice(0, 7); };
for (const who of ['owner', 'member', 'empty', 'history', 'scheduled']) {
  for (const [w, h] of sizes) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(`${B}/__login/${who}`);
    for (const [u, path, name] of shots.filter((s) => s[0] === who)) {
      await page.goto(B + path.replace(/MONTH-(\d)/, (_, n) => mo(Number(n))));
      await page.screenshot({ path: `${out}/${name}-${w}.png`, fullPage: true });
      const m = await page.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
        h1: document.querySelectorAll('h1').length, small: [...document.querySelectorAll('a.btn,button.btn,input,select')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.height < 43.5); }).length }));
      report.push({ name, w, ...m });
    }
    await ctx.close();
  }
}
// review step and mobile interaction (owner)
for (const [w, h] of sizes.map(([w]) => [w, w < 700 ? 780 : 800])) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  await page.goto(`${B}/__login/owner`);
  await page.goto(`${B}/budgets/settings`);
  const rent = page.locator('input[name^="amt_"]').first();
  await rent.fill('26,000');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.screenshot({ path: `${out}/review-${w}.png`, fullPage: true });
  const m = await page.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth }));
  report.push({ name: 'review', w, ...m });
  // error state: a bad amount is refused with the typed values kept
  await page.goto(`${B}/budgets/settings`);
  await page.locator('input[name^="amt_"]').first().fill('12abc');
  await page.getByRole('button', { name: 'Review changes' }).click();
  await page.screenshot({ path: `${out}/error-bad-amount-${w}.png`, fullPage: true });
  report.push({ name: 'error-bad-amount', w, overflowX: await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), alert: await page.locator('[role=alert], .err').count() });
  // keyboard: Tab from the top reaches a visible focus ring on the first amount field
  await page.goto(`${B}/budgets/settings`);
  await page.locator('input[name^="amt_"]').first().focus();
  report.push({ name: 'focus-ring', w, outline: await page.evaluate(() => { const e = document.activeElement; const c = getComputedStyle(e); return c.outlineStyle + ' ' + c.outlineWidth + ' ' + c.boxShadow.slice(0, 40); }) });
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify(report, null, 1));
