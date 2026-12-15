-- Rollback for migration 031 (VTT-26 Phase 3). Take a verified backup first: this drops every claim, claim link and claim document link.
-- Maturity receipts recorded as income stay in the ledger; the 'Insurance maturity' category is left in place.
alter table insurance_documents drop constraint if exists insurance_documents_claim_fkey, drop column if exists claim_id;
alter table insurance_receipts drop constraint if exists insurance_receipts_claim_kind, drop constraint if exists insurance_receipts_claim_fkey, drop column if exists zeroed_value, drop column if exists claim_id;
drop table if exists insurance_claim_expenses;
drop table if exists insurance_claims;
delete from schema_migrations where name = '031_insurance_claims.sql';
