import type { Db, Tx } from './db.ts';

/** A request refused by a limit (wait, or too many emails). The message is safe to show. */
export class LimitError extends Error {}

const num = (key: string, dflt: number): number => {
  const v = process.env[key];
  return v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : dflt;
};
/** Settings come from the environment, read every time, so they can change without a rebuild. */
export const settings = () => ({
  maxEmailsPerHour: num('MAX_EMAILS_PER_HOUR', 60),
  maxEmailsPerDay: num('MAX_EMAILS_PER_DAY', 500),
  maxFamilies: num('MAX_FAMILIES_PER_USER', 3),
  linkMinutes: num('LINK_MINUTES', 10),
  resendSeconds: num('RESEND_SECONDS', 60),
  signupsPerIpHour: num('MAX_SIGNUPS_PER_IP_HOUR', 10),
});

/** Runs `fn` in one transaction holding a lock on `key`, so two quick taps cannot both pass a check-then-insert. */
export async function locked<T>(db: Db, key: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query('select pg_advisory_xact_lock(hashtext($1))', [key]);
    const r = await fn(c);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Counts one email against the hourly and daily caps and records it. False = over a cap: send nothing. */
export async function reserveEmail(db: { query: Tx['query'] }, to: string, kind: string): Promise<boolean> {
  const s = settings();
  const r = (await db.query(
    `select count(*) filter (where sent_at > now() - interval '1 hour')::int h, count(*)::int d from email_log where sent_at > now() - interval '1 day'`)).rows[0];
  if (r.h >= s.maxEmailsPerHour || r.d >= s.maxEmailsPerDay) return false;
  await db.query('insert into email_log (to_email, kind) values ($1, $2)', [to, kind]);
  return true;
}

/** True if a link of this kind was already made for this person within the wait. Table and column are fixed names from our code, never input. */
export const tooSoon = async (db: { query: Tx['query'] }, table: 'email_verifications' | 'password_resets' | 'invites', col: string, id: string): Promise<boolean> =>
  !!(await db.query(`select 1 from ${table} where ${col} = $1 and created_at > now() - make_interval(secs => $2)`, [id, settings().resendSeconds])).rowCount;

// Sign-up attempts per IP address, kept in memory (first build: a restart resets it, and it is per server).
const hits = new Map<string, number[]>();
export const resetIpLimits = () => hits.clear();
export function ipAllowed(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => t > now - 3600_000);
  if (recent.length >= settings().signupsPerIpHour) { hits.set(ip, recent); return false; }
  hits.set(ip, [...recent, now]);
  return true;
}
