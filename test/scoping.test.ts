import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { testPool } from './helpers.ts';
import type { TestDb } from './helpers.ts';
import type { Db } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import { hashToken, newToken } from '../src/auth.ts';
import { createMember, sendInvite } from '../src/people.ts';
import { addEntry } from '../src/ledger.ts';
import { createInvestment, setValue } from '../src/investments.ts';
import { createLoan } from '../src/loans.ts';
import { access, actOnNotification, NotFound, createReminder } from '../src/reminders.ts';
import { enableBudget, setAllocation } from '../src/budgets.ts';
import { addCashCount, confirmAllowance, saveAllowance } from '../src/wallets.ts';

// Families A and B, each with some data in every table. A is the family the migration made ("My Family").
let pool: TestDb, server: Server, base: string, A: string, B: string;
type Fam = { reminder: string; id: string; tag: string; owner: string; member: string; bank: string; cat: string; inv: string; loan: string; txn: string; invite: string };
const fam: Record<'A' | 'B', Fam> = {} as never;
const one = async (db: Db, sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];

async function seed(db: Db, id: string, tag: string): Promise<Fam> {
  const owner = await createMember(db, `${tag}Owner`, true);
  const member = await createMember(db, `${tag}Member`, false);
  const o = { memberId: owner, isAdmin: true };
  const bank = (await one(db, `insert into accounts (name, kind, opening_balance_paise, opening_date) values ($1, 'bank', 1000000, '2026-01-01') returning id`, [`${tag}Bank`])).id;
  await db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'add')`, [member, bank]);
  const cat = (await one(db, `insert into categories (type, name) values ('expense', $1) returning id`, [`${tag}Cat`])).id;
  const txn = (await addEntry(db, o, { type: 'expense', date: '2026-12-02', amountPaise: 12345, accountId: bank, categoryId: cat, note: `${tag}Note`, clientId: randomUUID() })).id;
  const inv = await createInvestment(db, o, `${tag}Inv`, 'fd', '');
  await setValue(db, o, inv, 500000, '2026-12-01');
  const loan = await createLoan(db, o, { direction: 'taken', who: `${tag}Lender`, total: 900000, paidBefore: 0, start: '2026-01-01', end: '2027-01-01', note: '' });
  await saveAllowance(db, o, member, 200000, 1, bank, true);
  await confirmAllowance(db, o, member, '2026-12-28');
  await addCashCount(db, { memberId: member, isAdmin: false }, 1000, '2026-12-02');
  const memberWallet = (await one(db, `select id from accounts where member_id = $1`, [member])).id;
  await addEntry(db, { memberId: member, isAdmin: false }, { type: 'expense', date: '2026-12-03', amountPaise: 500, accountId: memberWallet, categoryId: cat, clientId: randomUUID() });
  const pending = await createMember(db, `${tag}Pending`, false);
  await sendInvite(db, async () => {}, 'http://x.test', pending, `${tag.toLowerCase()}@x.test`.replace('@', 'pending@'), owner);
  const invite = (await one(db, 'select id from invites limit 1')).id;
  // a reminder shared with the member, with one due date, one notification each, and one completed (so every reminder table has a row)
  const reminder = await createReminder(db, o, { name: `${tag}Reminder`, frequency: 'once', start: '2026-12-05', scope: 'selected', members: [{ memberId: member, permission: 'edit' }], clientId: randomUUID() }, '2026-12-03');
  await actOnNotification(db, o, (await one(db, 'select id from reminder_notifications where member_id = $1', [owner])).id, 'complete');
  await enableBudget(db, o, '2090-01', undefined, '2090-01-05'); // budget tables get a row too (2090: clear of the real calendar)
  await setAllocation(db, o, { categoryId: cat, effectiveMonth: '2090-01', basePaise: 1000 }, undefined, '2090-01-05');
  return { reminder, id, tag, owner, member, bank, cat, inv, loan, txn, invite };
}

before(async () => {
  pool = await testPool();
  A = pool.familyId;
  B = (await one(pool.owner, `insert into families (name) values ('Family B') returning id`)).id;
  fam.A = await seed(pool, A, 'Alpha');
  fam.B = await seed(pool.inFamily(B), B, 'Beta');
  server = createApp({ pool: pool.app, send: async () => {}, appUrl: 'http://x.test', receiptsDir: '.' }).listen(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
after(async () => {
  server.close();
  await pool.end();
});

const TABLES = ['members', 'invites', 'accounts', 'account_access', 'categories', 'transactions', 'ledger_entries', 'allowance_rules',
  'allowance_confirmations', 'cash_counts', 'investments', 'investment_values', 'loans',
  'reminders', 'reminder_members', 'reminder_occurrences', 'reminder_notifications', 'reminder_actions',
  'budget_periods', 'budget_allocations', 'budget_audit'];
const NOT_FAMILY_DATA = ['users', 'sessions', 'password_resets', 'schema_migrations', 'email_verifications', 'email_log', 'starter_categories', 'migration_exports', 'migration_imports']; // the short approved list; the last two are the installation-level migration audit (Phase 5)

/** Logs a person in for one family directly (a session row), then fetches pages as them. */
async function visit(userId: string, familyId: string) {
  const sid = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid), userId, familyId]);
  return async (url: string) => {
    const r = await fetch(base + url, { redirect: 'manual', headers: { cookie: `sid=${sid}` } });
    return { status: r.status, loc: r.headers.get('location'), text: await r.text() };
  };
}
const makeUser = async (email: string, ...members: string[]) => {
  const u = (await one(pool.owner, `insert into users (email, password_hash, email_verified_at, last_family_id) values ($1, 'x', now(), $2) returning id`, [email, A])).id;
  for (const m of members) await pool.owner.query('update members set user_id = $1 where id = $2', [u, m]);
  return u as string;
};

test('schema check: every table is either on the approved list or has a family column, and every family table is locked', async () => {
  const rows = (await pool.owner.query(`select c.relname t, c.relrowsecurity rls, c.relforcerowsecurity forced,
      exists (select 1 from information_schema.columns k where k.table_schema = 'public' and k.table_name = c.relname and k.column_name = 'family_id') has_family,
      (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) policies
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'`)).rows;
  const problems = rows.filter((r) => !NOT_FAMILY_DATA.includes(r.t) && !(r.t === 'families' || r.has_family) ? true
    : !NOT_FAMILY_DATA.includes(r.t) && !(r.rls && r.forced && r.policies >= 1)).map((r) => r.t);
  assert.deepEqual(problems, []);
  for (const t of TABLES) assert.ok(rows.some((r) => r.t === t && r.has_family && r.rls && r.forced), t);
  // the app role cannot switch the lock off
  assert.equal((await one(pool.owner, `select rolsuper, rolbypassrls from pg_roles where rolname = 'hms_app'`)).rolbypassrls, false);
  assert.equal((await one(pool.owner, `select rolsuper from pg_roles where rolname = 'hms_app'`)).rolsuper, false);
});

