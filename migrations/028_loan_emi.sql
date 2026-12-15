-- VTT-26 Phase 2a (decision A): an optional monthly EMI amount and due day on a loan taken, and a link to an ordinary reminder.
-- Nothing is posted from these fields; every repayment is still entered by hand.
alter table loans
  add column emi_paise bigint check (emi_paise > 0 and emi_paise <= 10000000000000),
  add column emi_day smallint check (emi_day between 1 and 31),
  add column emi_reminder_id uuid,
  add constraint loans_emi_reminder_fkey foreign key (family_id, emi_reminder_id) references reminders (family_id, id);
