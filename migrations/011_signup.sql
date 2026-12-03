-- Families, build step 3 (docs/DATA_MODEL.md 9.6 and 9.10): open sign-up with email verification, create a family,
-- 10-minute one-time links, email limits. No data is deleted except a family with no members and no accounts (the
-- empty one step 1 made on a brand new install), which would only be in the way.

-- The starter category list, kept as plain reference data (not family data) so "create a family" can copy it.
create table starter_categories (type text not null, name text not null, icon text, primary key (type, name));
insert into starter_categories
  select distinct type, name, icon from categories where family_id = (select id from families order by created_at, id limit 1);

update families f set created_by = (select m.user_id from members m where m.family_id = f.id and m.is_admin and m.user_id is not null)
 where created_by is null;

create temp table empty_families on commit drop as
  select id from families f where not exists (select 1 from members m where m.family_id = f.id) and not exists (select 1 from accounts a where a.family_id = f.id);
update users set last_family_id = null where last_family_id in (select id from empty_families);
delete from sessions where family_id in (select id from empty_families);
delete from categories where family_id in (select id from empty_families);
delete from families where id in (select id from empty_families);

-- A person who has verified their email but is in no family yet still has a session.
alter table sessions alter column family_id drop not null;

-- Same shape as password_resets. Only the newest unused link works; using it sets used_at.
create table email_verifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
-- One row per email sent, only to count against the hourly and daily caps. No message text. Purged after 30 days.
create table email_log (
  id bigserial primary key,
  to_email text not null,
  kind text not null,
  sent_at timestamptz not null default now()
);
create index email_log_sent_at on email_log (sent_at);
alter table invites add column created_at timestamptz not null default now(); -- for the 60-second wait

-- Creating a family is one all-or-nothing step, run as the owner because the new family does not exist yet for the lock.
create function create_family(uid uuid, fname text, mname text, max_families int) returns uuid
  language plpgsql security definer set search_path = public as $$
declare fid uuid := gen_random_uuid(); mid uuid;
begin
  perform pg_advisory_xact_lock(hashtext('family:' || uid::text));
  if not exists (select 1 from users where id = uid and email_verified_at is not null) then raise exception 'not verified'; end if;
  if (select count(*) from families where created_by = uid) >= max_families then raise exception 'family limit'; end if;
  insert into families (id, name, created_by) values (fid, fname, uid);
  insert into members (family_id, name, user_id, is_admin) values (fid, mname, uid, true) returning id into mid;
  insert into accounts (family_id, name, kind, member_id, opening_date)
    values (fid, mname || ' wallet', 'wallet', mid, (now() at time zone 'Asia/Kolkata')::date);
  insert into categories (family_id, type, name, icon) select fid, type, name, icon from starter_categories;
  update users set last_family_id = fid where id = uid;
  return fid;
end $$;

-- After a person verifies their email: any open invite sent to that same address now belongs to them.
create function link_pending(uid uuid) returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select i.id iid, i.member_id from invites i join users u on u.id = uid and u.email = lower(i.email)
             join members m on m.id = i.member_id
            where i.accepted_at is null and i.expires_at > now() and m.user_id is null loop
    update members set user_id = uid where id = r.member_id;
    update invites set accepted_at = now() where id = r.iid;
  end loop;
  update users set last_family_id = coalesce(last_family_id, (select family_id from members where user_id = uid and active limit 1)) where id = uid;
end $$;
revoke all on function create_family(uuid, text, text, int), link_pending(uuid) from public;
grant execute on function create_family(uuid, text, text, int), link_pending(uuid) to hms_app;
