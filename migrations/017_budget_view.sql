-- Budget V1.1: saved account selection on the Budget page (docs/BUDGET_V1_1_PLAN.md section 4.4, option A, approved by the owner).
-- One new empty column holding a preference only, never money. Existing row-level security on members covers it. No existing row changes.
alter table members add column budget_view jsonb;
-- Rollback: alter table members drop column budget_view;
