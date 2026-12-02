import { makePool, migrate } from './db.ts';
import { smtpMailer } from './mail.ts';
import { ensureAdmin } from './people.ts';
import { createApp } from './app.ts';

const env = (k: string, d?: string): string => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`Missing env ${k}`);
  return v;
};
const pool = makePool(env('DATABASE_URL'));
const send = smtpMailer(env('SMTP_HOST'), Number(env('SMTP_PORT', '1025')));
const appUrl = env('APP_URL', 'http://localhost:3000');

await migrate(pool);
await ensureAdmin(pool, send, appUrl, env('ADMIN_NAME', 'Owner'), env('ADMIN_EMAIL'));
createApp({ pool, send, appUrl, receiptsDir: env('RECEIPTS_DIR', './receipts') }).listen(3000, () => console.log(`HMS running at ${appUrl}`));
