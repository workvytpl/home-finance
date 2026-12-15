-- VTT-26 Phase 1: a reason on every master edit, and an optional target amount on investments.
-- Old history rows keep a null reason; new loan and investment edits must give one (enforced by the app).
alter table record_audit add column reason text check (reason is null or char_length(reason) between 1 and 300);
alter table investments add column target_paise bigint check (target_paise > 0 and target_paise <= 10000000000000);
