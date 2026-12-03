import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, html } from '../src/views.ts';

const page = (isAdmin: boolean, path = '/loans') =>
  layout({ userId: 'u', familyId: 'f', memberId: 'm', name: 'Asha', isAdmin }, 'T', html`x`, undefined, path);

test('bottom bar has the 5 tabs with the current one highlighted; admin links only for the owner', () => {
  const bar = page(false).split('<nav class="tabs" aria-label="Main">')[1]!.split('</nav>')[0]!;
  for (const l of ['Home', 'Entries', 'Wallets', 'Investments', 'Loans']) assert.ok(bar.includes(`<span>${l}</span>`));
  assert.match(bar, /class="on"[^>]*>.*Loans/s);
  assert.ok(!page(false).includes('/members') && !page(false).includes('/accounts'));
  assert.ok(page(true).includes('href="/members"') && page(true).includes('href="/summary"'));
});

test('every page uses the one shell: skip link, labelled nav, banner role, one h1, grouped menu', () => {
  const me = { userId: 'u', familyId: 'f', memberId: 'm', name: 'Asha', isAdmin: true, familyName: 'Home', reminders: { overdue: 1, upcoming: 2 } };
  const plain = layout(me, 'T', html`x`, 'ok:Saved', '/loans');
  assert.ok(plain.includes('<body class="ui2">') && plain.includes('viewport-fit') && plain.includes('role="status"') && plain.includes('class="skip"'));
  const nu = layout(me, 'T', html`x`, 'err:Nope', '/reminders', { action: { href: '/reminders/new', label: 'New reminder' } });
  assert.ok(nu.includes('<body class="ui2">') && nu.includes('role="alert"') && nu.includes('href="/reminders/new"') && nu.includes('aria-current="page"'));
  assert.ok(nu.includes('Administration') && nu.includes('action="/logout"') && nu.includes('aria-label="Notifications, 3 pending"'));
  assert.equal((nu.match(/<h1>/g) ?? []).length, 1);
});
