// Reminder schedules. Pure date maths on 'YYYY-MM-DD' strings (year, month, day numbers only), so the server's time
// zone can never shift a date. "Today" is always passed in (see today() in people.ts, Asia/Kolkata).
export type Unit = 'day' | 'week' | 'month' | 'year';
/** unit null = one-time. dayOfMonth is the day originally chosen (a 31st stays a 31st after a short month). */
export type Rule = { start: string; dayOfMonth: number; n: number; unit: Unit | null; end?: string | null };

export const WINDOW_DAYS = 15;
export const FREQUENCIES = {
  once: { n: 1, unit: null }, weekly: { n: 1, unit: 'week' }, monthly: { n: 1, unit: 'month' },
  quarterly: { n: 3, unit: 'month' }, half_yearly: { n: 6, unit: 'month' }, yearly: { n: 1, unit: 'year' },
} as const;

const split = (iso: string) => iso.split('-').map(Number) as [number, number, number];
const iso = (y: number, m: number, d: number) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function addDays(date: string, days: number): string {
  const [y, m, d] = split(date);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function addMonths(date: string, months: number, day = split(date)[2]): string {
  const [y, m] = split(date);
  const t = y * 12 + (m - 1) + months;
  const ny = Math.floor(t / 12), nm = (t % 12) + 1;
  return iso(ny, nm, Math.min(day, daysIn(ny, nm)));
}

/** The k-th due date (k = 0, 1, ...), always counted from the first date, never from the previous one. Null = none (after the end, or one-time k > 0). */
export function dueDate(r: Rule, k: number): string | null {
  if (r.unit === null && k > 0) return null;
  const d = r.unit === null ? r.start
    : r.unit === 'day' ? addDays(r.start, k * r.n)
    : r.unit === 'week' ? addDays(r.start, k * r.n * 7)
    : addMonths(r.start, k * r.n * (r.unit === 'year' ? 12 : 1), r.dayOfMonth);
  return r.end && d > r.end ? null : d;
}

/** Every due date after `after` and up to `upTo` (both inclusive of upTo), at most `cap`. Dates are ISO strings, so < and > compare correctly. */
export function datesBetween(r: Rule, after: string, upTo: string, cap = 1000): string[] {
  const out: string[] = [];
  for (let k = 0; out.length < cap; k++) {
    const d = dueDate(r, k);
    if (d === null || d > upTo) break;
    if (d > after) out.push(d);
  }
  return out;
}

/** Where a due date sits relative to today: yesterday is overdue, today up to today + 15 is upcoming. */
export const classify = (due: string, today: string): 'overdue' | 'upcoming' | 'later' =>
  due < today ? 'overdue' : due <= addDays(today, WINDOW_DAYS) ? 'upcoming' : 'later';

/** "03/12/2026" -> "2026-12-03", or null if not a real date. */
export function parseDate(input: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(input.trim());
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo) ? iso(y, mo, d) : null;
}

/** The first due date on or after `from`, or null when the schedule has ended. */
export function nextDue(r: Rule, from: string): string | null {
  for (let k = 0; k < 20000; k++) {
    const d = dueDate(r, k);
    if (d === null || d >= from) return d;
  }
  return null;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ordinal = (d: number) => `${d}${d % 100 >= 11 && d % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][d % 10] ?? 'th'}`;
const dmy = (s: string) => s.split('-').reverse().join('/');

/** The schedule as one plain sentence, e.g. "On the 31st of every month, starting 31/01/2027." */
export function describe(f: { frequency: string; n: number; unit: Unit | null; start: string; dayOfMonth: number; end?: string | null }): string {
  const [y, m, d] = split(f.start);
  const every = f.n === 1 ? `Every ${f.unit}` : `Every ${f.n} ${f.unit}s`;
  const base = f.frequency === 'once' ? `Once, on ${dmy(f.start)}.`
    : f.frequency === 'weekly' ? `Every ${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, starting ${dmy(f.start)}.`
    : f.frequency === 'monthly' ? `On the ${ordinal(f.dayOfMonth)} of every month, starting ${dmy(f.start)}.`
    : f.frequency === 'yearly' ? `Every year on ${f.dayOfMonth} ${MONTHS[m - 1]}, starting ${dmy(f.start)}.`
    : `${every}, starting ${dmy(f.start)}.`;
  return f.end ? `${base} Ends on ${dmy(f.end)}.` : base;
}
