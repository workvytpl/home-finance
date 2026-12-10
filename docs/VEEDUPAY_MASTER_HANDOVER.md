# VeeduPay master development handover

Covers the VeeduPay Master Development Spec, all five phases, as built on `main`.
Final commit `8be51dd`. Automated tests: 332 passing. Written 08/12/2026. Synthetic data only.

Built from `PHASE_1_HANDOVER.md` to `PHASE_5_HANDOVER.md` and `PHASES_2_TO_5_PLAN.md`, checked against the repository (commit, migration files, rollback files).

## 1. Where things stand

| Item | State |
|---|---|
| Code | All five phases are on `main` (final `8be51dd`) |
| Production | Live at https://veedupay.vteamtech.in with test data only. Migrations 018 to 023 have been applied |
| Image pinning | The `APP_TAG` setting in Coolify pins the app image |
| Rollback target | Image tag `368437a` (the version before Phase 1). Set `APP_TAG=368437a` to go back. Database rollback scripts are in section 4 |
| Budget check | `scripts/budget_reconcile.sql` returns 0, 0, 0, 0 on production |
| Still to do | Remove `HMS_MIGRATE_CONFIRMED` in Coolify (section 9) |

## 2. Status per phase

| Phase | What was built | Change requests | Migration | Tests (own files) |
|---|---|---|---|---|
| 1 | Edit loans and investments (owner only), optional loan end date, loan list filter (owe / owed / all) with separate totals, investment details, notes on loans and investments, edit history | CR-01, 02, 03, 07, 08 | 018 | `phase1_edit`, `phase1_migration` (268 in total at this point) |
| 2 | Loan repayments split into principal and interest; credit-card and overdraft accounts ("facilities") with rates, interest estimate per period and confirmed charges | Loan interest, CC/OD (CR-04, CR-05) | 019, 020 | `phase2a_loans`, `phase2b_facility`, `phase2_migration` |
| 3 | Insurance policies, premiums, claims, maturity receipts, documents, optional reminder | CR-09 | 021 | `phase3_insurance` |
| 4 | Account statement export (CSV, XLSX, PDF) and bank statement import with preview, duplicate flags, transfer pairing, reversal | CR-06, CR-10 | 022 | `phase4_export_import`, `phase4_migration` |
| 5 | Move a whole family between installations as one encrypted `.vpmig` file | CR-11, 12, 13 | 023 | `phase5_migration`, `phase5_migration_sql` |

Commits: Phase 1 `267e860`; Phases 2 and 3 `2463392`; Phase 4 `c1ebd2d`; Phase 5 `11a9db8`; guard-test change `ffb5d81`; Docker fix `8be51dd`.
Note: this handover was first written without the spec file open. Checked against `VEEDUPAY_MASTER_DEVELOPMENT_SPEC.md` in the final hardening pass: Phase 2 is CR-04 and CR-05 (corrected above); the other CR numbers were right. See `VEEDUPAY_MASTER_FINAL_HARDENING_HANDOVER.md`.

### What each phase means for the owner
- **Phase 1:** On a loan or investment, "Edit" now changes the details. Money entries are never changed by an edit. Changing a loan's budget category shows a preview and needs Confirm.
- **Phase 2:** A repayment can carry interest. Interest on a loan you took is an expense. Interest on a loan you gave is income. A card or overdraft is a debt account; spending raises the amount used, paying lowers it. Interest is estimated, then you confirm the actual bank figure.
- **Phase 3:** Premiums are expenses. A savings-type policy needs a protection/savings split first: protection is an expense, savings is an investment. A claim or maturity amount needs an explicit kind and confirmation.
- **Phase 4:** Statements download per bank, cash or card account. Imports show a preview first and write nothing until you confirm. A whole import can be reversed.
- **Phase 5:** Owners export a family (or several) to one encrypted file and import it into another installation. The importer becomes the owner. No passwords or sessions travel in the file.

## 3. Migrations 018 to 023

All are additive, change no existing row, and refuse to run on a database with data unless `HMS_MIGRATE_CONFIRMED=yes` is set (backup guard).

