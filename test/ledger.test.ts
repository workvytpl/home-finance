import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { testPool } from './helpers.ts';
import { createMember } from '../src/people.ts';
import { addEntry, balances, UserError, voidEntry } from '../src/ledger.ts';
import type { Actor, NewEntry } from '../src/ledger.ts';
import type { TestDb } from './helpers.ts';

let pool: TestDb;
let owner: Actor, asha: Actor, ravi: Actor;
let bank: string, cash: string, ashaWallet: string, salary: string, fuel: string;
const D = '2026-12-02';

const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const bal = async (id: string) => (await balances(pool, [id])).get(id)!;
const add = (a: Actor, e: Partial<NewEntry> & Pick<NewEntry, 'type' | 'amountPaise' | 'accountId'>) =>
  addEntry(pool, a, { date: D, clientId: randomUUID(), ...e });
const spend = (a: Actor, accountId: string, amountPaise: number) => add(a, { type: 'expense', accountId, amountPaise, categoryId: fuel });
const total = async () => [...(await balances(pool)).values()].reduce((x, y) => x + y, 0);

before(async () => {
  pool = await testPool();
  const ownerId = await createMember(pool, 'Owner', true);
  const ashaId = await createMember(pool, 'Asha', false);
  const raviId = await createMember(pool, 'Ravi', false);
  owner = { memberId: ownerId, isAdmin: true };
  asha = { memberId: ashaId, isAdmin: false };
  ravi = { memberId: raviId, isAdmin: false };
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 1000000, '2026-04-01') returning id`)).id; // ₹10,000
  cash = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Cash', 'cash', 0, '2026-04-01') returning id`)).id;
  ashaWallet = (await one(`select id from accounts where member_id = $1`, [ashaId])).id;
  salary = (await one(`select id from categories where name = 'Salary'`)).id;
  fuel = (await one(`select id from categories where name = 'Fuel'`)).id;
});
after(() => pool.end());

test('opening + income - expense equals the hand-calculated paise', async () => {
  await add(owner, { type: 'income', accountId: bank, amountPaise: 5000050, categoryId: salary }); // ₹50,000.50
  await spend(owner, bank, 123456); // ₹1,234.56
  assert.equal(await bal(bank), 1000000 + 5000050 - 123456);
});

test('transfer moves money between accounts; household total and spend do not change', async () => {
  const before = await total();
  const spendBefore = (await one(`select coalesce(sum(amount_paise), 0) s from transactions where type = 'expense' and voided_at is null`)).s;
  const b = await bal(bank);
  await add(owner, { type: 'transfer', accountId: bank, toAccountId: cash, amountPaise: 200000 });
  assert.equal(await bal(bank), b - 200000);
  assert.equal(await bal(cash), 200000);
  assert.equal(await total(), before);
  assert.equal((await one(`select coalesce(sum(amount_paise), 0) s from transactions where type = 'expense' and voided_at is null`)).s, spendBefore);
});

test('transfer to wallet, then wallet expense: only the wallet goes down', async () => {
  await add(owner, { type: 'transfer', accountId: cash, toAccountId: ashaWallet, amountPaise: 50000 });
  const b = await bal(bank);
  const c = await bal(cash);
  assert.equal(await bal(ashaWallet), 50000);
  const r = await spend(asha, ashaWallet, 12000); // Asha spends from her own wallet
  assert.equal(await bal(ashaWallet), 38000);
  assert.equal(await bal(bank), b);
  assert.equal(await bal(cash), c);
  assert.equal(r.warnings.length, 0);
  assert.equal((await one(`select member_id from transactions where id = $1`, [r.id])).member_id, asha.memberId);
});

test('wallet may go below zero and a warning comes back', async () => {
  const r = await spend(asha, ashaWallet, 40000);
  assert.equal(await bal(ashaWallet), -2000);
  assert.match(r.warnings[0]!, /Asha wallet balance is now -₹20\.00/);
});

test('void reverts the balance and is not deleted', async () => {
  const before = await bal(bank);
  const r = await spend(owner, bank, 70000);
  assert.equal(await bal(bank), before - 70000);
  await voidEntry(pool, owner, r.id);
  assert.equal(await bal(bank), before);
  assert.ok((await one(`select voided_at from transactions where id = $1`, [r.id])).voided_at);
  await assert.rejects(voidEntry(pool, owner, r.id), UserError); // not twice
});

test('same client_id twice writes one entry', async () => {
  const e = { type: 'expense', accountId: bank, amountPaise: 999, categoryId: fuel, clientId: randomUUID() } as const;
  const b = await bal(bank);
  const first = await add(owner, e);
  const second = await add(owner, e);
  assert.equal(second.duplicate, true);
  assert.equal(second.id, first.id);
  assert.equal(await bal(bank), b - 999);
});

test('large amounts survive without rounding', async () => {
  const big = 99999999999; // ₹99,99,99,999.99
  const b = await bal(bank);
  await add(owner, { type: 'income', accountId: bank, amountPaise: big, categoryId: salary });
  assert.equal(await bal(bank), b + big);
});

test('bad input is refused', async () => {
  await assert.rejects(spend(owner, bank, 0), UserError);
  await assert.rejects(spend(owner, bank, 1.5), UserError);
  await assert.rejects(add(owner, { type: 'income', accountId: bank, amountPaise: 100, categoryId: fuel }), UserError); // expense category on income
  await assert.rejects(add(owner, { type: 'income', accountId: ashaWallet, amountPaise: 100, categoryId: salary }), UserError); // no income into wallet
  await assert.rejects(add(owner, { type: 'transfer', accountId: bank, toAccountId: bank, amountPaise: 100 }), UserError);
});

test('roles: view cannot add; add cannot void; add_own_edit voids only own', async () => {
  const give = (m: Actor, role: string) =>
    pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, $3) on conflict (member_id, account_id) do update set role = $3`, [m.memberId, bank, role]);
  await assert.rejects(spend(ravi, bank, 100), UserError); // no access yet
  await give(ravi, 'view');
  await assert.rejects(spend(ravi, bank, 100), UserError);
  await give(ravi, 'add');
  const mine = await spend(ravi, bank, 100);
  await assert.rejects(voidEntry(pool, ravi, mine.id), UserError);
  await give(ravi, 'add_own_edit');
  const theirs = await spend(owner, bank, 100);
  await assert.rejects(voidEntry(pool, ravi, theirs.id), UserError);
  await voidEntry(pool, ravi, mine.id);
  await assert.rejects(spend(asha, cash, 100), UserError); // Asha has no access to Cash
});

test('database refuses entries that do not add up', async () => {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const t = (await c.query(
      `insert into transactions (type, txn_date, amount_paise, member_id, client_id, created_by)
       values ('transfer', $1, 500, $2, $3, $2) returning id`, [D, owner.memberId, randomUUID()])).rows[0].id;
    await c.query('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, -500)', [t, bank]); // no matching +500
    await assert.rejects(c.query('commit'), /transfer needs two entries/);
  } finally {
    c.release();
  }
});
