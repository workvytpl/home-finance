-- Rollback for migration 030 (VTT-26 Phase 2b). Also revert the LINES change in src/budgets.ts, or the budget will fail.
drop function if exists od_repay_counted(uuid);
delete from schema_migrations where name = '030_od_repay_counted.sql';
