// Browser script: node shots.mjs <outdir>. Needs the app from seed-and-serve.ts on :3199 and `playwright` installed anywhere on NODE_PATH.
import { chromium } from 'playwright';
const out = process.argv[2] ?? '.';
const B = 'http://localhost:3199';
const sizes = (process.env.SIZES ?? '320,390,768,1280').split(',').map((w) => [Number(w), 800]);
const shots = [
  ['owner', '/budgets', 'budget-owner'], ['member', '/budgets', 'budget-member'], ['owner', '/budgets/settings', 'settings-owner'],
  ['empty', '/budgets', 'budget-off-owner'], ['empty', '/budgets/settings', 'setup-first-time'],
  ['owner', '/', 'home-owner'], ['member', '/', 'home-member'], ['empty', '/', 'home-budget-off'],
  ['owner', '/add?type=expense', 'add-expense'], ['member', '/add?type=expense', 'add-expense-member'], ['owner', '/add?type=income', 'add-income'],
];
const browser = await chromium.launch({ channel: 'chrome' });
const report = [];
for (const who of ['owner', 'member', 'empty']) {
  for (const [w, h] of sizes) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(`${B}/__login/${who}`);
    for (const [u, path, name] of shots.filter((s) => s[0] === who)) {
      await page.goto(B + path);
      await page.screenshot({ path: `${out}/${name}-${w}.png`, fullPage: true });
      const m = await page.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
        small: [...document.querySelectorAll('a.btn,button.btn,input,select')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.height < 43.5); }).length }));
      report.push({ name, w, ...m });
    }
    await ctx.close();
  }
}
// review step and mobile interaction (owner)
for (const [w, h] of [[320, 700], [390, 844], [1280, 800]]) {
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
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify(report, null, 1));
