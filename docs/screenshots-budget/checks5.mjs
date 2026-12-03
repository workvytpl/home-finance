// Browser and accessibility checks for the budget screens: node checks5.mjs <outdir>. Needs seed-and-serve.ts on :3199 and `playwright`.
import { chromium } from 'playwright';
const out = process.argv[2] ?? '.';
const B = 'http://localhost:3199';
const ids = await (await fetch(`${B}/__ids`)).json();
const browser = await chromium.launch({ channel: 'chrome' });
const res = [];
const login = async (ctx, who) => { const p = await ctx.newPage(); await p.goto(`${B}/__login/${who}`); return p; };
const pages = [['owner', '/budgets'], ['member', '/budgets'], ['owner', '/budgets/settings'], ['owner', `/add?type=expense&category=${ids.groceries}`], ['owner', `/add?type=loan&sub=repayment&loan=${ids.loan}`], ['owner', '/'], ['scheduled', '/budgets/disable']];

// 1. 200% zoom: a 1280 desktop at 200% is 640 CSS px, a 390 phone at 200% is 195, a 320 phone at 200% is 160. No sideways scroll, nothing clipped.
for (const [w, label] of [[640, 'desktop-200'], [195, 'phone390-200'], [160, 'phone320-200']]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 700 } });
  for (const [who, path] of pages) {
    const page = await login(ctx, who); await page.goto(B + path);
    const m = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
    res.push({ check: 'zoom200', label, who, path: path.split('?')[0], overflowPx: m.overflow });
    if (path.startsWith('/budgets/settings') || path.startsWith('/add?type=loan')) await page.screenshot({ path: `${out}/zoom-${label}-${path.split('?')[0].replace(/\W+/g, '-')}.png`, fullPage: true });
    await page.close();
  }
  await ctx.close();
}

// 2. Keyboard only: Tab through Add entry, change the category with the keyboard, and the block follows; focus is visible on every stop.
for (const [w, h] of [[390, 844], [1280, 800]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await login(ctx, 'owner');
  await page.goto(`${B}/add?type=expense&category=${ids.groceries}`);
  const stops = []; let reachedSave = false;
  for (let i = 0; i < 40 && !reachedSave; i++) {
    await page.keyboard.press('Tab');
    const s = await page.evaluate(() => { const e = document.activeElement; const c = getComputedStyle(e); return { tag: e.tagName, id: e.id || e.name || e.textContent.trim().slice(0, 20), ring: c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) >= 2 }; });
    stops.push(s); if (s.tag === 'BUTTON' && /Save/.test(s.id)) reachedSave = true;
  }
  const before = await page.locator('#bind').innerText();
  await page.focus('#category');
  await page.keyboard.type('F'); // type-ahead picks Fuel, which fires the change event (on macOS an arrow key only opens the list)
  await page.waitForTimeout(600);
  const after = await page.locator('#bind').innerText();
  res.push({ check: 'keyboard', w, reachedSave, stops: stops.length, allRing: stops.every((x) => x.ring), noRing: stops.filter((x) => !x.ring).map((x) => `${x.tag}:${x.id}`), blockChangedWithCategory: before !== after });
  await ctx.close();
}

// 3. Bottom navigation overlap, including a short viewport that stands in for the on-screen keyboard: the last control can be scrolled fully above the bar.
for (const [w, h, label] of [[320, 568, 'small phone'], [390, 844, 'phone'], [390, 330, 'phone with keyboard open (short viewport)'], [1280, 800, 'desktop']]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  for (const [who, path, sel] of [['owner', '/budgets/settings', 'button.btn'], ['owner', `/add?type=expense&category=${ids.groceries}`, 'button.btn:has-text("Save")'], ['scheduled', '/budgets/disable', 'button.btn']]) {
    const page = await login(ctx, who); await page.goto(B + path);
    const btn = page.locator(sel).last(); await btn.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const r = await page.evaluate((s) => { const b = [...document.querySelectorAll(s.split(':has-text')[0])].pop().getBoundingClientRect(), n = document.querySelector('nav.tabs'); const nb = n ? n.getBoundingClientRect() : null; return { btnBottom: Math.round(b.bottom), navTop: nb ? Math.round(nb.top) : null, visible: b.top >= 0 && b.bottom <= innerHeight }; }, sel);
    res.push({ check: 'nav-overlap', label, path: path.split('?')[0], ...r, overlaps: r.navTop !== null && r.btnBottom > r.navTop });
    await page.close();
  }
  await ctx.close();
}

