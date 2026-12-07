# Budget V1.1 acceptance checklist (AT-01 to AT-40)

Separate from the finalized V1 checklist. A = automated test in `test/budget_accounts.test.ts` (unless named otherwise), B = scripted browser check (`docs/screenshots-budget-v1-1/`), M = manual, still to do.

**Updated 06/12/2026 (final hardening, branch `budget-v1-1-hardening`).** New tests are in `test/budget_v1_1_hardening.test.ts` (H = those tests, T1..T8); screenshots and browser checks are the current set `docs/screenshots-budget-v1-1-hardening/final/` (the 04/12 set in `docs/screenshots-budget-v1-1/` is superseded). Full suite 253 of 253, typecheck clean. AT ids map to the spec's AC01..AC30 in `docs/BUDGET_V1_1_HANDOVER.md`.

| AT | Status | Evidence |
|---|---|---|
| 01 admin selects all eligible accounts | Pass | A "owner page" and "who may analyze" |
| 02 member authorized only | Pass | A "member sees only accounts she may analyze" |
| 03 multiple accounts | Pass | A owner page (HDFC + SBI) |
| 04 utilization correct | Pass | A spec example 6,000 of the family's 12,000 used = 50% (follow-up `45284f9`; earlier wording "40% of 15,000" is superseded) |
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
| 27 backdated updates | Pass | H T2 backdated and voided entries move account rows, family figures and carry together; a backdate before the budget starts changes nothing |
| 28 zero budget no invalid percent | Pass | A (Rent zero budget, Medical unbudgeted) |
| 29 empty and zero spending | Pass | A, B (selection empty cases through the selection rules; zero-spend account in summary) |
| 30 Home unchanged | Pass | A identical output |
| 31 carry unchanged | Pass | V1 tests (all pass) |
| 32 coverage unchanged | Pass | V1 tests |
| 33 setup unchanged | Pass | V1 tests; one wording assertion updated (handover 19.3) |
| 34 V1 regression tests | Pass | All V1 tests still pass (2 assertions adjusted, approved D4); full suite 253 of 253 |
| 35 responsive layouts | Partial | B on the latest code: 22 states x 7 widths, 0 overflow, 0 small targets, content clear of the bottom bar. **M**: real devices, Safari/WebKit (not tested) |
| 36 accessibility | Partial | B: contrast measured (text lowest 4.51:1, graphics lowest 3.53:1), 200% zoom, keyboard, JavaScript off. H2 (focus under the sticky bottom bar) fixed and re-checked: 0 stops under the bar at 320, 390 and 1280 wide. **M**: screen reader (not tested) |
| 37 performance | Pass | A query count does not grow with accounts or categories; timing test on 100,000 counted entries (follow-up) |
| 38 no unauthorized data in HTML | Pass | A |
| 39 return keeps context | Pass | A (back link), B (selection kept) |
| 40 owner approval | **Pending** | M. Reconciliation on staging also pending approval |
