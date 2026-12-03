-- Profile: optional phone and date of birth on a member; one-time password reset links (token stored hashed).
alter table members add column phone text, add column date_of_birth date;
create table password_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
