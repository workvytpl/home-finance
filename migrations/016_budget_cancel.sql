-- Budget phase 5: the owner can cancel a scheduled budget that has not started. Nothing is deleted: the period is marked cancelled
-- and every read ignores it. A cancelled period may be repeated for the same start month.
alter table budget_periods add column cancelled_at timestamptz;
alter table budget_periods drop constraint budget_periods_family_id_start_month_key;
create unique index budget_period_start_once on budget_periods (family_id, start_month) where cancelled_at is null;
drop index budget_one_open_period;
create unique index budget_one_open_period on budget_periods (family_id) where end_month is null and cancelled_at is null;

create or replace function trg_budget_period_overlap() returns trigger language plpgsql as $$
begin
  if new.cancelled_at is null and exists (select 1 from budget_periods p where p.family_id = new.family_id and p.id <> new.id and p.cancelled_at is null
      and p.start_month <= coalesce(new.end_month, 'infinity') and new.start_month <= coalesce(p.end_month, 'infinity')) then
    raise exception 'budget periods may not overlap';
  end if;
  return new;
end $$;

-- Only a period that has not started and is still open can be cancelled, once; a cancelled period never changes again.
create function trg_budget_period_cancel() returns trigger language plpgsql as $$
declare this_month date := date_trunc('month', now() at time zone 'Asia/Kolkata')::date;
begin
  if tg_op = 'INSERT' then
    if new.cancelled_at is not null then raise exception 'a budget period cannot be created cancelled'; end if;
  elsif old.cancelled_at is not null then
    raise exception 'a cancelled budget period does not change';
  elsif new.cancelled_at is not null and (old.start_month <= this_month or old.end_month is not null) then
    raise exception 'only a budget that has not started can be cancelled';
  end if;
  return new;
end $$;
create trigger budget_period_cancel before insert or update on budget_periods for each row execute function trg_budget_period_cancel();

alter table budget_audit drop constraint budget_audit_action_check;
alter table budget_audit add constraint budget_audit_action_check check (action in ('enable', 'disable', 'set_allocation', 'deactivate', 'set_loan_category', 'cancel'));

-- Rollback (only while no period is cancelled; delete nothing else):
--   drop trigger budget_period_cancel on budget_periods; drop function trg_budget_period_cancel();
--   alter table budget_audit drop constraint budget_audit_action_check;
--   alter table budget_audit add constraint budget_audit_action_check check (action in ('enable','disable','set_allocation','deactivate','set_loan_category'));
--   (and, after removing audit rows with action 'cancel' by the database owner, if the rule requires it)
--   drop index budget_period_start_once; drop index budget_one_open_period;
--   create index budget_one_open_period on budget_periods (family_id) where end_month is null;  -- make it unique again
--   alter table budget_periods drop column cancelled_at;
--   alter table budget_periods add constraint budget_periods_family_id_start_month_key unique (family_id, start_month);
