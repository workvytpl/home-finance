-- Undo migration 025 (run as the master login, after DATABASE_URL points at the master login again).
-- Only needed to remove hms_owner completely; the app runs fine as the master login without this.
do $$ declare r record; begin
  for r in select c.oid::regclass as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relkind in ('r', 'p') loop
    execute format('alter table %s owner to current_user', r.n);
  end loop;
  for r in select c.oid::regclass as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relkind = 'S'
              and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype in ('a', 'i')) loop
    execute format('alter sequence %s owner to current_user', r.n);
  end loop;
  for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace s on s.oid = p.pronamespace
            where s.nspname = 'public' loop
    execute format('alter function %s owner to current_user', r.f);
  end loop;
end $$;
drop owned by hms_owner;
drop role hms_owner;
delete from schema_migrations where name = '025_owner_role.sql';
