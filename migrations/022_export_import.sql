-- Phase 4 (docs/PHASES_2_TO_5_PLAN.md, decisions 20 to 25): statement export audit, bank-statement import batches, saved column mappings.
-- Additive only: two nullable columns on transactions and four new tables. No existing row changes. Rollback: docs/PHASE_4_ROLLBACK.sql

create table export_audit ( -- insert-only: who exported which account's statement. No amounts and no rows are kept here.
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  account_id uuid not null,
  range_label text not null check (char_length(range_label) <= 40),
  from_date date,
  to_date date,
  format text not null check (format in ('csv', 'xlsx', 'pdf')),
  row_count integer not null check (row_count >= 0),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (family_id, account_id) references accounts (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id)
);

-- The id is chosen by the app when the file is previewed, so confirming twice (double tap, retry) hits the primary key and imports once.
create table import_batches (
  id uuid primary key,
  family_id uuid not null default current_family() references families(id),
  account_id uuid not null,
  file_name text not null check (char_length(file_name) <= 120),
  file_hash text not null check (file_hash ~ '^[0-9a-f]{64}$'),
  rows_total integer not null check (rows_total >= 0),
  rows_imported integer not null check (rows_imported >= 0),
  money_in_paise bigint not null default 0 check (money_in_paise >= 0),
  money_out_paise bigint not null default 0 check (money_out_paise >= 0),
  status text not null default 'done' check (status in ('done', 'reversed')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  reversed_by uuid,
  reversed_at timestamptz,
  reverse_reason text check (char_length(reverse_reason) <= 200),
  unique (family_id, id),
  check ((status = 'reversed') = (reversed_at is not null)),
  foreign key (family_id, account_id) references accounts (family_id, id),
  foreign key (family_id, created_by) references members (family_id, id),
  foreign key (family_id, reversed_by) references members (family_id, id)
);

-- One row per line of the file (imported or not), so the error report and the reversal can name rows.
create table import_rows (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  batch_id uuid not null,
  row_no integer not null check (row_no > 0),
  status text not null check (status in ('imported', 'transfer', 'skipped_duplicate', 'skipped_invalid', 'skipped_by_user')),
  fingerprint text,
  source_ref text check (char_length(source_ref) <= 120),
  error text check (char_length(error) <= 200),
  transaction_id uuid,
  replaces_txn_id uuid, -- a transfer pair confirmed by the owner replaces one earlier entry; reversing the batch brings it back
  unique (batch_id, row_no),
  foreign key (family_id, batch_id) references import_batches (family_id, id),
  foreign key (family_id, transaction_id) references transactions (family_id, id),
  foreign key (family_id, replaces_txn_id) references transactions (family_id, id)
);

create table import_mappings ( -- the column choices for one bank's file layout, remembered per family
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  label text not null check (label = btrim(label) and char_length(label) between 1 and 40),
  mapping jsonb not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (family_id, label),
  foreign key (family_id, created_by) references members (family_id, id)
);

alter table transactions add column import_batch_id uuid, add column source_ref text check (char_length(source_ref) <= 120);
alter table transactions add foreign key (family_id, import_batch_id) references import_batches (family_id, id);
create index transactions_import_batch on transactions (import_batch_id) where import_batch_id is not null;

do $$ declare t text; begin
  foreach t in array array['export_audit', 'import_batches', 'import_rows', 'import_mappings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy family_lock on %I using (family_id = current_family()) with check (family_id = current_family())', t);
  end loop;
end $$;
revoke update, delete on export_audit from hms_app;
revoke delete on import_batches, import_rows from hms_app;
