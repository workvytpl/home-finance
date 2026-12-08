// node shots.mjs <outdir>. Needs the app from seed-and-serve.ts on :3199 and playwright-core on NODE_PATH. Synthetic data only.
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { MEASURE } from './measure.mjs';
const out = process.argv[2] ?? '.'; mkdirSync(out, { recursive: true });
const B = 'http://localhost:3199';
const sizes = (process.env.SIZES ?? '320,360,390,414,768,1024,1280').split(',').map(Number);
const id = await (await fetch(`${B}/__ids`)).json();
const pickCat = (name) => async (p) => { await p.selectOption('#category', { label: name }); await Promise.all([p.waitForLoadState(), p.click('main button.btn:not(.sec), form .actions .btn:not(.sec)')]); };
const shots = [
  { name: '01-loans-all', who: 'owner', path: '/loans' },
  { name: '02-loans-you-owe', who: 'owner', path: '/loans?show=owe' },
  { name: '03-loans-owed-to-you', who: 'owner', path: '/loans?show=owed' },
  { name: '04-loans-filter-empty', who: 'quiet', path: '/loans?show=owed' },
  { name: '05-loans-none-yet', who: 'none', path: '/loans' },
  { name: '06-loan-detail-owner', who: 'owner', path: `/loans/${id.home}` },
  { name: '07-loan-no-end-date', who: 'owner', path: `/loans/${id.friend}` },
  { name: '08-loan-overdue-long-name', who: 'owner', path: `/loans/${id.long}` },
  { name: '09-loan-detail-member-no-notes-no-edit', who: 'member', path: `/loans/${id.home}` },
  { name: '10-loan-edit', who: 'owner', path: `/loans/${id.home}/edit` },
  { name: '11-loan-edit-error', who: 'owner', path: `/loans/${id.home}/edit`, act: async (p) => { await p.fill('#end', '2020-01-01'); await Promise.all([p.waitForLoadState(), p.click('form .actions .btn:not(.sec)')]); } },
  { name: '12-loan-category-confirm', who: 'owner', path: `/loans/${id.home}/edit`, act: pickCat('Personal loan EMI') },
  { name: '13-loan-new', who: 'owner', path: '/loans/new' },
  { name: '14-investment-detail-owner', who: 'owner', path: `/investments/${id.inv_fd}` },
  { name: '15-investment-no-details-no-note', who: 'owner', path: `/investments/${id.inv_mf}` },
  { name: '16-investment-long-name-large-inr', who: 'owner', path: `/investments/${id.inv_long}` },
  { name: '17-investment-detail-member-no-notes', who: 'member', path: `/investments/${id.inv_fd}` },
  { name: '18-investment-edit', who: 'owner', path: `/investments/${id.inv_fd}/edit` },
  { name: '19-investment-category-confirm', who: 'owner', path: `/investments/${id.inv_mf}/edit`, act: pickCat('Retirement') },
  { name: '20-investment-new', who: 'owner', path: '/investments/new' },
];
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const report = [];
for (const w of sizes) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const s of shots) {
    await page.goto(`${B}/__login/${s.who}`);
    await page.goto(B + s.path);
    if (s.act) await s.act(page);
    await page.screenshot({ path: `${out}/${s.name}-${w}.png`, fullPage: true });
    const m = await page.evaluate(MEASURE);
    report.push({ name: s.name, w, url: page.url().replace(B, ''), ...m });
  }
  await ctx.close();
}
await browser.close();
writeFileSync(`${out}/browser-checks.json`, JSON.stringify(report, null, 1));
const f = (k) => report.filter(k);
console.log('screenshots', report.length, '| horizontal overflow', f((r) => r.overflowX).length, '| content under nav', f((r) => r.contentEndsAboveNav === false).length,
  '| small targets', f((r) => r.small.length).length, '| text contrast fails', f((r) => r.textFailCount).length, '| min text ratio', Math.min(...report.map((r) => r.minTextRatio ?? 99)), '| min gfx', Math.min(...report.filter((r) => r.minGfxRatio != null).map((r) => r.minGfxRatio)));
