-- VTT-26 Phase 3: insurance claims (many per policy; cashless or reimbursement), costs the family paid linked to a claim, reimbursement receipts linked to a
-- claim, claim documents, and the maturity receipt as income linked to the policy. Nothing here changes an existing ledger row.
create table insurance_claims (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  policy_id uuid not null,
  claim_ref text check (claim_ref = btrim(claim_ref) and char_length(claim_ref) between 1 and 60),
  kind text not null check (kind in ('cashless', 'reimbursement')),
  member_id uuid not null, -- the insured family member the claim is for
  submitted_date date not null,
  claimed_paise bigint not null check (claimed_paise > 0 and claimed_paise <= 100000000000000),
  approved_paise bigint check (approved_paise >= 0),
  settled_paise bigint check (settled_paise >= 0), -- cashless only: what the insurer paid the hospital (reimbursement claims add up their receipts)
  settlement_date date,
  status text not null default 'submitted' check (status in ('submitted', 'pending', 'approved', 'partially_approved', 'rejected', 'settled')),
  note text check (char_length(note) <= 1000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (family_id, id),
  check (approved_paise is null or approved_paise <= claimed_paise),
  check (settled_paise is null or settled_paise <= coalesce(approved_paise, claimed_paise)),
  check (kind = 'cashless' or settled_paise is null),
  foreign key (family_id, policy_id) references insurance_policies (family_id, id),
  foreign key (family_id, member_id) references members (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id)
);
create unique index insurance_claim_ref_unique on insurance_claims (policy_id, lower(claim_ref)) where claim_ref is not null;

-- What the family paid for the treatment: ordinary expense entries (they stay in their own category), each linked to at most one claim.
create table insurance_claim_expenses (
  family_id uuid not null default current_family() references families(id),
  claim_id uuid not null,
  transaction_id uuid not null unique,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  primary key (claim_id, transaction_id),
  foreign key (family_id, claim_id) references insurance_claims (family_id, id),
  foreign key (family_id, transaction_id) references transactions (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id)
);

alter table insurance_receipts
  add column claim_id uuid,
  add column zeroed_value boolean not null default false, -- maturity only: this receipt wrote a zero value on the investment, which a void takes away again
  add constraint insurance_receipts_claim_fkey foreign key (family_id, claim_id) references insurance_claims (family_id, id),
  add constraint insurance_receipts_claim_kind check (claim_id is null or kind = 'claim');
alter table insurance_documents add column claim_id uuid,
  add constraint insurance_documents_claim_fkey foreign key (family_id, claim_id) references insurance_claims (family_id, id);

do $$ declare t text; begin
  foreach t in array array['insurance_claims', 'insurance_claim_expenses'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy family_lock on %I using (family_id = current_family()) with check (family_id = current_family())', t);
  end loop;
end $$;
revoke delete on insurance_claims, insurance_claim_expenses from hms_app;

insert into starter_categories (type, name, icon) values ('income', 'Insurance maturity', 'shield') on conflict do nothing;
insert into categories (family_id, type, name, icon)
  select f.id, 'income', 'Insurance maturity', 'shield' from families f
   where not exists (select 1 from categories c where c.family_id = f.id and c.type = 'income' and c.name = 'Insurance maturity');

-- Same owner as every other table (migration 025), also when this runs as the master login before hms_owner exists in older installs.
do $$ declare t text; begin
  if exists (select 1 from pg_roles where rolname = 'hms_owner') then
    foreach t in array array['insurance_claims', 'insurance_claim_expenses'] loop execute format('alter table %I owner to hms_owner', t); end loop;
  end if;
end $$;
