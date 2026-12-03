-- Setup module tables, as in docs/DATA_MODEL.md. Money is bigint paise.
create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  password_hash text not null,
  email_verified_at timestamptz,
  created_at timestamptz not null default now()
);

create table members (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  is_admin boolean not null default false,
  user_id uuid unique references users(id),
  active boolean not null default true
);
-- exactly one admin
create unique index one_admin on members (is_admin) where is_admin;

create table invites (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email)),
  member_id uuid not null references members(id),
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  invited_by uuid not null references members(id)
);

create table sessions (
  token_hash text primary key,
  user_id uuid not null references users(id),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null check (kind in ('bank', 'cash', 'wallet')),
  member_id uuid references members(id),
  opening_balance_paise bigint not null default 0,
  opening_date date not null,
  status text not null default 'active' check (status in ('active', 'closed')),
  check ((kind = 'wallet') = (member_id is not null))
);
create unique index one_wallet_per_member on accounts (member_id) where kind = 'wallet';

create table account_access (
  member_id uuid not null references members(id),
  account_id uuid not null references accounts(id),
  role text not null check (role in ('view', 'add', 'add_own_edit')),
  primary key (member_id, account_id)
);

create table categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  type text not null check (type in ('income', 'expense', 'investment', 'loan')),
  active boolean not null default true,
  unique (type, name)
);

insert into categories (type, name) values
  ('income', 'Salary'), ('income', 'Interest'), ('income', 'Other income'),
  ('expense', 'Rent'), ('expense', 'Fuel'), ('expense', 'Tax'), ('expense', 'Groceries'),
  ('expense', 'Utilities'), ('expense', 'Medical'), ('expense', 'Other'),
  ('investment', 'Investment'), ('loan', 'Loan');
