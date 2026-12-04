# Budget V1.1 acceptance checklist (AT-01 to AT-40)

Separate from the finalized V1 checklist. A = automated test in `test/budget_accounts.test.ts` (unless named otherwise), B = scripted browser check (`docs/screenshots-budget-v1-1/`), M = manual, still to do.

| AT | Status | Evidence |
|---|---|---|
| 01 admin selects all eligible accounts | Pass | A "owner page" and "who may analyze" |
| 02 member authorized only | Pass | A "member sees only accounts she may analyze" |
| 03 multiple accounts | Pass | A owner page (HDFC + SBI) |
| 04 utilization correct | Pass | A spec example 6,000 of 15,000 = 40% |
| 05 contributions reconcile | Pass | A account rows equal V1 figures for every category and in total |
| 06 family utilization unchanged | Pass | A |
| 07 remaining unchanged (never 9,000) | Pass | A |
| 08 expense breakdown | Pass | A |
| 09 investment attribution | Pass | A (put-in from HDFC; take-out not counted) |
| 10 loan repayment attribution | Pass | A (from SBI; disbursement and loans given not counted) |
| 11 unbudgeted | Pass | A (Medical, Utilities, loan with no category) |
| 12 archived accounts | Pass | A, B |
| 13, 14, 15 modes | Pass | A |
| 16 persists after login | Pass | A (second login of the same person) |
| 17 persists across month and area | Pass | A, B |
| 18 isolated between users and families | Pass | A |
| 19 revoked respected immediately | Pass | A |
| 20 bad ids rejected | Pass | A |
| 21 cross-family blocked | Pass | A |
| 22 drill-down filters | Pass | A |
| 23 drill-down permissions | Pass | A |
| 24 summary reconciles | Pass | A |
| 25 summary covers three areas | Pass | A, B |
| 26 voided excluded | Pass | A |
| 27 backdated updates | Partial | Counted by transaction date through the same V1 rule (V1 tests cover backdating); no V1.1-specific test |
| 28 zero budget no invalid percent | Pass | A (Rent zero budget, Medical unbudgeted) |
| 29 empty and zero spending | Pass | A, B (selection empty cases through the selection rules; zero-spend account in summary) |
| 30 Home unchanged | Pass | A identical output |
| 31 carry unchanged | Pass | V1 tests (all pass) |
| 32 coverage unchanged | Pass | V1 tests |
| 33 setup unchanged | Pass | V1 tests; one wording assertion updated (handover 19.3) |
| 34 V1 regression tests | Pass | 221 of 221 still pass (2 assertions adjusted) |
| 35 responsive layouts | Partial | B at 7 widths, no overflow; **M**: real devices |
| 36 accessibility | Partial | B keyboard and focus; **M**: screen reader, measured contrast |
| 37 performance | Partial | A query count only; **M** or later: timing on a large month |
| 38 no unauthorized data in HTML | Pass | A |
| 39 return keeps context | Pass | A (back link), B (selection kept) |
| 40 owner approval | **Pending** | M |
