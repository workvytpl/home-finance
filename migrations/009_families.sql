-- requires-backup
-- Families, build step 1 (docs/DATA_MODEL.md section 9): the data move. Nothing visible changes.
-- One transaction. All existing data goes into one family, "My Family". At the end the row counts and every
-- account balance are compared with the numbers taken at the start; any difference raises an error and the
-- whole migration rolls back.

-- Numbers to compare before and after: row counts, every account balance, money totals (all in paise).
create function pg_temp.snap() returns jsonb language sql as $$
  select jsonb_build_object(
    'counts', jsonb_build_object(
      'users', (select count(*) from users), 'sessions', (select count(*) from sessions),
      'members', (select count(*) from members), 'invites', (select count(*) from invites),
      'accounts', (select count(*) from accounts), 'account_access', (select count(*) from account_access),
      'categories', (select count(*) from categories), 'transactions', (select count(*) from transactions),
      'ledger_entries', (select count(*) from ledger_entries), 'allowance_rules', (select count(*) from allowance_rules),
      'allowance_confirmations', (select count(*) from allowance_confirmations), 'cash_counts', (select count(*) from cash_counts),
      'investments', (select count(*) from investments), 'investment_values', (select count(*) from investment_values),
      'loans', (select count(*) from loans)),
    'balances', (select coalesce(jsonb_object_agg(a.id::text, a.opening_balance_paise + coalesce((
        select sum(e.amount_paise) from ledger_entries e join transactions t on t.id = e.transaction_id and t.voided_at is null
        where e.account_id = a.id), 0)), '{}'::jsonb) from accounts a),
    'ledger_sum', (select coalesce(sum(amount_paise), 0) from ledger_entries),
    'ledger_abs_sum', (select coalesce(sum(abs(amount_paise)), 0) from ledger_entries),
    'transactions_sum', (select coalesce(sum(amount_paise), 0) from transactions),
    'investment_values_sum', (select coalesce(sum(value_paise), 0) from investment_values),
    'loans_sum', (select coalesce(sum(total_paise + paid_before_paise), 0) from loans))
$$;
create temp table mig_before on commit drop as select pg_temp.snap() as s;

create table families (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_by uuid references users(id), -- empty only if the owner had not accepted the invite yet
  created_at timestamptz not null default now()
);
insert into families (name, created_by) values ('My Family', (select user_id from members where is_admin));

-- SHORTCUT: until step 2 passes the family on every insert, new rows land in the one existing family.
-- Step 2 removes this function and every default that uses it.
create function default_family() returns uuid language sql stable as 'select id from families order by created_at, id limit 1';

-- family_id on every data table; existing rows get the family through the default.
do $$ declare t text; begin
  foreach t in array array['members', 'invites', 'accounts', 'account_access', 'categories', 'transactions', 'ledger_entries',
    'allowance_rules', 'allowance_confirmations', 'cash_counts', 'investments', 'investment_values', 'loans', 'sessions'] loop
    execute format('alter table %I add column family_id uuid not null default default_family() references families(id)', t);
  end loop;
end $$;
alter table users add column last_family_id uuid references families(id);
update users set last_family_id = default_family();

-- Parents can be pointed at as (family_id, id).
alter table members add unique (family_id, id);
alter table accounts add unique (family_id, id);
alter table categories add unique (family_id, id);
alter table transactions add unique (family_id, id);
alter table investments add unique (family_id, id);
alter table loans add unique (family_id, id);

-- Every link between data tables now also carries the family, so the database refuses a link across families.
do $$ declare r record; begin
  for r in select * from (values
    ('invites', 'member_id', 'members'), ('invites', 'invited_by', 'members'),
    ('accounts', 'member_id', 'members'),
    ('account_access', 'member_id', 'members'), ('account_access', 'account_id', 'accounts'),
    ('transactions', 'category_id', 'categories'), ('transactions', 'member_id', 'members'), ('transactions', 'created_by', 'members'),
    ('transactions', 'voided_by', 'members'), ('transactions', 'investment_id', 'investments'), ('transactions', 'loan_id', 'loans'),
    ('ledger_entries', 'transaction_id', 'transactions'), ('ledger_entries', 'account_id', 'accounts'),
    ('allowance_rules', 'member_id', 'members'), ('allowance_rules', 'from_account_id', 'accounts'),
    ('allowance_confirmations', 'member_id', 'members'), ('allowance_confirmations', 'transaction_id', 'transactions'),
    ('cash_counts', 'member_id', 'members'), ('cash_counts', 'created_by', 'members'),
    ('investments', 'created_by', 'members'),
    ('investment_values', 'investment_id', 'investments'), ('investment_values', 'created_by', 'members'),
    ('loans', 'created_by', 'members')) as v(t, c, p) loop
    execute format('alter table %I drop constraint %I', r.t, r.t || '_' || r.c || '_fkey');
    execute format('alter table %I add constraint %I foreign key (family_id, %I) references %I (family_id, id)',
      r.t, r.t || '_' || r.c || '_fkey', r.c, r.p);
  end loop;
end $$;

-- One owner per family (was: one admin overall); one membership per person per family; category names unique per family.
drop index one_admin;
create unique index one_owner_per_family on members (family_id) where is_admin;
alter table members drop constraint members_user_id_key;
alter table members add unique (family_id, user_id);
alter table categories drop constraint categories_type_name_key;
alter table categories add unique (family_id, type, name);

-- Check: nothing lost, no balance changed by a single paisa.
do $$ declare b jsonb; a jsonb; begin
  select s into b from mig_before; a := pg_temp.snap();
  if a is distinct from b then
    raise exception 'Families move stopped, nothing was changed. Counts or balances differ. Before: %  After: %', b, a;
  end if;
end $$;
