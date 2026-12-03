-- Wallets module: allowances and cash counts, as in docs/DATA_MODEL.md. Balances are still never stored.
create table allowance_rules (
  member_id uuid primary key references members(id),
  amount_paise bigint not null check (amount_paise > 0),
  day_of_month int not null check (day_of_month between 1 and 28),
  from_account_id uuid not null references accounts(id),
  active boolean not null default true
);

-- One row per member per month: the primary key stops paying the same month twice.
create table allowance_confirmations (
  member_id uuid not null references members(id),
  month text not null check (month ~ '^\d{4}-\d\d$'),
  transaction_id uuid not null references transactions(id),
  primary key (member_id, month)
);

-- "Count cash in hand". Changes no balance; only used for the leakage gap.
create table cash_counts (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references members(id),
  counted_on date not null,
  amount_paise bigint not null check (amount_paise >= 0),
  created_by uuid not null references members(id),
  created_at timestamptz not null default now()
);
create index cash_counts_member on cash_counts (member_id, counted_on);
