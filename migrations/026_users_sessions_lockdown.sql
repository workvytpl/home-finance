-- Security fix M2 (VTT-8 / VTT-12; rest of audit item 8): hms_app could read every row of users (password_hash) and
-- sessions (token_hash) for every family, because these two tables have no family lock.
-- From now on hms_app cannot read password_hash at all, and cannot touch sessions directly. The few lookups the app
-- needs are small owner-run functions (the same pattern as login_family and find_invite), each with a fixed search_path
-- and EXECUTE for hms_app only. Column grants on users keep every other column working as before.
-- Rollback: docs/USERS_SESSIONS_LOCKDOWN_ROLLBACK.sql

revoke select on users from hms_app;
grant select (id, email, email_verified_at, last_family_id, phone, date_of_birth, created_at) on users to hms_app;
revoke all on sessions from hms_app;

-- Login: the one lookup that needs the password hash, by verified email address. Unknown or unverified: no row.
create function login_lookup(e text) returns table (id uuid, password_hash text, family_id uuid)
  language sql stable security definer set search_path = public, pg_temp as $$
  select u.id, u.password_hash, login_family(u.id) from users u where u.email = e and u.email_verified_at is not null $$;
-- Re-checking the current password of the signed-in person (change password, export, import).
create function password_hash_of(uid uuid) returns text
  language sql stable security definer set search_path = public, pg_temp as $$
  select password_hash from users where id = uid $$;

create function session_start(h text, uid uuid, fid uuid) returns void
  language sql volatile security definer set search_path = public, pg_temp as $$
  insert into sessions (token_hash, user_id, family_id, expires_at) values (h, uid, fid, now() + interval '30 days') $$;
create function session_lookup(h text) returns table (user_id uuid, family_id uuid)
  language sql stable security definer set search_path = public, pg_temp as $$
  select s.user_id, s.family_id from sessions s where s.token_hash = h and s.expires_at > now() $$;
create function session_set_family(h text, fid uuid) returns void
  language sql volatile security definer set search_path = public, pg_temp as $$
  update sessions set family_id = fid where token_hash = h $$;
create function session_end(h text) returns void
  language sql volatile security definer set search_path = public, pg_temp as $$
  delete from sessions where token_hash = h $$;
-- All of a person's sessions, or all except the current one (keep = its hash; null keeps none).
create function sessions_end_for(uid uuid, keep text default null) returns void
  language sql volatile security definer set search_path = public, pg_temp as $$
  delete from sessions where user_id = uid and (keep is null or token_hash <> keep) $$;

revoke all on function login_lookup(text), password_hash_of(uuid), session_start(text, uuid, uuid), session_lookup(text),
  session_set_family(text, uuid), session_end(text), sessions_end_for(uuid, text) from public;
grant execute on function login_lookup(text), password_hash_of(uuid), session_start(text, uuid, uuid), session_lookup(text),
  session_set_family(text, uuid), session_end(text), sessions_end_for(uuid, text) to hms_app;

-- Owned by hms_owner like every other function (see 025), so they run with the owner's access to users and sessions.
alter function login_lookup(text) owner to hms_owner;
alter function password_hash_of(uuid) owner to hms_owner;
alter function session_start(text, uuid, uuid) owner to hms_owner;
alter function session_lookup(text) owner to hms_owner;
alter function session_set_family(text, uuid) owner to hms_owner;
alter function session_end(text) owner to hms_owner;
alter function sessions_end_for(uuid, text) owner to hms_owner;
