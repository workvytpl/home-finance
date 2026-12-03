# VeeduPay Budget Module V1: handover

Written 03/12/2026. **Owner review pending.** Nothing has been pushed, merged or deployed.

## 1. Executive summary

| Item | Value |
|---|---|
| Branch | `budget-final`, created from `ui-phase-11` (`18a3ecb`, the finished redesign). Local only. |
| Budget commits | `4d76a0c` plan, `e918086` phase 1, `dc099a5` phase 2, `f2e675a` phase 3, then the phase 4 commit (tip of the branch). Original branches `budget-plan`, `budget-phase-1/2/3` are untouched. |
| Conflicts moving onto the redesign | None. The four commits applied cleanly. |
| Scope | Optional family budget with three areas (expenses, investments, loan repayments), set per category, carry-forward per category, coverage against income, Home card, Budget page, owner setup, "budget left" on Add entry. |
| Requirement status | BUD-01 to BUD-16: 15 Implemented, 1 Partial (BUD-06, the one-month override UI, deferred as the spec allows). AT-01 to AT-26: 20 Implemented, 6 Partial (AT-12, AT-14, AT-23, AT-24, AT-25, AT-26), 0 Not implemented. Reasons are in the matrix. |
| Blockers | None. Two items wait for the owner: visual/functional review, and approval to merge the design instruction into `CLAUDE.md`. |
| Approvals on record | Plan and section 11 decisions ("approve plan"); schema 015 ("approve schema and start phase 1"); "start budget phase 2", "start budget phase 3", "start budget phase 4". Relayed by the coordinator, quoting the owner. |
| Tests | 209 of 209 pass, typecheck clean (section 6). |

## 2. Requirement matrix

Status: Implemented / Partial / Not implemented / Not applicable. "Test" is the exact test name (file in brackets). A requirement is never marked passed unless a test or measurement in this document shows it.

Files: `S` = `src/budgets.ts` (calculation and owner-only services), `P` = `src/budget_screens.ts` (routes and screens), `M` = `migrations/015_budgets.sql`.
Test files: `B` = `test/budgets.test.ts`, `Sc` = `test/budget_screens.test.ts`, `H` = `test/budget_home_add.test.ts`, `X` = `test/budget_hardening.test.ts`.

### BUD requirements

| ID | Status | Code path | Test | Notes |
|---|---|---|---|---|
| BUD-01 | Implemented | S `enableBudget`, `disableBudget`, `budgetStatus`; P `/budgets/settings`, `/budgets/disable` | AT-02/AT-15 lifecycle through the services (B); switching off: a confirmation first (Sc); AT-01 budget off (H) | Per family, owner only. |
| BUD-02 | Implemented | S `AREAS` = expense, investment, loan; M category type checks | AT-03/AT-05/AT-22 (X, asserts exactly three areas and that an income category is refused); before setup... lists no income categories (Sc) | No income area. |
| BUD-03 | Implemented | M has no account or member column on budget tables; S sums over all transactions | AT-17/AT-16 (B) | One family budget. |
| BUD-04 | Implemented | M unique (family, category, month); S `setAllocation` | database rules (B); input checks (B) | Category level; no per-loan or per-investment target. Loans carry the category (`loans.category_id`). |
| BUD-05 | Implemented | S allocations are versions with an effective month | AT-03/AT-05/AT-22 (X): earlier months keep their amount; AT-10 (B) | Past months frozen by DB trigger. |
| BUD-06 | **Partial** | Design only: a one-month row can be added to the versions table later without rebuilding | none | UI deferred as the spec allows; approved in plan section 11 #4. |
| BUD-07 | Implemented | S `owner()` guard on every write; P `needAdmin` | AT-02/AT-15 (B); before setup... 403s for a member on every setup route (Sc) | Direct POSTs by a member get 403. |
| BUD-08 | Implemented | S returns sums only; P never loads accounts or people | AT-17/AT-16 (B, inspects response HTML for account and person names); Home: coverage and the three areas (H) | |
| BUD-09 | Implemented | Add entry code only reads; never blocks | Add entry: budget left... never blocks saving (H); AT-11/AT-12 mapping (B) | |
| BUD-10 | Implemented | S unbudgeted lists per area; totals include them | the Budget page: ... not budgeted (Sc); AT-11/AT-12 mapping (B) | |
| BUD-11 | Implemented | S `carryOut` and per-category carry mode | AT-06/07/08 (B); pure rules (B) | Default reset. |
| BUD-12 | Implemented | Derived on demand, so nothing to recompute | AT-10 (B) | |
| BUD-13 | Implemented | P `homeBudget`, Budget page | Home: coverage and the three areas (H); the Budget page (Sc) | |
| BUD-14 | Implemented | S `coverage`, `monthIncome` | pure rules (B, includes the 50,000/120,000 examples); Home: coverage (H) | Percentages are display only. |
| BUD-15 | Implemented | S `enableIn` | AT-02/AT-15 (B); months outside the budget... (Sc) | This or next month; earlier entries in the start month count; nothing earlier is created. |
| BUD-16 | Implemented | None by design: no notification code | AT-03/AT-05/AT-22 (X): no reminder or notification rows created | On-screen text only. |

