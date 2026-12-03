import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { testPool } from './helpers.ts';
import { migrate } from '../src/db.ts';
import type { Pool } from '../src/db.ts';
import { ensureAdmin } from '../src/people.ts';

const FILE = '009_families.sql';
const q = async (p: Pool, sql: string, args: unknown[] = []) => (await p.query(sql, args)).rows;
const balances = async (p: Pool) => Object.fromEntries((await q(p, `
  select a.id, a.opening_balance_paise + coalesce((select sum(e.amount_paise)::bigint from ledger_entries e
    join transactions t on t.id = e.transaction_id and t.voided_at is null where e.account_id = a.id), 0) as bal from accounts a`)).map((r) => [r.id, r.bal]));

/** Old-schema database (migrations before 009) holding a bit of everything. */
async function seedOld(p: Pool) {
  const one = async (sql: string, args: unknown[] = []) => (await q(p, sql + ' returning id', args))[0].id as string;
  const ownerU = await one(`insert into users (email, password_hash, email_verified_at) values ('o@x.test', 'h', now())`);
  const wifeU = await one(`insert into users (email, password_hash, email_verified_at) values ('w@x.test', 'h', now())`);
  const owner = await one(`insert into members (name, is_admin, user_id, phone) values ('Owner', true, $1, '9876543210')`, [ownerU]);
  const wife = await one(`insert into members (name, user_id) values ('Wife', $1)`, [wifeU]);
  const uncle = await one(`insert into members (name) values ('Uncle')`);
  const bank = await one(`insert into accounts (name, kind, opening_balance_paise, opening_date) values ('HDFC', 'bank', 99999999999, '2026-01-01')`);
  const wallet = await one(`insert into accounts (name, kind, member_id, opening_balance_paise, opening_date) values ('Wife wallet', 'wallet', $1, 5, '2026-01-01')`, [wife]);
  await q(p, `insert into account_access (member_id, account_id, role) values ($1, $2, 'view')`, [wife, bank]);
  await q(p, `insert into sessions (token_hash, user_id, expires_at) values ('t', $1, now() + interval '1 day')`, [ownerU]);
  await q(p, `insert into invites (email, member_id, token_hash, expires_at, invited_by) values ('u@x.test', $1, 'ih', now() + interval '7 days', $2)`, [uncle, owner]);
  const cat = async (type: string) => (await q(p, 'select id from categories where type = $1 limit 1', [type]))[0].id as string;
  const inv = await one(`insert into investments (name, kind, created_by) values ('FD', 'fd', $1)`, [owner]);
  await q(p, `insert into investment_values (investment_id, as_of, value_paise, created_by) values ($1, '2026-02-01', 123457, $2)`, [inv, owner]);
  const loan = await one(`insert into loans (direction, counterparty, total_paise, paid_before_paise, start_date, end_date, created_by)
    values ('taken', 'Bob', 5000001, 1, '2026-01-01', '2027-01-01', $1)`, [owner]);
  let n = 0;
  const txn = async (o: { type: string; amt: number; cat?: string; sub?: string; inv?: string; loan?: string; void?: boolean; ents: [string, number][] }) => {
    const c = await p.connect();
    try {
      await c.query('begin');
      const id = (await c.query(
        `insert into transactions (type, txn_date, amount_paise, category_id, member_id, client_id, created_by, subtype, investment_id, loan_id, voided_at)
         values ($1, '2026-03-01', $2, $3, $4, gen_random_uuid(), $4, $5, $6, $7, $8) returning id`,
        [o.type, o.amt, o.cat ?? null, owner, o.sub ?? null, o.inv ?? null, o.loan ?? null, o.void ? new Date() : null])).rows[0].id;
      for (const [a, v] of o.ents) await c.query('insert into ledger_entries (transaction_id, account_id, amount_paise) values ($1, $2, $3)', [id, a, v]);
      await c.query('commit');
      n++;
      return id as string;
    } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
  };
  await txn({ type: 'income', amt: 12345, cat: await cat('income'), ents: [[bank, 12345]] });
  await txn({ type: 'expense', amt: 777, cat: await cat('expense'), ents: [[wallet, -777]] });
  await txn({ type: 'expense', amt: 999, cat: await cat('expense'), void: true, ents: [[bank, -999]] });
  const tr = await txn({ type: 'transfer', amt: 5000, ents: [[bank, -5000], [wallet, 5000]] });
  await txn({ type: 'investment', amt: 4000, sub: 'put_in', inv, cat: await cat('investment'), ents: [[bank, -4000]] });
  await txn({ type: 'loan', amt: 5000001, sub: 'disburse', loan, ents: [[bank, 5000001]] });
  await q(p, `insert into allowance_rules (member_id, amount_paise, day_of_month, from_account_id) values ($1, 5000, 1, $2)`, [wife, bank]);
  await q(p, `insert into allowance_confirmations (member_id, month, transaction_id) values ($1, '2026-03', $2)`, [wife, tr]);
  await q(p, `insert into cash_counts (member_id, counted_on, amount_paise, created_by) values ($1, '2026-03-02', 100, $1)`, [wife]);
  return { n, bank, wallet };
}

