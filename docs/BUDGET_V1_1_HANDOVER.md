# Budget Module V1.1: Account-wise Utilization. Handover

Written 04/12/2026. **Development complete for owner review (Gates 3 to 4). Owner acceptance (Gate 5): pending. Release (Gate 6): not started.** Nothing is pushed, merged or deployed. Plan: `docs/BUDGET_V1_1_PLAN.md` (approved 04/12/2026 with all four recommendations). The finalized Budget V1 records are unchanged.

Legend used throughout: **A** = automated test, **B** = scripted browser check (Chrome driven by Playwright against seeded synthetic data), **M** = manual, not yet done (owner), **C** = computed from the code or colour values, not measured on a device.

## 1. Executive summary

The Budget page has an account selector (All accounts, My accounts, Custom), a collapsed account-wise summary across all three areas, a "Selected accounts" line and a collapsed "By account" list under each category, and drill-down into the existing Entries page. Family figures come from the unchanged V1 calculation. 234 of 234 tests pass (221 existing + 13 new), typecheck clean. Four deviations from the plan or spec are listed in section 19 and need your decision.

## 2. Branch and commits (local only)

| Item | Value |
|---|---|
| Branches | `budget-v1-1-plan` (from `budget-final` `dc3ffea`), `budget-v1-1-build` (from the plan branch) |
| Commits on build | `06d6219` shared rule, per-account query, selection rules, Entries filters; `4fda387` screens, migration 017, tests; final commit: tip of `budget-v1-1-build` (docs, wording, screenshots, evidence), see `git log` |
| Base | `budget-final`, which contains the finished UI redesign. It does not contain the later Coolify deployment merge (`ready-for-main`); merging the two is a separate release step |

## 3. Requirements BA-01 to BA-18

| ID | Status | Where | Evidence |
|---|---|---|---|
| BA-01 | Implemented | `budgetMonth` untouched | A: family figures identical before and after selection |
| BA-02 | Implemented | selector `src/budget_screens.ts` | A, B |
| BA-03 | Implemented | `analyzable()` owner = all | A (who may analyze) |
| BA-04 | Implemented | member: own wallet + View | A, B (restricted member) |
| BA-05 | Implemented | "Selected accounts" + "By account" | A, B |
| BA-06 | Implemented | family lines unchanged | A |
| BA-07 | Implemented | three areas | A (spec examples) |
| BA-08 | Implemented | bank, cash, wallet (the only kinds that exist) | A |
| BA-09 | Implemented | closed accounts with counted spending listed as Closed | A, B |
| BA-10 | Implemented | existing `/budgets` page | B |
| BA-11 | Implemented | `/entries?budget=...&category=...&account=...` | A |
| BA-12 | Implemented | three modes | A |
| BA-13 | Implemented | `members.budget_view` | A |
| BA-14 | Implemented | saved on the server, address keeps month and area | A, B |
| BA-15 | Implemented | unbudgeted categories included | A |
| BA-16 | Implemented | collapsible summary, all three areas | A, B |
| BA-17 | Implemented | `homeBudget` untouched | A (identical output) |
| BA-18 | Implemented | V1 tests | A (all 221 pass; 2 assertions adjusted, section 19) |

## 4. Architecture

One counting rule. The V1 "what counts" conditions moved into two shared SQL texts (`COUNTED`, `CAT_EXPR` in `src/budgets.ts`). V1's query, the new per-account query and the Entries filter all use them. V1's query is otherwise unchanged. The per-account query (`budgetByAccount`, `src/budget_accounts.ts`) joins the single ledger line of each counted entry, reads one month, and receives only account ids the person may analyze. No second calculation engine, no stored totals.

## 5. Files

New: `src/budget_accounts.ts`, `migrations/017_budget_view.sql`, `test/budget_accounts.test.ts`, `docs/BUDGET_V1_1_PLAN.md`, `docs/BUDGET_V1_1_ACCEPTANCE.md`, `docs/BUDGET_V1_1_HANDOVER.md`, `docs/screenshots-budget-v1-1/` (seed, script, screenshots, logs).
Modified: `src/budgets.ts` (shared rule only), `src/budget_screens.ts`, `src/entries.ts`, `src/ui_css.ts`, `test/budget_screens.test.ts` (two assertions, section 19), `CLAUDE.md` (approved wording), `docs/PRD.md` (4E), `docs/DATA_MODEL.md`, `docs/PROJECT_HANDOVER.md`, `docs/BUDGET_MODULE_HANDOVER.md` (one pointer), `docs/BUDGET_RELEASE_AND_ROLLBACK.md` (addendum).

## 6. Database

Migration 017: `alter table members add column budget_view jsonb;`. Nullable, no existing row changes, covered by the existing members row-level security. Rollback: `alter table members drop column budget_view;`. Applied only to throw-away test databases.

## 7. Calculation method

