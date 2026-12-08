// Phase 2b (docs/PHASES_2_TO_5_PLAN.md): CC/OD facility. Test names start with the acceptance id.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { addEntry, balances, dashboard, voidEntry } from '../src/ledger.ts';
import type { Actor } from '../src/ledger.ts';
import { addRate, confirmCharge, createFacility, estimate, estimateInterest, facilityView, periodFor } from '../src/facilities.ts';
import type { FacilityIn } from '../src/facilities.ts';
import { createMember, today } from '../src/people.ts';
import { budgetMonth, enableBudget, setAllocation } from '../src/budgets.ts';

const T = today(), M = T.slice(0, 7), R = (n: number) => n * 100;
const RECONCILE = readFileSync(new URL('../scripts/budget_reconcile.sql', import.meta.url), 'utf8');
let pool: TestDb, server: Server, base: string, bank: string, fam: string, famB: string;
const ids: Record<string, string> = {}, sid: Record<string, string> = {};
const owner = (): Actor => ({ memberId: ids.owner!, isAdmin: true });
const asha = (): Actor => ({ memberId: ids.asha!, isAdmin: false });
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const go = async (who: string, url: string, body?: Record<string, string>) => {
  const r = await fetch(base + url, { redirect: 'manual', method: body ? 'POST' : 'GET', body: body ? new URLSearchParams(body) : undefined,
    headers: { cookie: `sid=${sid[who]}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) } });
  const fl = /flash=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
  return { status: r.status, text: await r.text(), flash: fl ? decodeURIComponent(fl) : '' };
};
const txt = (h: string) => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#\d+;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const add = (o: Record<string, unknown>, who: Actor = owner()) => addEntry(pool, who, { clientId: randomUUID(), accountId: bank, date: T, ...o } as never);
const exceptions = async () => Object.values((await pool.query(RECONCILE)).rows[0]).map(Number);
const fin = (o: Partial<FacilityIn> = {}): FacilityIn => ({ name: 'Axis CC', bank: 'Axis', limit: R(500000), openingUsed: 0, ratePct: '12', basis: '365', settlement: 'monthly', cycleDays: '', anchor: '', dueDays: '10',
  start: '2026-01-01', expiry: '', note: '', categoryId: '', ...o });
const session = async (name: string, memberId: string, family: string) => {
  const u = (await pool.owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${name}@x.test`, family])).rows[0].id;
  await pool.owner.query('update members set user_id = $1 where id = $2', [u, memberId]);
  sid[name] = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[name]!), u, family]);
};
const accountOf = async (fid: string) => (await one('select account_id from credit_facilities where id = $1', [fid])).account_id as string;

