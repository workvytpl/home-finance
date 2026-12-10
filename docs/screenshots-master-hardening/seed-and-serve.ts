// Synthetic data only. Seeds a throw-away database and serves the app for the final hardening screenshots (Phases 2 to 5 screens):
//   DATABASE_URL=postgres://hms:hms@db:5432/hms_shots HMS_SCRYPT_N=16384 node docs/screenshots-master-hardening/seed-and-serve.ts   (database must exist and be empty)
// /__login/owner|member|quiet|none signs in and goes to /.  /__ids lists ids.
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { makePool, migrate, familyDb } from '../../src/db.ts';
import { createApp } from '../../src/app.ts';
import { hashPassword, hashToken, newToken } from '../../src/auth.ts';
import { addEntry, voidEntry } from '../../src/ledger.ts';
import { createLoan } from '../../src/loans.ts';
import { createInvestment, setValue } from '../../src/investments.ts';
import { addRate, confirmCharge, createFacility } from '../../src/facilities.ts';
import { addDocument, createPolicy, payPremium, recordReceipt, setPolicyStatus } from '../../src/insurance.ts';
import { confirmImport, detectMapping, readTable } from '../../src/importer.ts';
import { enableBudget, setAllocation } from '../../src/budgets.ts';
import { createMember, today } from '../../src/people.ts';