Selected utilization = sum of the selected, allowed accounts' rows. Percent (follow-up change, spec section on category rules) = `pctBp(selected used, family used)`, the selected accounts' share of the family's spending in that category (6,000 of 12,000 = 50%). Shown only for budgeted categories with a budget above zero and family spending above zero; unbudgeted and zero-budget categories still show no percentage (kept so the V1 zero-budget assertion is not weakened). The earlier version divided by the family budget (6,000 of 15,000 = 40%), which did not match the spec example. Remaining, family utilization and carry come only from `budgetMonth`. Integer paise only.

## 8. Permission enforcement (server side)

| Access | Analyze | In selector / page HTML |
|---|---|---|
| Owner | every account incl. closed with spending | yes |
| Own wallet | yes | yes |
| View | yes | yes |
| Add, Add-own-edit, none | no | names never sent |

Every account id from a form or saved value is validated against this set (`saveSelection`, `resolveSelection`). The page query receives only allowed ids. Evidence: A (member and Add-only pages searched for secret names and ids; foreign-family id refused; revoked access dropped at once). Note: every member has an own wallet, so an Add-only member sees only that wallet.

## 9. Drill-down

`/entries?month&account&budget=expense|investment|loan|all&category=<id|none>`. Same `COUNTED` rule, voided excluded, existing Entries visibility still applies, address values ignored if invalid. "Back to Budget" is built by the server from the validated month and area; the selection is saved, so it returns unchanged. Entries now says "Showing the latest 300" when a list is cut. Evidence: A.

## 10. Persistence

`members.budget_view` (option A of the plan). Default All accounts. Modes stored as words, so All and My follow account changes; Custom stores ids. Re-checked on every load. If every saved account is gone, All accounts is shown with a notice.

## 11. Edge cases

No eligible accounts, no selection, zero spending, closed accounts, revoked access, new accounts, family switch, month and area switch, zero and unbudgeted budgets, uncategorized loans, voided and backdated entries, excluded entry types: handled as planned in plan section 7 and covered by A except where marked in `docs/BUDGET_V1_1_ACCEPTANCE.md`. Carry-forward and historical loan category behaviour are V1 code paths and untouched (existing V1 tests).

## 12 to 16. Results (A)

| Check | Result |
|---|---|
| Acceptance AT-01 to AT-40 | see `docs/BUDGET_V1_1_ACCEPTANCE.md` |
| Full suite | **234 tests, 234 pass, 0 fail, 0 skipped** (log: `docs/screenshots-budget-v1-1/final/test-run-final.log`). V1 baseline before work: 221 of 221 |
| Typecheck | clean |
| Security and family isolation | automated: foreign-family account refused, other-family login sees nothing, no secret names or ids in HTML for member and Add-only member |
| Performance | query-count check (at most 4 queries, unchanged by 12 more accounts) plus the follow-up timing test, section 24 |

## 17. Responsive and accessibility

B (7 widths: 320, 360, 390, 414, 768, 1024, 1280; 16 states): no horizontal overflow in any of the 112 screenshots (`final/browser-checks.json`). Keyboard: Tab reaches the selector, a 2px solid focus outline shows, Enter opens it, Apply saves, Back from Entries returns with the choice kept. Touch targets: all labels, buttons, summaries and links are at least 44px high; the native checkbox and radio inputs are 22px inside 44px labels, as elsewhere in the app. 200% zoom: emulated with 160 and 195 CSS px wide screens; the page still scrolls sideways there because of the **existing app header** (account menu, 215px minimum, also on pages I did not change); my own content no longer adds overflow after a fix to the button row. **Not done:** contrast measured on rendered pixels (C only: segment colours are the existing navy, green and amber tokens, each above 3:1 against the bar track and with words and amounts beside them), screen reader test, real phone or tablet test, bottom-navigation overlap on a real device.

## 18. Screenshots

`docs/screenshots-budget-v1-1/final/`: budget-default, account-selector, mode-all, mode-mine, mode-custom-selector, summary-collapsed, summary-expanded, expense-breakdown, investment-breakdown, loan-breakdown, unbudgeted-breakdown, drill-down, restricted-member, add-access-only-member, archived-account-listed, empty-zero-spending, each at 320, 360, 390, 414, 768, 1024, 1280; plus zoom-200 at 320 and 390. In full-page screenshots the fixed bottom navigation appears in the middle of tall pages; this is how the browser captures a fixed bar, not a layout fault. Seed: `seed-and-serve.ts` (synthetic data).

## 19. Deviations and limits (owner decision needed)

