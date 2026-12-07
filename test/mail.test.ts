import test from 'node:test';
import assert from 'node:assert/strict';
import { zohoMailer } from '../src/mail.ts';

const env = { ZOHO_CLIENT_ID: 'cid', ZOHO_CLIENT_SECRET: 'sec', ZOHO_REFRESH_TOKEN: 'ref' };
const json = (b: unknown) => new Response(JSON.stringify(b));

function fake() {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url.includes('/oauth/v2/token')) return json({ access_token: 'tok' + calls.length, expires_in: 3600 });
    if (url.endsWith('/api/accounts')) return json({ data: [{ accountId: 42, primaryEmailAddress: 'info@vteamtech.in' }] });
    return json({ status: { code: 200 } });
  }) as unknown as typeof fetch;
  return { calls, f };
}

test('refreshes token, looks up account, sends the right payload, caches the token', async () => {
  const { calls, f } = fake();
  const send = zohoMailer(env, f);
  await send('a@x.test', 'Hi', '<b>yo</b>');
  await send('b@x.test', 'Again', 'x');
  assert.equal(calls.filter((c) => c.url.includes('/oauth/v2/token')).length, 1);
  assert.match(calls[0]!.url, /^https:\/\/accounts\.zoho\.in\/oauth\/v2\/token\?.*grant_type=refresh_token.*refresh_token=ref/);
  const sends = calls.filter((c) => c.url === 'https://mail.zoho.in/api/accounts/42/messages');
  assert.equal(sends.length, 2);
  assert.equal((sends[0]!.init.headers as Record<string, string>).authorization, 'Zoho-oauthtoken tok1');
  assert.deepEqual(JSON.parse(sends[0]!.init.body as string), { fromAddress: 'VeeduPay <info@vteamtech.in>', toAddress: 'a@x.test', subject: 'Hi', content: '<b>yo</b>', mailFormat: 'html' });
});

test('failed send throws without leaking secrets', async () => {
  const f = (async (url: string) => (url.includes('oauth') ? new Response('{}', { status: 400 }) : json({}))) as unknown as typeof fetch;
  await assert.rejects(zohoMailer(env, f)('a@x.test', 's', 'h'), (e: Error) => /HTTP 400/.test(e.message) && !/sec|ref/.test(e.message));
});

test('no Zoho: production fails to send, otherwise prints the email', async () => {
  const { chooseMailer } = await import('../src/mail.ts');
  const log = console.log;
  const lines: string[] = [];
  console.log = (...a) => void lines.push(a.join(' '));
  try {
    await assert.rejects(chooseMailer({ NODE_ENV: 'production' })('a@x.in', 'S', '<p>secret-link</p>'));
    await chooseMailer({})('a@x.in', 'S', '<p>link</p>');
  } finally {
    console.log = log;
  }
  assert.ok(!lines.some((l) => l.includes('secret-link')));
  assert.ok(lines.some((l) => l.includes('a@x.in') && l.includes('<p>link</p>')));
});
