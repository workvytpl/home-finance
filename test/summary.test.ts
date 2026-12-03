import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { testPool } from './helpers.ts';
import { createMember } from '../src/people.ts';
import { addEntry, voidEntry } from '../src/ledger.ts';
import type { Actor, NewEntry } from '../src/ledger.ts';
import { createInvestment } from '../src/investments.ts';
import { createLoan } from '../src/loans.ts';
import { summary } from '../src/summary.ts';
import type { TestDb } from './helpers.ts';

let pool: TestDb;
let owner: Actor, asha: Actor, ravi: Actor;
let bank: string, cash: string, ashaWallet: string, salary: string, fuel: string, rent: string;
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const add = (a: Actor, e: Partial<NewEntry> & Pick<NewEntry, 'type' | 'amountPaise' | 'accountId'>) =>
  addEntry(pool, a, { date: '2026-12-10', clientId: randomUUID(), ...e });

before(async () => {
  pool = await testPool();
  owner = { memberId: await createMember(pool, 'Owner', true), isAdmin: true };
  asha = { memberId: await createMember(pool, 'Asha', false), isAdmin: false };
  ravi = { memberId: await createMember(pool, 'Ravi', false), isAdmin: false };
  bank = (await one(`insert into accounts (name, kind, opening_date) values ('HDFC', 'bank', '2026-04-01') returning id`)).id;
  cash = (await one(`insert into accounts (name, kind, opening_date) values ('Cash', 'cash', '2026-04-01') returning id`)).id;
  ashaWallet = (await one(`select id from accounts where member_id = $1`, [asha.memberId])).id;
  [salary, fuel, rent] = await Promise.all(['Salary', 'Fuel', 'Rent'].map(async (n) => (await one(`select id from categories where name = $1`, [n])).id));
});
after(() => pool.end());

test('month summary: totals, splits; transfers, investments, loans, other months and voided entries are not expenses', async () => {
  await add(owner, { type: 'income', amountPaise: 5000000, accountId: bank, categoryId: salary });
  await add(owner, { type: 'expense', amountPaise: 1500000, accountId: bank, categoryId: rent });
  await add(owner, { type: 'expense', amountPaise: 200000, accountId: cash, categoryId: fuel, memberId: asha.memberId }); // owner records for Asha
  await add(owner, { type: 'transfer', amountPaise: 300000, accountId: bank, toAccountId: ashaWallet }); // allowance
  await add(asha, { type: 'expense', amountPaise: 100000, accountId: ashaWallet, categoryId: fuel });
  await add(owner, { type: 'expense', amountPaise: 999900, accountId: bank, categoryId: rent, date: '2026-11-10' }); // other month
  const gone = await add(owner, { type: 'expense', amountPaise: 777700, accountId: bank, categoryId: rent });
  await voidEntry(pool, owner, gone.id);
  const inv = await createInvestment(pool, owner, 'FD', 'fd', '');
  await add(owner, { type: 'investment', subtype: 'put_in', investmentId: inv, categoryId: (await one(`select id from categories where type = 'investment' limit 1`)).id, amountPaise: 400000, accountId: bank });
  const l = await createLoan(pool, owner, { direction: 'taken', who: 'Uncle', total: 1000000, paidBefore: 0, start: '2026-12-01', end: '2099-01-01', note: '' });
  await add(owner, { type: 'loan', subtype: 'disburse', loanId: l, amountPaise: 1000000, accountId: bank }); // borrowed
  await add(owner, { type: 'loan', subtype: 'repayment', loanId: l, amountPaise: 250000, accountId: bank });

  const s = await summary(pool, owner, '2026-12');
  assert.deepEqual([s.income, s.expense, s.savings], [5000000, 1800000, 3200000]);
  assert.deepEqual(s.categories.map((c) => [c.name, c.total]), [['Rent', 1500000], ['Fuel', 300000]]);
  assert.deepEqual(s.byMember, [{ name: 'Owner', total: 1500000 }, { name: 'Asha', total: 300000 }]);
  assert.deepEqual(s.byAccount, [{ name: 'HDFC', total: 1500000 }, { name: 'Cash', total: 200000 }, { name: 'Asha wallet', total: 100000 }]);
  assert.equal(s.investment, 400000);
  assert.deepEqual([s.loanIn, s.loanOut, s.owe], [1000000, 250000, 750000]);
});

test('a member sees only entries they added or on their own wallet', async () => {
  const s = await summary(pool, asha, '2026-12');
  assert.equal(s.expense, 100000);
  assert.deepEqual(s.byAccount, [{ name: 'Asha wallet', total: 100000 }]);
  assert.deepEqual([s.investment, s.loanIn, s.owe], [0, 0, 0]);
  assert.equal((await summary(pool, ravi, '2026-12')).expense, 0);
});
