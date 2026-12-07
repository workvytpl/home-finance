import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
const S = '/private/tmp/claude-501/s/039588631133/scratchpad';
const out = process.argv[2]; mkdirSync(out, { recursive: true });
const { sids, ids } = JSON.parse(readFileSync(`${S}/sids.json`, 'utf8'));
const b = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
// [name, user, path, optional action(page)]
const pages = [
  ['list-populated', 'raj', '/reminders'], ['list-paused', 'raj', '/reminders?status=paused'], ['list-archived', 'raj', '/reminders?status=archived'], ['list-empty', 'lone', '/reminders'],
  ['new-default', 'raj', '/reminders/new'],
  ['new-monthly', 'raj', '/reminders/new', async (p) => { await p.selectOption('#frequency', 'monthly'); await p.fill('#day', '31'); await p.fill('#month', '2027-01'); await p.waitForTimeout(500); }],
  ['new-custom', 'raj', '/reminders/new', async (p) => { await p.selectOption('#frequency', 'custom'); await p.fill('#n', '2'); await p.selectOption('select[name=unit]', 'week'); await p.fill('#start', '2027-01-04'); await p.waitForTimeout(500); }],
  ['new-selected', 'raj', '/reminders/new', async (p) => { await p.fill('#name', 'Family WiFi'); await p.check('input[name=scope][value=selected]'); await p.waitForTimeout(300); }],
  ['new-error', 'raj', '/reminders/new', async (p) => { await p.fill('#name', 'Dentist check-up'); await p.fill('#amount', 'abc'); await p.selectOption('#frequency', 'once'); await p.fill('#start', '2027-01-04'); await p.click('form#rf button'); await p.waitForLoadState('networkidle'); }],
  ['detail-private', 'raj', '/reminders/__elec'], ['detail-viewonly', 'raj', `/reminders/${ids.bill}`], ['detail-shared-many', 'raj', `/reminders/${ids.crowdId}`], ['detail-paused', 'raj', `/reminders/${ids.paused}`], ['detail-archived', 'raj', `/reminders/${ids.arch}`],
  ['edit', 'raj', `/reminders/${ids.crowdId}/edit`], ['sharing', 'raj', `/reminders/${ids.crowdId}/sharing`], ['archive-confirm', 'raj', `/reminders/${ids.crowdId}/archive`],
  ['forbidden', 'raj', `/reminders/${ids.bill}/edit`], ['notfound', 'raj', '/reminders/00000000-0000-0000-0000-000000000000'],
  ['centre-overdue', 'raj', '/notifications?tab=overdue'], ['centre-upcoming', 'raj', '/notifications?tab=upcoming'], ['centre-done', 'raj', '/notifications?tab=done'],
  ['centre-empty-overdue', 'lone', '/notifications?tab=overdue'], ['centre-empty-upcoming', 'lone', '/notifications?tab=upcoming'], ['centre-empty-done', 'lone', '/notifications?tab=done'],
  ['home-card', 'raj', '/'], ['home-card-empty', 'lone', '/'],
  ['menu-open', 'raj', '/reminders', async (p) => { await p.click('details.me summary'); await p.waitForTimeout(150); }],
];
const only = process.argv[4] ? new RegExp(process.argv[4]) : null;
const report = [];
for (const w of (process.argv[3] ?? '320,360,1280').split(',').map(Number)) {
  for (const [name, who, path0, act] of pages) {
    if (only && !only.test(name)) continue;
    const ctx = await b.newContext({ viewport: { width: w, height: w > 600 ? 900 : 740 }, deviceScaleFactor: 1 });
    await ctx.addCookies([{ name: 'sid', value: sids[who], url: 'http://localhost:3100' }]);
    const p = await ctx.newPage();
    let path = path0;
    if (path.includes('__elec')) { await p.goto('http://localhost:3100/reminders'); path = await p.evaluate(() => [...document.querySelectorAll('a.lrow')].find((a) => a.textContent.includes('Electricity')).getAttribute('href')); }
    await p.goto('http://localhost:3100' + path, { waitUntil: 'networkidle' });
    if (act) await act(p);
    const m = await p.evaluate(() => {
      const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
      const parse = (s) => { const m = s.match(/[\d.]+/g).map(Number); return { rgb: m.slice(0, 3), a: m.length > 3 ? m[3] : 1 }; };
      const bgOf = (e) => { for (let x = e; x; x = x.parentElement) { const c = parse(getComputedStyle(x).backgroundColor); if (c.a > .5) return c.rgb; } return [255, 255, 255]; };
      const low = [];
      document.querySelectorAll('main *, header *, nav *').forEach((e) => {
        if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return;
        const cs = getComputedStyle(e); if (cs.visibility === 'hidden' || e.closest('[hidden]') || e.offsetParent === null && cs.position !== 'fixed') return;
        const fg = parse(cs.color).rgb, bg = bgOf(e); const L1 = lum(fg), L2 = lum(bg); const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
        const big = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && +cs.fontWeight >= 700);
        if (ratio < (big ? 3 : 4.5)) low.push(`${e.tagName.toLowerCase()}.${e.className}: "${e.textContent.trim().slice(0, 30)}" ${ratio.toFixed(2)}`);
      });
      const small = [...document.querySelectorAll('main a, main button, main input:not([type=hidden]):not([type=checkbox]):not([type=radio]), main select, .seg a, .bell, .tabs a, summary')].filter((e) => e.offsetParent !== null || e.tagName === 'SUMMARY').map((e) => { const r = e.getBoundingClientRect(); return { t: e.tagName.toLowerCase() + (e.className ? '.' + e.className : '') + ':' + (e.textContent.trim().slice(0, 18) || e.name || e.id), h: Math.round(r.height), w: Math.round(r.width) }; }).filter((x) => x.h < 44 && x.h > 0);
      const wide = [...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).map((e) => e.tagName.toLowerCase() + '.' + e.className).slice(0, 5);
      const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { t: Math.round(b.top), b: Math.round(b.bottom), l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width) }; };
      const wm = r('.bar .wm'), fam = r('.fam'), bell = r('.bell'), av = r('.av');
      const oneRow = [wm, fam, bell, av].filter(Boolean).every((x) => Math.abs((x.t + x.b) / 2 - (wm.t + wm.b) / 2) < 6);
      return { scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, oneRow, inside: av.r <= document.documentElement.clientWidth, low: low.slice(0, 8), small: small.slice(0, 8), wide, h1: document.querySelector('h1')?.textContent };
    });
    const x = await p.evaluate(() => {
      const clip = [...document.querySelectorAll('.tabs a')].filter((a) => { const s = a.querySelector('span'); return s.scrollWidth > s.clientWidth + 0.5; }).map((a) => a.textContent);
      window.scrollTo(0, document.body.scrollHeight);
      const nav = document.querySelector('.tabs').getBoundingClientRect();
      const items = [...document.querySelectorAll('main a,main button,main input:not([type=hidden]),main select')].filter((e) => e.offsetParent !== null);
      const last = items.at(-1), lb = last ? last.getBoundingClientRect() : null;
      return { clip, navTop: Math.round(nav.top), lastBottom: lb ? Math.round(lb.bottom) : null, lastOk: lb ? lb.bottom <= nav.top + 0.5 : true };
    });
    report.push({ tabsClipped: x.clip, lastActionAboveNav: x.lastOk, lastGap: x.navTop - x.lastBottom, page: name, width: w, overflowPx: m.scrollW - m.clientW, oneRow: m.oneRow, inside: m.inside, wide: m.wide, lowContrast: m.low, smallTargets: m.small });
    await p.screenshot({ path: `${out}/${name}-${w}.png`, fullPage: true });
    await ctx.close();
  }
}
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));
for (const r of report) console.log(String(r.width).padEnd(5), r.page.padEnd(22), 'ovf', r.overflowPx, 'row', r.oneRow, 'in', r.inside, 'wide', r.wide.length, 'lowC', r.lowContrast.length, 'small', r.smallTargets.length, 'clip', r.tabsClipped.length, 'lastOk', r.lastActionAboveNav);
await b.close();
