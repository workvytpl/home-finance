-- Rollback of migration 018 (Phase 1: loan and investment editing), in one transaction.
-- Run as the database OWNER, only after a verified backup (scripts/backup-db.sh).
-- It drops the edit history (record_audit) and the investment details typed since the migration.
-- It REFUSES to run if any loan has no end date, because 017 and earlier require one: give those loans an end date first.
begin;
do $$ begin
  if exists (select 1 from loans where end_date is null) then
    raise exception 'A loan has no end date. Edit it to add one before rolling back.';
  end if;
end $$;
drop table if exists record_audit;
alter table investments drop constraint if exists investments_category_fkey, drop constraint if exists investments_dates;
alter table investments drop column if exists institution, drop column if exists start_date, drop column if exists maturity_date,
  drop column if exists expected_return_bp, drop column if exists maturity_paise, drop column if exists reference,
  drop column if exists category_id, drop column if exists category_type, drop column if exists updated_at;
alter table loans drop column if exists updated_at;
alter table loans alter column end_date set not null;
delete from schema_migrations where name = '018_loan_investment_edit.sql';
commit;
