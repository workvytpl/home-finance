// Money is whole paise (integer). Numbers are safe up to ~9e15, we cap far below that.
export const MAX_PAISE = 1e13; // ₹100 billion

/** "₹1,23,456.78" or "500" or "-20.5" -> paise, or null if not a valid amount. */
export function parseRupees(input: string): number | null {
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(input.replace(/[₹,\s]/g, ''));
  if (!m) return null;
  const paise = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  if (paise > MAX_PAISE) return null;
  return m[1] && paise ? -paise : paise;
}

/** paise -> "₹1,23,456.78" (Indian digit grouping). */
export function formatPaise(paise: number): string {
  const abs = Math.abs(paise);
  const whole = String(Math.floor(abs / 100));
  const head = whole.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ',');
  const grouped = head ? `${head},${whole.slice(-3)}` : whole;
  return `${paise < 0 ? '-' : ''}₹${grouped}.${String(abs % 100).padStart(2, '0')}`;
}

/** "2026-12-02" -> "02/12/2026" */
export const formatDate = (iso: string): string => iso.split('-').reverse().join('/');
