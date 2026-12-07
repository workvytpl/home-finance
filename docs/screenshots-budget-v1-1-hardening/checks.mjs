// node checks.mjs <outdir>: keyboard, JavaScript-off, 200% zoom, bottom-nav vs focus, and CSRF browser workflows. App from seed-and-serve.ts on :3199. Synthetic data only.
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { MEASURE } from './measure.mjs';
const out = process.argv[2] ?? '.'; mkdirSync(out, { recursive: true });
const B = 'http://localhost:3199';
const ids = await (await fetch(`${B}/__ids`)).json();
const month = new Date().toISOString().slice(0, 7);
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const R = {};
const login = async (p, who, sel = 'clear') => { await p.goto(`${B}/__login/${who}`); await p.goto(`${B}/__select/${who}/${sel}`); };
const label = (p) => p.textContent('details.asel > summary b');

// ---- 1. Keyboard: reach the selector, open with Enter, tick with Space, Apply with Enter, visible focus on every stop, focus never under the bottom navigation
{ const kb = {};
  for (const [w, h] of [[320, 800], [390, 800], [1280, 800], [320, 480]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } }); const p = await ctx.newPage(); await login(p, 'owner');
    await p.goto(`${B}/budgets?area=expense`);
    await p.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
    const stops = []; let underNav = 0, noOutline = 0;
    for (let i = 0; i < 160; i++) {
      await p.keyboard.press('Tab');
      const s = await p.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return null; const r = e.getBoundingClientRect(), n = document.querySelector('nav.tabs'), nr = n?.getBoundingClientRect(), cs = getComputedStyle(e), inNav = !!e.closest('nav.tabs');
        return { t: (e.tagName + ' ' + (e.textContent || e.getAttribute('aria-label') || e.name || '').trim().slice(0, 24)), under: !inNav && !!nr && r.bottom > nr.top + 1 && r.top < nr.bottom, outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2, y: Math.round(r.top) }; });
      if (!s) break; stops.push(s.t); if (s.under) underNav++; if (!s.outline) { const sib = await p.evaluate(() => { const e = document.activeElement, n = e.nextElementSibling; return n ? getComputedStyle(n).outlineStyle !== 'none' : false; }); if (!sib) noOutline++; }
      if (stops.length > 2 && stops[0] === s.t && stops.length > 5) break;
    }
    kb[`${w}x${h}`] = { stops: stops.length, focusUnderBottomNav: underNav, stopsWithoutVisibleFocus: noOutline }; await ctx.close();
  }
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } }); const p = await ctx.newPage(); await login(p, 'owner'); await p.goto(`${B}/budgets?area=loan`);
  for (let i = 0; i < 40; i++) { await p.keyboard.press('Tab'); if (await p.evaluate(() => !!document.activeElement?.closest('details.asel'))) break; }
  kb.selectorReachable = await p.evaluate(() => !!document.activeElement?.closest('details.asel'));
  await p.keyboard.press('Enter'); kb.enterOpens = await p.evaluate(() => document.querySelector('details.asel').open);
  await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); await p.keyboard.press('Space'); // reaches a radio: Space chooses it
  kb.spaceChooses = await p.evaluate(() => document.activeElement.type + ':' + document.activeElement.checked);
  await p.check('input[value=custom]'); await p.uncheck('input[name=acc] >> nth=0'); await p.focus('details.asel .actions .btn:not(.sec)'); await Promise.all([p.waitForURL(/budgets\?month/), p.keyboard.press('Enter')]);
  kb.applyWithEnter = await label(p); await p.goto(`${B}/entries?month=${month}&account=${ids.hdfc}&budget=loan`); await p.focus('a.back'); await Promise.all([p.waitForURL(/\/budgets/), p.keyboard.press('Enter')]);
  kb.backWithEnterKeepsChoice = p.url().replace(B, '') + ' | ' + await label(p); await ctx.close(); R.keyboard = kb; }

// ---- 2. JavaScript disabled: the whole selector flow works
{ const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, javaScriptEnabled: false }); const p = await ctx.newPage(); const j = {}; await login(p, 'owner');
  await p.goto(`${B}/budgets?area=expense`); j.scripts = await p.evaluate(() => 'n/a').catch(() => 'js off');
  await p.click('details.asel > summary'); j.summaryOpensWithoutJs = await p.isVisible('details.asel form');
  await p.check('input[value=custom]'); await p.uncheck('input[name=acc] >> nth=0'); await Promise.all([p.waitForURL(/budgets\?month/), p.click('details.asel .actions .btn:not(.sec)')]);
  j.applyCustom = await label(p); await p.screenshot({ path: `${out}/js-off-custom-saved.png`, fullPage: true });
  await p.click('details.asel > summary'); await Promise.all([p.waitForURL(/budgets\?month/), p.click('button[value=clear]')]); j.clear = await label(p);
  await p.click('details.asel > summary'); await Promise.all([p.waitForURL(/budgets\?month/), p.click('button[value=all]')]); j.selectAll = await label(p);
  await p.goto(`${B}/entries?month=${month}&account=${ids.hdfc}&budget=expense&category=${ids.groceries}`); j.drillDownRows = await p.locator('main .lrow, main li, main .row').count();
  await Promise.all([p.waitForURL(/\/budgets/), p.click('a.back')]); j.backUrl = p.url().replace(B, '');
  await p.goto(`${B}/budgets`); await p.click('details.barea > summary >> nth=0'); j.breakdownOpens = await p.locator('details.barea[open]').count() > 0; await p.screenshot({ path: `${out}/js-off-breakdown.png`, fullPage: true });
  await ctx.close(); R.javascriptDisabled = j; }

