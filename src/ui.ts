// Small helpers for the new look (re-exported from views.ts). They only produce markup; the styles are in ui_css.ts under `.ui2`.
import { html, icon, Raw } from './views.ts';

/** Segmented tabs: real links, so they work without JavaScript. */
export const seg = (items: { href: string; label: string; on: boolean; count?: number }[], label: string) =>
  html`<nav class="seg" aria-label="${label}">${items.map((i) => html`<a href="${i.href}" class="${i.on ? 'on' : ''}"${new Raw(i.on ? ' aria-current="page"' : '')}>${i.label}${i.count === undefined ? '' : ' '}${i.count === undefined ? '' : html`<span class="ct">${i.count}</span>`}</a>`)}</nav>`;

/** Inline message with an icon and the right announcement role. */
export const banner = (kind: 'good' | 'bad' | 'warn', text: unknown) =>
  html`<div class="bn ${kind}" role="${kind === 'bad' ? 'alert' : 'status'}">${icon(kind === 'good' ? 'check' : 'alert')}<span>${text}</span></div>`;

/** Empty state: says what is missing; the action is passed only when the person may do it. */
export const empty = (title: string, text?: string, action?: { href: string; label: string }) =>
  html`<div class="empty"><b>${title}</b>${text ? html`<p>${text}</p>` : ''}${action ? html`<a class="btn" href="${action.href}">${action.label}</a>` : ''}</div>`;

/** One form field: label, optional marker, help under it, error under that. `control` is the input itself. */
export const field = (o: { id: string; label: string; optional?: boolean; help?: string; error?: string; attr?: string }, control: Raw) =>
  html`<div class="f"${new Raw(o.attr ?? '')}><label for="${o.id}">${o.label}${o.optional ? html` <span class="omk">(optional)</span>` : ''}</label>${control}${o.help ? html`<p class="help">${o.help}</p>` : ''}${o.error ? html`<p class="ferr">${o.error}</p>` : ''}</div>`;

/** Grouped surface with separators: one component for lists of similar rows. */
export const group = (rows: unknown[]) => html`<div class="group">${rows}</div>`;

/** Small status chip. */
export const chip = (text: unknown, tone: 'g' | 'navy' | 'red' | 'lt' | 'warn' = 'g') => html`<span class="tag sm ${tone}">${text}</span>`;
