import test from 'node:test';
import assert from 'node:assert/strict';
import { testPool } from './helpers.ts';
import { migrate } from '../src/db.ts';

process.env.HMS_MIGRATE_CONFIRMED = 'yes'; // this test holds data on purpose

test('migration 013 keeps every phone and date of birth', async () => {
  const p = await testPool('013_person_profile.sql');
  const q = async (sql: string, a: unknown[] = []) => (await p.query(sql, a)).rows;
  const fam = (await q(`insert into families (name) values ('One') returning id`))[0].id;
  const fam2 = (await q(`insert into families (name) values ('Two') returning id`))[0].id;
  const u1 = (await q(`insert into users (email, password_hash, email_verified_at, last_family_id) values ('u1@x.test', 'h', now(), $1) returning id`, [fam2]))[0].id;
  const u2 = (await q(`insert into users (email, password_hash, email_verified_at) values ('u2@x.test', 'h', now()) returning id`))[0].id;
  const u3 = (await q(`insert into users (email, password_hash, email_verified_at) values ('u3@x.test', 'h', now()) returning id`))[0].id;
  await q(`insert into members (family_id, name, user_id, phone, date_of_birth) values ($1, 'U1', $2, '111', '1990-01-01'), ($3, 'U1b', $2, '222', null)`, [fam, u1, fam2]);
  await q(`insert into members (family_id, name, user_id, phone, date_of_birth) values ($1, 'U2', $2, null, '1985-05-05')`, [fam, u2]);
  await q(`insert into members (family_id, name, user_id) values ($1, 'U3', $2)`, [fam, u3]);
  await migrate(p);
  const got = Object.fromEntries((await q('select email, phone, date_of_birth::text dob from users order by email')).map((r) => [r.email, [r.phone, r.dob]]));
  assert.deepEqual(got, { 'u1@x.test': ['222', '1990-01-01'], 'u2@x.test': [null, '1985-05-05'], 'u3@x.test': [null, null] }); // family used last wins; a missing value is filled from the other
  assert.equal((await q(`select count(*)::int n from information_schema.columns where table_name = 'members' and column_name in ('phone', 'date_of_birth')`))[0].n, 0);
  await p.end();
});
