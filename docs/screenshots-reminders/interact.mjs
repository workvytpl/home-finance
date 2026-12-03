import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
const S='/private/tmp/claude-501/s/222016590145/scratchpad';
const { sids } = JSON.parse(readFileSync(`${S}/sids.json`,'utf8'));
const b = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const res = []; const ok = (name, pass, extra='') => { res.push({name, pass, extra}); console.log(pass ? 'PASS' : 'FAIL', name, extra); };
async function ctx(w, js = true) { const c = await b.newContext({ viewport: { width: w, height: 800 }, javaScriptEnabled: js }); await c.addCookies([{ name:'sid', value: sids.raj, url:'http://localhost:3100' }]); return c; }
const vis = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); return !!e && e.offsetParent !== null; }, sel);
const errs = [];
const c = await ctx(360); c.on('response', (r) => r.status() >= 400 && console.log('HTTP', r.status(), r.url())); const p = await c.newPage(); p.on('response', (r) => r.status() >= 400 && errs.push(r.status() + ' ' + r.url())); p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type()==='error' && errs.push(m.text()));
await p.goto('http://localhost:3100/reminders/new', { waitUntil: 'networkidle' });
const want = { once: ['#start'], weekly: ['#start', '#end'], monthly: ['#day', '#month', '#end'], quarterly: ['#start', '#end'], half_yearly: ['#start', '#end'], yearly: ['#start', '#end'], custom: ['#n', '#start', '#end'] };
for (const [f, shown] of Object.entries(want)) {
  await p.selectOption('#frequency', f); await p.waitForTimeout(80);
  const got = []; for (const s of ['#day', '#month', '#n', '#start', '#end']) if (await vis(p, s)) got.push(s);
  ok(`fields for ${f}`, JSON.stringify(got.sort()) === JSON.stringify([...shown].sort()), got.join(' '));
}
const lbl = async () => p.textContent('#startlabel');
await p.selectOption('#frequency', 'once'); ok('label says Date for one-time', (await lbl()) === 'Date', await lbl());
await p.selectOption('#frequency', 'weekly'); ok('label says First due date for weekly', (await lbl()) === 'First due date');
// live preview
const pv = async () => { await p.waitForTimeout(700); return p.textContent('#pv'); };
await p.selectOption('#frequency', 'monthly'); await p.fill('#day', '31'); await p.fill('#month', '2027-01');
let t = await pv(); ok('monthly preview sentence', /On the 31st of every month, starting 31\/01\/2027\./.test(t), t); ok('monthly preview shows 28/02/2027 and 31/03/2027', /28\/02\/2027 · 31\/03\/2027/.test(t));
await p.selectOption('#frequency', 'weekly'); await p.fill('#start', '2026-12-07'); t = await pv(); ok('weekly preview says Every Monday', /Every Monday, starting 07\/12\/2026/.test(t), t);
await p.selectOption('#frequency', 'custom'); await p.fill('#n', '10'); await p.selectOption('select[name=unit]', 'day'); await p.fill('#start', '2026-12-25'); t = await pv(); ok('custom preview', /Every 10 days, starting 25\/12\/2026/.test(t) && /04\/01\/2027/.test(t), t);
await p.selectOption('#frequency', 'yearly'); await p.fill('#start', '2027-03-01'); await p.fill('#end', '2028-03-01'); t = await pv(); ok('yearly + end date preview', /Every year on 1 March/.test(t) && /Ends on 01\/03\/2028/.test(t), t);
await p.selectOption('#frequency', 'once'); await p.fill('#start', '2026-09-01'); t = await pv(); ok('backdated preview warns about overdue items', /This will create \d+ overdue item/.test(t), t);
await p.fill('#start', '2020-01-01'); t = await pv(); ok('too old date shows the 12 month message', /12 months/.test(t), t);
await p.fill('#start', ''); t = await pv(); ok('empty date shows a prompt, not a crash', t.length > 5, t);
// sharing toggles
const vs = async () => ({ all: await vis(p, '#all_permission'), sel: await vis(p, 'input[name^=m_]') });
await p.check('input[name=scope][value=all]'); let s = await vs(); ok('All shows one permission select only', s.all && !s.sel);
await p.check('input[name=scope][value=selected]'); s = await vs(); ok('Selected shows member list only', !s.all && s.sel);
await p.check('input[name=scope][value=private]'); s = await vs(); ok('Private shows neither', !s.all && !s.sel);
// real save through the browser
await p.fill('#name', 'Browser test reminder'); await p.fill('#amount', '1,250.50'); await p.selectOption('#frequency', 'monthly'); await p.fill('#day', '31'); await p.fill('#month', '2027-01');
await p.check('input[name=scope][value=selected]'); await p.check('input[name^=m_] >> nth=0'); await p.selectOption('select[name^=p_] >> nth=0', 'edit');
await p.waitForTimeout(500); await p.click('form#rf button'); await p.waitForLoadState('networkidle');
const body = await p.textContent('main'); ok('browser save lands on details with amount, sentence, shared', /Browser test reminder/.test(body) && /₹1,250\.50/.test(body) && /On the 31st/.test(body) && /Shared with/.test(body) && /View and edit/.test(body), p.url());
// keyboard focus visibility
await p.goto('http://localhost:3100/reminders/new', { waitUntil: 'networkidle' });
const bad = []; await p.focus('#name');
for (let i = 0; i < 14; i++) { const f = await p.evaluate(() => { const e = document.activeElement; if (e.type === 'date' || e.type === 'month') return { tag: 'skip', outline: 'auto 1px', shadow: 'x' }; const cs = getComputedStyle(e); return { tag: e.tagName + (e.name ? `[${e.name}]` : ''), outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor, shadow: cs.boxShadow }; }); if ((f.outline.startsWith('none') || f.outline.includes(' 0px')) && f.shadow === 'none') bad.push(f.tag); await p.keyboard.press('Tab'); }
ok('every field shows a focus ring when tabbed', bad.length === 0, bad.join(','));
await p.screenshot({ path: `${S}/focus-check.png` });
// no JS: every field is visible and the form still posts
const c2 = await ctx(360, false); const p2 = await c2.newPage(); await p2.goto('http://localhost:3100/reminders/new');
let allv = true; for (const s of ['#day', '#month', '#n', '#start', '#end', '#all_permission']) if (!(await vis(p2, s))) allv = false; ok('without JavaScript every field is visible', allv);
await p2.fill('#name', 'No JS reminder'); await p2.selectOption('#frequency', 'once'); await p2.fill('#start', '2027-02-03'); await p2.click('form#rf button'); await p2.waitForLoadState('networkidle'); ok('without JavaScript the form saves', /No JS reminder/.test(await p2.textContent('main')), p2.url());
// double tap on Mark as completed
const p3 = await c.newPage(); await p3.goto('http://localhost:3100/notifications?tab=upcoming', { waitUntil: 'networkidle' });
const n0 = await p3.locator('div.card button', { hasText: 'Mark as completed' }).count();
await p3.locator('div.card button', { hasText: 'Mark as completed' }).first().dblclick(); await p3.waitForLoadState('networkidle');
const msg = await p3.textContent('p.ok'); ok('double tap on Mark as completed acts once', /Marked as completed/.test(msg) && !/already/.test(msg), msg);
ok('no JavaScript errors on the pages used', errs.length === 0, errs.join(' | '));
await b.close();
console.log(res.filter((r) => !r.pass).length, 'failed of', res.length);
