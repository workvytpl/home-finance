-- Budgets, build step 1 (docs/BUDGET_MODULE_PLAN.md section 6). PROPOSAL: not applied anywhere.
-- Adds 3 tables and one empty column. No existing row is changed, no transaction or ledger rule is touched.

-- A category can be pointed at together with its type, so the database itself refuses an allocation or a loan
-- tagged with a category of the wrong type (or of another family).
alter table categories add unique (family_id, id, type);

-- Loans: the category their repayments count under (type 'loan'). Empty for every existing loan.
alter table loans add column category_id uuid;
alter table loans add column category_type text generated always as ('loan') stored;
alter table loans add constraint loans_category_fkey
  foreign key (family_id, category_id, category_type) references categories (family_id, id, type);

-- Months in which the family's budget is switched on. Open period (end_month null) = budgeting is on.
create table budget_periods (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  start_month date not null check (start_month = date_trunc('month', start_month)::date),
  end_month date check (end_month >= start_month and end_month = date_trunc('month', end_month)::date), -- last month included
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (family_id, id),
  unique (family_id, start_month),
  foreign key (family_id, created_by) references members (family_id, id)
);
create unique index budget_one_open_period on budget_periods (family_id) where end_month is null;

-- The monthly amount per category, as versions: the one with the latest effective_month on or before a month applies to it.
create table budget_allocations (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  category_id uuid not null,
  area text not null check (area in ('expense', 'investment', 'loan')),
  effective_month date not null check (effective_month = date_trunc('month', effective_month)::date),
  base_paise bigint not null check (base_paise >= 0 and base_paise <= 10000000000000), -- 0 = deliberately zero; no row = not budgeted
  carry_mode text not null default 'reset' check (carry_mode in ('reset', 'unused', 'unused_overspend')),
  active boolean not null default true, -- false = stopped from this month on
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (family_id, id),
  unique (family_id, category_id, effective_month),
  foreign key (family_id, category_id, area) references categories (family_id, id, type),
  foreign key (family_id, created_by) references members (family_id, id)
);
create index budget_allocations_lookup on budget_allocations (family_id, category_id, effective_month desc);

-- Who changed what. Holds budget settings only, never transaction details. Insert-only.
create table budget_audit (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  actor_id uuid not null,
  action text not null check (action in ('enable', 'disable', 'set_allocation', 'deactivate', 'set_loan_category')),
  category_id uuid,
  effective_month date,
  old_value jsonb,
  new_value jsonb,
  at timestamptz not null default now(),
  foreign key (family_id, actor_id) references members (family_id, id)
);
create index budget_audit_family on budget_audit (family_id, at desc);

-- Past stays past: an amount for a month before this one (India time) cannot be added, edited or deleted.
-- (The app additionally allows editing the current month only in a family's first budget month.)
create function trg_budget_alloc_frozen() returns trigger language plpgsql as $$
declare this_month date := date_trunc('month', now() at time zone 'Asia/Kolkata')::date;
begin
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.effective_month < this_month) or (tg_op <> 'DELETE' and new.effective_month < this_month) then
    raise exception 'budget amounts are never deleted, and a past month cannot be added or changed; use this month or a later one';
  end if;
  return coalesce(new, old);
end $$;
create trigger budget_alloc_frozen before insert or update or delete on budget_allocations for each row execute function trg_budget_alloc_frozen();

-- Two open or overlapping budget periods in one family are refused.
create function trg_budget_period_overlap() returns trigger language plpgsql as $$
begin
  if exists (select 1 from budget_periods p where p.family_id = new.family_id and p.id <> new.id
      and p.start_month <= coalesce(new.end_month, 'infinity') and new.start_month <= coalesce(p.end_month, 'infinity')) then
    raise exception 'budget periods may not overlap';
  end if;
  return new;
end $$;
create trigger budget_period_overlap before insert or update on budget_periods for each row execute function trg_budget_period_overlap();

revoke delete on budget_periods, budget_allocations, budget_audit from hms_app;
revoke update on budget_audit from hms_app;

do $$ declare t text; begin
  foreach t in array array['budget_periods', 'budget_allocations', 'budget_audit'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy family_lock on %I using (family_id = current_family()) with check (family_id = current_family())', t);
  end loop;
end $$;