### AT acceptance matrix

| ID | Status | Test (file) | Notes |
|---|---|---|---|
| AT-01 | Implemented | AT-01: with the budget off, Home and Add entry carry no budget text (H); screenshot `home-budget-off` | |
| AT-02 | Implemented | AT-02/AT-15 lifecycle (B); months outside the budget (Sc) | |
| AT-03 | Implemented | AT-03/AT-05/AT-22 (X); input checks (B) | |
| AT-04 | Implemented | AT-04: year end, February in a leap year, months with no activity (B) | |
| AT-05 | Implemented | AT-03/AT-05/AT-22 (X); AT-10 (B) | Edit takes effect next month (approved). |
| AT-06 | Implemented | AT-06/07/08 (B) | |
| AT-07 | Implemented | AT-06/07/08 (B) | |
| AT-08 | Implemented | AT-06/07/08 (B) | |
| AT-09 | Implemented | AT-09 (B); pure rules (B); five years of history ... largest amounts (X) | |
| AT-10 | Implemented | AT-10 (B) | |
| AT-11 | Implemented | AT-11/AT-12 mapping (B); the Budget page (Sc) | |
| AT-12 | **Partial** | AT-11/AT-12 mapping (B): transfers, take-outs, loan money in, loans given, income excluded | Valuations, opening balances and reminders are excluded because the SQL reads only expense, put-in and loan repayment rows; no dedicated test asserts valuations or opening balances. |
| AT-13 | Implemented | pure rules (B); Home: coverage (H) | |
| AT-14 | **Partial** | AT-11/AT-12 mapping (B): borrowed money, take-out and lent-money repayment are not income | Voided income removal is in the SQL (`voided_at is null`) but no test voids an income entry. |
| AT-15 | Implemented | AT-02/AT-15 (B); before setup... (Sc) | |
| AT-16 | Implemented | AT-17/AT-16 (B) | Inspects HTML. JSON: the app has no JSON endpoints. |
| AT-17 | Implemented | AT-17/AT-16 (B); database rules (B); `test/scoping.test.ts` (new tables locked, seeded) | |
| AT-18 | Implemented | AT-18 (H); Home figures equal Budget page (H) | |
| AT-19 | Implemented | AT-19 (B); double submit of the same save (X) | Parallel saves and a stale form. |
| AT-20 | Implemented | AT-20 (B) | |
| AT-21 | Implemented | AT-21 (B); the hint line and the card never write money (H) | |
| AT-22 | Implemented | AT-03/AT-05/AT-22 (X); Add entry: ... never blocks saving (H) | |
| AT-23 | **Partial** | Screens reviewed in a real browser at 7 widths (section 4); screen tests (Sc, H) | Owner visual review pending. |
| AT-24 | **Partial** | Measured at 7 widths: no horizontal overflow, 44px targets, focus ring, contrast; hostile names and no-script checks (X) | Not run: 200% zoom, on-screen keyboard, real safe areas, screen reader, last-control-above-nav check. See section 7. |
| AT-25 | **Partial** | Full suite and typecheck pass (section 6); docs updated | `CLAUDE.md` merge waits for the owner's approval (proposal in section 8). |
| AT-26 | **Partial** | This document | Owner review gate pending. |

