-- requires-backup
-- Phase 1 (docs/PHASE_1_PLAN.md, approved by the owner): editing loans and investments.
-- Only adds columns and one table, and lets a loan have no end date. No existing row, transaction or ledger rule changes.
-- Rollback: docs/PHASE_1_ROLLBACK.sql (take a backup first).

-- CR-02: a loan may have no end date. The check "end_date >= start_date" still holds for null.
alter table loans alter column end_date drop not null;
-- Stale-edit token: the edit form carries it, a save with an older one is refused.
alter table loans add column updated_at timestamptz not null default now();

-- CR-07: details an investment can carry. All empty for existing investments.
alter table investments
  add column institution text,
  add column start_date date,
  add column maturity_date date,
  add column expected_return_bp integer check (expected_return_bp >= 0 and expected_return_bp <= 100000), -- 7.25% = 725
  add column maturity_paise bigint check (maturity_paise >= 0 and maturity_paise <= 10000000000000),
  add column reference text,
  add column category_id uuid, -- budget category of this investment; empty = each entry's own category counts, as before
  add column category_type text generated always as ('investment') stored,
  add column updated_at timestamptz not null default now(),
  add constraint investments_dates check (maturity_date is null or start_date is null or maturity_date >= start_date),
  add constraint investments_category_fkey foreign key (family_id, category_id, category_type) references categories (family_id, id, type);

-- Who changed what on a loan or an investment. Insert-only. Holds the edited details only, never transactions.
create table record_audit (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  actor_id uuid not null,
  kind text not null check (kind in ('loan', 'investment')),
  record_id uuid not null,
  old_value jsonb not null,
  new_value jsonb not null,
  at timestamptz not null default now(),
  foreign key (family_id, actor_id) references members (family_id, id)
);
create index record_audit_record on record_audit (family_id, record_id, at desc);
revoke update, delete on record_audit from hms_app;
alter table record_audit enable row level security;
alter table record_audit force row level security;
create policy family_lock on record_audit using (family_id = current_family()) with check (family_id = current_family());
