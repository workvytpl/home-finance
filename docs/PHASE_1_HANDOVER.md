# Phase 1 handover: loan and investment editing, list and notes

## 1. Executive status

Phase 1 (CR-01, 02, 03, 07, 08) is built and tested locally. **Nothing is pushed, deployed or migrated on production.** Migration 018 exists but has only been run on throw-away test databases and on the local Docker dev database (see 9). All 12 acceptance items P1-01 to P1-12 have a passing automated test. Owner functional and visual acceptance, a staging run, real-device and screen-reader checks are still pending.

| | |
|---|---|
| Starting SHA | `368437ad66c4f86deebe3dc6d16519923c371207` (`main` = `origin/main`, includes Budget V1.1 hardening `d0a2886`) |
| Branch | `claude/project-thread-ur6gfd` (local, one commit on top of the starting SHA; the final SHA is in the report message because a file cannot hold its own commit id) |
| Plan and approvals | `docs/PHASE_1_PLAN.md`. The owner approved all 11 decisions as recommended ("i agree with all") |
| Push / deploy | Not pushed. Not deployed. No production migration |

## 2. Requirement and acceptance matrix

| ID | Requirement | Status | Evidence (test in `test/phase1_edit.test.ts` unless noted) |
|---|---|---|---|
| CR-01 / P1-01 | Owner edits allowed loan fields | Implemented, tested | "P1-01 and P1-10 ..." |
| CR-01 / P1-02 | Non-owner and cross-family refused | Implemented, tested | "P1-02 a member, a view-only member and another family ..." and "P1-02 ... CSRF" |
| CR-01 / P1-03 | Restricted fields unchangeable by crafted POST | Implemented, tested | "P1-03 ..." |
| CR-02 / P1-04 | Blank end date round-trips | Implemented, tested | "P1-04 ..." |
| CR-01 / P1-05 | Invalid dates rejected with actionable text | Implemented, tested | "P1-05 ..." |
| CR-03 / P1-06 | List filters and separate totals reconcile | Implemented, tested | "P1-06 ..." (totals compared with an independent SQL sum) |
| CR-07 / P1-07 | Investment fields persist | Implemented, tested | "P1-07 and P1-10 ..." |
| CR-07 / P1-08 | Restricted investment edits rejected | Implemented, tested | "P1-08 ..." |
| CR-08 / P1-09 | Notes visible, escaped, hidden from unauthorised | Implemented, tested | "P1-09 ..." |
| P1-10 | Metadata edits preserve ledger | Implemented, tested | balances, entry count, ledger sum and voids compared before and after, in the P1-01 and P1-07 tests |
| P1-11 | Category changes reconcile budget and carry | Implemented, tested | two tests "P1-11 ..." (loan and investment), four budget exception counts all 0 |
| P1-12 | Audit and stale-edit protection | Implemented, tested | "P1-12 ..." including two simultaneous saves (exactly one wins) |
| Migration | 018 keeps data, backup guard, rollback | Tested | `test/phase1_migration.test.ts` |

Deviations: none from the approved plan. One addition: the inline "Save category" form on the loan page was removed so the category is changed in one place (Edit loan) with the preview and Confirm. The route `/loans/:id/category` still exists and uses the same preview and Confirm.

## 3. What changed

**Schema (migration `018_loan_investment_edit.sql`, approved):** `loans.end_date` nullable; `loans.updated_at`; `investments` institution, start_date, maturity_date, expected_return_bp, maturity_paise, reference, category_id (+ generated category_type), updated_at; new insert-only table `record_audit` with row-level security. No dependency added.

**Routes:** new `GET/POST /loans/:id/edit`, `GET/POST /investments/:id/edit`. Changed: `GET /loans` (filter `?show=owe|owed|all`), loan and investment detail and new pages, `POST /loans` and `POST /investments` (new optional fields), `POST /loans/:id/category` (now preview and Confirm).

**Files:** new `src/record_edit.ts`, `migrations/018_loan_investment_edit.sql`, `docs/PHASE_1_ROLLBACK.sql`, `test/phase1_edit.test.ts`, `test/phase1_migration.test.ts`, `docs/screenshots-phase-1/`. Changed `src/loans.ts`, `src/investments.ts`, `src/budgets.ts` (exports `change`, `audit`; `CAT_EXPR` now honours an investment's category), `src/budget_accounts.ts` and `src/entries.ts` (join `investments` for that expression), `src/budget_screens.ts` and the Add entry script (the budget hint follows the investment's category), `src/ui_css.ts` (textarea, notes, label wrap, date focus). Existing tests edited: `test/budget_screens.test.ts` (the loan category flow now needs the form version) and `test/budget_phase5.test.ts` (the loan filter tabs are not menu links).

**Shared UI changes (verified on unrelated pages through the full existing suite and the screenshots, not through a visual review of every other page):** labels wrap when narrow (`.ui2 .f>label`), date inputs show a focus outline, textarea style.

## 4. Financial rules and reconciliation

