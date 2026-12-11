-- Security audit item 8 (docs/SECURITY_AUDIT_2026-12-10.md): the app's own database user (hms_app) keeps only the access the code uses.
-- Only permissions change: no table, column or row changes. Family tables keep their row-level lock as before.
-- Rollback: docs/APP_ROLE_LIMITS_ROLLBACK.sql

-- Logins: the email address can never be changed by the app (so a bug cannot move someone's login to another address),
-- and only these columns can be written.
revoke update on users from hms_app;
grant update (password_hash, email_verified_at, last_family_id, phone, date_of_birth) on users to hms_app;
revoke insert on users from hms_app;
grant insert (email, password_hash, email_verified_at) on users to hms_app;

-- Link tables: rows are only marked used, never deleted or rewritten by the app (they go when the login goes).
revoke delete on password_resets, email_verifications from hms_app;
-- Email counting rows are only added, counted and purged.
revoke update on email_log from hms_app;
-- Only the owner-run functions use these.
revoke all on starter_categories from hms_app;
revoke insert on migration_imports from hms_app;
-- Nothing may be created in the database by the app.
revoke create on schema public from hms_app;