process.env.MAX_FAMILIES_PER_USER = '50';
const url = new URL(process.env.DATABASE_URL!);
const owner = makePool(url.toString());
await migrate(owner);
await owner.query(`alter role hms_app password 'hms_app'`);
url.username = 'hms_app'; url.password = 'hms_app';
const pool = makePool(url.toString());
const T = today(), M = T.slice(0, 7), R = (n: number) => n * 100;
const addM = (m: string, n: number) => { const [y, mo] = m.split('-').map(Number) as [number, number]; const d = new Date(Date.UTC(y, mo - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const PREV = addM(M, -1);
const sid: Record<string, string> = {};
export const PW = 'synthetic demo password';

async function family(name: string, people: [string, string, boolean][]) {
  const id = (await owner.query('insert into families (name) values ($1) returning id', [name])).rows[0].id;
  await owner.query('insert into categories (family_id, type, name, icon) select $1, type, name, icon from starter_categories', [id]);
  const db = familyDb(pool, id), ms: Record<string, string> = {};
  for (const [key, n, admin] of people) {
    ms[key] = await createMember(db, n, admin);
    const u = (await owner.query(`insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, $2, now(), $3) returning id`, [`${key}@example.test`, await hashPassword(PW), id])).rows[0].id;
    await owner.query('update members set user_id = $1 where id = $2', [u, ms[key]]);
    if (admin) await owner.query('update families set created_by = $1 where id = $2', [u, id]);
    sid[key] = newToken();
    await owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid[key]!), u, id]);
  }
  return { id, db, ms };
}
const f = await family('Demo Family', [['owner', 'Ravi', true], ['member', 'Asha', false]]);
const db = f.db, o = { memberId: f.ms.owner!, isAdmin: true }, asha = { memberId: f.ms.member!, isAdmin: false };
const dir = './receipts-shots'; mkdirSync(dir, { recursive: true });
const mk = async (name: string, kind: string, open: number, d = '2026-01-01') => (await db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, $2, $3, $4) returning id`, [name, kind, open, d])).rows[0].id as string;
const bank = await mk('HDFC Savings', 'bank', R(5000000)), cash = await mk('Home cash', 'cash', R(20000));
const longBank = await mk('Kumaraswamy-Venkatachalapathy Cooperative Credit Society Limited Savings Account (Joint with spouse)', 'bank', 99999999999);
await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [f.ms.member, bank]);
const wallet = (await db.query(`select id from accounts where kind = 'wallet' and member_id = $1`, [f.ms.member])).rows[0].id as string;
const cat = async (n: string) => (await db.query('select id from categories where name = $1', [n])).rows[0].id as string;
await db.query(`insert into categories (type, name) values ('loan', 'Home loan EMI'), ('loan', 'Card repayment')`);
const e = (x: object) => addEntry(db, o, { accountId: bank, date: T, clientId: randomUUID(), ...x } as never);
const groceries = (await db.query(`select id from categories where type = 'expense' and active order by name limit 1`)).rows[0].id as string;
const salary = (await db.query(`select id from categories where type = 'income' and active order by name limit 1`)).rows[0].id as string;
await e({ type: 'income', amountPaise: R(185000), categoryId: salary, date: `${M}-01`, note: 'Salary' });
await e({ type: 'expense', amountPaise: R(4200), categoryId: groceries, date: `${M}-02`, note: 'Weekly groceries' });
await e({ type: 'transfer', amountPaise: R(3000), toAccountId: wallet, date: `${M}-02` });
await addEntry(db, asha, { type: 'expense', accountId: wallet, amountPaise: R(640), categoryId: groceries, date: `${M}-03`, note: 'Vegetables', clientId: randomUUID() });
await e({ type: 'expense', amountPaise: 9999999999, categoryId: groceries, date: `${M}-03`, accountId: longBank, note: 'Large synthetic purchase' });
// loans: taken with principal + interest, given with interest received, a voided repayment, a legacy repayment without interest
const L = {
  home: await createLoan(db, o, { direction: 'taken', who: 'City Bank Home Loan', total: R(5000000), paidBefore: 0, start: '2024-04-01', end: '2040-04-01', note: 'EMI on the 5th.', categoryId: await cat('Home loan EMI') }),
  friend: await createLoan(db, o, { direction: 'given', who: 'Friend Suresh', total: R(25000), paidBefore: 0, start: '2026-02-01', end: '', note: '' }),
  long: await createLoan(db, o, { direction: 'taken', who: 'Kumaraswamy-Venkatachalapathy Cooperative Credit Society Limited (Agricultural Branch)', total: 99999999999, paidBefore: 0, start: '2025-01-01', end: '', note: '' }),
};
await e({ type: 'loan', loanId: L.home, subtype: 'disburse', amountPaise: R(5000000), date: '2024-04-02' });
await e({ type: 'loan', loanId: L.home, subtype: 'repayment', amountPaise: R(42000), interestPaise: R(31500), date: `${PREV}-05` });
await e({ type: 'loan', loanId: L.home, subtype: 'repayment', amountPaise: R(42000), interestPaise: R(31400), date: `${M}-05` });
const bad = (await e({ type: 'loan', loanId: L.home, subtype: 'repayment', amountPaise: R(1000), date: `${M}-06` })).id as string; await voidEntry(db, o, bad, 'wrong amount');
await e({ type: 'loan', loanId: L.friend, subtype: 'disburse', amountPaise: R(25000), date: '2026-02-01' });
await e({ type: 'loan', loanId: L.friend, subtype: 'repayment', amountPaise: R(5000), interestPaise: R(250), date: `${M}-04` });
await e({ type: 'loan', loanId: L.long, subtype: 'disburse', amountPaise: 99999999999, date: '2025-01-02' });
// facilities
const fac = (o2: object) => createFacility(db, o, { name: 'Axis Cash Credit', bank: 'Axis Bank', limit: R(500000), openingUsed: R(100000), ratePct: '12', basis: '365', settlement: 'monthly', cycleDays: '', anchor: '', dueDays: '10', start: '2026-08-01', expiry: '', note: 'Synthetic facility', categoryId: '', ...o2 } as never);
const F = { axis: await fac({}), custom: await fac({ name: 'Kumaraswamy-Venkatachalapathy Overdraft Facility against Fixed Deposit (Corporate Branch)', limit: R(150000), openingUsed: R(180000), settlement: 'custom', cycleDays: '45', anchor: '2026-07-01', basis: 'actual', start: '2026-07-01' }) };
const axisAcc = (await db.query('select account_id from credit_facilities where id = $1', [F.axis])).rows[0].account_id as string;
await addRate(db, o, F.axis, '2026-10-15', '12.5');
await e({ type: 'expense', accountId: axisAcc, amountPaise: R(35000), categoryId: groceries, date: '2026-09-10', note: 'Card purchase' });
await e({ type: 'transfer', accountId: axisAcc, toAccountId: bank, amountPaise: R(50000), date: '2026-10-03' });
await confirmCharge(db, o, F.axis, { periodStart: '2026-08-01', actual: R(1010), chargeDate: '2026-09-05', reference: 'AXIS-SEP-01', postTo: 'facility' }, T);
// insurance
const pin = (x: object) => ({ name: 'Star Health', provider: 'Star Health', kind: 'health', kindLabel: '', policyNumber: 'SH-1001', coverage: R(500000), premium: R(24000), frequency: 'yearly', savings: '', start: '2026-01-15', expiry: '', maturity: '', nextDue: T, expectedMaturity: null, nominee: 'Meera', note: 'Family floater.\nRenew every January.', members: [f.ms.member], categoryId: '', remind: false, ...x } as never);
const P = {
  star: await createPolicy(db, o, pin({})),
  lic: await createPolicy(db, o, pin({ name: 'LIC Jeevan Anand', provider: 'LIC', kind: 'endowment', policyNumber: 'LIC-778899', premium: R(50000), savings: '30,000', members: [f.ms.owner], expectedMaturity: R(1200000), maturity: '2046-03-31' })),
  term: await createPolicy(db, o, pin({ name: 'HDFC Click 2 Protect', provider: 'HDFC Life', kind: 'term', policyNumber: 'TERM-2201', premium: R(12000), coverage: R(10000000), frequency: 'yearly', members: [f.ms.owner] })),
  long: await createPolicy(db, o, pin({ name: 'Kumaraswamy-Venkatachalapathy Family Comprehensive Wealth Protection Plan with Annual Bonus', provider: 'The New India Assurance Company Limited, Regional Office', kind: 'other', kindLabel: 'Group cover', policyNumber: 'GRP-0000-1111-2222-3333', premium: 9999999999, coverage: 99999999999, frequency: 'monthly', members: [f.ms.owner, f.ms.member] })),
  lapsed: await createPolicy(db, o, pin({ name: 'Old vehicle policy', provider: 'ICICI Lombard', kind: 'vehicle', policyNumber: 'VEH-1', premium: R(8000), members: [] })),
};
await payPremium(db, o, P.lic, { accountId: bank, paidDate: T });
await payPremium(db, o, P.term, { accountId: bank, paidDate: T });
await recordReceipt(db, o, P.term, { kind: 'claim', amount: R(15000), date: T, accountId: bank, note: 'Hospital reimbursement', confirm: true, close: false }).catch(() => {});
await addDocument(db, o, dir, P.star, { buffer: Buffer.from('%PDF-1.4 synthetic'), originalname: 'Star Health policy schedule.pdf' });
await setPolicyStatus(db, o, P.lapsed, 'lapsed');
// imports: one finished batch
const csv = Buffer.from('Date,Description,Debit,Credit,Reference\r\n03/' + M.slice(5) + '/' + M.slice(0, 4) + ',Electricity bill,1850.00,,E-1\r\n04/' + M.slice(5) + '/' + M.slice(0, 4) + ',Interest credit,,125.50,I-1\r\n');
const table = readTable(csv);
await confirmImport(db, o, { batchId: randomUUID(), accountId: bank, fileName: 'april-statement.csv', fileHash: createHash('sha256').update(csv).digest('hex'), table, mapping: detectMapping(table[0]!), chosen: new Set([2, 3]), transfers: new Set(), defaultExpense: groceries, defaultIncome: salary });
// investments + budget
await createInvestment(db, o, 'Index fund', 'mutual_fund', '');
await enableBudget(db, o, M); await setAllocation(db, o, { categoryId: groceries, effectiveMonth: M, basePaise: R(20000), carry: 'reset' });
await setAllocation(db, o, { categoryId: await cat('Home loan EMI'), effectiveMonth: M, basePaise: R(45000), carry: 'reset' });
// a family with only one bank account, and a family with nothing at all (empty states)
const q = await family('Quiet Family', [['quiet', 'Meera', true]]);
await q.db.query(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('Main Bank', 'bank', 100000000, '2026-01-01')`);
await family('Empty Family', [['none', 'Lata', true]]);
const app = createApp({ pool, send: async () => {}, appUrl: 'http://localhost:3199', receiptsDir: dir });
const ids = { ...L, ...Object.fromEntries(Object.entries(F).map(([k, v]) => ['fac_' + k, v])), ...Object.fromEntries(Object.entries(P).map(([k, v]) => ['pol_' + k, v])), bank, cash, longBank, wallet, axisAcc, ashaMember: f.ms.member, ownerMember: f.ms.owner, familyId: f.id };
http.createServer((req, res) => {
  const login = /^\/__login\/(owner|member|quiet|none)$/.exec(req.url ?? '');
  if (login) { res.writeHead(302, { 'set-cookie': `sid=${sid[login[1]!]}; Path=/; HttpOnly`, location: '/' }); return void res.end(); }
  if (req.url === '/__ids') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end(JSON.stringify(ids)); }
  app(req, res);
}).listen(3199, () => console.log('ready on 3199'));