| No. | File | Adds | Rollback script | Rollback refuses when |
|---|---|---|---|---|
| 018 | `018_loan_investment_edit.sql` | `loans.end_date` optional, `updated_at`; investment details; `record_audit` (insert-only) | `docs/PHASE_1_ROLLBACK.sql` | any loan has no end date (old schema needs one) |
| 019 | `019_loan_interest.sql` | `transactions.interest_paise`; updated `check_transaction` | `docs/PHASE_2_ROLLBACK.sql` (covers 019 and 020) | split repayments or credit accounts hold data |
| 020 | `020_credit_facility.sql` | account kind `credit`; facility, rate and charge tables | same file | same |
| 021 | `021_insurance.sql` | five insurance tables | `docs/PHASE_3_ROLLBACK.sql` | premium payments or receipts exist |
| 022 | `022_export_import.sql` | export audit, import batches, import rows, import mappings; nullable `import_batch_id`, `source_ref` | `docs/PHASE_4_ROLLBACK.sql` | imported transactions exist |
| 023 | `023_family_migration.sql` | `source_package_id`, `source_family_id`; migration export/import tables; two functions; budget guard triggers skip only while a migrated family is created | `docs/PHASE_5_ROLLBACK.sql` | a migrated family exists |

Rollbacks run as the database owner, each in one transaction, and were tested (migrate, roll back, migrate again, data unchanged). Roll back in reverse order: 5, 4, 3, 2, 1. Earlier: `docs/BUDGET_ROLLBACK.sql` (015 to 017).

## 4. Decisions made

| Decision | Result |
|---|---|
| Plan decisions (32 in `PHASES_2_TO_5_PLAN.md`) | Approved as recommended, except decision 17 |
| Phase 1 (11 decisions) | Approved as recommended |
| **Decision 17, credit-card repayment** | Follows the spec table, not the plan's recommendation: a CC/OD principal repayment **counts in the budget's Loan area**, not as an excluded transfer. A card purchase counts as an expense once; the card payment counts once in the Loan area; draws count nowhere. Both appear in different areas, so adding the budget's Loan and Expense areas shows the purchase twice. Dashboard expense totals do not. Proven by test P2-11 (Rs 11,000 expense, Rs 31,000 loan area, exceptions 0) |
| **Interest received** | Interest on a loan you gave is booked as **income** (category "Interest"), excluded from budget use and counted in income coverage. Interest paid on a loan you took is an expense ("Loan interest") |
| Insurance claims (D19) | Excluded from budget income coverage |
| **Guard-test exception** | Owner approved ("your choice") a narrow change to `test/scoping.test.ts`: `registerMigration` is the only `register*` allowed to use the raw database pool, because it works across families and re-checks ownership of every id. All other `register*` calls are still refused. `migration_exports` and `migration_imports` were added to the short list of installation-level tables without `family_id` (like `email_log`) in `scoping.test.ts` and `families.test.ts` |
| Investment budget category | An investment put-in counts under the investment's category when set, otherwise its entry category |
| Edit rules | Owner-only; restricted fields cannot be changed by crafted requests; stale edit forms are refused |

## 5. The four Phase 4 deviations

| Item | What was planned | What was built |
|---|---|---|
| Duplicate matching | not stated in detail | By account, date and signed amount (count-based). Description is not compared because banks reword it |
| Category per row | Every imported row needs a category | Only from a Category column in the file, or one bulk default chosen at preview |
| Export size | Streamed | Built in memory with a 100,000-row cap |
| Wallets | not stated | No statement link on wallets; only bank, cash and credit accounts |

Also a limit, not a deviation: XLSX import reads only the template and plain sheets (inline or shared strings; no formulas, no merged cells).

Other deviations noted elsewhere: Phase 1 removed the inline "Save category" form on the loan page (category now changes in Edit loan with preview and Confirm). Phase 5 added `COPY scripts` to the `Dockerfile` (the container needs `budget_reconcile.sql`), raised the form size limit for the whole app (512 kb, 12,000 parameters), and creates invitations without sending email.

