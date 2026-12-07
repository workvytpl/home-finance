-- Loans module, as in docs/DATA_MODEL.md (simple: no interest, no EMI). Paid and remaining are never stored;
-- they are added up from non-voided transactions (type 'loan', subtype 'disburse' or 'repayment').
create table loans (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('taken', 'given')),
  counterparty text not null,
  total_paise bigint not null check (total_paise > 0),
  paid_before_paise bigint not null default 0 check (paid_before_paise >= 0 and paid_before_paise <= total_paise),
  start_date date not null,
  end_date date not null check (end_date >= start_date),
  status text not null default 'active' check (status in ('active', 'closed')),
  note text,
  created_by uuid not null references members(id),
  created_at timestamptz not null default now()
);

alter table transactions drop constraint transactions_type_check;
alter table transactions add constraint transactions_type_check check (type in ('income', 'expense', 'transfer', 'investment', 'loan'));
alter table transactions drop constraint transactions_subtype_check;
alter table transactions add constraint transactions_subtype_check check (subtype in ('put_in', 'take_out', 'disburse', 'repayment'));
alter table transactions add column loan_id uuid references loans(id);
alter table transactions drop constraint investment_fields;
alter table transactions add constraint investment_fields check (
  (type = 'investment') = (investment_id is not null) and (type = 'loan') = (loan_id is not null)
  and (type in ('investment', 'loan')) = (subtype is not null)
  and (type <> 'investment' or subtype in ('put_in', 'take_out')) and (type <> 'loan' or subtype in ('disburse', 'repayment')));
create index transactions_loan on transactions (loan_id);

-- Same checks as before, plus: loan money in/out is one entry. Taken: disburse +amount, repayment -amount. Given: the opposite.
create or replace function check_transaction(tid uuid) returns void language plpgsql as $$
declare t transactions%rowtype; n int; s bigint; d int; mx bigint; ctype text; dir text;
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
  if t.type = 'loan' then
    select direction into dir from loans where id = t.loan_id;
    if not (n = 1 and s = case when (dir = 'taken') = (t.subtype = 'disburse') then t.amount_paise else -t.amount_paise end) then
      raise exception 'loan money needs one entry: in for loan taken / repayment received, out otherwise'; end if;
  end if;
  select type into ctype from categories where id = t.category_id;
  if t.type in ('income', 'expense', 'investment') and ctype is distinct from t.type then
    raise exception 'category must be of type %', t.type; end if;
  if t.type in ('transfer', 'loan') and t.category_id is not null then
    raise exception 'a % has no category', t.type; end if;
end $$;
