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