// ---- 3. 200% zoom (layout of 200% = viewport width / 2, scale 2) and 400% reflow for 1280
{ const z = []; for (const [w, pct] of [[320, 200], [390, 200], [768, 200], [1280, 200], [1280, 400]]) { const cw = w / (pct / 100);
    const ctx = await browser.newContext({ viewport: { width: cw, height: 800 }, deviceScaleFactor: pct / 100 }); const p = await ctx.newPage(); await login(p, 'owner', 'custom');
    for (const [name, url, open] of [['budget', '/budgets', false], ['selector', '/budgets', true], ['entries', `/entries?month=${month}&account=${ids.hdfc}&budget=expense`, false]]) {
      await p.goto(B + url); if (open) await p.evaluate(() => document.querySelectorAll('details.asel,details#acctsum').forEach((d) => { d.open = true; }));
      const m = await p.evaluate(() => { const hd = document.querySelector('header'); const bad = [...document.querySelectorAll('header *, main *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > document.documentElement.clientWidth + 1; }).slice(0, 3).map((e) => e.tagName + '.' + e.className); return { overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth, headerOverflow: hd ? hd.scrollWidth > hd.clientWidth : null, elementsPastRightEdge: bad }; });
      z.push({ zoom: pct + '%', screenWidth: w, cssWidth: cw, page: name, ...m }); await p.screenshot({ path: `${out}/zoom-${pct}-${w}-${name}.png`, fullPage: true }); }
    await ctx.close(); } R.zoom = z; }

// ---- 4. CSRF on the account-preference save (POST /budgets/accounts), in a real browser
{ const c = {}; const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } }); const p = await ctx.newPage(); await login(p, 'owner');
  const form = async () => { await p.goto(`${B}/budgets?area=expense`); await p.evaluate(() => { document.querySelector('details.asel').open = true; }); await p.check('input[value=custom]'); await p.uncheck('input[name=acc] >> nth=0'); };
  const submit = async () => { const [resp] = await Promise.all([p.waitForResponse((r) => r.url().includes('/budgets/accounts') && r.request().method() === 'POST'), p.click('details.asel .actions .btn:not(.sec)')]); await p.waitForLoadState(); return resp; };
  const state = async () => { await p.goto(`${B}/budgets`); return label(p); };
  c.before = await state();
  await form(); let r = await submit(); c.valid = { status: r.status(), final: p.url().replace(B, ''), flash: (await p.textContent('body')).includes('Account selection saved'), selection: await label(p) };
  const saved = c.valid.selection;
  await form(); await p.evaluate(() => document.querySelector('details.asel form input[name=_csrf]').remove()); r = await submit(); c.missingToken = { status: r.status(), page: (await p.textContent('h1'))?.trim(), selectionAfter: await state(), unchanged: (await state()) === saved }; await p.screenshot({ path: `${out}/csrf-missing-result.png` });
  await form(); await p.evaluate(() => { document.querySelector('details.asel form input[name=_csrf]').value = 'not-a-real-token'; }); r = await submit(); c.invalidToken = { status: r.status(), page: (await p.textContent('h1'))?.trim(), unchanged: (await state()) === saved };
  // a token that belongs to another person's session
  const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage(); await login(p2, 'member'); await p2.goto(`${B}/budgets`); const other = await p2.inputValue('details.asel form input[name=_csrf]'); await ctx2.close();
  await form(); await p.evaluate((t) => { document.querySelector('details.asel form input[name=_csrf]').value = t; }, other); r = await submit(); c.otherSessionsToken = { status: r.status(), unchanged: (await state()) === saved };
  // foreign Origin with a valid token (what a hostile page would send)
  await p.goto(`${B}/budgets`); const tok = await p.inputValue('details.asel form input[name=_csrf]');
  const post = (headers, body) => p.request.post(`${B}/budgets/accounts`, { headers, form: body, maxRedirects: 0 });
  const bodyOk = { _csrf: tok, mode: 'all', month, area: 'expense' };
  c.foreignOrigin = (await post({ origin: 'https://evil.example' }, bodyOk)).status(); c.foreignOriginUnchanged = (await state()) === saved;
  c.noTokenDirectPost = (await post({ origin: B }, { mode: 'all', month, area: 'expense' })).status(); c.noTokenDirectUnchanged = (await state()) === saved;
  c.validDirectPost = (await post({ origin: B }, bodyOk)).status(); c.afterValidDirect = await state(); // 302, now All accounts
  // signed-out visitor
  const ctx3 = await browser.newContext(); const p3 = await ctx3.newPage(); const r3 = await p3.request.post(`${B}/budgets/accounts`, { headers: { origin: B }, form: { mode: 'all' }, maxRedirects: 0 }); c.signedOutPost = r3.status(); await ctx3.close();
  // every form on the page carries a token; the page-expired message is readable
  await p.goto(`${B}/budgets`); c.postFormsOnBudgetPage = await p.evaluate(() => [...document.querySelectorAll('form[method=post]')].map((f) => !!f.querySelector('input[name=_csrf]'))); await ctx.close(); R.csrf = c; }

await browser.close();
writeFileSync(`${out}/browser-workflow-checks.json`, JSON.stringify(R, null, 1)); console.log(JSON.stringify(R, null, 1));
