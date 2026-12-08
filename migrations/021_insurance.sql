-- Phase 3 (docs/PHASES_2_TO_5_PLAN.md, decisions 12 to 16): insurance policies, premium payments, claim and maturity receipts, documents.
-- New tables and two starter categories only; no existing row changes except one new check value on record_audit. Rollback: docs/PHASE_3_ROLLBACK.sql
-- Money still moves only through ordinary transactions: a premium is an expense (protection part) and, for savings-type policies, an investment put-in
-- (savings part). Neither part is ever guessed: the policy must carry the documented split before a premium can be paid.

create table insurance_policies (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 80),
  provider text not null check (provider = btrim(provider) and char_length(provider) between 1 and 80),
  kind text not null check (kind in ('health', 'term', 'endowment', 'money_back', 'ulip', 'pension', 'vehicle', 'other')),
  kind_label text check (char_length(kind_label) <= 40), -- the owner's own name for kind 'other'
  policy_number text check (char_length(policy_number) <= 60),
  coverage_paise bigint check (coverage_paise > 0 and coverage_paise <= 100000000000000),
  premium_paise bigint not null check (premium_paise > 0 and premium_paise <= 10000000000000),
  frequency text not null check (frequency in ('monthly', 'quarterly', 'half_yearly', 'yearly', 'single')),
  -- Documented split of one premium: the part that is savings (an investment). 0 = all protection (expense). NULL = not documented yet: paying is refused.
  savings_paise bigint check (savings_paise >= 0 and savings_paise <= premium_paise),
  start_date date not null,
  expiry_date date check (expiry_date >= start_date),
  maturity_date date check (maturity_date >= start_date),
  next_due date,
  expected_maturity_paise bigint check (expected_maturity_paise > 0 and expected_maturity_paise <= 100000000000000),
  nominee text check (char_length(nominee) <= 80),
  note text check (char_length(note) <= 1000),
  status text not null default 'active' check (status in ('active', 'lapsed', 'cancelled', 'matured')),
  investment_id uuid, -- the investment that holds the savings part, created when the first savings premium is paid
  category_id uuid, -- expense category of the protection part; empty = "Insurance premium"
  category_type text generated always as ('expense') stored,
  reminder_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id),
  foreign key (family_id, investment_id) references investments (family_id, id),
  foreign key (family_id, category_id, category_type) references categories (family_id, id, type),
  foreign key (family_id, reminder_id) references reminders (family_id, id)
);

create table insurance_policy_members (
  family_id uuid not null default current_family() references families(id),
  policy_id uuid not null,
  member_id uuid not null,
  primary key (policy_id, member_id),
  foreign key (family_id, policy_id) references insurance_policies (family_id, id),
  foreign key (family_id, member_id) references members (family_id, id)
);

-- One row per premium paid. Its ledger side is one or two ordinary transactions (voiding either voids both and releases the due date).
create table insurance_payments (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  policy_id uuid not null,
  due_date date not null,
  paid_date date not null,
  account_id uuid not null,
  total_paise bigint not null check (total_paise > 0),
  protection_paise bigint not null check (protection_paise >= 0),
  savings_paise bigint not null check (savings_paise >= 0),
  expense_txn_id uuid,
  investment_txn_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  check (protection_paise + savings_paise = total_paise),
  check ((protection_paise > 0) = (expense_txn_id is not null) and (savings_paise > 0) = (investment_txn_id is not null)),
  unique (family_id, id),
  foreign key (family_id, policy_id) references insurance_policies (family_id, id),
  foreign key (family_id, account_id) references accounts (family_id, id),
  foreign key (family_id, expense_txn_id) references transactions (family_id, id),
  foreign key (family_id, investment_txn_id) references transactions (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id)
);
create unique index insurance_one_payment_per_due on insurance_payments (policy_id, due_date) where voided_at is null;

-- A claim reimbursement (income, never counted as income coverage) or a maturity / surrender receipt (investment take-out). Always chosen explicitly.
create table insurance_receipts (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  policy_id uuid not null,
  kind text not null check (kind in ('claim', 'maturity')),
  received_date date not null,
  amount_paise bigint not null check (amount_paise > 0),
  transaction_id uuid not null unique,
  note text check (char_length(note) <= 200),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (family_id, id),
  foreign key (family_id, policy_id) references insurance_policies (family_id, id),
  foreign key (family_id, transaction_id) references transactions (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id)
);

create table insurance_documents (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  policy_id uuid not null,
  stored_name text not null unique, -- random name on disk; the person's file name is never used as a path
  original_name text not null check (char_length(original_name) <= 120),
  content_type text not null check (content_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes integer not null check (size_bytes > 0),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (family_id, policy_id) references insurance_policies (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id)
);

do $$ declare t text; begin
  foreach t in array array['insurance_policies', 'insurance_policy_members', 'insurance_payments', 'insurance_receipts', 'insurance_documents'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy family_lock on %I using (family_id = current_family()) with check (family_id = current_family())', t);
  end loop;
end $$;
revoke delete on insurance_payments, insurance_receipts, insurance_documents from hms_app;

alter table record_audit drop constraint record_audit_kind_check;
alter table record_audit add constraint record_audit_kind_check check (kind in ('loan', 'investment', 'facility', 'insurance'));

insert into starter_categories (type, name, icon) values ('expense', 'Insurance premium', 'shield'), ('income', 'Insurance claim', 'shield') on conflict do nothing;
insert into categories (family_id, type, name, icon)
  select f.id, v.type, v.name, 'shield' from families f cross join (values ('expense', 'Insurance premium'), ('income', 'Insurance claim')) v(type, name)
   where not exists (select 1 from categories c where c.family_id = f.id and c.type = v.type and c.name = v.name);