1. **Area switch is not tabs.** V1 tests require all three areas to be on the page together, so the three areas stay stacked. The switch (Expenses, Investments, Loan repayments) chooses which area shows the account detail. The summary always covers all three areas.
2. **Select all and Clear are buttons that save**, not scripts: a V1 test requires budget pages to add no script. Select all = All accounts. Clear selection = forget the saved choice (back to All accounts). Ticking boxes does not switch the choice to Custom by itself; the panel says so.
3. **Two existing V1 assertions were adjusted, none removed:** (a) the Fuel row check `Over by ₹10.00 Rent` now allows the new "Selected accounts" line between the rows and still forbids any percentage; (b) the setup-page text check now matches the approved new "Who sees what" wording. Please review both in `test/budget_screens.test.ts`.
4. The category "By account" list shows only accounts with spending; zero-spending accounts appear in the summary with ₹0.
5. Summary is cards at every width (no desktop table).
6. No CSRF token on the new preference save (app-wide gap, `docs/SECURITY_TASK_CSRF.md`).
7. ~~Only a query-count performance test; no timing test.~~ Timing test added, section 24.

## 20. Outstanding

Owner functional and visual acceptance; the manual checks listed in section 17; merging with `ready-for-main` before release.

## 21. Deployment prerequisites

Backup, restore test, rollback rehearsal and migration 017 per `docs/BUDGET_RELEASE_AND_ROLLBACK.md`; CSRF task before public release; explicit owner approval.

## 22. Rollback

Roll the V1.1 code back first, then `alter table members drop column budget_view;`.

## 23. Owner approval checklist

See `docs/BUDGET_V1_1_ACCEPTANCE.md` (AT-40 and the manual items).

## 24. Follow-up changes (branch `budget-v1-1-followup`, from `45f4b5c`; local only, not pushed)

Full suite after these changes: **237 of 237 pass** (234 + 3 new), typecheck clean. Log: `docs/screenshots-budget-v1-1/final/test-run-followup.log`. Run in a throwaway Postgres 17 and Node 24 container, never against live data. No migration, dependency or schema change. No existing assertion weakened; six expected values changed to the spec's definition (list below).

| # | Change | Where | Evidence |
|---|---|---|---|
| 1 | Contribution percentage = selected used / family used. Wording now "N% of the family's spending in this category"; the bar's accessible label says "of family spending" | `src/budget_screens.ts` (`acctBlock`, `bar`) | `test/budget_accounts.test.ts`: the 4000 bp assertion is now 5000 (6,000 of 12,000). Changed expected values: 80% to 100%, 40% to 50%, 50% to 100% (investment), 75% to 100% (loan), 26.7% to 33.3% (Asha, 4,000 of 12,000), all with the new wording |
| 2 | A closed account is offered only if it has counted spending in the selected month (all-time only when no month is passed). Used by the page and by saving a selection | `analyzable(pool, actor, month?)` in `src/budget_accounts.ts` | new test "closed accounts follow the selected month". A saved choice naming an account that is not eligible in the viewed month is dropped for that view only; it is not rewritten, so it returns in a month where the account has spending |
| 3 | Read-only reconciliation: `scripts/budget_reconcile.sql` returns four counts, all of which must be 0 (counted entries without a ledger line, their paise, with several lines, with a wrong amount) | new script, new test | `test/budget_v1_1_checks.test.ts`: legacy-shaped synthetic data (2016 to 2021 dates, closed account, uncategorized loan, voided, take-out, loan given) gives 0/0/0/0. To prove it can fail, a deliberate line-less 40.00 expense is inserted (commit-time check switched off for that row only) and the script reports 1 and 4,000 paise, then the row is removed. **Not run on real staging or production data. Run it there before release** |
| 4 | Timing on a large synthetic month | same test file | below |

### Timing (100,000 counted expenses in one month, 60 accounts, 80 categories, 20 budgeted; Docker on a Mac, single run, warm)

| Step | Time |
|---|---|
| `budgetMonth` (family figures) | 158 ms |
| `analyzable` | 3 ms |
| `budgetByAccount` (all 60 accounts, one grouped query) | 197 ms |
| `GET /budgets` full page, 5 runs | 376, 385, 388, 395, 453 ms; median 388 ms |
| Page size | about 1.5 MB of HTML |

Both totals equal the expected sum to the paisa. The test fails only above 3 s for the page or 2 s for a service call (regression guard, not a target).

Findings that need a decision, none acted on:
1. **Page size.** The collapsed "By account" lists put every account row of every category in the HTML (60 accounts x 80 categories gave 1.5 MB). Fine for a household; if a family could reach this size, the lists need a cap or on-demand loading.
2. **No index on `ledger_entries(transaction_id)`** (V1 core, not V1.1). The commit-time ledger check looks up lines by transaction, so inserting entries slows as the ledger grows (loading 100,000 rows with the check on did not finish in 7 minutes, so the test loads with the check switched off and re-enables it). Reads here are unaffected (hash join). An index would be a migration, so it needs your approval.
3. **Zero-budget categories** still show no percentage, although the spec's denominator is family used. Showing it would break the V1 assertion in `test/budget_screens.test.ts` ("never a percentage of the zero budget"). Say if you want it changed together with that assertion.

Still undecided and unchanged: area switch, Entries-page drill-down, Select all / Clear behaviour, and the two loosened V1 assertions (section 19).
