-- VTT-26 Phase 2b: a separate Credit Card account type (decision 3). Purchases are ordinary expenses from the card account, so the balance goes
-- negative (negative = money owed). Repayment is a transfer from a bank or cash account: it never counts in the budget (the purchase already did).
-- An optional limit and an optional payment due day (for a reminder). Nothing about cycles or statements.
alter table accounts drop constraint accounts_kind_check;
alter table accounts add constraint accounts_kind_check check (kind in ('bank', 'cash', 'wallet', 'credit', 'card'));
alter table accounts
  add column credit_limit_paise bigint check (credit_limit_paise > 0 and credit_limit_paise <= 10000000000000),
  add column due_day smallint check (due_day between 1 and 31),
  add column due_reminder_id uuid,
  add constraint accounts_due_reminder_fkey foreign key (family_id, due_reminder_id) references reminders (family_id, id),
  add constraint accounts_card_only check (kind = 'card' or (credit_limit_paise is null and due_day is null and due_reminder_id is null));
