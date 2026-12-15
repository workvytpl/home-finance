-- VTT-26 Phase 2b, decision B ("purchases first"): how much of a repayment into a CC / OD facility counts as Loan Repayment in the budget.
-- A facility's use has two parts. PURCHASES are spending paid straight from the facility (already counted as a category expense).
-- DRAWS are cash moved from the facility to a bank or cash account, plus whatever was already used when the facility was added (never counted when drawn).
-- A repayment first reduces the purchases, then the draws; only the part that reduces draws counts as Loan Repayment. Anything paid beyond what is used counts for nothing.
-- Worked out live from the non-voided entries in date order, never stored, so a void or a back-dated entry corrects every later repayment.
create or replace function od_repay_counted(tid uuid) returns bigint language plpgsql stable as $$
declare acct uuid; p bigint := 0; d bigint := 0; r record; x bigint; y bigint;
begin
  select e.account_id, greatest(0, -a.opening_balance_paise) into acct, d
    from ledger_entries e join accounts a on a.id = e.account_id
   where e.transaction_id = tid and a.kind = 'credit' and e.amount_paise > 0 limit 1;
  if acct is null then return 0; end if;
  for r in
    select t.id, t.type, e.amount_paise amt from ledger_entries e join transactions t on t.id = e.transaction_id
     where e.account_id = acct and t.voided_at is null
     order by t.txn_date, t.created_at, t.id
  loop
    if r.amt < 0 then
      if r.type = 'transfer' then d := d - r.amt; else p := p - r.amt; end if; -- cash draw / spending paid from the facility
    else
      x := least(p, r.amt); y := least(d, r.amt - x);
      p := p - x; d := d - y;
      if r.id = tid then return y; end if;
    end if;
  end loop;
  return 0;
end $$;
-- Same owner as every other function (migration 025), also when this runs as the master login before hms_owner exists in older installs.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'hms_owner') then alter function od_repay_counted(uuid) owner to hms_owner; end if;
end $$;
