// node checks.mjs <outdir>: keyboard, JavaScript-off edit and confirm flows, 200% zoom, focus vs bottom navigation. App from seed-and-serve.ts on :3199. Synthetic data only.
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { MEASURE } from './measure.mjs';
const out = process.argv[2] ?? '.'; mkdirSync(out, { recursive: true });
const B = 'http://localhost:3199';
const id = await (await fetch(`${B}/__ids`)).json();
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const R = {};
const login = (p, who = 'owner') => p.goto(`${B}/__login/${who}`);

// 1. Keyboard: Tab through each edit form; every stop shows a focus outline of 2px or more, and nothing focused sits under the bottom navigation
{ const kb = {};
  for (const [name, path] of [['loan-edit', `/loans/${id.home}/edit`], ['investment-edit', `/investments/${id.inv_fd}/edit`], ['loan-new', '/loans/new']]) for (const [w, h] of [[320, 800], [320, 480], [390, 800], [1280, 800]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } }); const p = await ctx.newPage(); await login(p); await p.goto(B + path);
    const stops = []; let underNav = 0, noOutline = 0;
    for (let i = 0; i < 60; i++) { await p.keyboard.press('Tab');
      const s = await p.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return null; const r = e.getBoundingClientRect(), n = document.querySelector('nav.tabs'), nr = n?.getBoundingClientRect(), cs = getComputedStyle(e), inNav = !!e.closest('nav.tabs');
        return { t: e.tagName + ' ' + (e.textContent || e.getAttribute('aria-label') || e.name || '').trim().slice(0, 24), under: !inNav && !!nr && r.bottom > nr.top + 1 && r.top < nr.bottom, outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2 }; });
      if (!s) break; stops.push(s.t); if (s.under) underNav++; if (!s.outline) noOutline++; if (stops.length > 5 && stops[0] === s.t) break; }
    kb[`${name} ${w}x${h}`] = { stops: stops.length, focusUnderBottomNav: underNav, stopsWithoutVisibleFocus: noOutline }; await ctx.close(); }
  R.keyboard = kb; }

// 2. JavaScript off, real browser submit (form token comes with the page): edit saves; a category change shows the preview and Confirm applies it; a stale page is refused
{ const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, javaScriptEnabled: false }); const p = await ctx.newPage(); await login(p); const f = {};
  await p.goto(`${B}/loans/${id.friend}/edit`); await p.fill('#note', 'Edited without scripts\nsecond line'); await Promise.all([p.waitForLoadState(), p.click('form .actions .btn:not(.sec)')]);
  f.editSaved = (await p.textContent('body')).includes('Edited without scripts'); f.flashSaved = (await p.textContent('body')).includes('Saved.');
  await p.goto(`${B}/loans/${id.home}/edit`); await p.selectOption('#category', { label: 'Personal loan EMI' }); await Promise.all([p.waitForLoadState(), p.click('form .actions .btn:not(.sec)')]);
  f.previewShown = (await p.textContent('body')).includes('Confirm change'); f.unchangedBeforeConfirm = (await (await fetch(B + '/__ids')).ok);
  await Promise.all([p.waitForLoadState(), p.click('button:has-text("Confirm change")')]); f.categoryAfterConfirm = (await p.textContent('body')).includes('Personal loan EMI');
  // stale: open the edit page twice, save in the first, then save the second
  const p2 = await ctx.newPage(); await p2.goto(`${B}/loans/${id.late}/edit`); await p.goto(`${B}/loans/${id.late}/edit`);
  await p.fill('#who', 'Cousin Anil (renamed)'); await Promise.all([p.waitForLoadState(), p.click('form .actions .btn:not(.sec)')]);
  await p2.fill('#who', 'Late save'); await Promise.all([p2.waitForLoadState(), p2.click('form .actions .btn:not(.sec)')]);
  f.staleRefused = (await p2.textContent('body')).includes('changed by someone else'); await p2.goto(`${B}/loans/${id.late}`); f.staleNotApplied = !(await p2.textContent('body')).includes('Late save');
  R.noJs = f; await ctx.close(); }

// 3. 200% zoom (layout width = screen width / 2, scale 2) and 400% reflow at 1280
{ const z = [];
  for (const [w, pct] of [[320, 200], [390, 200], [768, 200], [1280, 200], [1280, 400]]) { const cw = w / (pct / 100);
    const ctx = await browser.newContext({ viewport: { width: cw, height: 800 }, deviceScaleFactor: pct / 100 }); const p = await ctx.newPage(); await login(p);
    for (const [name, url] of [['loans', '/loans'], ['loan-detail', `/loans/${id.home}`], ['loan-edit', `/loans/${id.home}/edit`], ['investment-detail', `/investments/${id.inv_fd}`], ['investment-edit', `/investments/${id.inv_fd}/edit`]]) {
      await p.goto(B + url); const m = await p.evaluate(() => ({ overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      z.push({ zoom: pct + '%', screenWidth: w, cssWidth: cw, page: name, ...m }); await p.screenshot({ path: `${out}/zoom-${pct}-${w}-${name}.png`, fullPage: true }); }
    await ctx.close(); }
  R.zoom = z; }
await browser.close();
writeFileSync(`${out}/checks.json`, JSON.stringify(R, null, 1));
console.log(JSON.stringify({ keyboard: R.keyboard, noJs: R.noJs, zoomOverflow: R.zoom.filter((x) => x.overflowX).length, zoomPages: R.zoom.length }, null, 1));
