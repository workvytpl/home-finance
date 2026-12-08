-- Rollback of Phase 5 (migration 023, family migration). Run as the database OWNER on a throw-away or backed-up database, in one transaction.
-- It refuses while any migrated family exists (a family created by an import carries source_package_id). Families that were imported stay in place
-- only if you first clear that marker by hand, which also removes the replay protection for them.
begin;
do $$ begin
  if exists (select 1 from families where source_package_id is not null) then
    raise exception 'Migrated families exist. Handle them by hand before rolling back 023.';
  end if;
end $$;
-- put the two budget triggers back exactly as migration 016 / 015 defined them
create or replace function trg_budget_alloc_frozen() returns trigger language plpgsql as $$
declare this_month date := date_trunc('month', now() at time zone 'Asia/Kolkata')::date;
begin
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.effective_month < this_month) or (tg_op <> 'DELETE' and new.effective_month < this_month) then
    raise exception 'budget amounts are never deleted, and a past month cannot be added or changed; use this month or a later one';
  end if;
  return coalesce(new, old);
end $$;
create or replace function trg_budget_period_cancel() returns trigger language plpgsql as $$
declare this_month date := date_trunc('month', now() at time zone 'Asia/Kolkata')::date;
begin
  if tg_op = 'INSERT' then
    if new.cancelled_at is not null then raise exception 'a budget period cannot be created cancelled'; end if;
  elsif old.cancelled_at is not null then
    raise exception 'a cancelled budget period does not change';
  elsif new.cancelled_at is not null and (old.start_month <= this_month or old.end_month is not null) then
    raise exception 'only a budget that has not started can be cancelled';
  end if;
  return new;
end $$;
drop function in_migration(uuid);
drop function migration_create_family(uuid, text, uuid, uuid, int);
drop table migration_imports;
drop table migration_exports;
alter table families drop column source_family_id;
alter table families drop column source_package_id;
delete from schema_migrations where name = '023_family_migration.sql';
commit;