// 4. The live block: change category, date and type in a real page and read what the block says.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await login(ctx, 'owner');
  await page.goto(`${B}/add?type=expense&category=${ids.groceries}`);
  const text = async () => (await page.locator('#bind').innerText()).replace(/\s+/g, ' ');
  const a = await text();
  await page.selectOption('#category', ids.fuel); await page.waitForTimeout(500); const b = await text();
  await page.fill('#date', '2020-01-10'); await page.dispatchEvent('#date', 'change'); await page.waitForTimeout(500); const c = await text();
  await page.fill('#date', new Date().toISOString().slice(0, 10)); await page.dispatchEvent('#date', 'change'); await page.waitForTimeout(500); const d = await text();
  res.push({ check: 'live-block', groceries: a.slice(0, 90), fuel: b.slice(0, 90), oldDate: c, backToToday: d.slice(0, 60) });
  await page.goto(`${B}/add?type=investment&sub=put_in&category=${ids.mutual}`);
  const p1 = await text(); await page.selectOption('#subtype', 'take_out'); await page.waitForTimeout(500); const p2 = await text();
  res.push({ check: 'live-block-investment', putIn: p1.slice(0, 70), afterTakeOut: p2 });
  // no scripts: the page still renders the block and the update button reloads it
  const nojs = await browser.newContext({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
  const np = await login(nojs, 'owner').catch(() => null);
  if (np) {
    await np.goto(`${B}/add?type=expense&category=${ids.groceries}`);
    const withBlock = await np.locator('#bind').innerText();
    await np.selectOption('#category', ids.fuel);
    await np.getByRole('button', { name: 'Update budget' }).click();
    await np.waitForLoadState();
    res.push({ check: 'no-js', blockShown: /Budget for/.test(withBlock), afterUpdate: (await np.locator('#bind').innerText()).slice(0, 60).replace(/\s+/g, ' '), categoryKept: await np.inputValue('#category') === ids.fuel });
  }
  await ctx.close();
}

// 5. Contrast of the progress bars, measured from the rendered page.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await login(ctx, 'owner'); await page.goto(`${B}/budgets`);
  const c = await page.evaluate(() => { const lum = (rgb) => { const [r, g, b] = rgb.match(/\d+/g).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
    const out = []; for (const bar of document.querySelectorAll('.pbar')) { const fill = getComputedStyle(bar.querySelector('i')).backgroundColor, track = getComputedStyle(bar).backgroundColor, edge = getComputedStyle(bar).borderTopColor; out.push({ cls: bar.className, fillVsTrack: cr(fill, track), edgeVsPage: cr(edge, 'rgb(255,255,255)') }); }
    return out; });
  const seen = new Map(); for (const x of c) seen.set(x.cls, x);
  res.push({ check: 'bar-contrast', bars: [...seen.values()] });
  await ctx.close();
}
// 6. Settings groups: closed by default except the first, then all open (mobile and desktop), plus the menu open on each budget page to show one current link.
for (const w of [320, 390, 1280]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 800 } });
  const page = await login(ctx, 'owner'); await page.goto(`${B}/budgets/settings`);
  await page.screenshot({ path: `${out}/settings-groups-closed-${w}.png`, fullPage: true });
  const open0 = await page.locator('details.barea[open]').count();
  await page.locator('details.barea > summary').nth(1).click(); await page.locator('details.barea > summary').nth(2).click();
  await page.screenshot({ path: `${out}/settings-groups-open-${w}.png`, fullPage: true });
  res.push({ check: 'groups', w, openByDefault: open0, openAfterTap: await page.locator('details.barea[open]').count() });
  for (const path of ['/budgets', '/budgets/settings']) {
    await page.goto(B + path); await page.locator('details.me > summary').click();
    res.push({ check: 'menu-current', w, path, current: await page.evaluate(() => [...document.querySelectorAll('a[aria-current=page]')].map((a) => a.getAttribute('href')).join(' ')) });
    await page.screenshot({ path: `${out}/menu-${path.slice(1).replace('/', '-')}-${w}.png` });
  }
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify(res, null, 1));
