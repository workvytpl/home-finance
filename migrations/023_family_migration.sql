-- Phase 5 (docs/PHASES_2_TO_5_PLAN.md, decisions 26 to 30): move a family to another installation as an encrypted .vpmig package.
-- Adds two audit tables, two nullable columns on families, one function that creates the new family inside the importing transaction, and a narrow
-- bypass in the three budget guard triggers for the single transaction that creates a migrated family (history must come across as it was).
-- No existing row changes. Rollback: docs/PHASE_5_ROLLBACK.sql

alter table families add column source_package_id uuid, add column source_family_id uuid;

-- Installation-level audit (not family rows). Insert-only for the app. No amounts, no rows, no passphrase.
create table migration_exports (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null unique,
  user_id uuid not null references users(id),
  family_ids uuid[] not null,
  rows_total bigint not null default 0 check (rows_total >= 0),
  bytes bigint not null default 0 check (bytes >= 0),
  outcome text not null check (outcome in ('done', 'refused')),
  created_at timestamptz not null default now()
);
-- One row per family brought in. The unique pair is what stops the same package family being imported twice.
create table migration_imports (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null,
  source_family_id uuid not null,
  user_id uuid not null references users(id),
  new_family_id uuid not null references families(id),
  created_at timestamptz not null default now(),
  unique (package_id, source_family_id)
);
revoke update, delete on migration_exports, migration_imports from hms_app;

-- Creates the new family for an import, as the owner (the app role cannot insert into families), inside the caller's own transaction so that a failure
-- later in the import removes it again. Refuses an unverified user, the per-user family limit, and a package family already imported.
create function migration_create_family(uid uuid, fname text, pkg uuid, src uuid, max_families int) returns uuid
  language plpgsql security definer set search_path = public as $$
declare fid uuid := gen_random_uuid();
begin
  perform pg_advisory_xact_lock(hashtext('family:' || uid::text));
  if not exists (select 1 from users where id = uid and email_verified_at is not null) then raise exception 'not verified'; end if;
  if (select count(*) from families where created_by = uid) >= max_families then raise exception 'family limit'; end if;
  if exists (select 1 from migration_imports where package_id = pkg and source_family_id = src) then raise exception 'already imported'; end if;
  insert into families (id, name, created_by, source_package_id, source_family_id) values (fid, left(btrim(fname), 80), uid, pkg, src);
  insert into migration_imports (package_id, source_family_id, user_id, new_family_id) values (pkg, src, uid, fid);
  return fid;
end $$;
revoke all on function migration_create_family(uuid, text, uuid, uuid, int) from public;
grant execute on function migration_create_family(uuid, text, uuid, uuid, int) to hms_app;

-- True only inside the transaction that created a migrated family (created_at is the transaction start time).
create function in_migration(fid uuid) returns boolean language sql stable
  as $$ select exists (select 1 from families f where f.id = fid and f.source_package_id is not null and f.created_at = now()) $$;

create or replace function trg_budget_alloc_frozen() returns trigger language plpgsql as $$
declare this_month date := date_trunc('month', now() at time zone 'Asia/Kolkata')::date;
begin
  if in_migration(coalesce(new.family_id, old.family_id)) then return coalesce(new, old); end if;
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.effective_month < this_month) or (tg_op <> 'DELETE' and new.effective_month < this_month) then
    raise exception 'budget amounts are never deleted, and a past month cannot be added or changed; use this month or a later one';
  end if;
  return coalesce(new, old);
end $$;

create or replace function trg_budget_period_cancel() returns trigger language plpgsql as $$
declare this_month date := date_trunc('month', now() at time zone 'Asia/Kolkata')::date;
begin
  if in_migration(new.family_id) then return new; end if;
  if tg_op = 'INSERT' then
    if new.cancelled_at is not null then raise exception 'a budget period cannot be created cancelled'; end if;
  elsif old.cancelled_at is not null then
    raise exception 'a cancelled budget period does not change';
  elsif new.cancelled_at is not null and (old.start_month <= this_month or old.end_month is not null) then
    raise exception 'only a budget that has not started can be cancelled';
  end if;
  return new;
end $$;
