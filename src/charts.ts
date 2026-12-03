import { formatPaise } from './money.ts';
import { html, Raw } from './views.ts';
import type { Dashboard } from './ledger.ts';

export const COLORS = { income: '#6BBF59', expense: '#DC2626', investment: '#0B2A55', loan: '#6B7280' };
const short = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'short', timeZone: 'UTC' });

/** Donut of month totals. Pure inline SVG, no library. */
export function donut(parts: { label: string; value: number; color: string }[]): Raw {
  const total = parts.reduce((s, p) => s + p.value, 0);
  const R = 60, C = 2 * Math.PI * R;
  let off = 0;
  const arcs = total ? parts.filter((p) => p.value > 0).map((p) => {
    const len = (p.value / total) * C;
    const el = `<circle r="${R}" cx="80" cy="80" fill="none" stroke="${p.color}" stroke-width="26" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 80 80)"><title>${p.label}: ${formatPaise(p.value)}</title></circle>`;
    off += len;
    return el;
  }).join('') : '';
  return html`<div class="donut"><svg viewBox="0 0 160 160" role="img" aria-label="Income, expense and investment split"><circle r="${R}" cx="80" cy="80" fill="none" stroke="#E5E7EB" stroke-width="26"/>${new Raw(arcs)}
<text x="80" y="84" text-anchor="middle" font-size="11" fill="#6B7280">${total ? '' : 'No entries'}</text></svg>
<ul class="legend">${parts.map((p) => html`<li><i style="background:${p.color}"></i>${p.label}<b>${formatPaise(p.value)}</b>${total ? html`<span class="muted">${Math.round((p.value / total) * 100)}%</span>` : ''}</li>`)}</ul></div>`;
}

/** Income vs expense for the last 6 months. */
export function bars(series: Dashboard['series']): Raw {
  const max = Math.max(1, ...series.flatMap((s) => [s.income, s.expense]));
  const H = 110, W = 320, slot = W / series.length;
  const g = series.map((s, i) => {
    const x = i * slot + slot / 2;
    const bar = (v: number, dx: number, color: string, label: string) => {
      const h = Math.max(v ? 2 : 0, (v / max) * H);
      return `<rect x="${x + dx}" y="${H - h + 10}" width="14" height="${h}" rx="2" fill="${color}"><title>${short(s.month)} ${label}: ${formatPaise(v)}</title></rect>`;
    };
    return bar(s.income, -16, COLORS.income, 'income') + bar(s.expense, 2, COLORS.expense, 'expense') +
      `<text x="${x}" y="140" text-anchor="middle" font-size="11" fill="#6B7280">${short(s.month)}</text>`;
  }).join('');
  return html`<svg viewBox="0 0 ${W} 150" style="max-width:440px;display:block" role="img" aria-label="Income and expense, last 6 months"><line x1="0" x2="${W}" y1="120" y2="120" stroke="#E5E7EB"/>${new Raw(g)}</svg>
<ul class="legend row-legend"><li><i style="background:${COLORS.income}"></i>Income</li><li><i style="background:${COLORS.expense}"></i>Expense</li></ul>`;
}
