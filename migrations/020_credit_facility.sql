-- Phase 2b (docs/PHASES_2_TO_5_PLAN.md, decisions 5 to 11): a Cash Credit / Overdraft facility is an ACCOUNT of kind 'credit', so it can never be counted
-- twice as a loan. Balance stays derived (opening + ledger); a negative balance is the amount used. Opening utilization is stored as a negative opening balance.
-- Adds three tables. No existing row changes. Rollback: docs/PHASE_2_ROLLBACK.sql

alter table accounts drop constraint accounts_kind_check;
alter table accounts add constraint accounts_kind_check check (kind in ('bank', 'cash', 'wallet', 'credit'));

create table credit_facilities (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  account_id uuid not null,
  bank text not null check (bank = btrim(bank) and char_length(bank) between 1 and 80),
  limit_paise bigint not null check (limit_paise > 0 and limit_paise <= 10000000000000),
  basis text not null default '365' check (basis in ('365', '360', 'actual')),
  settlement text not null default 'monthly' check (settlement in ('monthly', 'quarterly', 'custom')),
  cycle_days smallint check (cycle_days between 1 and 366), -- custom settlement only: length of a period, counted from anchor_date
  anchor_date date not null, -- first day of the first period (custom); informational for monthly and quarterly
  due_days smallint not null default 0 check (due_days between 0 and 90), -- the bank's due date is this many days after a period ends
  start_date date not null,
  expiry_date date check (expiry_date >= start_date),
  note text check (char_length(note) <= 1000),
  category_id uuid, -- loan category its principal repayments count under in the budget (decision 17); empty = "no category"
  category_type text generated always as ('loan') stored,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (family_id, id),
  unique (account_id),
  check ((settlement = 'custom') = (cycle_days is not null)),
  foreign key (family_id, account_id) references accounts (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id),
  foreign key (family_id, category_id, category_type) references categories (family_id, id, type)
);

-- Annual rate in basis points (12% = 1200), effective-dated. Rows are only ever added, so a past estimate can be reproduced.
create table credit_facility_rates (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  facility_id uuid not null,
  effective_from date not null,
  rate_bp integer not null check (rate_bp >= 0 and rate_bp <= 100000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (facility_id, effective_from),
  foreign key (family_id, facility_id) references credit_facilities (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id)
);

-- One row per interest charge the owner confirmed for a period. The estimate is frozen at confirmation; the actual is what the bank charged.
-- The ledger side is a normal expense (on the facility, raising utilization, or on a bank account), so paying it later is a plain transfer and is not counted again.
create table credit_facility_charges (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  facility_id uuid not null,
  period_start date not null,
  period_end date not null check (period_end >= period_start),
  estimate_paise bigint not null check (estimate_paise >= 0),
  actual_paise bigint not null check (actual_paise > 0),
  variance_paise bigint generated always as (actual_paise - estimate_paise) stored,
  charge_date date not null,
  reference text check (char_length(reference) <= 80),
  transaction_id uuid not null unique,
  confirmed_by uuid not null,
  confirmed_at timestamptz not null default now(),
  voided_at timestamptz, -- set when its expense is voided; the period can then be confirmed again
  unique (family_id, id),
  foreign key (family_id, facility_id) references credit_facilities (family_id, id),
  foreign key (family_id, transaction_id) references transactions (family_id, id),
  foreign key (family_id, confirmed_by) references members (family_id, id)
);
create unique index credit_charge_one_per_period on credit_facility_charges (facility_id, period_start, period_end) where voided_at is null;

do $$ declare t text; begin
  foreach t in array array['credit_facilities', 'credit_facility_rates', 'credit_facility_charges'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy family_lock on %I using (family_id = current_family()) with check (family_id = current_family())', t);
  end loop;
end $$;
revoke delete on credit_facility_charges, credit_facility_rates from hms_app;
revoke update on credit_facility_rates from hms_app;

alter table record_audit drop constraint record_audit_kind_check;
alter table record_audit add constraint record_audit_kind_check check (kind in ('loan', 'investment', 'facility'));
