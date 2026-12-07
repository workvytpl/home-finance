// Synthetic data only. Seeds a throw-away database and serves the app for the V1.1 screenshots:
//   DATABASE_URL=postgres://hms:hms@localhost:55432/hms_shots node docs/screenshots-budget-v1-1-hardening/seed-and-serve.ts   (database must exist and be empty)
// /__login/owner|member|addonly|empty|paused|sched signs in; /__revoke removes the member's View on HDFC;  /__select/<who>/all|mine|custom|clear saves an account selection (custom = HDFC + SBI) and goes to the Budget page.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { makePool, migrate, familyDb } from '../../src/db.ts';
import { createApp } from '../../src/app.ts';
import { hashToken, newToken } from '../../src/auth.ts';
import { addEntry } from '../../src/ledger.ts';
import { createLoan } from '../../src/loans.ts';
import { createMember, today } from '../../src/people.ts';
import { savePlan } from '../../src/budgets.ts';
import { analyzable, saveSelection, clearSelection } from '../../src/budget_accounts.ts';

const url = new URL(process.env.DATABASE_URL!);
const owner = makePool(url.toString());
await migrate(owner);
await owner.query(`alter role hms_app password 'hms_app'`);
url.username = 'hms_app'; url.password = 'hms_app';
const pool = makePool(url.toString());
const T = today();
const sid: Record<string, string> = {}, who: Record<string, { memberId: string; isAdmin: boolean; fam: string }> = {};

async function family(name: string, people: [string, string, boolean][]) {
  const id = (await owner.query('insert into families (name) values ($1) returning id', [name])).rows[0].id;
  await owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [id]);
  const db = familyDb(pool, id);
  const ms: Record<string, string> = {};
  for (const [key, n, admin] of people) {
    ms[key] = await createMember(db, n, admin);
    const u = (await owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${key}@example.test`, id])).rows[0].id;
    await owner.query('update members set user_id = $1 where id = $2', [u, ms[key]]);
    sid[key] = newToken(); who[key] = { memberId: ms[key]!, isAdmin: admin, fam: id };
    await owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[key]!), u, id]);
  }
  return { id, db, ms };
}

const f = await family('Demo Family', [['owner', 'Ravi', true], ['member', 'Asha', false], ['addonly', 'Sam', false]]);
const db = f.db, o = { memberId: f.ms.owner!, isAdmin: true };
const bank = async (n: string) => (await db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, 'bank', 5000000000, '2026-01-01') returning id`, [n])).rows[0].id as string;
const LONG = 'Joint Household Expenses Account of the Kumaraswamy-Venkatachalapathy Family (Primary Salary Credit)';
const A = { long: await bank(LONG), hdfc: await bank('HDFC Savings'), sbi: await bank('SBI Salary'), icici: await bank('ICICI Credit Line'), old: await bank('Old Savings'), fd: await bank('Spare Account') };
const wallet = (await db.query(`select id from accounts where kind = 'wallet' and member_id = $1`, [f.ms.member])).rows[0].id as string;
await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view'), ($1, $5, 'view'), ($3, $4, 'add')`, [f.ms.member, A.hdfc, f.ms.addonly, A.sbi, A.long]);
const cat = async (n: string) => (await db.query('select id from categories where name = $1', [n])).rows[0].id as string;
await db.query(`insert into categories (type, name) values ('loan', 'Home loan EMI')`);
const emi = await cat('Home loan EMI');
await savePlan(db, o, { start: T.slice(0, 7), items: [
  { categoryId: await cat('Groceries'), basePaise: 1500000, carry: 'reset' }, { categoryId: await cat('Fuel'), basePaise: 1000000, carry: 'unused' }, { categoryId: await cat('Rent'), basePaise: 0, carry: 'reset' },
  { categoryId: await cat('Mutual fund'), basePaise: 2000000, carry: 'unused' }, { categoryId: emi, basePaise: 2000000, carry: 'reset' }] });
