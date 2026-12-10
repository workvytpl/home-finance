// node checks.mjs <outdir>: keyboard, JavaScript-off workflows, 200% and 400% zoom, short viewports. App from seed-and-serve.ts on :3199. Synthetic data only.
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { MEASURE } from './measure.mjs';
const out = process.argv[2] ?? '.'; mkdirSync(out, { recursive: true });
const B = 'http://localhost:3199';
const id = await (await fetch(`${B}/__ids`)).json();
const T = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10), M = T.slice(0, 7), Y = M.slice(0, 4), MO = M.slice(5);
const dmy = (d) => `${String(d).padStart(2, '0')}/${MO}/${Y}`;
const csv = () => Buffer.from(['Date,Description,Debit,Credit,Reference,Category', `${dmy(3)},Electricity bill,1850.00,,E-1,`, `${dmy(4)},Interest credit,,125.50,,Interest`, `${dmy(2)},Supermarket,4200.00,,,Groceries`, `${dmy(8)},Mobile recharge,399.00,,R-77,Unknown cat`, `${dmy(8)},Cash deposit,,5000.00,R-78,`].join('\r\n') + '\r\n');
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const R = {};
const login = (p, who = 'owner') => p.goto(`${B}/__login/${who}`);
const FORMS = [['facility-new', '/facilities/new'], ['facility-confirm', `/facilities/${id.fac_axis}`], ['policy-new', '/insurance/new'], ['policy-detail', `/insurance/${id.pol_lic}`], ['statement', `/accounts/${id.bank}/statement`], ['import-upload', `/accounts/${id.bank}/import`], ['migration', '/migration'], ['repayment', `/add?type=loan&loan=${id.home}&sub=repayment`]];

// 1. Keyboard: Tab through each form page. Every stop shows a focus outline of 2px or more and nothing focused sits under the bottom navigation.
{ const kb = {};
  for (const [name, path] of FORMS) for (const [w, h] of [[320, 800], [320, 480], [390, 800], [1280, 800]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } }); const p = await ctx.newPage(); await login(p); await p.goto(B + path);
    const stops = []; let underNav = 0, noOutline = 0;
    for (let i = 0; i < 90; i++) { await p.keyboard.press('Tab');
      const s = await p.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return null; const r = e.getBoundingClientRect(), n = document.querySelector('nav.tabs'), nr = n?.getBoundingClientRect(), cs = getComputedStyle(e), inNav = !!e.closest('nav.tabs');
        return { t: e.tagName + ' ' + (e.textContent || e.getAttribute('aria-label') || e.name || '').trim().slice(0, 24), under: !inNav && !!nr && r.bottom > nr.top + 1 && r.top < nr.bottom, outline: (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || (cs.boxShadow !== 'none') }; });
      if (!s) break; stops.push(s.t); if (s.under) underNav++; if (!s.outline) noOutline++; if (stops.length > 5 && stops[0] === s.t) break; }
    kb[`${name} ${w}x${h}`] = { stops: stops.length, focusUnderBottomNav: underNav, stopsWithoutVisibleFocus: noOutline }; await ctx.close(); }
  R.keyboard = kb; }

