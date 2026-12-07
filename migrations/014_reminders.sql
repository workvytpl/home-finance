-- Reminders, build step 1 (docs/REMINDERS_PLAN.md section 4). Tables only: no existing table or row is changed.
-- Reminders never touch money (no link to transactions, ledger_entries or accounts).

create table reminders (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  created_by uuid not null,
  name text not null check (name = btrim(name) and char_length(name) between 1 and 80),
  amount_paise bigint check (amount_paise > 0 and amount_paise <= 10000000000000),
  frequency text not null check (frequency in ('once', 'weekly', 'monthly', 'quarterly', 'half_yearly', 'yearly', 'custom')),
  interval_n smallint not null default 1 check (interval_n between 1 and 365),
  interval_unit text check (interval_unit in ('day', 'week', 'month', 'year')),
  start_date date not null,
  day_of_month smallint not null check (day_of_month between 1 and 31),
  end_date date check (end_date >= start_date),
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  share_scope text not null default 'private' check (share_scope in ('private', 'all', 'selected')),
  all_permission text not null default 'view' check (all_permission in ('view', 'edit')),
  generated_through date not null, -- every due date up to here has been created or deliberately skipped
  client_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (family_id, id),
  unique (family_id, client_id),
  foreign key (family_id, created_by) references members (family_id, id),
  -- a preset and its interval must agree; custom is free; once has no unit
  check (case frequency
    when 'once' then interval_unit is null
    when 'weekly' then interval_unit = 'week' and interval_n = 1
    when 'monthly' then interval_unit = 'month' and interval_n = 1
    when 'quarterly' then interval_unit = 'month' and interval_n = 3
    when 'half_yearly' then interval_unit = 'month' and interval_n = 6
    when 'yearly' then interval_unit = 'year' and interval_n = 1
    else interval_unit is not null end)
);
create index reminders_topup on reminders (family_id, status, generated_through);

create table reminder_members (
  family_id uuid not null default current_family() references families(id),
  reminder_id uuid not null,
  member_id uuid not null,
  permission text not null check (permission in ('view', 'edit')),
  primary key (reminder_id, member_id),
  foreign key (family_id, reminder_id) references reminders (family_id, id),
  foreign key (family_id, member_id) references members (family_id, id)
);

create table reminder_occurrences (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  reminder_id uuid not null,
  due_date date not null,
  skipped_at timestamptz, -- set when pause / archive / schedule edit suppresses it; never deleted
  created_at timestamptz not null default now(),
  unique (family_id, id),
  unique (reminder_id, due_date), -- the duplicate rule
  foreign key (family_id, reminder_id) references reminders (family_id, id)
);
create index reminder_occurrences_due on reminder_occurrences (family_id, due_date);

create table reminder_notifications (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  occurrence_id uuid not null,
  member_id uuid not null,
  status text not null default 'pending' check (status in ('pending', 'completed', 'cleared', 'withdrawn')),
  acted_at timestamptz,
  unique (family_id, id),
  unique (occurrence_id, member_id),
  foreign key (family_id, occurrence_id) references reminder_occurrences (family_id, id),
  foreign key (family_id, member_id) references members (family_id, id),
  check (status = 'withdrawn' or (status = 'pending') = (acted_at is null))
);
create index reminder_notifications_pending on reminder_notifications (family_id, member_id, status) where status = 'pending';

-- Insert-only history. The code never updates or deletes these rows.
create table reminder_actions (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  notification_id uuid not null,
  action text not null check (action in ('completed', 'cleared', 'undone')),
  acted_at timestamptz not null default now(),
  foreign key (family_id, notification_id) references reminder_notifications (family_id, id)
);

do $$ declare t text; begin
  foreach t in array array['reminders', 'reminder_members', 'reminder_occurrences', 'reminder_notifications', 'reminder_actions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy family_lock on %I using (family_id = current_family()) with check (family_id = current_family())', t);
  end loop;
end $$;
