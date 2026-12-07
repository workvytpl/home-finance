import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { testPool } from './helpers.ts';
import { createMember } from '../src/people.ts';
import { addEntry, balances, UserError, voidEntry } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { addCashCount, confirmAllowance, saveAllowance, walletSummary } from '../src/wallets.ts';
import type { TestDb } from './helpers.ts';

let pool: TestDb;
let owner: Actor, asha: Actor, ravi: Actor;
let bank: string, ashaWallet: string, fuel: string;
const D = '2026-12-02';

const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const bal = async (id: string) => (await balances(pool, [id])).get(id)!;
const wallet = async (a: Actor, who: Actor) => (await walletSummary(pool, a, D)).find((w) => w.memberId === who.memberId)!;
const give = (paise: number) => addEntry(pool, owner, { type: 'transfer', date: D, amountPaise: paise, accountId: bank, toAccountId: ashaWallet, clientId: randomUUID() });
const spend = (paise: number, date = D) => addEntry(pool, asha, { type: 'expense', date, amountPaise: paise, accountId: ashaWallet, categoryId: fuel, clientId: randomUUID() });

before(async () => {
  pool = await testPool();
  const ownerId = await createMember(pool, 'Owner', true);
  const ashaId = await createMember(pool, 'Asha', false);
  const raviId = await createMember(pool, 'Ravi', false);
  owner = { memberId: ownerId, isAdmin: true };
  asha = { memberId: ashaId, isAdmin: false };
  ravi = { memberId: raviId, isAdmin: false };
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 1000000, '2026-04-01') returning id`)).id; // ₹10,000
  ashaWallet = (await one(`select id from accounts where member_id = $1`, [ashaId])).id;
  fuel = (await one(`select id from categories where name = 'Fuel'`)).id;
});
after(() => pool.end());

test('monthly allowance: one tap makes a transfer (not an expense), and a second tap pays nothing', async () => {
  await saveAllowance(pool, owner, asha.memberId, 200000, 5, bank, true); // ₹2,000 on day 5
  await assert.rejects(confirmAllowance(pool, owner, asha.memberId, '2026-12-04'), UserError); // not due yet
  await assert.rejects(confirmAllowance(pool, asha, asha.memberId, '2026-12-05'), UserError); // members cannot pay themselves
  assert.equal((await wallet(owner, asha)).rule!.due, false);
  await confirmAllowance(pool, owner, asha.memberId, '2026-12-05');
  assert.equal(await bal(bank), 800000);
  assert.equal(await bal(ashaWallet), 200000);
  await assert.rejects(confirmAllowance(pool, owner, asha.memberId, '2026-12-06'), UserError);
  assert.equal(await bal(ashaWallet), 200000);
  assert.equal((await one(`select count(*)::int n from transactions where type = 'expense'`)).n, 0);
  await confirmAllowance(pool, owner, asha.memberId, '2027-01-05'); // next month is due again
  assert.equal(await bal(ashaWallet), 400000);
});

test('wallet expense lowers the wallet only; going negative is allowed with a warning', async () => {
  const bankBefore = await bal(bank);
  await spend(150000);
  assert.equal(await bal(ashaWallet), 250000);
  assert.equal(await bal(bank), bankBefore);
  const r = await spend(300000);
  assert.equal(await bal(ashaWallet), -50000);
  assert.match(r.warnings.join(' '), /Asha wallet balance is now -₹500\.00/);
  assert.equal((await wallet(owner, asha)).balance, -50000);
  await give(150000); // top up: given 4000 + 1500 so far
});

test('given, logged, returned and cash leakage from a count', async () => {
  // given 2000+2000+1500 = 5500, logged 1500+3000 = 4500, balance 1000
  let w = await wallet(owner, asha);
  assert.deepEqual([w.given, w.logged, w.returned, w.balance], [550000, 450000, 0, 100000]);
  assert.equal(w.count, null);
  await addCashCount(pool, asha, 60000, '2027-01-31'); // holds ₹600 but ledger says ₹1,000
  w = await wallet(asha, asha);
  assert.equal(w.count!.gap, 40000); // ₹400 leakage
  await addEntry(pool, owner, { type: 'transfer', date: D, amountPaise: 20000, accountId: ashaWallet, toAccountId: bank, clientId: randomUUID() }); // asha returns ₹200
  w = await wallet(owner, asha);
  assert.equal(w.returned, 20000);
  assert.equal(w.balance, 80000);
  assert.equal(w.count!.gap, 20000); // returned cash dated the same day counts: ₹800 expected, ₹600 held
});

test('a count compares with the balance on its own date; the latest count wins; voided entries are ignored', async () => {
  const later = await spend(10000, '2027-02-01');
  assert.equal((await wallet(owner, asha)).count!.gap, 20000); // spend dated after the count does not move the gap
  await addCashCount(pool, asha, 70000, '2027-02-01'); // balance on that day = 700, counted 700
  assert.equal((await wallet(owner, asha)).count!.gap, 0);
  await voidEntry(pool, asha, later.id);
  assert.equal((await wallet(owner, asha)).balance, 80000);
  await assert.rejects(addCashCount(pool, asha, -5), UserError);
});

test('who sees what: owner sees every wallet, a member only their own; only the owner sets allowances', async () => {
  assert.deepEqual((await walletSummary(pool, owner, D)).map((w) => w.name).sort(), ['Asha', 'Owner', 'Ravi']);
  assert.deepEqual((await walletSummary(pool, ravi, D)).map((w) => w.name), ['Ravi']);
  assert.equal((await walletSummary(pool, ravi, D))[0]!.rule, null); // allowance rules are owner-only
  await assert.rejects(saveAllowance(pool, asha, asha.memberId, 100, 1, bank, true), UserError);
  await assert.rejects(saveAllowance(pool, owner, asha.memberId, 100, 29, bank, true), UserError); // day 1-28
  await assert.rejects(saveAllowance(pool, owner, asha.memberId, 100, 1, ashaWallet, true), UserError); // from a bank or cash account only
});
