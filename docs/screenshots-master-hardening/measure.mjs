// Shared in-page measurements. Injected with page.evaluate(MEASURE). Synthetic data only.
export const MEASURE = () => {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const bgOf = (el) => { const stack = []; let n = el, image = false; while (n && n.nodeType === 1) { const s = getComputedStyle(n); if (s.backgroundImage !== 'none') image = true; const c = parse(s.backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 0.99) break; } n = n.parentElement; } let base = { r: 255, g: 255, b: 255, a: 1 }; for (const c of stack.reverse()) base = over(c, base); return { color: base, image }; };
  const label = (el) => (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '')).slice(0, 60);
  const text = [], worst = {};
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t; (t = walker.nextNode());) {
    if (!t.nodeValue.trim()) continue; const el = t.parentElement; if (!el || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue;
    const s = getComputedStyle(el); const r = el.getBoundingClientRect(); if (s.visibility === 'hidden' || s.display === 'none' || !r.width || !r.height) continue;
    if (el.closest('details:not([open]) > :not(summary)')) continue; // closed details content is not on screen
    const fg = parse(s.color); const bg = bgOf(el); const eff = over({ ...fg, a: fg.a * (+s.opacity) }, bg.color);
    const px = parseFloat(s.fontSize), bold = +s.fontWeight >= 700, large = px >= 24 || (px >= 18.66 && bold);
    const rt = +ratio(eff, bg.color).toFixed(2), need = large ? 3 : 4.5;
    text.push({ el: label(el), sample: t.nodeValue.trim().slice(0, 30), ratio: rt, need, fail: rt < need, image: bg.image });
  }
  const gfx = [];
  for (const bar of document.querySelectorAll('.pbar')) { const fill = bar.querySelector('i'); if (!fill) continue; const track = parse(getComputedStyle(bar).backgroundColor), f = parse(getComputedStyle(fill).backgroundColor); const border = parse(getComputedStyle(bar).borderTopColor); const page = bgOf(bar.parentElement).color;
    gfx.push({ kind: 'bar fill vs track', ratio: +ratio(f, over(track, page)).toFixed(2), need: 3 }, { kind: 'bar edge vs page', ratio: +ratio(border, page).toFixed(2), need: 3 }); }
  for (const el of document.querySelectorAll('main input:not([type=hidden]):not([type=checkbox]):not([type=radio]), main select')) { const b = parse(getComputedStyle(el).borderTopColor); gfx.push({ kind: 'field border vs page', ratio: +ratio(b, bgOf(el.parentElement).color).toFixed(2), need: 3 }); }
  const fails = text.filter((x) => x.fail), seen = new Set(), uniq = fails.filter((x) => { const k = x.el + x.sample; if (seen.has(k)) return false; seen.add(k); return true; });
  const nav = document.querySelector('nav.tabs'); const main = document.querySelector('main') ?? document.body;
  scrollTo(0, 1e7); // at the very bottom of the page, is the last piece of content above the bottom navigation?
  const navTop = nav ? nav.getBoundingClientRect().top : null; const last = [...main.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().height).pop();
  const endOk = nav && last ? last.getBoundingClientRect().bottom <= navTop + 1 : null; scrollTo(0, 0);
  return {
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
    h1: document.querySelectorAll('h1').length,
    small: [...document.querySelectorAll('main a.btn,main button,main input:not([type=hidden]):not([type=checkbox]):not([type=radio]),main select,main summary,main .seg a,main a.lrow')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.height && (r.height < 43.5 || r.width < 43.5) && !e.closest('details:not([open]) > :not(summary)'); }).map((e) => label(e) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height)).slice(0, 8),
    navSticky: nav ? getComputedStyle(nav).position : null, navHeight: nav ? Math.round(nav.getBoundingClientRect().height) : null,
    contentEndsAboveNav: endOk,
    textChecked: text.length, minTextRatio: text.length ? Math.min(...text.map((x) => x.ratio)) : null, textFails: uniq.slice(0, 12), textFailCount: uniq.length, lowest: [...text].sort((a, b) => a.ratio - b.ratio).slice(0, 4),
    gfx, minGfxRatio: gfx.length ? Math.min(...gfx.map((x) => x.ratio)) : null,
  };
};