const e = (account: string, x: object) => addEntry(db, o, { accountId: account, date: T, clientId: randomUUID(), ...x } as never);
const spend = (a: string, c: string, r: number) => e(a, { type: 'expense', categoryId: c, amountPaise: r * 100 });
await spend(A.hdfc, await cat('Groceries'), 4000); await spend(A.sbi, await cat('Groceries'), 2000); await spend(A.icici, await cat('Groceries'), 6000);
await spend(A.hdfc, await cat('Fuel'), 3000); await spend(A.icici, await cat('Fuel'), 3000); await spend(A.hdfc, await cat('Rent'), 1200); // Rent: an explicit zero budget
await spend(A.icici, await cat('Medical'), 800); await spend(A.hdfc, await cat('Medical'), 200); await spend(A.hdfc, await cat('Utilities'), 2500);
await spend(A.long, await cat('Other'), 12345678); await spend(A.long, await cat('Groceries'), 1234); // a very large unbudgeted amount on a very long account name
await spend(wallet, await cat('Utilities'), 300); await spend(A.old, await cat('Other'), 500);
await e(A.hdfc, { type: 'income', categoryId: await cat('Salary'), amountPaise: 9000000 });
const inv = (await db.query(`insert into investments (name, kind, created_by) values ('Index fund', 'mutual_fund', $1) returning id`, [o.memberId])).rows[0].id;
await e(A.hdfc, { type: 'investment', subtype: 'put_in', investmentId: inv, categoryId: await cat('Mutual fund'), amountPaise: 1000000 });
await e(A.sbi, { type: 'investment', subtype: 'put_in', investmentId: inv, categoryId: await cat('Mutual fund'), amountPaise: 500000 });
const loan = await createLoan(db, o, { direction: 'taken', who: 'City Bank', total: 500000000, paidBefore: 0, start: '2026-01-01', end: '2040-01-01', note: '', categoryId: emi });
await e(A.sbi, { type: 'loan', loanId: loan, subtype: 'repayment', amountPaise: 1500000 }); await e(A.icici, { type: 'loan', loanId: loan, subtype: 'repayment', amountPaise: 200000 });
await db.query(`update accounts set status = 'closed' where id = $1`, [A.old]);
// A family with nothing in it, for the "no spending yet" state
const emp = await family('Quiet Family', [['empty', 'Meera', true]]);
await emp.db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Main Bank', 'bank', 100000000, '2026-01-01')`);
await savePlan(emp.db, { memberId: emp.ms.empty!, isAdmin: true }, { start: T.slice(0, 7), items: [{ categoryId: (await emp.db.query(`select id from categories where name = 'Groceries'`)).rows[0].id, basePaise: 1000000, carry: 'reset' }] });

const paused = await family('Paused Family', [['paused', 'Lata', true]]);
await paused.db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Main Bank', 'bank', 100000000, '2026-01-01')`);
await owner.query(`insert into budget_periods (family_id, start_month, end_month, created_by) values ($1, '2026-01-01', '2026-02-01', $2)`, [paused.id, paused.ms.paused]); // switched off long ago
const sched = await family('Scheduled Family', [['sched', 'Kiran', true]]);
await sched.db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Main Bank', 'bank', 100000000, '2026-01-01')`);
await savePlan(sched.db, { memberId: sched.ms.sched!, isAdmin: true }, { start: (() => { const [y, m] = T.slice(0, 7).split('-').map(Number); return m === 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, '0')}`; })(), items: [{ categoryId: (await sched.db.query(`select id from categories where name = 'Groceries'`)).rows[0].id, basePaise: 1000000, carry: 'reset' }] });
const app = createApp({ pool, send: async () => {}, appUrl: 'http://localhost:3199', receiptsDir: './receipts' });
const ids = { long: A.long, hdfc: A.hdfc, sbi: A.sbi, icici: A.icici, groceries: await cat('Groceries'), emi, mutual: await cat('Mutual fund'), medical: await cat('Medical') };
http.createServer(async (req, res) => {
  const login = /^\/__login\/(owner|member|addonly|empty|paused|sched)$/.exec(req.url ?? '');
  if (login) { res.writeHead(302, { 'set-cookie': `sid=${sid[login[1]!]}; Path=/; HttpOnly`, location: '/budgets' }); return void res.end(); }
  const sel = /^\/__select\/(owner|member|addonly|empty|paused|sched)\/(all|mine|custom|clear|hdfc)$/.exec(req.url ?? '');
  if (sel) {
    const w = who[sel[1]!]!, d = familyDb(pool, w.fam);
    if (sel[2] === 'clear') await clearSelection(d, w);
    else await saveSelection(d, w, { mode: sel[2] === 'hdfc' ? 'custom' : sel[2]!, ids: sel[2] === 'custom' ? [A.hdfc, A.sbi] : sel[2] === 'hdfc' ? [A.hdfc] : [] }, await analyzable(d, w));
    res.writeHead(302, { 'set-cookie': `sid=${sid[sel[1]!]}; Path=/; HttpOnly`, location: '/budgets' }); return void res.end();
  }
  if (req.url === '/__revoke') { await owner.query('delete from account_access where member_id = $1 and account_id = $2', [f.ms.member, A.hdfc]); res.writeHead(200); return void res.end('revoked'); }
  if (req.url === '/__grant') { await owner.query(`insert into account_access (family_id, member_id, account_id, role) values ($1, $2, $3, 'view') on conflict do nothing`, [f.id, f.ms.member, A.hdfc]); res.writeHead(200); return void res.end('granted'); }
  if (req.url === '/__ids') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end(JSON.stringify(ids)); }
  app(req, res);
}).listen(3199, () => console.log('ready on 3199'));
