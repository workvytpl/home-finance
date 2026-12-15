-- Rollback for migration 027 (VTT-26 Phase 1). Take a verified backup first: this drops the audit reasons and investment targets.
alter table investments drop column if exists target_paise;
alter table record_audit drop column if exists reason;
delete from schema_migrations where name = '027_master_reason_target.sql';
