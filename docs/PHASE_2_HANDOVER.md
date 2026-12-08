# Phase 2 handover: loan interest split (2a) and credit-card / overdraft facilities (2b)

## 1. Status

Built and tested locally, committed in `2463392` together with Phase 3 (Phases 2-3 commit; starting point `267e860`, Phase 1). **Not pushed, not deployed, no production migration.** Migrations 019 and 020 have run only on throw-away test databases. Plan and approvals: `docs/PHASES_2_TO_5_PLAN.md` sections 3, 4 and 6, all 32 decisions approved as recommended **except decision 17** (see section 3).

## 2. Acceptance matrix

| ID | Requirement | Status | Test |
|---|---|---|---|
| P2-01 | Principal-only, interest-only and split repayments each move cash once; only principal reduces the loan; DB refuses interest with no category | Tested | `phase2a_loans` (2 tests) |
| P2-02 | Interest on a loan taken is an expense, on a loan given is income; loan money never is | Tested | `phase2a_loans` |
| P2-03 | Month-end overview uses each month's own end; voids and later loans left out | Tested | `phase2a_loans` |
| P2-04 | Legacy repayments (no interest) behave exactly as before; migrations 019 and 020 keep every loan and balance, refuse without a backup flag, roll back | Tested | `phase2a_loans`, `phase2_migration` |
| P2-05 | Opening use is a liability; draw and purchase raise it, repayment lowers it; none is income | Tested | `phase2b_facility` |
| P2-06 | Worked example is exactly 328,767 paise; basis 360/365/actual, leap years, credit balances | Tested | `phase2b_facility` |
| P2-07 | Monthly, quarterly and custom period boundaries; the estimate follows rate changes | Tested | `phase2b_facility` (2 tests) |
| P2-08 | Looking at estimates posts nothing | Tested | `phase2b_facility` |
| P2-09 | Confirming records the actual, freezes the estimate, shows variance, posts one expense | Tested | `phase2b_facility` |
| P2-10 | The same period cannot be confirmed twice, even simultaneously; a void releases it | Tested | `phase2b_facility` |
| P2-11 | **Decision 17 double-count check** (section 3) | Tested | `phase2b_facility` |
| P2-12 | A backdated entry and a void change the estimate; a confirmed charge never changes | Tested | `phase2b_facility` |
| P2-13 | Owner-only facilities; members cannot use the account; other families see nothing; forms and stale-edit check; interest refused outside a repayment | Tested | `phase2a_loans`, `phase2b_facility` |
| P2-14 | Home shows the facility on its own line and in the combined total; all other counts unchanged; budget counts principal in the loan area and interest as an expense; exceptions stay 0 | Tested | `phase2a_loans`, `phase2b_facility` |

## 3. Decision 17 and the double-counting risk

You approved decision 17 differently from the plan's recommendation: **a CC/OD principal repayment counts as a loan commitment in the budget, not as an excluded transfer.** Risk: the same money can then be counted twice, once as the purchase (an expense) when the card was swiped and again as the loan-area repayment when the card is paid.

How it is handled: a purchase on the card is an expense and counts once, in its own category. The card payment is a transfer from the bank to the facility account and is counted once in the loan area, on the facility's loan-type category. Draws are transfers and count nowhere. Interest charged to the facility is an expense, once.

Numeric proof (P2-11, synthetic): draw Rs 20,000 (excluded), purchase Rs 10,000, interest Rs 1,000 and one settling transfer of Rs 31,000. Result: expense rose by exactly Rs 11,000 (purchase plus interest, each once); the expense category rose by Rs 10,000; the interest category by Rs 1,000; the loan area by Rs 31,000; facility use returned to 0; all four budget exception counts 0.

**What the owner should know:** a month with a Rs 10,000 purchase later paid off shows Rs 10,000 under expenses *and* Rs 10,000 inside the Rs 31,000 under loan commitments. That is the approved reading ("repayment is a commitment"), and the two are in different areas that the budget never adds together. Dashboard expense totals stay at Rs 11,000. If you read a month by adding the budget's loan and expense areas, you will see the purchase twice. The facility's own page shows the draws, purchases and repayments in words so the cash story is clear.

## 4. What changed

- **Migration 019:** `transactions.interest_paise` (default 0, check, only on loan repayments); `check_transaction` updated so principal and interest add up to the ledger entry. **Migration 020:** account kind `credit`; tables `credit_facilities`, `credit_facility_rates`, `credit_facility_charges`; audit kind `facility`.
- **Code:** `src/facilities.ts` (new), `src/ledger.ts` (interest split rules), `src/loans.ts`, `src/budgets.ts`, `src/budget_accounts.ts`, `src/entries.ts`, `src/summary.ts`, `src/record_edit.ts`, `scripts/budget_reconcile.sql` (the check stays at 0 with the interest column), `src/views.ts` and `src/app.ts`. Routes: `/facilities`, `/facilities/new`, `/facilities/:id`, `/facilities/:id/edit`, `/facilities/:id/rate`, `/facilities/:id/charge`.
- Money is integer paise; interest is rounded half up once per period.

## 5. Rollback

`docs/PHASE_2_ROLLBACK.sql` (owner role, one transaction, refuses while split repayments or credit accounts hold data it would lose). Tested in P2-04.

## 6. Deviations and limitations

None from the approved plan beyond decision 17 itself. Limits: estimates assume the end-of-day balance on the transaction date; no automatic charge posting; no statement-date reminders unless the admin presses the optional button.

## 7. Not run

Screenshots at 320 to 1280 px, keyboard and 200% zoom, contrast, a real device, Safari, a screen reader, a Node 24 run, a production migration.
