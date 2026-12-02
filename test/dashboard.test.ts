import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { testPool } from './helpers.ts';
import { createMember } from '../src/people.ts';
import { addEntry, addMonths, dashboard, voidEntry } from '../src/ledger.ts';
import type { Actor, NewEntry } from '../src/ledger.ts';
import type { Pool } from '../src/db.ts';

let pool: Pool, owner: Actor, asha: Actor, bank: string, ashaWallet: string;
let salary: string, fuel: string, rent: string;
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const add = (a: Actor, e: Partial<NewEntry> & Pick<NewEntry, 'type' | 'amountPaise' | 'accountId' | 'date'>) =>
  addEntry(pool, a, { clientId: randomUUID(), ...e });

before(async () => {
  pool = await testPool();
  owner = { memberId: await createMember(pool, 'Owner', true), isAdmin: true };
  asha = { memberId: await createMember(pool, 'Asha', false), isAdmin: false };
  bank = (await one(`insert into accounts (name, kind, opening_date) values ('HDFC', 'bank', '2026-01-01') returning id`)).id;
  ashaWallet = (await one(`select id from accounts where member_id = $1`, [asha.memberId])).id;
  for (const [n, k] of [['Salary', 'salary'], ['Fuel', 'fuel'], ['Rent', 'rent']] as const) {
    const id = (await one(`select id from categories where name = $1`, [n])).id;
    if (k === 'salary') salary = id; else if (k === 'fuel') fuel = id; else rent = id;
  }
});
after(() => pool.end());

test('addMonths crosses year ends', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2026-12', -5), '2026-07');
});

test('month totals: income and expense only; transfers, voided and other months excluded', async () => {
  await add(owner, { type: 'income', accountId: bank, amountPaise: 10000000, categoryId: salary, date: '2026-12-01' });
  await add(owner, { type: 'expense', accountId: bank, amountPaise: 2500000, categoryId: rent, date: '2026-12-03' });
  await add(owner, { type: 'expense', accountId: bank, amountPaise: 150050, categoryId: fuel, date: '2026-12-04' });
  const gone = await add(owner, { type: 'expense', accountId: bank, amountPaise: 999999, categoryId: fuel, date: '2026-12-05' });
  await voidEntry(pool, owner, gone.id);
  await add(owner, { type: 'transfer', accountId: bank, toAccountId: ashaWallet, amountPaise: 500000, date: '2026-12-06' });
  await add(owner, { type: 'income', accountId: bank, amountPaise: 7000000, categoryId: salary, date: '2026-11-30' }); // last month

  const d = await dashboard(pool, owner, '2026-12');
  assert.equal(d.income, 10000000);
  assert.equal(d.expense, 2650050);
  assert.deepEqual([d.investment, d.loan], [0, 0]);
  assert.deepEqual(d.categories.map((c) => [c.name, c.total]), [['Rent', 2500000], ['Fuel', 150050]]);
  assert.equal(d.series.length, 6);
  assert.deepEqual(d.series.at(-1), { month: '2026-12', income: 10000000, expense: 2650050 });
  assert.deepEqual(d.series.at(-2), { month: '2026-11', income: 7000000, expense: 0 });
  assert.equal(d.series[0]!.month, '2026-07');
});

test('a member sees totals only for what they can see', async () => {
  await add(asha, { type: 'expense', accountId: ashaWallet, amountPaise: 12000, categoryId: fuel, date: '2026-12-07' });
  let d = await dashboard(pool, asha, '2026-12');
  assert.equal(d.income, 0);
  assert.equal(d.expense, 12000); // only her own wallet spend, not the owner's bank entries
  d = await dashboard(pool, owner, '2026-12');
  assert.equal(d.expense, 2650050 + 12000);
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [asha.memberId, bank]);
  d = await dashboard(pool, asha, '2026-12');
  assert.equal(d.income, 10000000); // View access shows the bank's entries
  assert.equal(d.expense, 2650050 + 12000);
});

test('an empty month is all zeros', async () => {
  const d = await dashboard(pool, owner, '2025-03');
  assert.deepEqual([d.income, d.expense, d.categories.length], [0, 0, 0]);
});