Count: BUD 15 Implemented, 1 Partial. AT 20 Implemented, 6 Partial, 0 Not implemented.

## 3. User workflows

**Owner: set up.** Menu, Budget settings (or the Budget page's "Set up budget"). Choose the first month (this or next). Type a monthly amount per category in the three areas, choose what happens to leftovers (reset, carry unused, carry unused and overspending), then Review changes, then Save. Review writes nothing. Example: Groceries ₹12,000, leftovers reset. A typed ₹0 means "deliberately zero"; a blank means "not budgeted".

**Owner: edit or stop a category.** Change the amount in Budget settings. It takes effect next month (past and current months do not change). Clearing a category stops it from next month; turning it on again starts fresh.

**Owner: switch off and on.** Budget settings, Switch off, confirm. It stays on until the end of this month; history stays. Switching on again starts a new period from the chosen month with no back-fill and no carry across the gap.

**Owner: set a loan's category.** New-loan form has a category field; loan detail has a change form. Only repayments of loans *taken* count. Loans without a category show as "Loan repayments (no category)" under "Not budgeted".

**Member: view and enter.** The member sees the Home card, Budget page and "left" beside categories on Add entry: sums only, never accounts, people or notes. Entries are never blocked, even when over budget.

**Coverage.** Needed = sum of this month's available amounts (a negative category counts as ₹0 for the target only). Received = income this month. Example: needed ₹1,00,000, received ₹50,000 gives 50% covered, ₹50,000 still needed; received ₹1,20,000 gives 120% and a ₹20,000 surplus.

**Carry example.** Rent ₹10,000, leftovers "unused only", spent ₹7,000: next month shows ₹13,000 available. Spent ₹12,000: next month ₹10,000. With "unused and overspending": ₹8,000.

**Historical correction.** A backdated entry or a void changes that month's figures and every later carry, because everything is derived on demand. Saved amounts are never rewritten.

## 4. UI evidence

Real browser (Google Chrome via Playwright) against a synthetic database. Reproduce with `docs/screenshots-budget/seed-and-serve.ts` (serves on :3199; `/__login/owner|member|empty|history` sets a session) and `docs/screenshots-budget/shots.mjs <outdir>`. Output: `docs/screenshots-budget/final/` (126 images), measurements in `final/measurements.json` (133 checks).

Widths: 320, 360, 390, 414, 768, 1024, 1280 CSS px. Every row below exists at all seven widths (`<width>` in the file name).

| Screen | Role | State | File |
|---|---|---|---|
| Budget page | Owner | Enabled, populated: overspent, not budgeted, long name, large INR, explicit zero | `final/budget-owner-<width>.png` |
| Budget page | Member | Enabled, populated: sums only | `final/budget-member-<width>.png` |
| Budget page | Owner | Disabled: setup invitation | `final/budget-off-owner-<width>.png` |
| Budget settings | Owner | Populated setup form | `final/settings-owner-<width>.png` |
| Budget settings | Owner | Empty: first-time setup | `final/setup-first-time-<width>.png` |
| Review step | Owner | Review before saving | `final/review-<width>.png` |
| Budget settings | Owner | Error: bad amount, typed values kept | `final/error-bad-amount-<width>.png` |
| Home | Owner | Budget card, enabled | `final/home-owner-<width>.png` |
| Home | Member | Budget card, enabled | `final/home-member-<width>.png` |
| Home | Owner (budget off) | Disabled: no budget card (unchanged Home) | `final/home-budget-off-<width>.png` |
| Add entry (expense) | Owner | Budget left beside categories | `final/add-expense-<width>.png` |
| Add entry (expense) | Member | Budget left beside categories | `final/add-expense-member-<width>.png` |
| Add entry (income) | Owner | No budget text on income | `final/add-income-<width>.png` |
| Budget page | Owner | Current month with carry from three earlier months | `final/history-current-<width>.png` |
| Budget page | Owner | Historical month: negative carry, overspent category | `final/history-last-month-<width>.png` |
| Budget page | Owner | Historical month | `final/history-two-months-ago-<width>.png` |
| Budget page | Owner | Historical month: first month, no carry in | `final/history-first-month-<width>.png` |
| Budget page | Owner | Month before the budget started: nothing generated | `final/history-before-start-<width>.png` |

**Measured (all 133 checks):** horizontal overflow 0; controls under 44px high 0; exactly one `h1` per page 0 exceptions; the error state shows one `role=alert` message and keeps the typed values; keyboard focus on the first amount field shows a solid 2px outline at every width.

**Contrast (computed from the app's tokens):** body text 14.7:1; secondary text 5.97:1 (5.57 on canvas); danger red 6.47:1; navy 14.2:1. The progress bar fill against its track is navy 12.5:1, red 5.7:1, green **1.99:1** (below 3:1 for graphics). The green bar is decorative: the words beside it ("93% covered") carry the meaning. This is a design deviation (existing green token), listed in section 7.

**Before/after shared screens:** the budget-off captures (`home-budget-off-*`, and Add entry for the empty family) are the unchanged Home and Add entry. A separate "before" capture from the redesign tip was not taken. AT-01 proves they are identical in content.

**Component reuse:** shared `hero`, `group`/`kv`, `field`, buttons, banners, `hint2`; new shared additions are the progress bar (`.pbar`, with an "over" state), coverage text and category blocks (7 CSS lines in `src/ui_css.ts`), as approved in plan section 11 #10.

## 5. Technical implementation

**Added:** `migrations/015_budgets.sql`, `src/budgets.ts`, `src/budget_screens.ts`, three test files plus `test/budget_hardening.test.ts`, `docs/screenshots-budget/`.
**Changed:** `src/app.ts` (register routes; Home card), `src/entries.ts` (hint beside categories; budget sentence in Saved), `src/loans.ts` (loan category), `src/views.ts` (two menu links), `src/ui_css.ts` (7 lines), `test/scoping.test.ts` (seeds the new tables).

**Routes:** `GET /budgets` (everyone); `GET/POST /budgets/settings`, `GET/POST /budgets/disable`, `POST /loans/:id/category` (owner, 403 otherwise).

**Schema (015):** `budget_periods`, `budget_allocations` (versions: category, area, effective month, base, carry mode, active), `budget_audit` (insert-only); `loans.category_id`. Composite family foreign keys; `family_id default current_family()`; forced row-level security policy `family_lock` on all new tables; `hms_app` has no delete rights. DB triggers: a month that has begun cannot be inserted, edited or deleted; allocations are never deleted; periods cannot overlap. No month-snapshot table (plan decision #11).

**Formulas.** Available = base + carry. Carry out = reset 0; unused max(left, 0); unused and overspend left (negative allowed). Used = sum of expenses, investment put-ins and repayments of loans taken, voids excluded, by category and month. Percent = used / available in basis points, half away from zero, shown only when available > 0. Headline left = all available minus all used (including not budgeted). Coverage target = sum of available, each floored at 0.

**Month lifecycle.** First month is this or next month; periods end when switched off; re-enabling opens a new period. Actuals and carry are computed on demand each request from the ledger, so a backdated entry or void is reflected at once.

**Concurrency and audit.** Every save runs in one transaction under an advisory lock per family; the form carries `rev` (last change time) and a stale form is refused; each save writes one audit row. Double submit tested.

**Performance.** Synthetic five years (60 months) and about 1,800 entries: the month computes in under the 2 s limit asserted by the test (the whole test including seeding takes about 3 s; the calculation alone was not timed separately). A year of real use is far smaller. No index was added.

**Rollback.** Script in `docs/BUDGET_MODULE_PLAN.md` section 6 (drop the new tables and the loans column, in order). Take a database backup before applying 015 in production.

**Dependencies:** none added.

## 6. Test evidence

| Run | Command | Result |
|---|---|---|
| Baseline on the redesign tip | `npm test` in an isolated container | 179 tests (derived: 205 minus the 26 budget tests; the earlier measured baseline before the redesign was 176 of 176). |
| Final | `npm run typecheck`, then `npm test` | Typecheck exit 0. 209 tests, 209 pass, 0 fail, 0 skipped, exit 0. Raw log: `docs/screenshots-budget/final/test-run-final.log`. |

New tests: 13 (`budgets.test.ts`), 8 (`budget_screens.test.ts`), 5 (`budget_home_add.test.ts`), 4 (`budget_hardening.test.ts`). Modified: `test/scoping.test.ts` (seeds the new tables so the lock check covers them; no assertion weakened).

Money and security regression: ledger, wallets, loans, investments, summary and scoping suites all pass unchanged. Isolation uses a throw-away PostgreSQL container; the owner's database was never touched.

Browser coverage: Google Chrome (desktop engine) at 7 widths, owner, member, empty and history families.

**Not run:** Safari/iOS, Android, Firefox, real devices, screen readers, 200% zoom, on-screen keyboard and safe-area behaviour on a real phone, last-control-above-navigation scroll test, load beyond the synthetic five-year run.

## 7. Decisions, deviations and known limitations

**Owner-approved (plan section 11):** loan category on the loan; gross put-ins; edits next month; carry per category; coverage on effective amounts with negatives floored for the target; explicit zero versus not budgeted; off/on starts fresh; no alerts; shared bar and coverage additions; no month-snapshot table; hint beside the category; menu placement.

**Deviations and limitations (developer-proposed, none changes a financial rule):**

| # | Item | Severity | Impact / next step |
|---|---|---|---|
| 1 | Add-entry hint is part of the option text, so long names are cut off in the list; no live preview | Low | Works without JS. Live preview later if wanted. |
| 2 | Hint also shows on the investment form when taking money out; no hint for loans | Low | Cosmetic. |
| 3 | Switching off a budget that has not started yet is refused with a message | Low | Owner can wait or change the start. |
| 4 | A non-owner who creates a loan can set the category only when creating it | Low | Owner can change it later. |
| 5 | Both budget menu links highlight on the settings page | Low | Cosmetic. |
| 6 | Setup form is long on a phone (one block per category) | Low | Consider collapsing areas. |
| 7 | Green progress bar contrast is 1.99:1 | Low | Decorative; text carries the meaning. |
| 8 | No CSRF tokens (existing app-wide gap, only `SameSite=Lax`) | Medium, pre-existing | Not changed here; recommend a separate security task. |
| 9 | Editing a past month is refused by a database trigger; tested by switching the trigger off in a seed and back on | Low | Tested as far as a test can. |
| 10 | Voided income and valuations/opening balances have no dedicated test (AT-14, AT-12 Partial) | Low | Add two tests if wanted. |
| 11 | No before capture of shared screens from the redesign tip | Low | Budget-off captures stand in. |

Outside scope: nothing. No existing business rule, route, or dependency was changed. Loans gained one nullable column (approved in the schema approval).

## 8. Documentation and delivery checklist

| Item | State |
|---|---|
| `docs/BUDGET_MODULE_HANDOVER.md` | Done (this file) |
| `docs/BUDGET_MODULE_PLAN.md` | Updated: status line now says built; plan text kept for the record |
| `docs/PRD.md`, `docs/DATA_MODEL.md`, `docs/PROJECT_HANDOVER.md` | Updated (budgets no longer out of scope) |
| `CLAUDE.md` design instruction merge | **Not done. Waiting for the owner's approval.** Proposed text is in `docs/screenshots-budget/CLAUDE_MD_PROPOSAL.md`. |
| Migration approval | Given ("approve schema and start phase 1"). Backup before production: still to do by the owner. |
| Git | Local branch `budget-final`, committed, nothing pushed, no PR, no deploy. Untracked `.DS_Store`, `screenshots-step2/`, `screenshots-step3/` in the main folder belong to the redesign thread and were left alone. |
| Superseded screenshots | The phase 2 and 3 captures (`after/`, `phase3/`, taken before the redesign finished) were removed from the branch tip because `final/` replaces them. They stay in the git history of commits `dc099a5` and `f2e675a`. |
| Owner visual and functional review | **Pending** |

Deliverable paths (relative to the repository): `docs/BUDGET_MODULE_HANDOVER.md`, `docs/BUDGET_MODULE_PLAN.md`, `docs/screenshots-budget/` (`seed-and-serve.ts`, `shots.mjs`, `final/`, `CLAUDE_MD_PROPOSAL.md`), `migrations/015_budgets.sql`, `src/budgets.ts`, `src/budget_screens.ts`, `test/budget*.test.ts`.
