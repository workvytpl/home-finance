import { ui2css } from './ui_css.ts';
export * from './ui.ts';

export class Raw {
  s: string;
  constructor(s: string) {
    this.s = s;
  }
}
export const esc = (v: unknown): string =>
  String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Template tag: interpolated values are HTML-escaped; nested html`` and arrays pass through. */
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Raw {
  const part = (v: unknown): string =>
    v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : esc(v ?? '');
  return new Raw(strings.reduce((out, s, i) => out + s + (i < vals.length ? part(vals[i]) : ''), ''));
}


const PATHS = {
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  leave: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  accounts: '<rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/>',
  members: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  categories: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>',
  income: '<line x1="17" y1="7" x2="7" y2="17"/><polyline points="17 17 7 17 7 7"/>',
  expense: '<line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/>',
  investment: '<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>',
  bank: '<path d="M3 21h18M5 21V10m4 11V10m6 11V10m4 11V10M2 10l10-7 10 7"/>',
  cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
  wallet: '<path d="M20 12V8H6a2 2 0 0 1 0-4h12v4"/><path d="M4 6v12a2 2 0 0 0 2 2h14v-4"/><path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/>',
  chart: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
  chevL: '<polyline points="15 18 9 12 15 6"/>',
  chevR: '<polyline points="9 18 15 12 9 6"/>',
  close: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  transfer: '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>',
  ban: '<circle cx="12" cy="12" r="10"/><line x1="4.9" y1="4.9" x2="19.1" y2="19.1"/>',
  fuel: '<path d="M4 22V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v17"/><path d="M3 22h12"/><path d="M14 10h2a2 2 0 0 1 2 2v3a1.5 1.5 0 0 0 3 0V8l-3-3"/><rect x="6" y="6" width="6" height="4"/>',
  tax: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="15" x2="15" y2="15"/>',
  cart: '<circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>',
  bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  medical: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>',
  dots: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  percent: '<line x1="19" y1="5" x2="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
  car: '<path d="M5 17h14M3 13l2-6h14l2 6v4H3z"/><circle cx="7.5" cy="17" r="1.5"/><circle cx="16.5" cy="17" r="1.5"/>',
  food: '<path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4z"/><line x1="6" y1="1" x2="6" y2="4"/><line x1="10" y1="1" x2="10" y2="4"/><line x1="14" y1="1" x2="14" y2="4"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  bag: '<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  plane: '<path d="M17.8 19.2L16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  film: '<rect x="2" y="2" width="20" height="20" rx="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/>',
  phone: '<rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  gift: '<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
  paperclip: '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  coins: '<circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M7 6h1v4"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  pause: '<line x1="8" y1="5" x2="8" y2="19"/><line x1="16" y1="5" x2="16" y2="19"/>',
  play: '<polygon points="6 4 20 12 6 20 6 4"/>',
  archive: '<polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/>',
  check: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
  alert: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  loan: '<path d="M3 21h18M5 21V10m4 11V10m6 11V10m4 11V10M2 10l10-7 10 7"/>',
};
export type IconName = keyof typeof PATHS;
export const icon = (name: keyof typeof PATHS): Raw =>
  new Raw(`<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`);

/** Icons the owner can pick for a category. */
export const PICKABLE = ['fuel', 'home', 'tax', 'cart', 'bolt', 'medical', 'dots', 'briefcase', 'percent', 'cash', 'bank', 'investment',
  'car', 'food', 'book', 'bag', 'plane', 'film', 'phone', 'shield', 'gift', 'coins', 'categories'] as const;
/** A category's own icon, or its type icon when none is set. */
export const catIcon = (c: { icon?: string | null; type: string }): Raw =>
  icon(((PICKABLE as readonly string[]).includes(c.icon ?? '') ? c.icon : c.type) as keyof typeof PATHS);
