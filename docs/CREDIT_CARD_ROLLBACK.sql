-- Rollback for migration 029 (VTT-26 Phase 2b). Take a verified backup first. Move or delete every card account (and its entries) before running this.
alter table accounts drop constraint if exists accounts_card_only;
alter table accounts drop constraint if exists accounts_due_reminder_fkey;
alter table accounts drop column if exists due_reminder_id, drop column if exists due_day, drop column if exists credit_limit_paise;
alter table accounts drop constraint accounts_kind_check;
alter table accounts add constraint accounts_kind_check check (kind in ('bank', 'cash', 'wallet', 'credit'));
delete from schema_migrations where name = '029_credit_card.sql';
