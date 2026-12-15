import type { Db } from './db.ts';
import { UserError } from './ledger.ts';
import type { Actor } from './ledger.ts';
import type { Q } from './budgets.ts';
import { formatDate, formatPaise } from './money.ts';
import { group, html, Raw } from './views.ts';

// Shared by the loan and investment edit screens: the edit history (record_audit, insert-only), the stale-edit check and the notes block.

export const NOTE_MAX = 1000;
export const REASON_MAX = 300;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const validDate = (d: string) => /^\d{4}-\d\d-\d\d$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;

export const onlyOwner = (a: Actor, what: string) => { if (!a.isAdmin) throw new UserError(`Only the owner can edit ${what}.`); };

/** Stale-edit check: the form carries the record's version (updated_at as text); a save made from an older page is refused. */
export const STALE = 'This was changed by someone else while you were editing. Reload the page and try again.';

/** Writes the edit history row with only the fields that changed. Returns false (and writes nothing) when nothing changed. */
export async function recordEdit(q: Q, a: Actor, kind: 'loan' | 'investment' | 'facility' | 'insurance', id: string, before: Record<string, unknown>, after: Record<string, unknown>, reason?: string): Promise<boolean> {
  const keys = Object.keys(after).filter((k) => (before[k] ?? null) !== (after[k] ?? null));
  if (!keys.length) return false;
  const why = (reason ?? '').replace(/\s+/g, ' ').trim().slice(0, REASON_MAX) || null;
  if (!why && (kind === 'loan' || kind === 'investment')) throw new UserError('Enter the reason for this change.');
  const pick = (o: Record<string, unknown>) => JSON.stringify(Object.fromEntries(keys.map((k) => [k, o[k] ?? null])));
  await q('insert into record_audit (actor_id, kind, record_id, old_value, new_value, reason) values ($1, $2, $3, $4, $5, $6)', [a.memberId, kind, id, pick(before), pick(after), why]);
  return true;
}

export type EditRow = { at: string; who: string; changed: string[]; reason: string | null; old: Record<string, unknown>; new: Record<string, unknown> };
export async function editHistory(pool: Db, id: string, limit = 10): Promise<EditRow[]> {
  const rows = (await pool.query(
    `select (r.at at time zone 'Asia/Kolkata')::date::text d, m.name who, r.new_value, r.old_value, r.reason from record_audit r join members m on m.id = r.actor_id
      where r.record_id = $1 order by r.at desc limit $2`, [id, limit])).rows;
  return rows.map((r) => ({ at: r.d, who: r.who, changed: Object.keys(r.new_value), reason: r.reason, old: r.old_value, new: r.new_value }));
}

/** An old or new value in the history: money fields (named *Paise or total/target/maturityAmt) are shown as rupees. */
const MONEY_KEYS = new Set(['total', 'target', 'maturityAmt']);
const shown = (v: unknown, k: string) => (v === null || v === undefined || v === '' ? '(none)' : MONEY_KEYS.has(k) && typeof v === 'number' ? formatPaise(v) : String(v));

export const historyBlock = (rows: EditRow[], labels: Record<string, string>) => rows.length
  ? html`<h2>Edit history</h2>${group(rows.map((r) => html`<div class="lrow"><div class="top"><span class="t1">${r.who}</span><span class="t2">${formatDate(r.at)}</span></div><div class="t2">Changed: ${r.changed.map((k) => labels[k] ?? k).join(', ')}</div>${r.changed.map((k) => html`<div class="t2">${labels[k] ?? k}: ${shown(r.old[k], k)} → ${shown(r.new[k], k)}</div>`)}${r.reason ? html`<div class="t2">Reason: ${r.reason}</div>` : ''}</div>`))}`
  : html``;

/** The saved note, escaped by html``, line breaks kept by CSS. `show` is false for people who may not read notes. */
export const noteBlock = (note: string | null | undefined, show = true): Raw =>
  !show ? html`` : note ? html`<h2>Notes</h2><p class="note">${note}</p>` : html`<h2>Notes</h2><p class="muted plain">No notes added.</p>`;

export const cleanNote = (s: string) => s.replace(/\r\n?/g, '\n').trim().slice(0, NOTE_MAX) || null;
export const hidden = (o: Record<string, string>) => new Raw(Object.entries(o).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`.s).join(''));
