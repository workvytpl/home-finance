-- Rollback of Phase 2 migrations, newest first. Run as the database OWNER on a throw-away or backed-up database.
-- Each section undoes one migration and refuses if rolling back would lose financial rows.
-- This file is extended by each Phase 2 block; the section for 019 is below.
begin;
-- 020: credit facilities. Refuses while any credit account or charge exists (its ledger rows would lose their account kind).
do $$ begin
  if exists (select 1 from accounts where kind = 'credit') then
    raise exception 'A credit (CC/OD) account exists. Its entries must be handled by hand before rolling back 020.';
  end if;
end $$;
delete from record_audit where kind = 'facility';
alter table record_audit drop constraint if exists record_audit_kind_check;
alter table record_audit add constraint record_audit_kind_check check (kind in ('loan', 'investment'));
drop table if exists credit_facility_charges;
drop table if exists credit_facility_rates;
drop table if exists credit_facilities;
alter table accounts drop constraint accounts_kind_check;
alter table accounts add constraint accounts_kind_check check (kind in ('bank', 'cash', 'wallet'));
delete from schema_migrations where name = '020_credit_facility.sql';
-- 019: loan interest. Refuses while any repayment carries interest (that interest would be re-read as principal).
do $$ begin
  if exists (select 1 from transactions where interest_paise > 0) then
    raise exception 'A loan repayment carries interest. Void and re-enter it as principal before rolling back 019.';
  end if;
end $$;
alter table transactions drop constraint if exists interest_only_on_repayment;
alter table transactions drop column if exists interest_paise;
-- restore the 007 version of the entry check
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
-- the "Loan interest" category is left in place (it may be used by expenses); delete it by hand if unused
delete from schema_migrations where name = '019_loan_interest.sql';
commit;
