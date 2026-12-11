-- Security audit item 8, second half (docs/SECURITY_AUDIT_2026-12-10.md): the app should not start with the master
-- (superuser) database login. A superuser can also run programs on the database server; hms_owner cannot.
-- hms_owner owns every table and function from now on, so it can run future migrations and the lookups that step
-- around the family lock (bypassrls). createrole + admin of hms_app let it set hms_app's password at start-up.
-- Its password comes from OWNER_DB_PASSWORD, set by the app while it still starts as the master login (docs/DEPLOY_COOLIFY.md).
-- Rollback: docs/OWNER_ROLE_ROLLBACK.sql (nothing needs undoing to go back to the master login: it still works).
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'hms_owner') then create role hms_owner login; end if;
end $$;
alter role hms_owner login nosuperuser bypassrls createrole nocreatedb noreplication;
grant hms_app to hms_owner with admin option, inherit false, set false;
grant usage, create on schema public to hms_owner;

do $$ declare r record; begin
  -- tables (their own sequences follow them), then any sequence no table owns, then functions
  for r in select c.oid::regclass as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relkind in ('r', 'p') loop
    execute format('alter table %s owner to hms_owner', r.n);
  end loop;
  for r in select c.oid::regclass as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relkind = 'S'
              and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype in ('a', 'i')) loop
    execute format('alter sequence %s owner to hms_owner', r.n);
  end loop;
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public' loop
    execute format('alter function %s owner to hms_owner', r.f);
  end loop;
end $$;

-- New tables made by hms_owner in later migrations get the same starting grants for hms_app as before.
alter default privileges for role hms_owner in schema public grant select, insert, update, delete on tables to hms_app;
alter default privileges for role hms_owner in schema public grant usage, select on sequences to hms_app;
