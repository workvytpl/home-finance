// Tests do not wait 60 seconds between links, and the sign-up address limit stays out of the way; tests of those limits set their own.
process.env.RESEND_SECONDS ||= '0';
process.env.MAX_SIGNUPS_PER_IP_HOUR ||= '1000';
process.env.MAX_RESETS_PER_IP_HOUR ||= '1000';
process.env.MAX_LOGIN_FAILS ||= '1000';
import { csrfToken } from '../src/csrf.ts';
/** The unmodified fetch, for the tests that send forged or token-less requests. */
export const realFetch = globalThis.fetch;
// Form posts in the older tests act like a real page: they add the form token that belongs to their cookie (or a csrf cookie when signed out).
globalThis.fetch = ((url: string | URL, init: RequestInit = {}) => {
  if (init.method !== 'POST' || !(init.body instanceof URLSearchParams || init.body instanceof FormData) || init.body.has('_csrf')) return realFetch(url, init);
  const headers = { ...(init.headers as Record<string, string> | undefined) };
  let key = /(?:^|;\s*)sid=([^;]+)/.exec(headers.cookie ?? '')?.[1] ?? /(?:^|;\s*)csrf=([^;]+)/.exec(headers.cookie ?? '')?.[1];
  if (!key) { key = 'test-csrf-cookie'; headers.cookie = `${headers.cookie ? headers.cookie + '; ' : ''}csrf=${key}`; }
  const body = init.body instanceof FormData ? init.body : new URLSearchParams(init.body); body.set('_csrf', csrfToken(key));
  // A multipart form (the migration upload) is checked before its body is read, so a real page also puts the token in the form's address.
  if (init.body instanceof FormData && !String(url).includes('_csrf=')) url = `${url}${String(url).includes('?') ? '&' : '?'}_csrf=${encodeURIComponent(csrfToken(key))}`;
  return realFetch(url, { ...init, headers, body });
}) as typeof fetch;
import { familyDb, makePool, migrate } from '../src/db.ts';
import type { Db, Pool } from '../src/db.ts';

/** A test database handle: acts as the app role inside the one existing family, so every policy is exercised. */
export type TestDb = Db & { end(): Promise<void>; owner: Pool; app: Pool; familyId: string; inFamily(id: string): Db };

/**
 * Fresh empty test database with all migrations applied.
 * With `stopBefore`: the plain owner pool, with only the migrations before that file (for migration tests).
 */
export async function testPool(): Promise<TestDb>;
export async function testPool(stopBefore: string): Promise<Pool>;
export async function testPool(stopBefore?: string): Promise<TestDb | Pool> {
  const url = new URL(process.env.DATABASE_URL ?? 'postgres://hms:hms@localhost:5432/hms');
  const admin = makePool(url.toString());
  await admin.query('drop database if exists hms_test with (force)');
  await admin.query('create database hms_test');
  await admin.end();
  url.pathname = '/hms_test';
  const owner = makePool(url.toString());
  await migrate(owner, stopBefore);
  if (stopBefore) return owner;
  await owner.query(`alter role hms_app password 'hms_app'`);
  url.username = 'hms_app';
  url.password = 'hms_app';
  const app = makePool(url.toString());
  // A new install has no family; tests work inside one called My Family with the starter categories.
  const familyId = (await owner.query(`insert into families (name) values ('My Family') returning id`)).rows[0].id;
  await owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [familyId]);
  return Object.assign(familyDb(app, familyId), {
    owner, app, familyId,
    inFamily: (id: string) => familyDb(app, id),
    end: async () => { await app.end(); await owner.end(); },
  });
}
