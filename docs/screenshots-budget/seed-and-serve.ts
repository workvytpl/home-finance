// Synthetic data only. Seeds a throw-away database and serves the app for screenshots:
//   DATABASE_URL=postgres://hms:hms@localhost:55432/hms node docs/screenshots-budget/seed-and-serve.ts
// Visit /__login/owner, /__login/member or /__login/empty first (sets a session cookie), then /budgets.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { makePool, migrate, familyDb } from '../../src/db.ts';
import { createApp } from '../../src/app.ts';
import { hashToken, newToken } from '../../src/auth.ts';
import { addEntry } from '../../src/ledger.ts';
import { createLoan } from '../../src/loans.ts';
import { createMember, today } from '../../src/people.ts';
import { enableBudget, savePlan } from '../../src/budgets.ts';

const url = new URL(process.env.DATABASE_URL!);
const owner = makePool(url.toString());
await migrate(owner);
await owner.query(`alter role hms_app password 'hms_app'`);
url.username = 'hms_app'; url.password = 'hms_app';
const pool = makePool(url.toString());
const T = today();
const sid: Record<string, string> = {};

async function family(name: string, people: [string, boolean][]) {
  const id = (await owner.query('insert into families (name) values ($1) returning id', [name])).rows[0].id;
  await owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [id]);
  const db = familyDb(pool, id);
  const ms: Record<string, string> = {};
  for (const [n, admin] of people) {
    ms[n] = await createMember(db, n, admin);
    const u = (await owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${n.toLowerCase()}-${id.slice(0, 4)}@example.test`, id])).rows[0].id;
    await owner.query('update members set user_id = $1 where id = $2', [u, ms[n]]);
    const t = newToken(); sid[admin ? (name === 'Empty Family' ? 'empty' : name === 'History Family' ? 'history' : name === 'Scheduled Family' ? 'scheduled' : 'owner') : 'member'] = t;
    await owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(t), u, id]);
  }
  return { id, db, ms };
}

const f = await family('Demo Family', [['Ravi', true], ['Asha', false]]);
await family('Empty Family', [['Meera', true]]);
const db = f.db, o = { memberId: f.ms.Ravi!, isAdmin: true };
const bank = (await db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Main Bank', 'bank', 5000000000, '2026-01-01') returning id`)).rows[0].id;
await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [f.ms.Asha, bank]);
const cat = async (n: string) => (await db.query('select id from categories where name = $1', [n])).rows[0].id;
await db.query(`insert into categories (type, name) values ('expense', $1), ('loan', 'Home loan EMI')`, ["Children's school fees and extra tuition classes (annual instalments)"]);
const school = (await db.query(`select id from categories where name like 'Children%'`)).rows[0].id, emi = await cat('Home loan EMI');
await savePlan(db, o, { start: T.slice(0, 7), items: [
  { categoryId: await cat('Rent'), basePaise: 2500000, carry: 'unused_overspend' }, { categoryId: await cat('Groceries'), basePaise: 1200000, carry: 'reset' },
  { categoryId: await cat('Fuel'), basePaise: 400000, carry: 'unused' }, { categoryId: await cat('Medical'), basePaise: 0, carry: 'reset' },
  { categoryId: school, basePaise: 1500000, carry: 'reset' }, { categoryId: await cat('Mutual fund'), basePaise: 1000000, carry: 'unused' },
  { categoryId: emi, basePaise: 2000000, carry: 'reset' }] });
const e = (x: object) => addEntry(db, o, { accountId: bank, date: T, clientId: randomUUID(), ...x } as never);
await e({ type: 'expense', categoryId: await cat('Rent'), amountPaise: 2500000 }); await e({ type: 'expense', categoryId: await cat('Groceries'), amountPaise: 980000 });
await e({ type: 'expense', categoryId: await cat('Fuel'), amountPaise: 460000 }); await e({ type: 'expense', categoryId: await cat('Utilities'), amountPaise: 220000 });
await e({ type: 'expense', categoryId: school, amountPaise: 300000 }); await e({ type: 'expense', categoryId: await cat('Other'), amountPaise: 123456789 });
await e({ type: 'income', categoryId: await cat('Salary'), amountPaise: 8000000 });
const inv = (await db.query(`insert into investments (name, kind, created_by) values ('Index fund', 'mutual_fund', $1) returning id`, [o.memberId])).rows[0].id;
await e({ type: 'investment', subtype: 'put_in', investmentId: inv, categoryId: await cat('Mutual fund'), amountPaise: 1000000 });
const loan = await createLoan(db, o, { direction: 'taken', who: 'City Bank', total: 500000000, paidBefore: 0, start: '2026-01-01', end: '2040-01-01', note: '', categoryId: emi });
await e({ type: 'loan', loanId: loan, subtype: 'disburse', amountPaise: 500000000 }); await e({ type: 'loan', loanId: loan, subtype: 'repayment', amountPaise: 2000000 });