export const iconPicker = (current: string | null): Raw => html`<label>Icon</label><div class="picker" role="radiogroup" aria-label="Icon">
<label class="pk" title="Default"><input type="radio" name="icon" value="" aria-label="Automatic" ${new Raw(current ? '' : 'checked')}><span>Auto</span></label>${
  PICKABLE.map((k) => html`<label class="pk" title="${k}"><input type="radio" name="icon" value="${k}" aria-label="${k}" ${new Raw(current === k ? 'checked' : '')}><span>${icon(k)}</span></label>`)}</div>`;

export const wordmark = `<span class="wm"><span style="color:#0B2A55">Veedu</span><span style="color:#6BBF59">Pay</span></span>`;

/** Web-only wordmark for the new look: a darker green that reads on white. Emails and old pages keep `wordmark`. */
export const wordmarkWeb = `<span class="wm"><span class="v">Veedu</span><span class="p">Pay</span></span>`;

export type Me = { userId: string; familyId: string; memberId: string; name: string; isAdmin: boolean; familyName?: string; families?: { family_id: string; name: string; is_admin: boolean }[]; reminders?: { overdue: number; upcoming: number } };

const css = `
@font-face{font-family:Inter;font-style:normal;font-weight:400;font-display:swap;src:url(/fonts/inter-latin-400-normal.woff2) format('woff2')}
@font-face{font-family:Inter;font-style:normal;font-weight:500;font-display:swap;src:url(/fonts/inter-latin-500-normal.woff2) format('woff2')}
@font-face{font-family:Inter;font-style:normal;font-weight:600;font-display:swap;src:url(/fonts/inter-latin-600-normal.woff2) format('woff2')}
@font-face{font-family:Inter;font-style:normal;font-weight:700;font-display:swap;src:url(/fonts/inter-latin-700-normal.woff2) format('woff2')}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;flex-direction:column;font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1F2937;background:#F9FAFB;line-height:1.4}
.wm{font-weight:800;letter-spacing:-.5px;font-size:1.4rem}
header{background:#fff;border-bottom:3px solid #6BBF59;position:sticky;top:0;z-index:5}.bar{padding:.6rem 1rem;display:flex;align-items:center;gap:.8rem}.bar .wm{flex:1 0 auto;white-space:nowrap}.fam{min-width:0;flex:0 1 auto;max-width:45vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.85rem;font-weight:600;color:#0B2A55;background:#ECF8E9;border-radius:999px;padding:.25rem .7rem}
.shell{flex:1;display:flex;align-items:stretch}
.tabs{position:sticky;bottom:0;z-index:5;display:flex;background:#fff;border-top:1px solid #E5E7EB;box-shadow:0 -2px 8px rgba(0,0,0,.06)}
.tabs a{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-height:60px;color:#6B7280;font-size:.7rem;font-weight:500;text-decoration:none;border-top:3px solid transparent}
.tabs a svg{width:24px;height:24px}.tabs a.on{color:#0B2A55;font-weight:700;border-top-color:#6BBF59;background:#ECF8E9}
.stats{display:grid;grid-template-columns:1fr 1fr;gap:.6rem;margin:.6rem 0}.stat{background:#fff;border:1px solid #E5E7EB;border-radius:10px;padding:.7rem .9rem;border-left:4px solid var(--c)}
.stat .k{display:flex;align-items:center;gap:.4rem;color:#6B7280;font-size:.85rem;font-weight:600}.stat b{display:block;font-size:1.15rem;color:#1F2937;margin-top:.2rem}.stat small{color:#9CA3AF;font-size:.72rem}
.donut{display:flex;align-items:center;gap:1rem;flex-wrap:wrap}.card .donut svg{width:150px;flex-shrink:0}
.legend{list-style:none;padding:0;margin:.3rem 0;flex:1;min-width:150px;font-size:.88rem}.legend li{display:flex;align-items:center;gap:.5rem;padding:.2rem 0}.legend b{margin-left:auto}.legend i{width:10px;height:10px;border-radius:3px;display:inline-block}
.row-legend{display:flex;gap:1rem}.card svg{width:100%;height:auto}
.hbar{margin:.55rem 0}.hbar .t{display:flex;align-items:center;gap:.5rem;font-size:.9rem}.hbar .t b{margin-left:auto}.hbar .t svg{width:18px;height:18px;color:#6B7280}
.hbar .tr{height:8px;background:#F3F4F6;border-radius:4px;margin-top:.25rem}.hbar .tr i{display:block;height:100%;background:#0B2A55;border-radius:4px}
.picker{display:grid;grid-template-columns:repeat(auto-fill,minmax(46px,1fr));gap:.4rem}
label.pk{margin:0;font-weight:500;font-size:.75rem;color:#6B7280}.pk input{display:none}
.pk span{display:flex;align-items:center;justify-content:center;height:42px;border:1px solid #E5E7EB;border-radius:8px;background:#fff;color:#374151;cursor:pointer}
.pk input:checked+span{border:2px solid #6BBF59;background:#ECF8E9;color:#0B2A55}
.seg{display:flex;gap:.4rem;margin-bottom:.8rem}.seg a{flex:1;display:flex;align-items:center;justify-content:center;min-height:44px;text-align:center;padding:.55rem;border:1px solid #E5E7EB;border-radius:8px;background:#fff;color:#374151;text-decoration:none;font-weight:600;font-size:.9rem}.seg a.on{background:#0B2A55;color:#fff;border-color:#0B2A55}
.amt{font-size:1.6rem;font-weight:700}.pos{color:#2F7D1F}.filters{display:flex;gap:.5rem}.filters>*{flex:1}
details.me{position:relative}summary{list-style:none;cursor:pointer}summary::-webkit-details-marker{display:none}
.av{width:38px;height:38px;border-radius:50%;background:#0B2A55;color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;border:2px solid #6BBF59}
.menu{position:absolute;right:0;top:46px;background:#fff;border:1px solid #E5E7EB;border-radius:10px;padding:.8rem 1rem;width:min(260px,calc(100vw - 1.5rem));z-index:6;box-shadow:0 4px 12px rgba(0,0,0,.1)}
.menu button{margin-top:.6rem;width:100%}.menu a{display:flex;align-items:center;gap:.75rem;min-height:44px;padding:0 .4rem;border-radius:8px;color:#374151;font-weight:500;text-decoration:none}.menu a.on{color:#0B2A55;font-weight:700}.menu .fs{display:flex;justify-content:space-between;gap:.5rem;margin:0;background:none;color:#374151;font-weight:500;min-height:44px;align-items:center;text-align:left}.menu .fs.on{color:#0B2A55;font-weight:700}.menu .fs small{color:#9CA3AF;font-weight:400}.menu .sec{color:#9CA3AF;font-size:.7rem;font-weight:600;letter-spacing:.1em;margin:.6rem 0 0}.menu hr{border:0;border-top:1px solid #E5E7EB;margin:.5rem 0}
main{flex:1;min-width:0;max-width:680px;margin:0 auto;padding:1rem}
h1{color:#0B2A55;font-size:1.3rem}h2{color:#0B2A55;font-size:1.05rem;margin-top:1.5rem}
.card{background:#fff;border:1px solid #E5E7EB;border-radius:10px;padding:.8rem 1rem;margin:.6rem 0}
.row{display:flex;justify-content:space-between;gap:.5rem;align-items:center;flex-wrap:wrap}
.muted{color:#6B7280;font-size:.9rem}.neg{color:#B91C1C}
label{display:block;margin:.6rem 0 .2rem;font-weight:600;font-size:.9rem}
input,select{width:100%;padding:.6rem;border:1px solid #E5E7EB;border-radius:8px;font:inherit;background:#fff}
button{background:#0B2A55;color:#fff;border:0;border-radius:8px;padding:.6rem 1rem;font:inherit;font-weight:600;cursor:pointer;margin-top:.8rem}
button.link{background:none;color:#0B2A55;padding:0;margin:0;text-decoration:underline}
main form button:not(.link):not(.ib){width:100%;padding:.75rem 1rem;font-size:1rem}
button.danger{background:#fff;color:#B91C1C;border:1px solid #B91C1C}
form.card button{margin-top:1rem}
.fam-row{display:flex;justify-content:space-between;align-items:center;gap:.8rem}.fam-row.cur{border-color:#6BBF59;background:#F4FBF2}.fam-row form{margin:0}.badge{background:#6BBF59;color:#fff;font-size:.75rem;font-weight:700;border-radius:999px;padding:.2rem .7rem}button.sm{width:auto;margin:0;padding:.5rem 1.1rem}
details.acc{background:#fff;border:1px solid #E5E7EB;border-radius:10px;margin:.6rem 0}details.acc summary{padding:.9rem 1rem;font-weight:600;color:#0B2A55;min-height:44px}details.acc form{padding:0 1rem 1rem}details.acc button{margin-top:1rem}
details.acc.top{background:none;border:0}details.acc.top>summary{padding:0 0 .6rem}details.acc.top>form{background:#fff;border:1px solid #E5E7EB;border-radius:10px;padding:0 1rem 1rem;margin-bottom:.8rem}details.acc>summary{display:flex;justify-content:space-between;align-items:center;gap:.8rem;list-style:none;cursor:pointer}details.acc.cur{border-color:#6BBF59;background:#F4FBF2}details.acc.cur>summary{padding:.8rem 1rem}.chip{display:inline-flex;align-items:center;gap:.35rem;color:#0B2A55;font-weight:600;font-size:.9rem;border:1px solid #D1D5DB;background:#fff;border-radius:999px;padding:.35rem .8rem;white-space:nowrap}.chip .ic{width:16px;height:16px}
svg.ic{width:20px;height:20px;flex-shrink:0}
.ib{background:none;color:#0B2A55;padding:.4rem;margin:0;display:inline-flex;border-radius:8px}.ib:hover{background:#ECF8E9}
.acts{display:flex;align-items:center}.lead{display:flex;align-items:center;gap:.6rem}.off{opacity:.5;text-decoration:line-through}
.actions{display:flex;gap:.6rem;margin-top:1rem}.actions>*{flex:1;margin:0!important}
a.cancel{display:flex;align-items:center;justify-content:center;border:1px solid #E5E7EB;border-radius:8px;padding:.75rem 1rem;color:#0B2A55;font-weight:600;text-decoration:none;background:#fff}
a.icon{color:#0B2A55;display:inline-flex;padding:.4rem;border-radius:8px}a.icon:hover{background:#ECF8E9}
.fab{z-index:1;position:fixed;right:1.2rem;bottom:5.6rem;width:56px;height:56px;border-radius:50%;background:#6BBF59;color:#0B2A55;font-size:2rem;font-weight:700;display:flex;align-items:center;justify-content:center;text-decoration:none;box-shadow:0 4px 12px rgba(0,0,0,.25)}
.tag{background:#6BBF59;color:#0B2A55;border-radius:6px;padding:.1rem .5rem;font-size:.8rem;font-weight:600}
.ok{background:#ECF8E9;border:1px solid #6BBF59;padding:.6rem 1rem;border-radius:8px}
.err{background:#FEF2F2;border:1px solid #B91C1C;color:#B91C1C;padding:.6rem 1rem;border-radius:8px}
form.inline{display:inline}
.alt{display:flex;align-items:center;justify-content:center;min-height:44px;margin-top:.4rem;color:#0B2A55;font-weight:600;text-decoration:none;border-radius:8px}.alt:hover{background:#ECF8E9}
.tag.g{background:#E5E7EB;color:#374151}.tags{display:flex;gap:.4rem;flex-wrap:wrap;margin-top:.4rem}.nm{overflow-wrap:anywhere}
a.rem{display:block;color:inherit;text-decoration:none}a.rem .row{flex-wrap:nowrap}
input[type=checkbox],input[type=radio]{width:22px;height:22px;padding:0;margin:0;flex-shrink:0}
label.opt{display:flex;align-items:center;gap:.6rem;min-height:44px;margin:0;font-weight:500}label.grow{flex:1}.mrow{display:flex;align-items:center;gap:.5rem}.mrow select{width:auto;min-height:44px;max-width:45%}
[hidden]{display:none!important}.actions.col{flex-direction:column}a.danger-link{color:#B91C1C}
.bell{position:relative;flex:0 0 auto;width:44px;height:44px;display:flex;align-items:center;justify-content:center;color:#0B2A55;border-radius:50%;margin-right:-.4rem}.bell:hover{background:#ECF8E9}.bell svg{width:24px;height:24px}
.bell b{position:absolute;top:2px;right:0;min-width:18px;height:18px;padding:0 4px;border-radius:9px;background:#B91C1C;color:#fff;font-size:.7rem;font-weight:700;line-height:18px;text-align:center}
@media(max-width:380px){.bar{padding:.6rem .6rem;gap:.4rem}.bar .wm{font-size:1.2rem}.fam{max-width:30vw;padding:.25rem .5rem;font-size:.78rem}.bell{width:40px;margin-right:-.2rem}}
a.stat{--c:#0B2A55;display:block;color:inherit;text-decoration:none;min-height:44px}a.stat.late{--c:#B91C1C}a.stat.late b{color:#B91C1C}.stat .k{flex-wrap:wrap}
.tag.red{background:#FEE2E2;color:#B91C1C}.tag.navy{background:#E0E7F2;color:#0B2A55}button.ghost{background:#fff;color:#0B2A55;border:1px solid #0B2A55}.card .actions{margin-top:.6rem}.card .actions button{margin-top:0}.note{font-size:.85rem;color:#374151;margin:.4rem 0 0}
.hint{text-align:center;font-size:.8rem;color:#9CA3AF;margin-top:1.2rem}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #0B2A55;outline-offset:2px}
#rf input:not([type=checkbox]):not([type=radio]),#rf select{min-height:44px}#rf input,#rf select{accent-color:#0B2A55}
.card .actions form:first-child:not(:last-child){flex:1.6}
.seg.sm{gap:.3rem;margin-bottom:.6rem}.seg.sm a{min-height:40px;padding:.3rem .4rem;font-size:.85rem;border-radius:8px}
.sub{display:flex;justify-content:space-between;align-items:center;gap:.5rem 1rem;flex-wrap:wrap;margin:0 0 .6rem}.sub a{color:#0B2A55;font-weight:600;font-size:.85rem;text-decoration:none;min-height:44px;display:inline-flex;align-items:center}
.kv{display:flex;justify-content:space-between;align-items:flex-start;gap:1rem;padding:.45rem 0}.kv+.kv{border-top:1px solid #F3F4F6}.kv>:first-child{flex:0 0 auto;color:#6B7280;font-size:.9rem}.kv>:last-child{text-align:right;min-width:0;overflow-wrap:anywhere}
.card.kvs{padding-top:.35rem;padding-bottom:.35rem}.tool{display:flex;gap:.5rem;margin:0 0 .6rem}.tool>*{flex:1;margin:0}.tool form{display:flex}.tool form button{margin:0}
.tb{display:flex;align-items:center;justify-content:center;gap:.4rem;min-height:44px;width:100%;padding:0 .5rem;border:1px solid #E5E7EB;border-radius:8px;background:#fff;color:#0B2A55;font:inherit;font-size:.9rem;font-weight:600;text-decoration:none;cursor:pointer}.tb svg{width:18px;height:18px}
.tool form button.tb{padding:0 .5rem;font-size:.9rem}.tb.danger{color:#B91C1C;border-color:#FECACA}
.tag.sm{font-size:.72rem;padding:.05rem .45rem}.tag.lt{background:#ECF8E9;color:#2F7D1F}.rem .tags{margin-top:.3rem}.row.top{flex-wrap:nowrap;align-items:flex-start}.row.top>b:last-child:not(:first-child){flex:0 0 auto}
.ncard .sub2{display:flex;justify-content:space-between;align-items:center;gap:.5rem;margin-top:.2rem}
main .ncard .actions form button{min-height:44px;padding:.4rem .6rem;font-size:.9rem}main .tool form button.tb{padding:0 .5rem;font-size:.9rem}
a.cancel`;

