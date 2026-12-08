# Phase 3 handover: insurance policies and premiums (CR-09)

## 1. Status

Built and tested locally, committed in `2463392` with Phase 2. **Not pushed, not deployed, no production migration.** Plan: `docs/PHASES_2_TO_5_PLAN.md` section 5, decisions 12 to 16 and 18 to 19, approved as recommended.

## 2. Acceptance matrix (`test/phase3_insurance.test.ts`)

| ID | Requirement | Status |
|---|---|---|
| P3-01 | A health and a term premium are each one expense, debited once; next due date moves on | Tested |
| P3-02 | A savings-type policy cannot be paid until its protection/savings split is documented; then protection is an expense and savings an investment, adding up exactly | Tested |
| P3-03 | A premium is recorded once even for three simultaneous taps; voiding either half voids both and releases the due date | Tested |
| P3-04 | A reminder is created only on request, is private, and never touches the ledger | Tested |
| P3-05 | An edit keeps payment history, writes who changed what, refuses a stale edit, cannot change type or frequency | Tested |
| P3-06 | Recurring premiums are annualized, single premiums listed apart, inactive policies leave the commitment | Tested |
| P3-07 | A claim and a maturity receipt each need an explicit kind and confirmation, and land in different places | Tested |
| P3-08 | An insured member sees the summary only; others see nothing; changes need the owner; other families see nothing | Tested |
| P3-09 | Category totals and per-account breakdown follow premiums through voids and backdated dates | Tested |
| P3-10 | Notes escaped; documents checked by real type and size, stored under random names, open only for the owner | Tested |

## 3. What changed

**Migration 021:** `insurance_policies`, `insurance_policy_members`, `insurance_payments`, `insurance_receipts`, `insurance_documents`; audit kind `insurance`. **Code:** `src/insurance.ts` (new); routes `/insurance`, `/insurance/new`, `/insurance/:id`, `/insurance/:id/edit`, `/insurance/:id/docs`, `/insurance/:id/docs/:doc`; budget and summary reuse the existing expense and investment treatment, so no new budget rule. Claims are excluded from budget income coverage (decision 19). Documents: PDF, JPEG or PNG up to 5 MB, owner only.

## 4. Rollback

`docs/PHASE_3_ROLLBACK.sql` (owner role, refuses while premium payments or receipts exist). Tested together with the Phase 2 migration test.

## 5. Deviations and limitations

None from the plan. No partial premium payments (decision 15). Maturity and claim amounts are recorded as entered, not predicted.

## 6. Not run

Screenshots at 320 to 1280 px, keyboard and 200% zoom, contrast, a real device, Safari, a screen reader, a Node 24 run, a production migration, a virus scan of uploaded documents (type and size are checked, content is not scanned).
