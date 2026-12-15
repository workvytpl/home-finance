-- Rollback for migration 028 (VTT-26 Phase 2a). Take a verified backup first: this drops the EMI amounts, days and reminder links.
alter table loans drop constraint if exists loans_emi_reminder_fkey;
alter table loans drop column if exists emi_reminder_id, drop column if exists emi_day, drop column if exists emi_paise;
delete from schema_migrations where name = '028_loan_emi.sql';
