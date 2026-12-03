import pg from 'pg';
import { makePool, migrate } from './db.ts';
import { chooseMailer } from './mail.ts';
import { ensureAdmin } from './people.ts';
import { createApp } from './app.ts';

const env = (k: string, d?: string): string => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`Missing env ${k}`);
  return v;
};
const owner = makePool(env('DATABASE_URL')); // owns the tables: migrations and first start only
const send = chooseMailer(process.env);
const appUrl = env('APP_URL', 'http://localhost:3000');

await migrate(owner);
await ensureAdmin(owner, send, appUrl, env('ADMIN_NAME', 'Owner'), env('ADMIN_EMAIL'));

// The app itself connects as hms_app (created by migration 010), which obeys the family row-level security.
const appPassword = env('APP_DB_PASSWORD', 'hms_app'); // set a real one in production
await owner.query(`alter role hms_app password ${pg.escapeLiteral(appPassword)}`);
await owner.end();
const appDb = new URL(env('DATABASE_URL'));
appDb.username = 'hms_app';
appDb.password = appPassword;
const pool = makePool(appDb.toString());
createApp({ pool, send, appUrl, receiptsDir: env('RECEIPTS_DIR', './receipts') }).listen(3000, () => console.log(`HMS running at ${appUrl}`));
