// Synthetic data only. Seeds a throw-away database and serves the app for the Phase 1 screenshots:
//   DATABASE_URL=postgres://hms:hms@localhost:55433/hms_shots node docs/screenshots-phase-1/seed-and-serve.ts   (database must exist and be empty)
// /__login/owner|member|quiet|none signs in and goes to /loans.  /__ids lists ids.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { makePool, migrate, familyDb } from '../../src/db.ts';
import { createApp } from '../../src/app.ts';
import { hashToken, newToken } from '../../src/auth.ts';
import { addEntry } from '../../src/ledger.ts';
import { createLoan } from '../../src/loans.ts';
import { createInvestment, setValue } from '../../src/investments.ts';
import { createMember, today } from '../../src/people.ts';
import { savePlan } from '../../src/budgets.ts';

const url = new URL(process.env.DATABASE_URL!);
const owner = makePool(url.toString());
await migrate(owner);
await owner.query(`alter role hms_app password 'hms_app'`);
url.username = 'hms_app'; url.password = 'hms_app';
const pool = makePool(url.toString());
const T = today();
const sid: Record<string, string> = {};

async function family(name: string, people: [string, string, boolean][]) {
  const id = (await owner.query('insert into families (name) values ($1) returning id', [name])).rows[0].id;
  await owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [id]);
  const db = familyDb(pool, id), ms: Record<string, string> = {};
  for (const [key, n, admin] of people) {
    ms[key] = await createMember(db, n, admin);
    const u = (await owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [`${key}@example.test`, id])).rows[0].id;
    await owner.query('update members set user_id = $1 where id = $2', [u, ms[key]]);
    sid[key] = newToken();
    await owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[key]!), u, id]);
  }
  return { id, db, ms };
}
const f = await family('Demo Family', [['owner', 'Ravi', true], ['member', 'Asha', false]]);
const db = f.db, o = { memberId: f.ms.owner!, isAdmin: true };
const bank = (await db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC Savings', 'bank', 5000000000, '2026-01-01') returning id`)).rows[0].id as string;
await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [f.ms.member, bank]);
const cat = async (n: string) => (await db.query('select id from categories where name = $1', [n])).rows[0].id as string;
await db.query(`insert into categories (type, name) values ('loan', 'Home loan EMI'), ('loan', 'Personal loan EMI'), ('investment', 'Retirement')`);
const home = await cat('Home loan EMI'), pers = await cat('Personal loan EMI');
await savePlan(db, o, { start: T.slice(0, 7), items: [{ categoryId: home, basePaise: 2000000, carry: 'unused' }, { categoryId: pers, basePaise: 500000, carry: 'unused' }, { categoryId: await cat('Mutual fund'), basePaise: 2000000, carry: 'unused' }] });
const e = (x: object) => addEntry(db, o, { accountId: bank, date: T, clientId: randomUUID(), ...x } as never);
const NOTE = 'Sanctioned by the branch manager.\nEMI is debited on the 5th of every month.\nCall before 10am: <b>not bold</b> & "quoted"';
const L = {
  home: await createLoan(db, o, { direction: 'taken', who: 'City Bank Home Loan', total: 500000000, paidBefore: 100000, start: '2024-04-01', end: '2040-04-01', note: NOTE, categoryId: home }),
  friend: await createLoan(db, o, { direction: 'given', who: 'Friend Suresh', total: 2500000, paidBefore: 0, start: '2026-02-01', end: '', note: 'Will return after harvest.' }),
  closed: await createLoan(db, o, { direction: 'taken', who: 'Old Scooter Loan', total: 8000000, paidBefore: 8000000, start: '2020-01-01', end: '2023-01-01', note: '' }),
  long: await createLoan(db, o, { direction: 'taken', who: 'Kumaraswamy-Venkatachalapathy Cooperative Credit Society Limited (Agricultural Branch)', total: 5000000000, paidBefore: 0, start: '2025-01-01', end: '', note: '' }),
  late: await createLoan(db, o, { direction: 'given', who: 'Cousin Anil', total: 1000000, paidBefore: 0, start: '2025-01-01', end: '2026-01-01', note: '' }),
};
await db.query(`update loans set status = 'closed' where id = $1`, [L.closed]);
await e({ type: 'loan', loanId: L.home, subtype: 'disburse', amountPaise: 500000000, date: '2024-04-02' });
await e({ type: 'loan', loanId: L.home, subtype: 'repayment', amountPaise: 3500000 }); await e({ type: 'loan', loanId: L.home, subtype: 'repayment', amountPaise: 3500000, date: '2026-11-05' });
await e({ type: 'loan', loanId: L.friend, subtype: 'disburse', amountPaise: 2500000, date: '2026-02-01' }); await e({ type: 'loan', loanId: L.long, subtype: 'disburse', amountPaise: 5000000000, date: '2025-01-02' });
await e({ type: 'loan', loanId: L.late, subtype: 'disburse', amountPaise: 1000000, date: '2025-01-02' });
const INOTE = 'Renew in February.\nAsk the branch for the receipt.\nNominee: <i>spouse</i> & "family"';
const I = {
  fd: await createInvestment(db, o, 'SBI Fixed Deposit', 'fd', INOTE, { institution: 'State Bank of India', start: '2025-02-01', maturity: '2030-02-01', ret: '7.25', maturityAmt: '14,50,000', reference: 'FD-0042-2025' }),
  mf: await createInvestment(db, o, 'Index fund', 'mutual_fund', ''),
  long: await createInvestment(db, o, 'Kumaraswamy-Venkatachalapathy Family Retirement Provident Fund Account (Employer Contribution)', 'ppf', '', { institution: 'Employees Provident Fund Organisation, Regional Office, Coimbatore', reference: 'TN/CBE/0012345/000/0000123' }),
};
await e({ type: 'investment', subtype: 'put_in', investmentId: I.fd, categoryId: await cat('Fixed deposit'), amountPaise: 1000000, date: '2025-02-01' });
await e({ type: 'investment', subtype: 'put_in', investmentId: I.mf, categoryId: await cat('Mutual fund'), amountPaise: 1500000 }); await e({ type: 'investment', subtype: 'put_in', investmentId: I.mf, categoryId: await cat('Gold'), amountPaise: 500000 });
await e({ type: 'investment', subtype: 'put_in', investmentId: I.long, categoryId: await cat('PPF / NPS'), amountPaise: 12345678900 });
await setValue(db, o, I.fd, 1090000, T);
// A family with only a loan taken, for the empty filter; a family with nothing at all
const q = await family('Quiet Family', [['quiet', 'Meera', true]]);
await q.db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Main Bank', 'bank', 100000000, '2026-01-01')`);
await createLoan(q.db, { memberId: q.ms.quiet!, isAdmin: true }, { direction: 'taken', who: 'Credit union', total: 1000000, paidBefore: 0, start: '2026-03-01', end: '2027-03-01', note: '' });
await family('Empty Family', [['none', 'Lata', true]]);
const app = createApp({ pool, send: async () => {}, appUrl: 'http://localhost:3199', receiptsDir: './receipts' });
const ids = { ...L, ...Object.fromEntries(Object.entries(I).map(([k, v]) => ['inv_' + k, v])), personal: pers, homeCat: home };
http.createServer((req, res) => {
  const login = /^\/__login\/(owner|member|quiet|none)$/.exec(req.url ?? '');
  if (login) { res.writeHead(302, { 'set-cookie': `sid=${sid[login[1]!]}; Path=/; HttpOnly`, location: '/loans' }); return void res.end(); }
  if (req.url === '/__ids') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end(JSON.stringify(ids)); }
  app(req, res);
}).listen(3199, () => console.log('ready on 3199'));