- No edit writes a transaction or ledger row. Balances, entries and voids are compared before and after every metadata edit in the tests.
- Loan totals shown: still owe = sum over open loans taken of (total - repaid before the app - non-voided repayments); still owed to you = the same over loans given. Never netted. Checked against an independent SQL sum.
- Budget: a loan repayment counts under the loan's category (unchanged rule). An investment put-in counts under the investment's category when set, otherwise under its own entry category (new, approved). Moving a category moves exactly the previewed amount; carry follows (tested for this month and the next). `scripts/budget_reconcile.sql` returns 0, 0, 0, 0 before and after.

## 5. Security and permissions

Owner-only on the server for both edit forms, both posts and the category post; members, view-only members and another family's owner are refused or get a not-found page (row-level security). CSRF: posts without the form token or from another origin get 403. Stale or missing form version: refused. `record_audit` cannot be updated or deleted by the app role and is invisible to other families. Notes are escaped; the notes block is hidden from people who cannot manage the record.

## 6. Tests

| | |
|---|---|
| Commands | `npm run typecheck` and `npm test` (`node --test --test-concurrency=1`) |
| Runtime | Node v24.23.0 in the `homefinance-app-1` container (the production image is `node:24-alpine`). This Mac has Node 26.7, which was not used |
| Baseline on the starting SHA | 251 pass, 2 fail (254 tests in all, 3 not run) because the test container lacked the font package and `scripts/`. I copied those two existing folders into the container (container only, no repo change) and the baseline files then passed |
| Final | **268 pass, 0 fail**, typecheck clean. 254 existing plus 14 new (13 in `phase1_edit.test.ts`, 1 in `phase1_migration.test.ts`) |
| Failures or flakes | None in the final run. During development: one real bug (SQL alias `month`) and test fixture mistakes, all fixed and re-run |
| Not run | Production-like data, staging, concurrent load beyond two simultaneous saves |

## 7. UI evidence (`docs/screenshots-phase-1/final/`, synthetic data)

140 screenshots: 20 screens at 320, 360, 390, 414, 768, 1024 and 1280 px (`NN-name-WIDTH.png`), with `browser-checks.json`. Tools: `seed-and-serve.ts`, `shots.mjs`, `checks.mjs`, `measure.mjs`.

| Check | Result |
|---|---|
| Horizontal overflow | None in 140 shots |
| Last content above the bottom navigation | Yes in 140 of 140 |
| Touch targets below 44 px | None |
| Text contrast (measured, AA 4.5:1, 3:1 for large text) | 0 failures. Lowest non-logo text 4.51:1 ("No notes added."). The lowest overall, 3.5:1, is the green "Pay" in the logo (large text, existing brand) |
| Graphics and field borders | Lowest 3.78:1 (needs 3:1) |
| Keyboard (Tab through loan edit, investment edit, new loan at 320x800, 320x480, 390x800, 1280x800) | Every stop has a visible outline; focus under the bottom bar: 0, except one stop |
| JavaScript off (real browser) | Edit saves; category change shows the preview then Confirm applies; a stale page is refused and its change is not applied |
| 200% zoom (320, 390, 768, 1280) and 400% at 1280, 5 pages each | No horizontal overflow in 25 of 25 |

Fixed during the checks: labels with "(optional)" overflowed at 160 px; date fields showed no focus outline; the notes box was partly under the bottom bar. **Known remaining:** at 320x480 (a very short screen) the investment Notes box is partly under the bottom bar when focused (44 px of it); the page can be scrolled. This is the existing browser behaviour for a tall field already inside the window and was not fixed.

Not done: real devices, Safari, screen readers, a human visual review. Automated checks alone do not show full accessibility.

## 8. Migration, backup and rollback

1. Take and verify a backup (`scripts/backup-db.sh`), restore it into an isolated database, run 018 there and compare counts. 2. Run 018 on staging first with `HMS_MIGRATE_CONFIRMED=yes` (the file refuses to run on a database with data otherwise; this is tested). 3. Rollback: `docs/PHASE_1_ROLLBACK.sql` as the database owner. It refuses if any loan has no end date, because the old schema requires one: give those loans a date first. It drops the edit history and the new investment details. Tested: migrate, roll back, migrate again, data unchanged.

## 9. Things to know

- **Local dev database changed:** the running Docker dev app (`homefinance-app-1`, port 3000) restarted when I edited source and applied 018 to its local `hms` database, because that container sets `HMS_MIGRATE_CONFIRMED=yes`. That database holds local development data only; the change is additive. It is not production. To undo it run the rollback file against that database.
- I added files to the old test container (font package, `scripts/`, the rollback file under `docs/`) so the existing tests could run. This does not change the repository.
- `docs/PHASE_1_PLAN.md` is the approved plan.

## 10. Known limitations and outstanding decisions

Notes visibility: members who see a loan only through View access on a paying account do not see its notes (decision 5). The member of a family who created a loan can still close and reopen it and record entries, as before; only the new edit is owner-only. Entry form: the budget hint now follows the investment's category. Phase 2 will need to decide how a loan's category and interest split interact.

## 11. Readiness

Staging: ready after owner review, backup and rollback rehearsal. Production: not ready, needs separate approval. Documentation updated: `docs/PRD.md`, `docs/DATA_MODEL.md` (section 11). `docs/PROJECT_HANDOVER.md` and `CLAUDE.md` not changed.
