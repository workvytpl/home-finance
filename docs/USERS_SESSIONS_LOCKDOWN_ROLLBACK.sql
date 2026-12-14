-- Rollback for migrations/026_users_sessions_lockdown.sql (run as the owner role). Only permissions and helper
-- functions change; no data does. Deploy the previous app version first (or together), because the new app calls the functions.
revoke execute on function login_lookup(text), password_hash_of(uuid), session_start(text, uuid, uuid), session_lookup(text),
  session_set_family(text, uuid), session_end(text), sessions_end_for(uuid, text) from hms_app;
drop function login_lookup(text), password_hash_of(uuid), session_start(text, uuid, uuid), session_lookup(text),
  session_set_family(text, uuid), session_end(text), sessions_end_for(uuid, text);
grant select on users to hms_app;
grant select, insert, update, delete on sessions to hms_app;
delete from schema_migrations where name = '026_users_sessions_lockdown.sql';