const bell = (n: number) => html`<a class="bell" href="/notifications" aria-label="Notifications, ${n} pending" title="Notifications">${icon('bell')}${n ? html`<b>${n > 99 ? '99+' : n}</b>` : ''}</a>`;

/** Opt-in to the new look (docs/UI_REDESIGN_PLAN.md D2). Without it a page renders exactly as before. */
export type Ui2 = { action?: { href: string; label: string; kind?: 'sec' }; back?: { href: string; label: string }; form?: boolean; wide?: boolean };

const MENU_JS = `<script>(function(){var d=document.querySelector('details.me');if(!d)return;var s=d.querySelector('summary');
d.addEventListener('keydown',function(e){if(e.key==='Escape'&&d.open){d.open=false;s.focus()}});
document.addEventListener('click',function(e){if(d.open&&!d.contains(e.target))d.open=false});
d.addEventListener('toggle',function(){s.setAttribute('aria-expanded',d.open?'true':'false')});s.setAttribute('aria-expanded','false')})()</script>`;

export function layout(me: Me | undefined, title: string, body: Raw, flash?: string, path = '', ui2?: Ui2): string {
  const link = (href: string, label: string, ic: keyof typeof PATHS) => {
    const on = href === '/' ? path === '/' : path.startsWith(href);
    return html`<a href="${href}" title="${label}" class="${on ? 'on' : ''}"${new Raw(ui2 && on ? ' aria-current="page"' : '')}>${icon(ic)}<span>${label}</span></a>`;
  };
  const [kind, ...msg] = (flash ?? '').split(':');
  const nav = me ? html`<nav class="tabs"${new Raw(ui2 ? ' aria-label="Main"' : '')}>${link('/', 'Home', 'home')}${link('/entries', 'Entries', 'list')}${link('/wallets', 'Wallets', 'wallet')}${link('/investments', 'Investments', 'investment')}${link('/loans', 'Loans', 'loan')}</nav>` : '';
  if (ui2) {
    const sw = (me?.families ?? []).map((f) => html`<form method="post" action="/families/switch"><input type="hidden" name="id" value="${f.family_id}"><button class="fs ${f.family_id === me!.familyId ? 'on' : ''}"${f.family_id === me!.familyId ? ' disabled aria-current="true"' : ''}><span>${f.name}</span><small>${f.is_admin ? 'Owner' : 'Member'}${f.family_id === me!.familyId ? ' ✓' : ''}</small></button></form>`);
    const menu = me ? html`<div class="menu"><div class="who"><b>${me.name}</b>${me.name.trim().toLowerCase() === (me.isAdmin ? 'owner' : 'member') ? '' : html`<span class="muted">${me.isAdmin ? 'Owner' : 'Member'}</span>`}</div>
${me.families?.length ? html`<div class="sec">Family</div>${sw}${link('/families', 'Manage / create family', 'accounts')}` : ''}
<div class="sec">Personal</div>${link('/profile', 'My profile', 'members')}${link('/reminders', 'Reminders', 'bell')}${link('/summary', 'Summary', 'chart')}
${me.isAdmin ? html`<div class="sec">Administration</div>${link('/accounts', 'Accounts', 'accounts')}${link('/members', 'Members', 'members')}${link('/categories', 'Categories', 'categories')}` : ''}
<form method="post" action="/logout"><button class="btn sec out">Log out</button></form></div>` : '';
    const ph = html`<div class="ph"><h1>${title}</h1>${ui2.action ? html`<a class="btn ${ui2.action.kind ?? ''}" href="${ui2.action.href}">${ui2.action.kind ? '' : icon('plus')}${ui2.action.label}</a>` : ''}</div>`;
    return html`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${title} · VeeduPay</title>
<style>${new Raw(css)}${new Raw(ui2css)}</style></head><body class="ui2"><a class="skip" href="#main">Skip to content</a>
<header><div class="bar">${new Raw(wordmarkWeb)}${me?.familyName ? html`<span class="fam" title="Active family: ${me.familyName}">${me.familyName}</span>` : ''}${
      me ? html`${me.reminders ? bell(me.reminders.overdue + me.reminders.upcoming) : ''}<details class="me"><summary aria-label="Menu"><div class="av">${me.name.trim()[0]!.toUpperCase()}</div></summary>${menu}</details>` : ''
    }</div></header>
<div class="shell"><main id="main"><div class="col${ui2.form ? ' form' : ''}${ui2.wide ? ' wide' : ''}">${flash ? html`<div class="bn ${kind === 'ok' ? 'good' : 'bad'}" role="${kind === 'ok' ? 'status' : 'alert'}">${icon(kind === 'ok' ? 'check' : 'alert')}<span>${msg.join(':')}</span></div>` : ''}${
      ui2.back ? html`<a class="back" href="${ui2.back.href}"><span aria-hidden="true">‹</span> ${ui2.back.label}</a>` : ''}${ph}${body}</div></main></div>
${nav}${me ? new Raw(MENU_JS) : ''}
</body></html>`.s;
  }
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · VeeduPay</title>
<style>${new Raw(css)}</style></head><body>
<header><div class="bar">${new Raw(wordmark)}${me?.familyName ? html`<span class="fam" title="Active family">${me.familyName}</span>` : ''}${
    me
      ? html`${me.reminders ? bell(me.reminders.overdue + me.reminders.upcoming) : ''}<details class="me"><summary aria-label="Menu"><div class="av">${me.name.trim()[0]!.toUpperCase()}</div></summary>
<div class="menu"><b>${me.name}</b>${me.name.trim().toLowerCase() === (me.isAdmin ? 'owner' : 'member') ? '' : html`<div class="muted">${me.isAdmin ? 'Owner' : 'Member'}</div>`}<hr>
${me.families?.length ? html`<div class="sec">FAMILY</div>${me.families.map((f) => html`<form method="post" action="/families/switch"><input type="hidden" name="id" value="${f.family_id}"><button class="fs ${f.family_id === me.familyId ? 'on' : ''}"${f.family_id === me.familyId ? ' disabled' : ''}><span>${f.name}</span><small>${f.is_admin ? 'Owner' : 'Member'}${f.family_id === me.familyId ? ' ✓' : ''}</small></button></form>`)}${link('/families', 'Manage / create family', 'accounts')}<hr>` : ''}
${link('/profile', 'My profile', 'members')}${link('/reminders', 'Reminders', 'bell')}${link('/summary', 'Summary', 'chart')}${
          me.isAdmin ? html`<div class="sec">ADMIN</div>${link('/accounts', 'Accounts', 'accounts')}${link('/members', 'Members', 'members')}${link('/categories', 'Categories', 'categories')}` : ''
        }<hr><form method="post" action="/logout"><button>Log out</button></form></div></details>`
      : ''
  }</div></header>
<div class="shell"><main>${flash ? html`<p class="${kind === 'ok' ? 'ok' : 'err'}">${msg.join(':')}</p>` : ''}<h1>${title}</h1>${body}</main></div>
${nav}
</body></html>`.s;
}

export function addedEmail(name: string, family: string, link: string): string {
  return html`<div style="font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1F2937;max-width:480px">
<p>${new Raw(wordmark)}</p><p>Hi ${name},</p>
<p>You were added to the family <b>${family}</b>. You can already use it with your usual login. Open the menu and choose Switch family.</p>
<p><a href="${link}" style="background:#0B2A55;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Open the app</a></p>
<p>Rgds,<br>VeeduPay Team</p></div>`.s;
}

export function inviteEmail(name: string, link: string): string {
  return html`<div style="font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1F2937;max-width:480px">
<p>${new Raw(wordmark)}</p><p>Hi ${name},</p>
<p>You have been invited to VeeduPay. Open the link to verify your email and set a password. It works for 7 days.</p>
<p><a href="${link}" style="background:#0B2A55;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Accept invite</a></p>
<p>Rgds,<br>VeeduPay Team</p></div>`.s;
}
