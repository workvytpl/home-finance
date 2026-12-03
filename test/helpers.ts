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
  const familyId = (await owner.query('select id from families')).rows[0].id;
  return Object.assign(familyDb(app, familyId), {
    owner, app, familyId,
    inFamily: (id: string) => familyDb(app, id),
    end: async () => { await app.end(); await owner.end(); },
  });
}
