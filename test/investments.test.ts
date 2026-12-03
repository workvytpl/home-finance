import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { testPool } from './helpers.ts';
import { createMember } from '../src/people.ts';
import { addEntry, dashboard, voidEntry, UserError } from '../src/ledger.ts';
import type { Actor, NewEntry } from '../src/ledger.ts';
import { createInvestment, formatPct, listInvestments, returns, setStatus, setValue, totalReturns } from '../src/investments.ts';
import type { TestDb } from './helpers.ts';

let pool: TestDb, owner: Actor, asha: Actor, ravi: Actor, bank: string, ashaWallet: string, cat: string;
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const inv = (a: Actor, id: string, subtype: 'put_in' | 'take_out', amountPaise: number, date: string, extra: Partial<NewEntry> = {}) =>
  addEntry(pool, a, { type: 'investment', investmentId: id, subtype, amountPaise, accountId: bank, categoryId: cat, date, clientId: randomUUID(), ...extra });
const get = async (a: Actor, id: string) => (await listInvestments(pool, a)).find((i) => i.id === id);

before(async () => {
  pool = await testPool();
  owner = { memberId: await createMember(pool, 'Owner', true), isAdmin: true };
  asha = { memberId: await createMember(pool, 'Asha', false), isAdmin: false };
  ravi = { memberId: await createMember(pool, 'Ravi', false), isAdmin: false };
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 10000000, '2026-01-01') returning id`)).id;
  ashaWallet = (await one(`select id from accounts where member_id = $1`, [asha.memberId])).id;
  cat = (await one(`select id from categories where name = 'Insurance policy (maturity)'`)).id;
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [asha.memberId, bank]);
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [ravi.memberId, bank]);
});
after(() => pool.end());

test('gain and percent in paise, rounded half away from zero', () => {
  assert.deepEqual(returns(100000, 0, { paise: 112345, netAfter: 0 }), { current: 112345, valued: true, gain: 12345, pctBp: 1235 }); // 12.345% -> 12.35%
  assert.equal(returns(300000, 0, { paise: 299999, netAfter: 0 }).pctBp, 0); // -0.0003% rounds to 0
  assert.equal(returns(30000, 0, { paise: 29000, netAfter: 0 }).pctBp, -333); // -3.333%
  assert.equal(returns(300, 0, { paise: 299, netAfter: 0 }).pctBp, -33); // -0.333%
  assert.equal(returns(200, 0, { paise: 199, netAfter: 0 }).pctBp, -50); // -0.5% exactly
  assert.equal(returns(0, 0, null).pctBp, null);
  assert.equal(returns(10000000000000, 0, { paise: 10000000000001, netAfter: 0 }).gain, 1); // very large amounts stay exact
  assert.equal(formatPct(1235), '+12.35%');
  assert.equal(formatPct(-33), '-0.33%');
});

test('LIC: monthly premiums are investments, not expenses; value updates and returns', async () => {
  const lic = await createInvestment(pool, owner, 'LIC Jeevan Anand', 'insurance', '');
  for (const d of ['2026-10-05', '2026-11-05', '2026-12-01']) await inv(owner, lic, 'put_in', 250000, d); // ₹2,500 each
  let i = (await get(owner, lic))!;
  assert.equal(i.invested, 750000);
  assert.equal(i.current, 750000); // no value yet: invested − withdrawn
  assert.equal(i.valued, false);
  assert.equal(i.gain, 0);
  await setValue(pool, owner, lic, 760000, '2026-11-30');
  await setValue(pool, owner, lic, 800000, '2026-12-01');
  i = (await get(owner, lic))!;
  assert.equal(i.current, 800000);
  assert.equal(i.gain, 50000);
  assert.equal(i.pctBp, 667); // 6.67%
  await inv(owner, lic, 'put_in', 250000, '2026-12-02'); // premium after the last value: counted on top, not a loss
  i = (await get(owner, lic))!;
  assert.equal(i.current, 1050000);
  assert.equal(i.gain, 50000);
  await setValue(pool, owner, lic, 810000, '2026-12-01'); // same day replaces
  assert.equal((await one(`select count(*)::int n from investment_values where investment_id = $1`, [lic])).n, 2); // history kept
  assert.equal((await get(owner, lic))!.gain, 60000);
  assert.equal((await one(`select count(*)::int n from transactions where type = 'expense'`)).n, 0);
  assert.equal((await dashboard(pool, owner, '2026-12')).expense, 0);
  assert.equal((await dashboard(pool, owner, '2026-12')).investment, 500000); // Dec: two premiums
  assert.equal((await dashboard(pool, owner, '2026-11')).investment, 250000);
  await assert.rejects(setValue(pool, owner, lic, 1, '2099-01-01'), UserError);
  await assert.rejects(setValue(pool, owner, lic, -5, '2026-12-11'), UserError);
});

test('take out (interest or maturity) counts as return; voiding reverts; bank balance follows', async () => {
  const fd = await createInvestment(pool, owner, 'SBI FD', 'fd', '');
  await inv(owner, fd, 'put_in', 10000000, '2026-06-01'); // ₹1,00,000
  const interest = await inv(owner, fd, 'take_out', 350000, '2026-12-01'); // ₹3,500 interest paid out
  let i = (await get(owner, fd))!;
  assert.equal(i.current, 9650000); // no value typed yet
  assert.equal(i.gain, 0);
  await setValue(pool, owner, fd, 10000000, '2026-11-30');
  i = (await get(owner, fd))!;
  assert.equal(i.current, 9650000); // 1,00,000 minus the 3,500 taken out after the value date
  assert.equal(i.gain, 0);
  await setValue(pool, owner, fd, 10000000, '2026-12-02');
  i = (await get(owner, fd))!;
  assert.equal(i.gain, 350000); // value stayed 1,00,000 and ₹3,500 came out: that is the interest
  assert.equal(i.pctBp, 350);
  await voidEntry(pool, owner, interest.id);
  i = (await get(owner, fd))!;
  assert.equal(i.withdrawn, 0);
  assert.equal(i.gain, 0);
  const t = totalReturns(await listInvestments(pool, owner));
  assert.equal(t.invested, 750000 + 250000 + 10000000);
  assert.equal(t.gain, 60000 + 0);
  // the account was debited and credited by the ledger
  const b = Number((await one(`select 10000000 + sum(e.amount_paise) b from ledger_entries e join transactions t on t.id = e.transaction_id where t.voided_at is null`)).b);
  assert.equal(b, 10000000 - 1000000 - 10000000);
});

test('roles: wallet and closed rules; members only use their own investments; view access sees but cannot record', async () => {
  const mine = await createInvestment(pool, asha, 'Asha gold', 'gold', '');
  await inv(asha, mine, 'put_in', 100000, '2026-12-02');
  assert.equal((await get(asha, mine))!.invested, 100000);
  assert.ok(await get(ravi, mine)); // Ravi has View on the paying account, so he sees it
  await assert.rejects(inv(ravi, mine, 'put_in', 100, '2026-12-02'), UserError); // view only: cannot add
  await assert.rejects(setValue(pool, ravi, mine, 100, '2026-12-02'), UserError);
  assert.equal(await get(asha, (await listInvestments(pool, owner)).find((i) => i.name === 'SBI FD')!.id), undefined);
  const fd = (await listInvestments(pool, owner)).find((i) => i.name === 'SBI FD')!.id;
  await assert.rejects(inv(asha, fd, 'put_in', 100, '2026-12-02'), UserError); // not hers
  await assert.rejects(inv(asha, mine, 'put_in', 100, '2026-12-02', { accountId: ashaWallet }), UserError); // not from a wallet
  await assert.rejects(inv(asha, mine, 'put_in', 100, '2026-12-02', { categoryId: (await one(`select id from categories where name = 'Fuel'`)).id }), UserError); // category must be investment type
  await assert.rejects(createInvestment(pool, ravi, 'X', 'fd', ''), UserError); // no account he can add to
  assert.ok(await createInvestment(pool, owner, 'Y', 'other', ''));
  assert.equal((await dashboard(pool, asha, '2026-12')).investment, 100000); // she sees her own put-in
  await setStatus(pool, asha, mine, 'closed');
  await assert.rejects(inv(asha, mine, 'put_in', 100, '2026-12-02'), UserError); // closed: no more put in
  await inv(asha, mine, 'take_out', 100000, '2026-12-03'); // but taking out is fine
  assert.equal((await dashboard(pool, owner, '2026-12')).investment, 500000 + 10000000 * 0 + 100000 - 100000 + 0); // owner total: LIC 2 premiums, Asha in and out; FD was in June
});

test('double submit with the same client_id puts money in once', async () => {
  const x = await createInvestment(pool, owner, 'MF', 'mutual_fund', '');
  const clientId = randomUUID();
  await inv(owner, x, 'put_in', 500000, '2026-12-02', { clientId });
  await inv(owner, x, 'put_in', 500000, '2026-12-02', { clientId });
  assert.equal((await get(owner, x))!.invested, 500000);
});
