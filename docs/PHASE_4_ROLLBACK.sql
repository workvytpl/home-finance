-- Rollback of Phase 4 (migration 022, export and import). Run as the database OWNER on a throw-away or backed-up database, in one transaction.
-- It refuses while any imported transaction exists, because they would lose the batch that explains them. Reverse the batches in the app first (they stay voided).
begin;
do $$ begin
  if exists (select 1 from transactions where import_batch_id is not null) then
    raise exception 'Imported transactions exist. Handle them by hand before rolling back 022.';
  end if;
end $$;
alter table transactions drop column if exists source_ref;
alter table transactions drop column if exists import_batch_id;
drop table if exists import_mappings;
drop table if exists import_rows;
drop table if exists import_batches;
drop table if exists export_audit;
delete from schema_migrations where name = '022_export_import.sql';
commit;
