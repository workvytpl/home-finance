-- Budget V1.1 reconciliation check. READ-ONLY: one select, changes nothing.
-- Account-wise utilization joins each counted entry to its ledger line. An entry with no line would be in the family figure but in no account.
-- Run per family (as the app role, or in a session where current_family() is set) or as the table owner for all families.
-- Every number in the result must be 0. Counting rule is the same as src/budgets.ts COUNTED (kept in step by test/budget_v1_1_checks.test.ts).
with c as (
  select t.id, t.amount_paise, count(e.id) lines, coalesce(sum(e.amount_paise), 0) ledger_paise
    from transactions t
    left join loans l on l.id = t.loan_id
    left join ledger_entries e on e.transaction_id = t.id and e.amount_paise < 0 -- the paying line (a repayment into a credit account also has a receiving line)
   where t.voided_at is null and (t.type = 'expense' or (t.type = 'investment' and t.subtype = 'put_in') or (t.type = 'loan' and t.subtype = 'repayment' and l.direction = 'taken')
     or (t.type = 'transfer' and exists (select 1 from ledger_entries ce join accounts ca on ca.id = ce.account_id where ce.transaction_id = t.id and ca.kind = 'credit' and ce.amount_paise > 0)))
   group by t.id, t.amount_paise
)
select count(*) filter (where lines = 0)                                  as counted_without_ledger_line,
       coalesce(sum(amount_paise) filter (where lines = 0), 0)::bigint    as paise_without_ledger_line,
       count(*) filter (where lines > 1)                                  as counted_with_several_lines,
       count(*) filter (where lines = 1 and ledger_paise <> -amount_paise) as counted_with_wrong_amount
  from c;
