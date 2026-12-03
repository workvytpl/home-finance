-- Families, build step 2 (docs/DATA_MODEL.md 9.4): every query sees only the active family.
-- The app now connects as a plain database role (hms_app) that is not the owner. Every request first says which
-- family it is working for (app.family_id), and a row-level security policy on every family table shows and accepts
-- only that family's rows. If the family is not set, no row matches. Nothing is moved, no amounts change.

-- The family of the current request ("" or unset = none). Used by the policies and as the default for family_id on insert.
create function current_family() returns uuid language sql stable as
  $$ select nullif(current_setting('app.family_id', true), '')::uuid $$;

-- Step 1 shortcut removed: new rows take the active family (a row for another family is refused by the policy).
-- Sessions are written by the login code with an explicit family, so they get no default.
do $$ declare t text; begin
  foreach t in array array['members', 'invites', 'accounts', 'account_access', 'categories', 'transactions', 'ledger_entries',
    'allowance_rules', 'allowance_confirmations', 'cash_counts', 'investments', 'investment_values', 'loans'] loop
    execute format('alter table %I alter column family_id set default current_family()', t);
  end loop;
end $$;
alter table sessions alter column family_id drop default;
drop function default_family();

-- The same client_id may appear in two families (it is only unique inside one).
alter table transactions drop constraint transactions_client_id_key;
alter table transactions add unique (family_id, client_id);

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'hms_app') then create role hms_app login; end if;
end $$;
grant usage on schema public to hms_app;
grant select, insert, update, delete on all tables in schema public to hms_app;
grant usage, select on all sequences in schema public to hms_app;
alter default privileges in schema public grant select, insert, update, delete on tables to hms_app;
alter default privileges in schema public grant usage, select on sequences to hms_app;
revoke all on schema_migrations from hms_app;
revoke insert, update, delete on families from hms_app; -- creating a family comes with step 8.4

-- The lock itself. force: even the table owner obeys it. (users, sessions, password_resets hold no family data.)
do $$ declare t text; begin
  foreach t in array array['members', 'invites', 'accounts', 'account_access', 'categories', 'transactions', 'ledger_entries',
    'allowance_rules', 'allowance_confirmations', 'cash_counts', 'investments', 'investment_values', 'loans'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy family_lock on %I using (family_id = current_family()) with check (family_id = current_family())', t);
  end loop;
end $$;
alter table families enable row level security;
alter table families force row level security;
create policy family_lock on families using (id = current_family()) with check (id = current_family());

-- Two lookups must happen before a family is known (login, invite link). They are the only way around the lock:
-- small fixed functions that return a family id and nothing else of value. They run as the owner (a superuser).
-- The family a person lands in at login: the last one they used, else any family where they are active.
create function login_family(uid uuid) returns uuid language sql stable security definer set search_path = public as $$
  select m.family_id from members m join users u on u.id = m.user_id
   where m.user_id = uid and m.active order by (u.last_family_id = m.family_id) desc, m.family_id limit 1 $$;
-- An open invite by the hash of its link token.
create function find_invite(h text) returns table (id uuid, email text, member_id uuid, name text, family_id uuid)
  language sql stable security definer set search_path = public as $$
  select i.id, i.email, i.member_id, m.name, i.family_id from invites i join members m on m.id = i.member_id
   where i.token_hash = h and i.accepted_at is null and i.expires_at > now() $$;
revoke all on function login_family(uuid), find_invite(text) from public;
grant execute on function login_family(uuid), find_invite(text) to hms_app;