test('code check: only the database file and the server start-up file touch the raw database driver', () => {
  const dir = new URL('../src/', import.meta.url);
  const offenders = readdirSync(dir).filter((f) => f.endsWith('.ts') && !['db.ts', 'server.ts'].includes(f))
    .filter((f) => /from 'pg'|\bmakePool\b|new pg\.Pool/.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(offenders, []);
  // screens get the family-scoped handle: app.ts hands only `pool` (scoped) to the modules, never `raw`
  const app = readFileSync(new URL('app.ts', dir), 'utf8');
  // the one approved exception is registerMigration (Phase 5): it works across families, sets the family itself for each read, and re-checks ownership of every id
  assert.equal(/register(?!Migration\b)\w+\(app, \{[^}]*\braw\b/.test(app), false);
});

test('with no family set the app role sees nothing and cannot write', async () => {
  for (const t of TABLES) assert.equal((await pool.app.query(`select count(*)::int n from ${t}`)).rows[0].n, 0, t);
  assert.equal((await pool.app.query('select count(*)::int n from families')).rows[0].n, 0);
  await assert.rejects(pool.app.query(`insert into accounts (name, kind, opening_date) values ('x', 'bank', now())`));
});

test('two-family test: each family sees only its own rows in every table, and cannot write into the other', async () => {
  for (const [id, other, tag] of [[A, B, 'Alpha'], [B, A, 'Beta']] as const) {
    const db = pool.inFamily(id);
    for (const t of TABLES) {
      const r = await one(db, `select count(*)::int n, count(*) filter (where family_id <> $1)::int foreign_rows from ${t}`, [id]);
      assert.ok(r.n > 0, `${tag} has data in ${t}`);
      assert.equal(r.foreign_rows, 0, t);
    }
    assert.deepEqual((await db.query('select id from families')).rows.map((r) => r.id), [id]);
    // an explicit attempt to write into the other family is refused by the policy
    await assert.rejects(db.query(`insert into accounts (name, kind, opening_date, family_id) values ('x', 'bank', now(), $1)`, [other]), /row-level security/);
    // updates and deletes reach no row of the other family
    assert.equal((await db.query(`update accounts set name = 'hacked' where family_id = $1`, [other])).rowCount, 0);
    assert.equal((await db.query(`delete from transactions where family_id = $1`, [other])).rowCount, 0);
    await assert.rejects(db.query(`update families set name = 'hacked' where id = $1`, [other]), /permission denied/); // families are read-only for the app until step 8.4
  }
  assert.equal((await one(pool.owner, `select count(*)::int n from accounts where name = 'hacked'`)).n, 0);
});

test('reminders of another family answer not found, even with the right id and a real member id', async () => {
  const mine = { memberId: fam.A.owner };
  await assert.rejects(access(pool.inFamily(A), mine, fam.B.reminder), NotFound);
  await assert.rejects(access(pool.inFamily(A), { memberId: fam.B.owner }, fam.A.reminder), NotFound); // a member of B acting inside A
  const theirs = (await one(pool.inFamily(B), 'select id from reminder_notifications limit 1')).id;
  await assert.rejects(actOnNotification(pool.inFamily(A), mine, theirs, 'undo'), NotFound);
  assert.equal((await access(pool.inFamily(A), mine, fam.A.reminder)).role, 'creator');
});

test('wrong-link check: an entry in one family cannot point at an account of another', async () => {
  const db = pool.inFamily(A);
  await assert.rejects(addEntry(db, { memberId: fam.A.owner, isAdmin: true }, { type: 'expense', date: '2026-12-02', amountPaise: 100, accountId: fam.B.bank, categoryId: fam.A.cat, clientId: randomUUID() }));
  // even straight SQL with the other family's ids is refused
  await assert.rejects(db.query(`insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, 1)`, [fam.A.txn, fam.B.bank]));
  await assert.rejects(db.query(`insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [fam.A.member, fam.B.bank]));
});

test('the same client_id in two families does not clash or reveal anything', async () => {
  const clientId = randomUUID();
  for (const f of [fam.A, fam.B]) {
    const r = await addEntry(pool.inFamily(f.id), { memberId: f.owner, isAdmin: true }, { type: 'income', date: '2026-12-02', amountPaise: 100, accountId: f.bank, categoryId: (await one(pool.inFamily(f.id), `select id from categories where type = 'income' limit 1`))?.id ?? f.cat, clientId }).catch((e) => e);
    // (an income category may be missing in B; that is fine, we only need no crash from the clash itself)
    if (r instanceof Error) assert.match(r.message, /category/i);
  }
});

test('guess-the-id: A\'s people get "not found" for B\'s rows on every route, and no B text appears anywhere', async () => {
  const a = await visit(await makeUser('a-owner@x.test', fam.A.owner), A);
  const guesses = [`/accounts/${fam.B.bank}`, `/categories/${fam.B.cat}`, `/investments/${fam.B.inv}`, `/loans/${fam.B.loan}`, `/receipts/${fam.B.txn}`,
    `/accounts/${fam.B.bank}/edit`, `/entries/${fam.B.txn}/void`,
    `/reminders/${fam.B.reminder}`, `/reminders/${fam.B.reminder}/edit`, `/reminders/${fam.B.reminder}/sharing`, `/reminders/${fam.B.reminder}/archive`];
  for (const g of guesses) {
    const r = await a(g);
    assert.ok([404, 302, 303, 405].includes(r.status), `${g} -> ${r.status}`);
    assert.doesNotMatch(r.text, /Beta/, g);
  }
  assert.equal((await a(`/accounts/${fam.B.bank}`)).status, 404);
  assert.equal((await a(`/categories/${fam.B.cat}`)).status, 404);
  for (const g of ['', '/edit', '/sharing', '/archive']) assert.equal((await a(`/reminders/${fam.B.reminder}${g}`)).status, 404, g);
  assert.equal((await a(`/reminders/${fam.A.reminder}`)).status, 200);
  for (const page of ['/', '/entries', '/wallets', '/summary?month=2026-12', '/investments', '/loans', '/members', '/accounts', '/categories', '/profile', '/add', '/reminders']) {
    const r = await a(page);
    assert.equal(r.status, 200, page);
    assert.doesNotMatch(r.text, /Beta/, page); // none of B's names appear
    if (['/entries', '/accounts', '/investments', '/loans', '/members', '/categories', '/reminders'].includes(page)) assert.match(r.text, /Alpha/, page);
  }
  // and the reverse, as B's plain member
  const bm = await visit(await makeUser('b-member@x.test', fam.B.member), B);
  for (const page of ['/', '/entries', '/wallets', '/investments', '/loans']) {
    const r = await bm(page);
    assert.equal(r.status, 200, page);
    assert.doesNotMatch(r.text, /Alpha/, page);
  }
});

test('two families, one person: the session decides the family, and the role is that family\'s role', async () => {
  const u = await makeUser('both@x.test', fam.A.owner, fam.B.member); // owner in A, plain member in B
  const inA = await visit(u, A), inB = await visit(u, B);
  assert.equal((await inA('/members')).status, 200);
  assert.match((await inA('/accounts')).text, /Alpha/);
  assert.doesNotMatch((await inA('/accounts')).text, /Beta/);
  assert.equal((await inB('/members')).status, 403); // not the owner there
  assert.equal((await inB('/accounts')).status, 403);
  assert.doesNotMatch((await inB('/entries')).text, /Alpha/);
  // a session for a family where the person has no membership is not a login
  const stranger = await makeUser('stranger@x.test');
  assert.equal((await (await visit(stranger, A))('/')).loc, '/welcome'); // logged in, but in no family
  assert.equal((await (await visit(stranger, B))('/accounts')).loc, '/welcome');
});

test('login opens the last family used, and a removed member is locked out at once', async () => {
  const u = await makeUser('last@x.test', fam.A.member, fam.B.member);
  await pool.owner.query(`update users set last_family_id = $2, password_hash = $3 where id = $1`, [u, B, await (await import('../src/auth.ts')).hashPassword('last-pass-1')]);
  const r = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email: 'last@x.test', password: 'last-pass-1' }) });
  assert.equal(r.headers.get('location'), '/');
  assert.equal((await one(pool.owner, `select family_id from sessions where user_id = $1`, [u])).family_id, B);

  const gone = await visit(u, B);
  assert.equal((await gone('/entries')).status, 200);
  await pool.owner.query('update members set active = false where id = $1', [fam.B.member]);
  const after = await gone('/entries'); // no longer in B: moved to their other family, never B's data
  assert.equal(after.status, 200);
  assert.equal((await one(pool.owner, `select count(*)::int n from sessions where user_id = $1 and family_id = $2`, [u, A])).n, 1);
  await pool.owner.query('update members set active = true where id = $1', [fam.B.member]);
});

test('writes with B\'s ids from A\'s owner change nothing in B and leak no B text; the family pages show only the person\'s own families', async () => {
  const snapshot = async () => JSON.stringify((await Promise.all(['accounts', 'account_access', 'categories', 'allowance_rules', 'allowance_confirmations', 'cash_counts', 'investments', 'investment_values', 'loans', 'members', 'invites', 'transactions', 'ledger_entries']
    .map((t) => pool.owner.query(`select * from ${t} where family_id = $1 order by 1`, [B])))).map((r) => r.rows));
  const before = await snapshot();
  const u = await makeUser('writer@x.test', fam.A.owner);
  const a = await visit(u, A);
  const sid = newToken();
  await pool.owner.query(`insert into sessions (token_hash, user_id, family_id, expires_at) values ($1, $2, $3, now() + interval '1 day')`, [hashToken(sid), u, A]);
  const send = async (url: string, form: Record<string, string> = {}) => {
    const r = await fetch(base + url, { method: 'POST', redirect: 'manual', headers: { cookie: `sid=${sid}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
    const text = await r.text();
    assert.doesNotMatch(text, /Beta/, url);
    return r.status;
  };
  await send(`/accounts/${fam.B.bank}/edit`, { name: 'hacked', opening: '1' });
  await send(`/accounts/${fam.B.bank}/status`, { status: 'closed' });
  await send(`/accounts/${fam.B.bank}/access`, { [`role_${fam.B.member}`]: 'view' });
  await send(`/categories/${fam.B.cat}/rename`, { name: 'hacked', icon: '' });
  await send(`/categories/${fam.B.cat}/toggle`);
  await send(`/members/${fam.B.member}/resend`);
  await send(`/wallets/${fam.B.member}/confirm`);
  await send(`/wallets/${fam.B.member}/allowance`, { amount: '1', day: '1', account: fam.B.bank, active: '1' });
  await send(`/loans/${fam.B.loan}/status`, { status: 'closed' });
  await send(`/investments/${fam.B.inv}/value`, { value: '1', date: '2026-12-03' });
  await send(`/investments/${fam.B.inv}/status`, { status: 'closed' });
  await send(`/entries/${fam.B.txn}/void`);
  await send('/families/switch', { id: B }); // A's person is not in B: refused
  await send('/wallets/count', { amount: '1' });
  assert.equal(await snapshot(), before);
  assert.equal((await one(pool.owner, `select family_id from sessions where token_hash = $1`, [hashToken(sid)])).family_id, A);
  // GET pages that take a B id
  for (const g of [`/wallets/${fam.B.member}/allowance`]) assert.equal((await a(g)).status, 404, g);
  // the family pages show only the families this person is in
  const fp = await a('/families');
  assert.match(fp.text, /My Family/);
  assert.doesNotMatch(fp.text, /Family B/);
  // a person in both families sees both names, and no third family
  const both = await visit(await makeUser('both2@x.test', fam.A.owner, fam.B.member), B);
  const bp = await both('/families');
  assert.match(bp.text, /My Family/);
  assert.match(bp.text, /Family B/);
});
