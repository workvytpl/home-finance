import { makePool, migrate } from '../src/db.ts';

/** Fresh empty test database with all migrations applied (or only those before `stopBefore`). */
export async function testPool(stopBefore?: string) {
  const url = new URL(process.env.DATABASE_URL ?? 'postgres://hms:hms@localhost:5432/hms');
  const admin = makePool(url.toString());
  await admin.query('drop database if exists hms_test with (force)');
  await admin.query('create database hms_test');
  await admin.end();
  url.pathname = '/hms_test';
  const pool = makePool(url.toString());
  await migrate(pool, stopBefore);
  return pool;
}