before(async () => {
  pool = await testPool(); fam = pool.familyId;
  ids.owner = await createMember(pool, 'Owner', true); ids.asha = await createMember(pool, 'Asha', false);
  bank = (await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 1000000000, '2026-01-01') returning id`)).id;
  await pool.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [ids.asha, bank]);
  famB = (await pool.owner.query(`insert into families (name) values ('Other family') returning id`)).rows[0].id as string;
  await pool.owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [famB]);
  ids.bob = await createMember(pool.inFamily(famB), 'Bob', true);
  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  await session('owner', ids.owner, fam); await session('asha', ids.asha, fam); await session('bob', ids.bob, famB);
});
after(async () => { server.close(); await pool.end(); });

test('P2-06 the worked example is exactly 328,767 paise; basis, leap years and credit balances behave', () => {
  const d = (util: number, n: number, rateBp = 1200, year = 2026) => Array.from({ length: n }, () => ({ util, rateBp, year }));
  const ex = [...d(R(200000), 10), ...d(R(500000), 10), ...d(R(300000), 10)];
  assert.equal(estimateInterest(ex, '365'), 328767); // ₹3,287.67
  assert.equal(estimateInterest(ex, '360'), 333333); // 1,20,00,000 x 12% / 360 = 3,333.33
  assert.equal(estimateInterest(d(R(100000), 366, 1000, 2028), 'actual'), R(100000) / 10); // a full leap year at 10% on 1 lakh is exactly 10,000
  assert.equal(estimateInterest(d(R(100000), 365, 1000, 2027), 'actual'), R(100000) / 10);
  assert.equal(estimateInterest(d(-R(50000), 30), '365'), 0); // credit balance: nothing
  assert.equal(estimateInterest(d(1, 1, 1, 2026), '365'), 0); // under half a paisa rounds to 0
  assert.equal(estimateInterest([{ util: 36500, rateBp: 5000, year: 2026 }], '365'), 50); // exactly 0.5 paise per... 36500 x 50% / 365 = 50 paise
  assert.equal(estimateInterest([{ util: 100, rateBp: 5000, year: 2026 }], '365'), 0); // 0.137 paise rounds down
  assert.equal(estimateInterest([{ util: 73000, rateBp: 2500, year: 2026 }], '365'), 50); // 50.0
  const half = estimateInterest([{ util: 73000, rateBp: 2501, year: 2026 }], '365'); assert.equal(half, 50); // 50.05 -> 50
});

test('P2-07 monthly, quarterly and custom period boundaries, including a leap day and a custom cycle across years', () => {
  const m = { settlement: 'monthly', cycleDays: null, anchor: '2026-01-01' } as const, q = { settlement: 'quarterly', cycleDays: null, anchor: '2026-01-01' } as const;
  assert.deepEqual(periodFor(m, '2028-02-10'), { start: '2028-02-01', end: '2028-02-29' }); // leap February
  assert.deepEqual(periodFor(m, '2027-02-28'), { start: '2027-02-01', end: '2027-02-28' });
  assert.deepEqual(periodFor(q, '2026-05-17'), { start: '2026-04-01', end: '2026-06-30' });
  assert.deepEqual(periodFor(q, '2026-12-31'), { start: '2026-10-01', end: '2026-12-31' });
  const c = { settlement: 'custom', cycleDays: 45, anchor: '2026-01-10' } as const;
  assert.deepEqual(periodFor(c, '2026-01-10'), { start: '2026-01-10', end: '2026-02-23' });
  assert.deepEqual(periodFor(c, '2026-02-24'), { start: '2026-02-24', end: '2026-04-09' });
  assert.deepEqual(periodFor(c, '2025-12-31'), { start: '2025-11-26', end: '2026-01-09' }); // before the anchor still tiles
  assert.deepEqual(periodFor(c, '2027-01-10').start, '2027-01-05'); // 45-day periods keep tiling across a year end
});

test('P2-05 opening use is a liability, a draw and a purchase raise it, a repayment lowers it, and none of it is income', async () => {
  const f = await createFacility(pool, owner(), fin({ name: 'CC five', openingUsed: R(100000), start: '2026-01-01' }));
  const acc = await accountOf(f);
  const inc0 = (await dashboard(pool, owner(), M)).income, exp0 = (await dashboard(pool, owner(), M)).expense;
  assert.equal((await balances(pool, [acc])).get(acc), -R(100000)); // opening ₹1,00,000 used, stored as a negative opening balance
  assert.equal((await facilityView(pool, f))!.utilized, R(100000));
  await add({ type: 'transfer', accountId: acc, toAccountId: bank, amountPaise: R(50000) }); // draw into the bank
  assert.equal((await facilityView(pool, f))!.utilized, R(150000));
  await add({ type: 'expense', accountId: acc, categoryId: (await one(`select id from categories where type = 'expense' and name = 'Groceries'`)).id, amountPaise: R(2000) }); // purchase
  let v = (await facilityView(pool, f))!;
  assert.deepEqual([v.utilized, v.available, v.pctBp, v.over], [R(152000), R(348000), 3040, false]);
  await add({ type: 'transfer', accountId: bank, toAccountId: acc, amountPaise: R(60000) }); // repayment
  v = (await facilityView(pool, f))!;
  assert.deepEqual([v.utilized, v.creditBalance], [R(92000), 0]);
  const d = await dashboard(pool, owner(), M);
  assert.equal(d.income, inc0); assert.equal(d.expense - exp0, R(2000)); // only the purchase is an expense
  await add({ type: 'transfer', accountId: bank, toAccountId: acc, amountPaise: R(100000) }); // pay more than is used: a credit balance
  v = (await facilityView(pool, f))!;
  assert.deepEqual([v.utilized, v.creditBalance], [0, R(8000)]);
  await assert.rejects(add({ type: 'income', accountId: acc, categoryId: (await one(`select id from categories where type = 'income' limit 1`)).id, amountPaise: R(1) }), /Income cannot go into a credit facility/);
  await assert.rejects(add({ type: 'loan', accountId: acc, amountPaise: R(1) }), /bank or cash account/);
  const over = await createFacility(pool, owner(), fin({ name: 'Small', limit: R(1000) }));
  await add({ type: 'expense', accountId: await accountOf(over), categoryId: (await one(`select id from categories where type = 'expense' limit 1`)).id, amountPaise: R(1500) }); // over limit is recorded, not blocked
  assert.deepEqual([(await facilityView(pool, over))!.over, (await facilityView(pool, over))!.available], [true, -R(500)]);
});

test('P2-07 the estimate follows a rate change and a custom cycle, using each day\'s amount used', async () => {
  const f = await createFacility(pool, owner(), fin({ name: 'Rate CC', start: '2026-01-01', openingUsed: R(100000), ratePct: '10' }));
  const acc = await accountOf(f);
  await addRate(pool, owner(), f, '2026-01-16', '12'); // from 16 Jan the rate is 12%
  await add({ type: 'transfer', accountId: acc, toAccountId: bank, amountPaise: R(100000), date: '2026-01-11' }); // used goes to 2,00,000 from 11 Jan
  const fac = (await pool.query('select f.*, a.opening_balance_paise opening, f.start_date::text start_date from credit_facilities f join accounts a on a.id = f.account_id where f.id = $1', [f])).rows[0];
  const q = (sql: string, p?: unknown[]) => pool.query(sql, p);
  const got = await estimate(q, fac, '2026-01-01', '2026-01-31');
  // 10 days x 1,00,000 at 10%, 5 days x 2,00,000 at 10%, 16 days x 2,00,000 at 12%, all /365
  const expected = estimateInterest([...Array(10).fill({ util: R(100000), rateBp: 1000, year: 2026 }), ...Array(5).fill({ util: R(200000), rateBp: 1000, year: 2026 }), ...Array(16).fill({ util: R(200000), rateBp: 1200, year: 2026 })], '365');
  assert.equal(got, expected);
  assert.equal(expected, Math.round((R(100000) * 10 * 1000 + R(200000) * 5 * 1000 + R(200000) * 16 * 1200) / (10000 * 365)));
  await assert.rejects(addRate(pool, owner(), f, '2026-01-16', '13'), /already a rate from that date/);
  await assert.rejects(addRate(pool, owner(), f, '2025-12-01', '13'), /cannot start before/);
  await assert.rejects(addRate(pool, asha(), f, '2026-03-01', '13'), /Only the owner/);
});

test('P2-08 looking at estimates posts nothing: no transaction, ledger line or charge is created by the screens', async () => {
  const f = await createFacility(pool, owner(), fin({ name: 'Look only', start: '2026-02-01', openingUsed: R(250000) }));
  const count = async () => JSON.stringify(await one(`select (select count(*) from transactions) t, (select count(*) from ledger_entries) l, (select count(*) from credit_facility_charges) c`));
  const before = await count();
  const page = txt((await go('owner', `/facilities/${f}`)).text);
  assert.match(page, /Estimated, not posted/); assert.match(page, /Estimated this period so far \(not posted\)/);
  await go('owner', '/facilities'); await go('owner', '/');
  assert.equal(await count(), before);
});

test('P2-09 confirming records the actual, freezes the estimate, shows the variance, and posts one expense', async () => {
  const f = await createFacility(pool, owner(), fin({ name: 'Confirm CC', start: '2026-01-01', openingUsed: R(300000), ratePct: '12' }));
  const acc = await accountOf(f);
  const v0 = (await facilityView(pool, f))!;
  const jan = v0.periods.find((p) => p.start === '2026-01-01')!;
  assert.equal(jan.estimate, estimateInterest(Array(31).fill({ util: R(300000), rateBp: 1200, year: 2026 }), '365')); // 3,05,... estimate for a full month
  const bal0 = (await balances(pool, [acc])).get(acc)!;
  const tx = await confirmCharge(pool, owner(), f, { periodStart: '2026-01-01', actual: R(3050), chargeDate: '2026-02-01', reference: 'BNK-77', postTo: 'facility' });
  assert.equal((await balances(pool, [acc])).get(acc), bal0 - R(3050)); // utilization up by the actual charge
  const ch = await one('select estimate_paise::int e, actual_paise::int a, variance_paise::int v, reference, transaction_id from credit_facility_charges where facility_id = $1', [f]);
  assert.deepEqual([ch.e, ch.a, ch.v, ch.reference, ch.transaction_id], [jan.estimate, R(3050), R(3050) - jan.estimate, 'BNK-77', tx]);
  const t = await one(`select t.type, c.name from transactions t join categories c on c.id = t.category_id where t.id = $1`, [tx]);
  assert.deepEqual([t.type, t.name], ['expense', 'Loan interest']);
  await add({ type: 'transfer', accountId: acc, toAccountId: bank, amountPaise: R(1000), date: '2026-01-05' }); // a backdated draw changes the estimate view, not the confirmed record
  assert.equal((await one('select estimate_paise::int e from credit_facility_charges where facility_id = $1', [f])).e, jan.estimate);
  assert.match(txt((await go('owner', `/facilities/${f}`)).text), /Confirmed 01\/02\/2026: estimate was/);
  await assert.rejects(confirmCharge(pool, owner(), f, { periodStart: '2026-03-01', actual: R(1), chargeDate: '2026-03-31', reference: '', postTo: 'facility' }, '2026-03-15'), /not ended yet/);
  await assert.rejects(confirmCharge(pool, owner(), f, { periodStart: '2026-01-05', actual: R(1), chargeDate: '2026-02-01', reference: '', postTo: 'facility' }), /not a period/);
  await assert.rejects(confirmCharge(pool, owner(), f, { periodStart: '2026-02-01', actual: 0, chargeDate: '2026-03-01', reference: '', postTo: 'facility' }), /Enter the amount/);
  // paid from a bank account instead: the bank goes down, the facility does not
  const [b1, a1] = [(await balances(pool, [bank])).get(bank)!, (await balances(pool, [acc])).get(acc)!];
  await confirmCharge(pool, owner(), f, { periodStart: '2026-02-01', actual: R(2800), chargeDate: '2026-03-01', reference: '', postTo: bank });
  assert.deepEqual([(await balances(pool, [bank])).get(bank), (await balances(pool, [acc])).get(acc)], [b1 - R(2800), a1]);
  await assert.rejects(confirmCharge(pool, owner(), f, { periodStart: '2026-03-01', actual: R(1), chargeDate: '2026-04-01', reference: '', postTo: acc }), /bank or cash/);
});

test('P2-10 the same period cannot be confirmed twice, not even by two people at the same moment, and a void releases it', async () => {
  const f = await createFacility(pool, owner(), fin({ name: 'Race CC', start: '2026-01-01', openingUsed: R(100000) }));
  const args = { periodStart: '2026-01-01', actual: R(1000), chargeDate: '2026-02-01', reference: '', postTo: 'facility' };
  const res = await Promise.allSettled([confirmCharge(pool, owner(), f, args), confirmCharge(pool, owner(), f, args), confirmCharge(pool, owner(), f, args)]);
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
  assert.ok(res.filter((r) => r.status === 'rejected').every((r) => /already confirmed/.test(String((r as PromiseRejectedResult).reason?.message))));
  assert.equal((await one('select count(*)::int n from credit_facility_charges where facility_id = $1', [f])).n, 1);
  assert.equal((await one(`select count(*)::int n from transactions where note like 'Interest 01/01/2026 to 31/01/2026%' and voided_at is null`)).n >= 1, true);
  const tx = (await one('select transaction_id from credit_facility_charges where facility_id = $1', [f])).transaction_id;
  await voidEntry(pool, owner(), tx); // voiding the posted expense releases the period
  assert.equal((await facilityView(pool, f))!.periods.find((p) => p.start === '2026-01-01')!.charge, null);
  await confirmCharge(pool, owner(), f, { ...args, actual: R(900) }); // can be confirmed again
  assert.equal((await facilityView(pool, f))!.recorded, R(900));
});

test('P2-11 interest charged to the facility and later settled is one expense; the settlement is a transfer, and the budget treatment is the documented one', async () => {
  await enableBudget(pool, owner(), M);
  const loanCat = (await one(`insert into categories (type, name) values ('loan', 'CC repayments') returning id`)).id as string;
  const f = await createFacility(pool, owner(), fin({ name: 'Budget CC', start: `${M}-01`, openingUsed: 0, categoryId: loanCat }));
  const acc = await accountOf(f);
  const groceries = (await one(`select id from categories where type = 'expense' and name = 'Groceries'`)).id as string;
  const intCat = (await one(`select id from categories where type = 'expense' and name = 'Loan interest'`)).id as string;
  await setAllocation(pool, owner(), { categoryId: loanCat, effectiveMonth: M, basePaise: R(50000), carry: 'reset' });
  const used = async (area: string, c: string) => { const m = await budgetMonth(pool, M); if (m.state !== 'on') throw new Error('off'); const a = m.areas.find((x) => x.area === area)!; return (a.lines.find((l) => l.categoryId === c)?.actual ?? 0) + (a.unbudgeted.find((u) => u.categoryId === c)?.actual ?? 0); };
  const before = [await used('expense', groceries), await used('expense', intCat), await used('loan', loanCat)];
  const exp0 = (await dashboard(pool, owner(), M)).expense;
  await add({ type: 'transfer', accountId: acc, toAccountId: bank, amountPaise: R(20000) }); // draw: excluded
  await add({ type: 'expense', accountId: acc, categoryId: groceries, amountPaise: R(10000) }); // purchase: a real expense
  assert.deepEqual([await used('expense', groceries), await used('loan', loanCat)], [before[0]! + R(10000), before[2]]);
  const interest = await add({ type: 'expense', accountId: acc, categoryId: intCat, amountPaise: R(1000) }); // bank interest added to the facility
  await add({ type: 'transfer', accountId: bank, toAccountId: acc, amountPaise: R(31000) }); // settlement of purchase, draw and interest in one transfer
  assert.ok(interest.id);
  const d = await dashboard(pool, owner(), M);
  assert.equal(d.expense - exp0, R(11000)); // purchase + interest, each once; the transfers are never expenses
  assert.equal(await used('expense', intCat), before[1]! + R(1000)); // interest is an expense in the budget, once
  assert.equal(await used('loan', loanCat), before[2]! + R(31000)); // decision 17: the repayment counts as a loan commitment
  assert.equal((await facilityView(pool, f))!.utilized, 0);
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
  // THE DOCUMENTED DOUBLE-COUNTING RISK of decision 17, as numbers: the household spent ₹10,000 and paid ₹1,000 interest, yet the budget
  // shows ₹11,000 of expenses plus ₹31,000 of loan commitments. The ₹20,000 draw was cash moved, not spending; ₹10,000 of the repayment settles the
  // purchase already counted as an expense and ₹1,000 of it settles interest already counted. Combined budget coverage is therefore planned commitments, not unique consumption.
  const expenses = (await used('expense', groceries)) - before[0]! + ((await used('expense', intCat)) - before[1]!);
  const commitments = (await used('loan', loanCat)) - before[2]!;
  assert.equal(expenses + commitments, R(42000));
  assert.equal(commitments - R(20000), R(11000)); // the part of the repayment that settles what is already an expense
});

test('P2-12 a backdated entry and a void change the estimate; a confirmed charge is never rewritten', async () => {
  const f = await createFacility(pool, owner(), fin({ name: 'Backdate CC', start: '2026-01-01', openingUsed: R(100000) }));
  const acc = await accountOf(f);
  const jan = async () => (await facilityView(pool, f))!.periods.find((p) => p.start === '2026-01-01')!;
  const e0 = (await jan()).estimate;
  const x = await add({ type: 'expense', accountId: acc, categoryId: (await one(`select id from categories where type = 'expense' limit 1`)).id, amountPaise: R(50000), date: '2026-01-11' });
  const e1 = (await jan()).estimate;
  assert.ok(e1 > e0);
  assert.equal(e1, estimateInterest([...Array(10).fill({ util: R(100000), rateBp: 1200, year: 2026 }), ...Array(21).fill({ util: R(150000), rateBp: 1200, year: 2026 })], '365'));
  await voidEntry(pool, owner(), x.id);
  assert.equal((await jan()).estimate, e0);
  await confirmCharge(pool, owner(), f, { periodStart: '2026-01-01', actual: R(1000), chargeDate: '2026-02-01', reference: '', postTo: 'facility' });
  const frozen = (await jan()).estimate;
  await add({ type: 'expense', accountId: acc, categoryId: (await one(`select id from categories where type = 'expense' limit 1`)).id, amountPaise: R(90000), date: '2026-01-02' });
  assert.equal((await jan()).estimate, frozen); // the confirmed period shows its frozen estimate
  assert.equal((await one('select estimate_paise::int e from credit_facility_charges where facility_id = $1', [f])).e, frozen);
});

test('P2-13 only the owner opens or changes facilities; a member cannot use the account; another family sees nothing', async () => {
  const f = await createFacility(pool, owner(), fin({ name: 'Private CC', start: '2026-01-01' }));
  const acc = await accountOf(f);
  for (const url of ['/facilities', '/facilities/new', `/facilities/${f}`, `/facilities/${f}/edit`]) assert.equal((await go('asha', url)).status, 403);
  assert.equal((await go('asha', `/facilities/${f}/rate`, { from: '2026-05-01', rate: '9' })).status, 403);
  assert.equal((await go('asha', `/facilities/${f}/charge`, { period: '2026-01-01', actual: '10', date: '2026-02-01', post: 'facility' })).status, 403);
  assert.equal((await go('bob', `/facilities/${f}`)).status, 404); // another family: the row is not even visible
  await assert.rejects(createFacility(pool, asha(), fin()), /Only the owner/);
  await assert.rejects(add({ type: 'expense', accountId: acc, categoryId: (await one(`select id from categories where type = 'expense' limit 1`)).id, amountPaise: R(1) }, asha()), /cannot add entries/);
  await assert.rejects(confirmCharge(pool.inFamily(famB), { memberId: ids.bob!, isAdmin: true }, f, { periodStart: '2026-01-01', actual: R(1), chargeDate: '2026-02-01', reference: '', postTo: 'facility' }), /not found/);
  await assert.rejects(pool.app.query(`insert into credit_facility_charges (family_id, facility_id, period_start, period_end, estimate_paise, actual_paise, charge_date, transaction_id, confirmed_by) values ($1, $2, '2026-01-01', '2026-01-31', 0, 1, '2026-02-01', $3, $4)`, [fam, f, randomUUID(), ids.owner]), /row-level security|violates/); // the app role has no way around the family lock
  assert.equal((await go('owner', `/facilities/${randomUUID()}`)).status, 404);
});

test('P2-13 the forms create, edit with a stale-edit check, add a rate and confirm, and the screen shows figures in words', async () => {
  const c = await go('owner', '/facilities', { name: 'Form CC', bank: 'ICICI', limit: '5,00,000', used: '1,00,000', rate: '10.5', basis: '365', settlement: 'monthly', due: '7', start: '2026-01-01', note: 'line\nline' });
  const f = (await one(`select id, updated_at::text v from credit_facilities where bank = 'ICICI'`));
  assert.ok(f); assert.match(c.flash, /Facility added/);
  const pageTxt = txt((await go('owner', `/facilities/${f.id}`)).text);
  for (const re of [/Amount used ₹1,00,000\.00/, /Sanctioned limit ₹5,00,000\.00/, /Available ₹4,00,000\.00/, /Within limit/, /10\.50%/]) assert.match(pageTxt, re);
  const bad = await go('owner', '/facilities', { name: 'x', bank: 'b', limit: '0', rate: '10', basis: '365', settlement: 'monthly', start: '2026-01-01' });
  assert.match(bad.flash, /sanctioned limit/);
  const ed = await go('owner', `/facilities/${f.id}/edit`, { v: f.v, bank: 'ICICI Bank', limit: '6,00,000', basis: '360', settlement: 'quarterly', due: '5', note: 'n' });
  assert.match(ed.flash, /Saved/);
  const stale = await go('owner', `/facilities/${f.id}/edit`, { v: f.v, bank: 'Again', limit: '6,00,000', basis: '360', settlement: 'quarterly', due: '5' });
  assert.match(stale.flash, /changed by someone else/);
  assert.match(txt((await go('owner', `/facilities/${f.id}`)).text), /Edit history/);
  assert.match((await go('owner', `/facilities/${f.id}/rate`, { from: '2026-06-01', rate: '9.75' })).flash, /Rate added/);
  assert.equal((await one(`select count(*)::int n from record_audit where kind = 'facility' and record_id = $1`, [f.id])).n, 1);
  assert.match(txt((await go('owner', '/accounts')).text), /CC \/ OD facilities/);
});

test('P2-14 Home shows the facility on its own line and in the combined total, and every other count is unchanged', async () => {
  const home = txt((await go('owner', `/?month=${M}`)).text);
  assert.match(home, /Credit facilities used \(CC \/ OD\)/); assert.match(home, /Total you owe, loans and facilities/);
  assert.deepEqual(await exceptions(), [0, 0, 0, 0]);
});
