import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, html } from '../src/views.ts';

const page = (isAdmin: boolean, path = '/loans') =>
  layout({ userId: 'u', familyId: 'f', memberId: 'm', name: 'Asha', isAdmin }, 'T', html`x`, undefined, path);

test('bottom bar has the 5 tabs with the current one highlighted; admin links only for the owner', () => {
  const bar = page(false).split('<nav class="tabs">')[1]!.split('</nav>')[0]!;
  for (const l of ['Home', 'Entries', 'Wallets', 'Investments', 'Loans']) assert.ok(bar.includes(`<span>${l}</span>`));
  assert.match(bar, /class="on"[^>]*>.*Loans/s);
  assert.ok(!page(false).includes('/members') && !page(false).includes('/accounts'));
  assert.ok(page(true).includes('href="/members"') && page(true).includes('href="/summary"'));
});

test('old/new switch: a page without the flag keeps the old shell; a flagged page gets the new one (UI redesign phase 1)', () => {
  const me = { userId: 'u', familyId: 'f', memberId: 'm', name: 'Asha', isAdmin: true, familyName: 'Home', reminders: { overdue: 1, upcoming: 2 } };
  const old = layout(me, 'T', html`x`, 'ok:Saved', '/loans');
  assert.ok(old.includes('<body>') && !old.includes('ui2') && !old.includes('viewport-fit') && old.includes('<p class="ok">Saved</p>') && old.includes('ADMIN'));
  const nu = layout(me, 'T', html`x`, 'err:Nope', '/reminders', { action: { href: '/reminders/new', label: 'New reminder' } });
  assert.ok(nu.includes('<body class="ui2">') && nu.includes('role="alert"') && nu.includes('href="/reminders/new"') && nu.includes('aria-current="page"'));
  assert.ok(nu.includes('Administration') && nu.includes('action="/logout"') && nu.includes('aria-label="Notifications, 3 pending"'));
  assert.equal((nu.match(/<h1>/g) ?? []).length, 1);
});