test('migration 009 keeps every balance and row, and puts it all in My Family', async () => {
  const pool = await testPool(FILE);
  try {
    const { bank } = await seedOld(pool);
    const before = await balances(pool);
    assert.equal(before[bank], 99999999999 + 12345 - 5000 - 4000 + 5000001); // big amounts exact
    const counts = async () => (await q(pool, `select (select count(*) from transactions) t, (select count(*) from ledger_entries) e,
      (select count(*) from members) m, (select count(*) from accounts) a, (select count(*) from categories) c`))[0];
    const countsBefore = await counts();

    // 1. A database that already has data is refused until a backup is confirmed.
    delete process.env.HMS_MIGRATE_CONFIRMED;
    await assert.rejects(migrate(pool), /Back up first/);
    assert.equal((await q(pool, `select to_regclass('families') as r`))[0].r, null);

    // 2. A mismatch rolls everything back: corrupt one ledger amount just before the check.
    const sql = readFileSync(new URL(`../migrations/${FILE}`, import.meta.url), 'utf8');
    const marker = '-- Check: nothing lost';
    assert.ok(sql.includes(marker));
    const c = await pool.connect();
    await c.query('begin');
    await assert.rejects(c.query(sql.replace(marker, `update ledger_entries set amount_paise = amount_paise + 1 where id = (select id from ledger_entries limit 1);\n${marker}`)), /Counts or balances differ/);
    await c.query('rollback');
    c.release();
    assert.equal((await q(pool, `select to_regclass('families') as r`))[0].r, null);
    assert.equal((await q(pool, `select count(*)::int n from information_schema.columns where table_name = 'accounts' and column_name = 'family_id'`))[0].n, 0);
    assert.deepEqual(await balances(pool), before);

    // 3. The real run.
    process.env.HMS_MIGRATE_CONFIRMED = 'yes';
    await migrate(pool);
    delete process.env.HMS_MIGRATE_CONFIRMED;
    assert.deepEqual(await balances(pool), before);
    assert.deepEqual(await counts(), countsBefore);
    const fam = await q(pool, 'select * from families');
    assert.equal(fam.length, 1);
    assert.equal(fam[0].name, 'My Family');
    assert.equal(fam[0].created_by, (await q(pool, `select id from users where email = 'o@x.test'`))[0].id);
    const tables = (await q(pool, `select table_name t from information_schema.columns where table_schema = 'public' and column_name = 'family_id'`)).map((r) => r.t);
    for (const t of tables) assert.equal((await q(pool, `select count(*)::int n from ${t} where family_id is distinct from $1`, [fam[0].id]))[0].n, 0, t);
    assert.equal((await q(pool, 'select count(*)::int n from users where last_family_id = $1', [fam[0].id]))[0].n, 2);

    // Running it again does nothing.
    await migrate(pool);
    assert.equal((await q(pool, 'select count(*)::int n from families'))[0].n, 1);
  } finally { await pool.end(); }
});

test('migration 009 works on a new empty database too', async () => {
  const db = await testPool();
  const pool = db.owner;
  try {
    const fam = await q(pool, 'select id, name from families');
    assert.equal(fam.length, 1);
    assert.equal((await q(pool, 'select count(*)::int n from categories where family_id = $1', [fam[0].id]))[0].n, 17); // starter list lands in it
    await ensureAdmin(pool, async () => {}, 'http://x.test', 'Owner', 'o@x.test');
    const m = await q(pool, 'select family_id from members where is_admin');
    assert.equal(m[0].family_id, fam[0].id);
    assert.equal((await q(pool, `select family_id from accounts where kind = 'wallet'`))[0].family_id, fam[0].id);
  } finally { await db.end(); }
});

test('every data table has a family column, and the database refuses links across families', async () => {
  const db = await testPool();
  const pool = db.owner;
  try {
    const noFamily = new Set(['users', 'password_resets', 'schema_migrations', 'families']);
    const rows = await q(pool, `select t.table_name t, exists (select 1 from information_schema.columns c
      where c.table_name = t.table_name and c.table_schema = 'public' and c.column_name = 'family_id') has
      from information_schema.tables t where t.table_schema = 'public' and t.table_type = 'BASE TABLE'`);
    assert.deepEqual(rows.filter((r) => !r.has && !noFamily.has(r.t)).map((r) => r.t), []);

    // Family B has an account; an entry of family A may not point at it.
    const a = (await q(pool, 'select id from families'))[0].id;
    const b = (await q(pool, `insert into families (name) values ('B') returning id`))[0].id;
    const acc = (await q(pool, `insert into accounts (name, kind, opening_date, family_id) values ('B bank', 'bank', '2026-01-01', $1) returning id`, [b]))[0].id;
    const mem = (await q(pool, `insert into members (name, family_id) values ('Own', $1) returning id`, [a]))[0].id;
    const cat = (await q(pool, `select id from categories where type = 'income' and family_id = $1 limit 1`, [a]))[0].id;
    const c = await pool.connect();
    await c.query('begin');
    await c.query(`insert into transactions (id, type, txn_date, amount_paise, category_id, member_id, client_id, created_by, family_id)
      values ('11111111-1111-1111-1111-111111111111', 'income', '2026-01-01', 100, $1, $2, gen_random_uuid(), $2, $3)`, [cat, mem, a]);
    await assert.rejects(c.query(`insert into ledger_entries (transaction_id, account_id, amount_paise, family_id)
      values ('11111111-1111-1111-1111-111111111111', $1, 100, $2)`, [acc, a]), /foreign key/);
    await c.query('rollback');
    c.release();
  } finally { await db.end(); }
});
