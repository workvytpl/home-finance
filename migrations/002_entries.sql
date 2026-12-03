-- Entries module: transactions + ledger, as in docs/DATA_MODEL.md.
-- Columns for later modules (subtype, receipt_path, investment_id, loan_id) and audit_log are added when those modules are built.
create table transactions (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('income', 'expense', 'transfer')),
  txn_date date not null,
  amount_paise bigint not null check (amount_paise > 0),
  category_id uuid references categories(id),
  member_id uuid not null references members(id),
  note text,
  client_id uuid not null unique,
  created_by uuid not null references members(id),
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references members(id),
  void_reason text
);
create index transactions_date on transactions (txn_date);

create table ledger_entries (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references transactions(id),
  account_id uuid not null references accounts(id),
  amount_paise bigint not null check (amount_paise <> 0)
);
create index ledger_account on ledger_entries (account_id);

-- The database itself refuses a transaction whose entries do not add up (checked at commit).
create function check_transaction(tid uuid) returns void language plpgsql as $$
declare t transactions%rowtype; n int; s bigint; d int; mx bigint; ctype text;
begin
  select * into t from transactions where id = tid;
  if not found then return; end if;
  select count(*), coalesce(sum(amount_paise), 0), count(distinct account_id), coalesce(max(amount_paise), 0)
    into n, s, d, mx from ledger_entries where transaction_id = tid;
  if t.type = 'income' and not (n = 1 and s = t.amount_paise) then
    raise exception 'income needs exactly one entry of +amount'; end if;
  if t.type = 'expense' and not (n = 1 and s = -t.amount_paise) then
    raise exception 'expense needs exactly one entry of -amount'; end if;
  if t.type = 'transfer' and not (n = 2 and s = 0 and d = 2 and mx = t.amount_paise) then
    raise exception 'transfer needs two entries on different accounts that add to zero'; end if;
  select type into ctype from categories where id = t.category_id;
  if t.type in ('income', 'expense') and ctype is distinct from t.type then
    raise exception 'category must be of type %', t.type; end if;
  if t.type = 'transfer' and t.category_id is not null then
    raise exception 'a transfer has no category'; end if;
end $$;

create function trg_txn() returns trigger language plpgsql as $$
begin perform check_transaction(new.id); return null; end $$;
create function trg_entry() returns trigger language plpgsql as $$
begin perform check_transaction(new.transaction_id); return null; end $$;

create constraint trigger txn_ok after insert on transactions
  deferrable initially deferred for each row execute function trg_txn();
create constraint trigger entry_ok after insert on ledger_entries
  deferrable initially deferred for each row execute function trg_entry();