## 6. What was tested

| Area | Result |
|---|---|
| Commands | `npm run typecheck`, `npm test` (`node --test --test-concurrency=1`) |
| Final suite on `main` | 332 pass, typecheck clean |
| Acceptance | P1-01 to P1-12, P2-01 to P2-14, P3-01 to P3-10, P4-01 to P4-15, P5-01 to P5-19, each with a passing automated test |
| Money logic | Balances, ledger sums, loan totals against independent SQL sums, exactly 328,767 paise worked example for card interest, backdating and voids |
| Security | Owner-only edits, cross-family refusal, CSRF on every new POST, escaped notes, file type and size checks, no passwords or sessions in a family package, tamper and wrong-passphrase refusal, size and zip-bomb limits |
| Budget | `budget_reconcile.sql` 0, 0, 0, 0 after every phase |
| Phase 1 screens | 140 screenshots at 7 widths, no overflow, no touch target under 44 px, contrast 0 failures, keyboard and 200%/400% zoom, JavaScript off |
| Production | Healthz OK, migrations applied, budget check 0 x 4 |

## 7. What was skipped

| Skipped | Applies to |
|---|---|
| Screenshots at 320, 360, 390, 414, 768, 1024, 1280 px, keyboard, 200% zoom and measured contrast | Phases 2, 3, 4, 5 (shared components were reused, but not visually checked) |
| Real iPhone and Android phones | All phases |
| Safari | All phases |
| Screen reader | All phases |
| Node 24 test run | Phases 2 to 5 (Phase 1 ran on Node 24 in a container; the Mac has Node 26.7) |
| Real bank statements of each Indian bank (only synthetic files) | Phase 4 |
| Opening XLSX and PDF in Excel, Numbers and a PDF reader | Phase 4 |
| Virus scan of uploaded insurance documents (type and size only) | Phase 3 |
| Real second installation, 200 MB package | Phase 5 (tested on one database, 5 MB package) |
| Short screen (320x480): investment Notes partly under bottom bar when focused (page scrolls) | Phase 1, known |
| Staging run | All phases (owner chose to test locally and go to production with test data) |

Automated checks alone do not show full accessibility.

## 8. Rules for future modules

- New tables with `family_id` must be added to `REGISTRY` (or `EXCLUDED`) in `src/migration.ts`, or test P5-18 fails.
- Package format 1 compatibility rules are in `docs/PHASE_5_HANDOVER.md` section 4.
- Passphrase for a family package cannot be recovered.

## 9. Open items

| Priority | Item | Who |
|---|---|---|
| Before real data | **Daily database backup** (the backup thread is still waiting for answers). Production holds test data only, so nothing is lost today | Owner |
| Now | Remove the `HMS_MIGRATE_CONFIRMED` setting in Coolify (it was needed once for 018 to 023) | Owner |
| Now | Smoke test of the new screens on production: loan edit, interest split, facilities, insurance, statement export and import, family migration | Owner |
| Soon | Real-device tests (iPhone, Android), Safari, screen reader | Owner |
| Soon | Node 24 test run of the full suite | Developer thread |
| Soon | Visual checks (7 widths, zoom, contrast) for Phases 2 to 5 | Developer thread |
| Later | Real bank statement tests; open exported XLSX and PDF in real apps | Owner |
| Later | Delete leftover old GitHub branches; commit `docs/BUDGET_V1_1_HANDOVER.md` copy at repo root is untracked (`git status` shows it) | Owner |

Earlier open items still apply: real-browser CSRF check on HTTPS and a receipt-photo persistence test (see `docs/PROJECT_HANDOVER.md`).

## 10. Rollback in short

1. App only: set `APP_TAG=368437a` in Coolify and redeploy. The database keeps the new columns and tables; the old app ignores them, but loans without an end date would fail the old schema if 018 is rolled back, so do not roll the database back without reading the script's refusal message.
2. Database: run the rollback scripts in reverse order (section 3) as the database owner. They refuse when data would be lost.
