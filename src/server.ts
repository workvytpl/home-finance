import pg from 'pg';
import { makePool, migrate } from './db.ts';
import { chooseMailer } from './mail.ts';
import { createApp } from './app.ts';

const env = (k: string, d?: string): string => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`Missing env ${k}`);
  return v;
};
const send = chooseMailer(process.env);
const appUrl = env('APP_URL', 'http://localhost:3000');

const ownerUrl = env('DATABASE_URL');
const owner = makePool(ownerUrl); // owns the tables (hms_owner in production): migrations and start-up only
await migrate(owner);
if ((await owner.query('select rolsuper from pg_roles where rolname = current_user')).rows[0].rolsuper) {
  // Step 1 of leaving the master login (docs/DEPLOY_COOLIFY.md): give hms_owner (migration 025) its password.
  // Step 2 points DATABASE_URL at hms_owner, after which this branch never runs again.
  if (process.env.OWNER_DB_PASSWORD) await owner.query(`alter role hms_owner password ${pg.escapeLiteral(process.env.OWNER_DB_PASSWORD)}`);
  console.warn('DATABASE_URL uses the master database login. Production should use hms_owner (docs/DEPLOY_COOLIFY.md).');
}
delete process.env.OWNER_DB_PASSWORD;

// The app itself connects as hms_app (created by migration 010), which obeys the family row-level security.
const appPassword = env('APP_DB_PASSWORD', 'hms_app'); // set a real one in production
await owner.query(`alter role hms_app password ${pg.escapeLiteral(appPassword)}`);
await owner.end();
const appDb = new URL(ownerUrl);
delete process.env.DATABASE_URL; // the owner login is not needed after start-up: keep it out of the environment of the running app
appDb.username = 'hms_app';
appDb.password = appPassword;
const pool = makePool(appDb.toString());
createApp({ pool, send, appUrl, receiptsDir: env('RECEIPTS_DIR', './receipts') }).listen(Number(env('PORT', '3000')), () => console.log(`VeeduPay running at ${appUrl}`));
