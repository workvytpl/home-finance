-- requires-backup
-- Phase 2a (docs/PHASES_2_TO_5_PLAN.md, decision 1): a loan repayment may carry an interest part.
-- One transaction, one ledger entry for the full amount; principal = amount - interest. Existing rows get interest 0, so legacy
-- repayments stay principal and nothing is inferred. Adds the "Loan interest" expense category to every family.
-- Rollback: docs/PHASE_2_ROLLBACK.sql

alter table transactions add column interest_paise bigint not null default 0 check (interest_paise >= 0 and interest_paise <= amount_paise);
alter table transactions add constraint interest_only_on_repayment check (interest_paise = 0 or (type = 'loan' and subtype = 'repayment'));

-- Same checks as 007, plus: a loan repayment with interest carries one category (expense for a loan taken, income for a loan given); without interest it has none.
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
  select type into ctype from categories where id = t.category_id;
  if t.type = 'loan' then
    select direction into dir from loans where id = t.loan_id;
    if not (n = 1 and s = case when (dir = 'taken') = (t.subtype = 'disburse') then t.amount_paise else -t.amount_paise end) then
      raise exception 'loan money needs one entry: in for loan taken / repayment received, out otherwise'; end if;
    if t.interest_paise > 0 and ctype is distinct from (case when dir = 'taken' then 'expense' else 'income' end) then
      raise exception 'loan interest needs an expense category (loan taken) or an income category (loan given)'; end if;
    if t.interest_paise = 0 and t.category_id is not null then
      raise exception 'a loan without interest has no category'; end if;
  end if;
  if t.type in ('income', 'expense', 'investment') and ctype is distinct from t.type then
    raise exception 'category must be of type %', t.type; end if;
  if t.type = 'transfer' and t.category_id is not null then
    raise exception 'a transfer has no category'; end if;
end $$;

insert into starter_categories (type, name, icon) values ('expense', 'Loan interest', 'percent') on conflict do nothing;
insert into categories (family_id, type, name, icon)
  select f.id, 'expense', 'Loan interest', 'percent' from families f
   where not exists (select 1 from categories c where c.family_id = f.id and c.type = 'expense' and c.name = 'Loan interest');
