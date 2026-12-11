import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import { testPool } from './helpers.ts';
import { familyInviteEmail, inviteEmail } from '../src/views.ts';

test('the app is called VeeduPay on the login page and in email subjects and bodies', async () => {
  const pool = await testPool();
  const sent: { subject: string; html: string }[] = [];
  const server = createApp({ pool: pool.app, send: async (_to, subject, html) => { sent.push({ subject, html }); }, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  try {
    const base = `http://localhost:${(server.address() as { port: number }).port}`;
    const login = await (await fetch(`${base}/login`)).text();
    assert.match(login, /<title>Log in · VeeduPay<\/title>/);
    assert.match(login, /<span class="v">Veedu<\/span><span class="p">Pay<\/span>/); // the web wordmark uses the darker green (plan D3)
    await fetch(`${base}/signup`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email: 'new@x.test' }) });
    assert.equal(sent[0]?.subject, 'Account Activation');
    assert.match(sent[0]!.html, /Veedu/);
    assert.match(inviteEmail('A', 'http://x'), /VeeduPay/);
    assert.match(sent[0]!.html, /Rgds,<br>VeeduPay Team<\/p><\/div>$/); // every email ends with the sign-off
    assert.match(inviteEmail('A', 'http://x'), /Rgds,<br>VeeduPay Team<\/p><\/div>$/);
    assert.match(familyInviteEmail('A', 'F', 'http://x'), /Rgds,<br>VeeduPay Team<\/p><\/div>$/);
    assert.doesNotMatch(login + sent[0]!.html, /HMS|Houseer|Home Management/);
  } finally {
    server.close();
    await pool.end();
  }
});

test('the Inter font is served by the app itself, with long cache, and the page CSS points at it', async () => {
  const pool = await testPool();
  const server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  try {
    const base = `http://localhost:${(server.address() as { port: number }).port}`;
    const login = await (await fetch(`${base}/login`)).text();
    for (const w of [400, 500, 600, 700]) {
      assert.match(login, new RegExp(`url\\(/fonts/inter-latin-${w}-normal\\.woff2\\)`));
      const r = await fetch(`${base}/fonts/inter-latin-${w}-normal.woff2`);
      assert.equal(r.status, 200);
      assert.match(r.headers.get('cache-control') ?? '', /max-age=31536000.*immutable/);
      assert.ok((await r.arrayBuffer()).byteLength > 1000);
    }
    assert.doesNotMatch(login, /googleapis|gstatic/);
  } finally {
    server.close();
    await pool.end();
  }
});
