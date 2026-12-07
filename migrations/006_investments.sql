-- Investments module, as in docs/DATA_MODEL.md. Money in/out is a normal transaction (type 'investment');
-- the current value is typed in by hand and kept as a history. Nothing derived is stored.
create table investments (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null check (kind in ('fd', 'mutual_fund', 'stock', 'gold', 'ppf', 'insurance', 'other')),
  status text not null default 'active' check (status in ('active', 'closed')),
  note text,
  created_by uuid not null references members(id),
  created_at timestamptz not null default now()
);

create table investment_values (
  investment_id uuid not null references investments(id),
  as_of date not null,
  value_paise bigint not null check (value_paise >= 0),
  created_by uuid not null references members(id),
  created_at timestamptz not null default now(),
  primary key (investment_id, as_of)
);

alter table transactions drop constraint transactions_type_check;
alter table transactions add constraint transactions_type_check check (type in ('income', 'expense', 'transfer', 'investment'));
alter table transactions add column subtype text check (subtype in ('put_in', 'take_out'));
alter table transactions add column investment_id uuid references investments(id);
alter table transactions add constraint investment_fields check (
  (type = 'investment') = (subtype is not null and investment_id is not null) and (type = 'investment' or (subtype is null and investment_id is null)));
create index transactions_investment on transactions (investment_id);

-- Same check as before, plus: put_in = one entry of -amount, take_out = one entry of +amount, category of type investment.
create or replace function check_transaction(tid uuid) returns void language plpgsql as $$
declare t transactions%rowtype; n int; s bigint; d int; mx bigint; ctype text;
begin
  select * into t from transactions where id = tid;
  if not found then return; end if;
  select count(*), coalesce(sum(amount_paise), 0), count(distinct account_id), coalesce(max(amount_paise), 0)
    into n, s, d, mx from ledger_entries where transaction_id = tid;
  if t.type = 'income' and not (n = 1 and s = t.amount_paise) then
    raise exception 'income needs exactly one entry of +amount'; end if;
  if t.type = 'expense' and not (n = 1 and s = -t.amount_paise) then
    raise exception 'expense needs exactly one entry of -amount'; end if;
  if t.type = 'transfer' and not (n = 2 and s = 0 and d = 2 and mx = t.amount_paise) then
    raise exception 'transfer needs two entries on different accounts that add to zero'; end if;
  if t.type = 'investment' and not (n = 1 and s = case t.subtype when 'put_in' then -t.amount_paise else t.amount_paise end) then
    raise exception 'put in needs one entry of -amount, take out one entry of +amount'; end if;
  select type into ctype from categories where id = t.category_id;
  if t.type in ('income', 'expense', 'investment') and ctype is distinct from t.type then
    raise exception 'category must be of type %', t.type; end if;
  if t.type = 'transfer' and t.category_id is not null then
    raise exception 'a transfer has no category'; end if;
end $$;

-- Investment categories with icons (the owner can add more on the Categories page).
insert into categories (type, name, icon) values
  ('investment', 'Insurance policy (maturity)', 'shield'), ('investment', 'Fixed deposit', 'bank'),
  ('investment', 'Mutual fund', 'investment'), ('investment', 'Gold', 'coins'), ('investment', 'PPF / NPS', 'percent');
