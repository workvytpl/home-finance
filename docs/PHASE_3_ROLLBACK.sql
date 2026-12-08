-- Rollback of Phase 3 (migration 021, insurance). Run as the database OWNER on a throw-away or backed-up database, in one transaction.
-- It refuses while any premium payment or receipt exists, because their ledger transactions would lose the record that explains them.
-- Stored policy documents on disk (RECEIPTS_DIR/policy) are not touched; remove them by hand.
begin;
do $$ begin
  if exists (select 1 from insurance_payments) or exists (select 1 from insurance_receipts) then
    raise exception 'Insurance premium payments or receipts exist. Handle them by hand before rolling back 021.';
  end if;
end $$;
delete from record_audit where kind = 'insurance';
alter table record_audit drop constraint if exists record_audit_kind_check;
alter table record_audit add constraint record_audit_kind_check check (kind in ('loan', 'investment', 'facility'));
drop table if exists insurance_documents;
drop table if exists insurance_receipts;
drop table if exists insurance_payments;
drop table if exists insurance_policy_members;
drop table if exists insurance_policies;
-- the two starter categories are left in place (they may be used by entries); delete them by hand if unused
delete from schema_migrations where name = '021_insurance.sql';
commit;
