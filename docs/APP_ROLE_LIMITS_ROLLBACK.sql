-- Undo migration 024 (gives hms_app back the wider access it had before). Run as the database owner, then:
-- delete from schema_migrations where name = '024_app_role_limits.sql';
grant select, insert, update, delete on users, password_resets, email_verifications, email_log, starter_categories to hms_app;
grant insert on migration_imports to hms_app;
