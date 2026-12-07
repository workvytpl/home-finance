-- Full rollback of the Budget module database changes (migrations 017, then 016, then 015), in one transaction.
-- Run as the database OWNER (not hms_app), only after taking a backup (scripts/backup-db.sh) and only if the budget data may be lost:
-- it drops every budget table (settings, history, audit) and the loans.category_id column. Transactions, ledger, loans, balances and reports are untouched.
-- Tested on a throw-away database: migrate, run this file, migrate again (the module is re-applied cleanly).
begin;
alter table members drop column if exists budget_view; -- migration 017 (saved account selection, a preference only)
drop table if exists budget_audit, budget_allocations, budget_periods;
drop function if exists trg_budget_alloc_frozen(), trg_budget_period_overlap(), trg_budget_period_cancel();
alter table loans drop constraint if exists loans_category_fkey;
alter table loans drop column if exists category_id, drop column if exists category_type;
alter table categories drop constraint if exists categories_family_id_id_type_key;
delete from schema_migrations where name in ('017_budget_view.sql', '016_budget_cancel.sql', '015_budgets.sql');
commit;