// 2. JavaScript off, real browser submits (form token comes with the page)
{ const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, javaScriptEnabled: false, acceptDownloads: true }); const p = await ctx.newPage(); await login(p); const f = {};
  const go = (sel) => Promise.all([p.waitForLoadState(), p.click(sel)]); const body = async () => (await p.textContent('body')).replace(/\s+/g, ' ');
  // statement download
  await p.goto(`${B}/accounts/${id.bank}/statement`); await p.selectOption('#range', 'all'); await p.selectOption('#format', 'csv');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('form .actions .btn:not(.sec)')]); f.statementDownload = dl.suggestedFilename();
  await p.goto(`${B}/accounts/${id.wallet}/statement`); await p.selectOption('#format', 'xlsx'); const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('form .actions .btn:not(.sec)')]); f.walletStatementDownload = dl2.suggestedFilename();
  // import: upload, preview (flags and per-row category), choose a category for the row that needs one, import
  await p.goto(`${B}/accounts/${id.bank}/import`); await p.setInputFiles('#file', { name: 's.csv', mimeType: 'text/csv', buffer: csv() }); await go('form .actions .btn:not(.sec)');
  const pv = await body(); f.importPreview = { already: pv.includes('Already imported'), likely: pv.includes('Likely duplicate'), check: pv.includes('Check: same date and amount'), rowCategory: (await p.locator('select[name^=cat_row_]').count()) };
  await p.selectOption('#cat_expense', { index: 1 }); await p.selectOption('#cat_income', { index: 1 }); const rc = p.locator('select[name^=cat_row_]'); for (let i = 0; i < await rc.count(); i++) await rc.nth(i).selectOption({ index: 1 });
  await go('button:has-text("Import ticked rows")'); f.importDone = (await body()).includes('Entries added'); f.importUrl = p.url().replace(B, '');
  // facility: confirm what the bank charged
  await p.goto(`${B}/facilities/${id.fac_axis}`); await p.locator('details.acc > summary').first().click(); const a = p.locator('input[name=actual]').first(); await a.fill('1100.00'); await go('button:has-text("Confirm and post")'); f.facilityConfirmed = (await body()).includes('Confirmed');
  // insurance: record a premium
  await p.goto(`${B}/insurance/${id.pol_star}`); await go('button:has-text("Record premium")').catch(() => {}); f.premiumPage = (await body()).slice(0, 0) + p.url().replace(B, '');
  f.premiumRecorded = /Premium recorded|recorded/i.test(await body());
  // migration: export download (JS off) and the import check step with the same file
  await p.goto(`${B}/migration`); await p.fill('#passphrase', 'a long synthetic passphrase'); await p.fill('#passphrase2', 'a long synthetic passphrase'); await p.fill('#password', 'synthetic demo password');
  const [dl3] = await Promise.all([p.waitForEvent('download'), p.click('text=Download encrypted package')]); const path = `${out}/pkg.vpmig`; await dl3.saveAs(path); f.migrationExport = dl3.suggestedFilename();
  await p.goto(`${B}/migration`); await p.setInputFiles('#package', path); await p.fill('#ipass', 'a long synthetic passphrase'); await go('text=Check the package'); f.migrationPreview = (await body()).includes('Nothing has been created yet');
  R.noJs = f; await ctx.close(); }

// 3. Zoom: 200% and 400% (layout width = screen width / zoom, scale = zoom)
{ const z = []; const pages = [['home', '/'], ['loan', `/loans/${id.home}`], ['facility', `/facilities/${id.fac_axis}`], ['policy', `/insurance/${id.pol_lic}`], ['statement', `/accounts/${id.bank}/statement`], ['import-upload', `/accounts/${id.bank}/import`], ['migration', '/migration']];
  for (const [w, pct] of [[320, 200], [390, 200], [768, 200], [1280, 200], [1280, 400]]) { const cw = w / (pct / 100);
    const ctx = await browser.newContext({ viewport: { width: cw, height: 800 }, deviceScaleFactor: pct / 100 }); const p = await ctx.newPage(); await login(p);
    for (const [name, url] of pages) { await p.goto(B + url); const m = await p.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      z.push({ zoom: pct + '%', screenWidth: w, cssWidth: cw, page: name, ...m }); if (name === 'facility' || name === 'migration') await p.screenshot({ path: `${out}/zoom-${pct}-${w}-${name}.jpg`, fullPage: true, type: 'jpeg', quality: 70 }); }
    await ctx.close(); }
  R.zoom = z; }

// 4. Short viewport (320x480 and a phone held sideways 568x320, and 320x260 with the keyboard open): focus the last field of each form, is it clear of the bottom navigation?
{ const s = [];
  for (const [w, h] of [[320, 480], [568, 320], [320, 260]]) { const ctx = await browser.newContext({ viewport: { width: w, height: h } }); const p = await ctx.newPage(); await login(p);
    for (const [name, url] of FORMS) { await p.goto(B + url);
      const r = await p.evaluate(() => { const els = [...document.querySelectorAll('main input:not([type=hidden]), main select, main textarea')].filter((e) => e.getBoundingClientRect().height); const e = els.at(-1); if (!e) return null; e.focus(); e.scrollIntoView({ block: 'nearest' });
        const b = e.getBoundingClientRect(), n = document.querySelector('nav.tabs')?.getBoundingClientRect(); return { clear: !n || b.bottom <= n.top + 1, nav: n ? Math.round(n.height) : 0, bottom: Math.round(b.bottom), navTop: n ? Math.round(n.top) : null }; });
      s.push({ viewport: `${w}x${h}`, page: name, ...r }); }
    await ctx.close(); }
  R.short = s; }
await browser.close();
writeFileSync(`${out}/checks.json`, JSON.stringify(R, null, 1));
console.log(JSON.stringify({ noJs: R.noJs, keyboardBad: Object.entries(R.keyboard).filter(([, v]) => v.focusUnderBottomNav || v.stopsWithoutVisibleFocus), zoomOverflow: R.zoom.filter((x) => x.overflowX).length, zoomPages: R.zoom.length, shortNotClear: R.short.filter((x) => x.clear === false) }, null, 1));