// History family: budget started 3 months ago (the past-month freeze trigger is lifted only for this seed), so carry, negative carry and old months can be seen.
const h = await family('History Family', [['Hari', true]]);
const ago = (n: number) => { const d = new Date(T.slice(0, 7) + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 10); };
await owner.query('alter table budget_allocations disable trigger budget_alloc_frozen');
const hb = (await h.db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Savings', 'bank', 900000000, '2020-01-01') returning id`)).rows[0].id;
const hc = async (n: string) => (await h.db.query('select id from categories where name = $1', [n])).rows[0].id;
const ho = { memberId: h.ms.Hari!, isAdmin: true };
await owner.query('insert into budget_periods (family_id, start_month, created_by) values ($1, $2, $3)', [h.id, ago(3), ho.memberId]);
for (const [n, amt, mode] of [['Groceries', 1000000, 'unused_overspend'], ['Fuel', 300000, 'unused'], ['Rent', 2000000, 'reset']] as const)
  await owner.query(`insert into budget_allocations (family_id, category_id, area, effective_month, base_paise, carry_mode, created_by) values ($1, $2, 'expense', $3, $4, $5, $6)`, [h.id, await hc(n), ago(3), amt, mode, ho.memberId]);
await owner.query('alter table budget_allocations enable trigger budget_alloc_frozen');
const he = (d: string, c: string, a: number) => addEntry(h.db, ho, { accountId: hb, date: d, clientId: randomUUID(), type: 'expense', categoryId: c, amountPaise: a } as never);
await he(ago(3), await hc('Groceries'), 1400000); await he(ago(2), await hc('Groceries'), 900000); await he(ago(3), await hc('Fuel'), 100000);
await he(ago(2), await hc('Rent'), 2000000); await he(ago(1), await hc('Groceries'), 1000000); await he(T, await hc('Groceries'), 250000);
console.log('history months', ago(3), ago(2), ago(1));

// Scheduled family: a budget that starts next month and has not begun, so it can be cancelled.
const sc = await family('Scheduled Family', [['Sana', true]]);
const scCat = async (n: string) => (await sc.db.query('select id from categories where name = $1', [n])).rows[0].id;
const nextMonth = (() => { const d = new Date(T.slice(0, 7) + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); })();
await savePlan(sc.db, { memberId: sc.ms.Sana!, isAdmin: true }, { start: nextMonth, items: [{ categoryId: await scCat('Rent'), basePaise: 1800000, carry: 'reset' }, { categoryId: await scCat('Groceries'), basePaise: 900000, carry: 'unused' }] });
// ids the browser script needs to open Add entry on a given category or loan (synthetic data only)
const ids = { groceries: await cat('Groceries'), fuel: await cat('Fuel'), utilities: await cat('Utilities'), mutual: await cat('Mutual fund'), loan, school, salary: await cat('Salary') };

const app = createApp({ pool, send: async () => {}, appUrl: 'http://localhost:3199', receiptsDir: './receipts' });
http.createServer((req, res) => {
  const m = /^\/__login\/(owner|member|empty|history|scheduled)$/.exec(req.url ?? '');
  if (m) { res.writeHead(302, { 'set-cookie': `sid=${sid[m[1]!]}; Path=/; HttpOnly`, location: '/budgets' }); return void res.end(); }
  if (req.url === '/__ids') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end(JSON.stringify(ids)); }
  app(req, res);
}).listen(3199, () => console.log('ready on 3199'));
