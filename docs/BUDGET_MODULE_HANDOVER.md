# VeeduPay Budget Module V1: handover

Written 03/12/2026, updated after Phase 5 and at closure.

> V1.1 (account-wise utilization) is a separate incremental enhancement; see `docs/BUDGET_V1_1_HANDOVER.md`. This V1 record is unchanged.
**Budget Module V1: Development complete. Staging acceptance: Pending. Production approval: Pending.** Nothing has been pushed, merged or deployed. No further Budget module development is planned.

## 1. Executive summary

| Item | Value |
|---|---|
| Branch | `budget-final`, created from `ui-phase-11` (`18a3ecb`, the finished redesign). Local only. **Final code commit `d585a72144999cbb4b5a71d439dd4e6f04daeedd`**; every later commit is documentation only. Exact tip of the branch: `docs/BUDGET_FINAL_COMMIT.txt`. Release, migration, backup and rollback: `docs/BUDGET_RELEASE_AND_ROLLBACK.md`. |
| Budget commits | `4d76a0c` plan, `e918086` phase 1, `dc099a5` phase 2, `f2e675a` phase 3, `1dbe413` phase 4, `d36e3c9` phase 5 plan, `9585bf4` phase 5 build, `d585a72` loan-category history test (final code commit); later commits are documentation only. Original branches `budget-plan`, `budget-phase-1/2/3` are untouched. |
| Conflicts moving onto the redesign | None. The four commits applied cleanly. |
| Scope | Optional family budget with three areas (expenses, investments, loan repayments), set per category, carry-forward per category, coverage against income, Home card, Budget page, owner setup, cancel a scheduled budget, and a budget block under the category (or loan repayment) on Add entry. |
| Requirement status | BUD-01 to BUD-16: 15 Implemented, 1 Partial (BUD-06, the one-month override UI, deferred and not built in Phase 5 by instruction). AT-01 to AT-26: 23 Implemented, 3 Partial (AT-23 and AT-26 wait for the owner's review; AT-24 has named gaps). Phase 5 requirements P5-01 to P5-16: see section 2C. |
| Blockers | None for development. Waiting for the owner: acceptance testing on staging (`docs/BUDGET_STAGING_ACCEPTANCE_CHECKLIST.md`) and production approval. |
| Approvals on record | Plan and section 11 decisions ("approve plan"); schema 015 ("approve schema and start phase 1"); "start budget phase 2", "start budget phase 3", "start budget phase 4"; Phase 5 plan, migration 016 and `CLAUDE.md` ("approve phase 5 plan, schema and CLAUDE.md"); development accepted for staging and closure. Relayed by the coordinator, quoting the owner. |
| Tests | **221 of 221 pass**, typecheck clean (section 6). |
| Phase 5 | Done: loan-repayment budget, put-in-only investment indicator, cancel a scheduled budget (migration 016, approved), contextual budget block replacing dropdown text (live update plus no-JS fallback), collapsible setup groups, bar contrast, single menu highlight, 12 new Phase 5 tests, `CLAUDE.md` updated (approved). See sections 2C and 9. |

## 2. Requirement matrix

Status: Implemented / Partial / Not implemented / Not applicable. "Test" is the exact test name (file in brackets). A requirement is never marked passed unless a test or measurement in this document shows it.

Files: `S` = `src/budgets.ts` (calculation and owner-only services), `P` = `src/budget_screens.ts` (routes and screens), `M` = `migrations/015_budgets.sql`.
Test files: `B` = `test/budgets.test.ts`, `Sc` = `test/budget_screens.test.ts`, `H` = `test/budget_home_add.test.ts`, `X` = `test/budget_hardening.test.ts`.

### BUD requirements

| ID | Status | Code path | Test | Notes |
|---|---|---|---|---|
| BUD-01 | Implemented | S `enableBudget`, `disableBudget`, `cancelScheduledBudget`, `budgetStatus`; P `/budgets/settings`, `/budgets/disable` | AT-02/AT-15 lifecycle through the services (B); switching off: a confirmation first (Sc); AT-01 budget off (H); cancelling a scheduled budget (P5) | Per family, owner only. |
| BUD-02 | Implemented | S `AREAS` = expense, investment, loan; M category type checks | AT-03/AT-05/AT-22 (X, asserts exactly three areas and that an income category is refused); before setup... lists no income categories (Sc) | No income area. |
| BUD-03 | Implemented | M has no account or member column on budget tables; S sums over all transactions | AT-17/AT-16 (B) | One family budget. |
| BUD-04 | Implemented | M unique (family, category, month); S `setAllocation` | database rules (B); input checks (B) | Category level; no per-loan or per-investment target. Loans carry the category (`loans.category_id`). |
| BUD-05 | Implemented | S allocations are versions with an effective month | AT-03/AT-05/AT-22 (X): earlier months keep their amount; AT-10 (B) | Past months frozen by DB trigger. |
| BUD-06 | **Partial** | Design only: a one-month row can be added to the versions table later without rebuilding | none | UI deferred as the spec allows; approved in plan section 11 #4. |
| BUD-07 | Implemented | S `owner()` guard on every write; P `needAdmin` | AT-02/AT-15 (B); before setup... 403s for a member on every setup route (Sc) | Direct POSTs by a member get 403. |
| BUD-08 | Implemented | S returns sums only; P never loads accounts or people | AT-17/AT-16 (B, inspects response HTML for account and person names); Home: coverage and the three areas (H) | |
| BUD-09 | Implemented | Add entry code only reads; never blocks | Add entry: the budget block sits under the category... never blocks saving (H); AT-11/AT-12 mapping (B) | |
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
| AT-12 | Implemented | AT-11/AT-12 mapping (B): transfers, take-outs, loan money in, loans given, income excluded; opening balances and investment valuations never change utilization or income coverage (P5) | Reminders are excluded because the SQL reads only expense, put-in and loan-repayment rows (reminders never create entries; `test/reminders_hardening.test.ts` covers that). |
| AT-13 | Implemented | pure rules (B); Home: coverage (H) | |
| AT-14 | Implemented | AT-11/AT-12 mapping (B): borrowed money, take-out and lent-money repayment are not income; voided income recalculates the Monthly Budget Coverage (P5) | |
| AT-15 | Implemented | AT-02/AT-15 (B); before setup... (Sc) | |
| AT-16 | Implemented | AT-17/AT-16 (B) | Inspects HTML. JSON: the app has no JSON endpoints. |
| AT-17 | Implemented | AT-17/AT-16 (B); database rules (B); `test/scoping.test.ts` (new tables locked, seeded) | |
| AT-18 | Implemented | AT-18 (H); Home figures equal Budget page (H) | |
| AT-19 | Implemented | AT-19 (B); double submit of the same save (X) | Parallel saves and a stale form. |
| AT-20 | Implemented | AT-20 (B) | |
| AT-21 | Implemented | AT-21 (B); the hint line and the card never write money (H) | |
| AT-22 | Implemented | AT-03/AT-05/AT-22 (X); Add entry: the budget block ... never blocks saving (H) | |
| AT-23 | **Partial** | Screens reviewed in a real browser at 7 widths (section 4); screen tests (Sc, H, P5) | Owner visual review pending. |
| AT-24 | **Partial** | Measured at 7 widths: no horizontal overflow, 44px targets, focus ring, contrast; 200% zoom at 640 px passes; keyboard walk, bottom-navigation overlap (including a short viewport for the on-screen keyboard), no-script path (section 4) | Not run: Safari/WebKit (not installed here), real phones, screen readers. **Finding:** at 195 px and 160 px wide (a phone at 200% zoom) the shared header menu is 20 px and 55 px wider than the screen on every page including Home; not changed (outside the budget module). |
| AT-25 | Implemented | Full suite (220) and typecheck pass (section 6); no assertion weakened; docs and `CLAUDE.md` updated (owner-approved) | One existing assertion was changed because the approved behaviour changed (section 7). |
| AT-26 | **Partial** | This document | Owner review gate pending. |

Count: BUD 15 Implemented, 1 Partial. AT 23 Implemented, 3 Partial (AT-23, AT-24, AT-26), 0 Not implemented.

### 2C. Phase 5 requirement matrix

Test files: `P5` = `test/budget_phase5.test.ts`. "Browser" = `docs/screenshots-budget/final-phase5/browser-checks.json`.

| ID | Requirement | Status | Code | Test / evidence |
|---|---|---|---|---|
| P5-01 | Loan repayments show the category's remaining budget | Implemented | `src/budget_screens.ts` `budgetLine`, `entryBudgetHtml`; `src/entries.ts` | loan repayments show the category remaining... (P5); screenshot `add-loan-repayment` |
| P5-02 | Investment indicator for contributions only | Implemented | `budgetLine` returns nothing for take-out | investments: the block and the Saved sentence appear for put-ins only (P5); Add entry block test (H); `add-investment-putin`, `add-investment-takeout` |
| P5-03 | Admin can cancel a scheduled budget that has not started | Implemented | `src/budgets.ts` `cancelScheduledBudget`; `/budgets/disable`; `migrations/016_budget_cancel.sql` | cancelling a scheduled budget (P5, service level); cancel through the screens (P5); `scheduled-*` screenshots |
| P5-04 | Calculations, permissions, history and carry preserved | Implemented | no change to the calculation code | all earlier tests unchanged and green; cancel test compares the earlier budget and every money table before and after |
| P5-05 | Clean contextual block instead of text in dropdown options | Implemented | `entryBudgetHtml`, `.bind` styles | the budget block on Add entry (P5); Add entry block (H, changed assertions) |
| P5-06 | Allocated, used, left shown | Implemented | same | same; the block also states carry and "Before this entry" |
| P5-07 | Updates when category, date or type changes | Implemented (Chromium only) | `BIND_JS` in `src/entries.ts`, `GET /budgets/hint` | Browser: live-block, live-block-investment, keyboard `blockChangedWithCategory: true`; server fragment tested in P5. No automated browser test of the script itself beyond the Playwright run |
| P5-08 | No-JavaScript fallback | Implemented | server-side block; `Update budget` button inside `<noscript>`; selections kept in the query | P5 (page keeps typed values and shows the button); Browser: no-js |
| P5-09 | Collapsible Expenses / Investments / Loans groups on setup | Implemented | `details.barea` in `budget_screens.ts` | settings groups test (P5); Browser: groups; screenshots `settings-groups-*` |
| P5-10 | Progress bar contrast | Implemented | `src/ui_css.ts` `.pbar` | Browser bar-contrast: fill vs track 4.3 (coverage), 11.35 (navy), 5.16 (over); outline vs page 3.78 (all at least 3:1) |
| P5-11 | One menu link highlighted | Implemented | `layout()` in `src/views.ts` | the menu marks exactly one budget link (P5); Browser menu-current at 320, 390, 1280 |
| P5-12 | Shared design system, no outdated controls | Implemented | shared `hint2`, `.pbar`, native `<details>` styled like group rows | screenshots; no new dependency |
| P5-13 | Required tests (voided income, opening balances, valuations, take-out, loan repayment, cancel, permissions and isolation) | Implemented | `test/budget_phase5.test.ts` | 12 tests, all passing (the 12th covers changing a loan category) |
| P5-14 | Extra browser and accessibility testing | **Partial** | `docs/screenshots-budget/checks5.mjs` | Run: 200% zoom, keyboard, bottom-nav overlap. Not run: Safari/WebKit (not installed; downloading a browser needs a separate yes), real devices, screen readers |
| P5-15 | Permanent design standard in `CLAUDE.md`, plus CSRF documented | Implemented | `CLAUDE.md`, `docs/SECURITY_TASK_CSRF.md` | owner approved the wording ("approve phase 5 plan, schema and CLAUDE.md") |
| P5-16 | No one-month override, no new dependency, no unrelated changes | Implemented | n/a | `package.json` unchanged; only schema change is 016 (approved) |

## 3. User workflows

**Owner: set up.** Menu, Budget settings (or the Budget page's "Set up budget"). Choose the first month (this or next). Type a monthly amount per category in the three areas, choose what happens to leftovers (reset, carry unused, carry unused and overspending), then Review changes, then Save. Review writes nothing. Example: Groceries ₹12,000, leftovers reset. A typed ₹0 means "deliberately zero"; a blank means "not budgeted".

**Owner: edit or stop a category.** Change the amount in Budget settings. It takes effect next month (past and current months do not change). Clearing a category stops it from next month; turning it on again starts fresh.

**Owner: cancel a scheduled budget.** When the first budget month has not begun, the link on Budget settings reads "Cancel the scheduled budget". A confirmation says what happens; cancelling marks the schedule cancelled, sets its typed amounts inactive and changes nothing else. The same start month can be scheduled again.

**Owner: switch off and on.** Budget settings, Switch off, confirm. It stays on until the end of this month; history stays. Switching on again starts a new period from the chosen month with no back-fill and no carry across the gap.

**Owner: set or change a loan's category.** New-loan form has a category field; loan detail has a change form. Only repayments of loans *taken* count. Loans without a category show as "Loan repayments (no category)" under "Not budgeted".

**Changing a loan's category is retroactive.** The category belongs to the loan and utilization is calculated from the entries each time, so changing it moves every earlier repayment of that loan from the old category to the new one in the months it was made, **including months that have already finished**, and the carry-forward that follows from those months changes with it (example: repayment ₹2,000 in January under EMI A, both categories ₹3,000 carrying unused money: January EMI A used ₹2,000 and February EMI A available ₹4,000 before the change; after changing to EMI B, January EMI A used ₹0, February EMI A available ₹6,000, and EMI B the other way round). Saved monthly amounts and policies never change, and each change is recorded in the audit log. Tested: "changing a loan category recalculates every month it touches..." (P5). Recommendation: do not change a loan's category after repayments have been made unless a restatement of past months is wanted.

**Member: view and enter.** The member sees the Home card, Budget page and, on Add entry, a "Budget for <category> · <month>" block under the category (or under a loan repayment) showing allocated, used so far and left: sums only, never accounts, people or notes. Entries are never blocked, even when over budget.

**Coverage.** Needed = sum of this month's available amounts (a negative category counts as ₹0 for the target only). Received = income this month. Example: needed ₹1,00,000, received ₹50,000 gives 50% covered, ₹50,000 still needed; received ₹1,20,000 gives 120% and a ₹20,000 surplus.

**Carry example.** Rent ₹10,000, leftovers "unused only", spent ₹7,000: next month shows ₹13,000 available. Spent ₹12,000: next month ₹10,000. With "unused and overspending": ₹8,000.

**Historical correction.** A backdated entry or a void changes that month's figures and every later carry, because everything is derived on demand. Saved amounts are never rewritten.

## 4. UI evidence

Real browser (Google Chrome via Playwright) against a synthetic database. Reproduce: `docs/screenshots-budget/seed-and-serve.ts` (serves on :3199; `/__login/owner|member|empty|history|scheduled` sets a session; `/__ids` lists synthetic ids), `shots.mjs <outdir>` (screens) and `checks5.mjs <outdir>` (zoom, keyboard, overlap, live block, no-script, contrast).

**Sets.** `final/` = Phase 4 (before Phase 5). `final-phase5/` = after Phase 5, every screen at 320, 360, 390, 414, 768, 1024 and 1280 px (`<width>` in the name): 210 measured captures, `final-phase5/measurements.json`; browser checks in `final-phase5/browser-checks.json`.

| Screen | Role | State | File (in `final-phase5/`) |
|---|---|---|---|
| Budget page | Owner | Enabled, populated; overspent, not budgeted, long name, large INR, zero amount | `budget-owner-<width>.png` |
| Budget page | Member | Sums only | `budget-member-<width>.png` |
| Budget page | Owner | Disabled | `budget-off-owner-<width>.png` |
| Budget page | Owner | Scheduled (not started) | `scheduled-budget-page-<width>.png` |
| Budget page | Owner | Historical months, negative carry, before start | `history-current`, `history-last-month`, `history-two-months-ago`, `history-first-month`, `history-before-start` `-<width>.png` |
| Budget settings | Owner | Populated, collapsible groups | `settings-owner-<width>.png`; `settings-groups-closed-{320,390,1280}.png`, `settings-groups-open-{320,390,1280}.png` |
| Budget settings | Owner | First-time setup; review; error (bad amount) | `setup-first-time`, `review`, `error-bad-amount` `-<width>.png` |
| Budget settings | Owner | Scheduled: cancel link | `scheduled-settings-<width>.png` |
| Cancel scheduled budget | Owner | Confirmation | `scheduled-cancel-confirm-<width>.png` |
| Home | Owner, member, budget off | Card; none | `home-owner`, `home-member`, `home-budget-off` `-<width>.png` |
| Add entry (expense) | Owner | Block under category: left, over budget, not budgeted | `add-expense-block`, `add-expense-block-over`, `add-expense-block-unbudgeted` `-<width>.png` |
| Add entry (expense) | Member | Block | `add-expense-block-member-<width>.png` |
| Add entry (investment) | Owner | Put in shows the block; take out shows none | `add-investment-putin`, `add-investment-takeout` `-<width>.png` |
| Add entry (loan) | Owner | Repayment shows the block; loan money in shows none | `add-loan-repayment`, `add-loan-money-in` `-<width>.png` |
| Add entry (income, plain expense) | Owner, member | No block | `add-income`, `add-expense`, `add-expense-member` `-<width>.png` |
| Menu with one current link | Owner | `/budgets` and `/budgets/settings` | `menu-budgets-{320,390,1280}.png`, `menu-budgets-settings-{320,390,1280}.png` |
| 200% zoom | Owner | 640, 195 and 160 CSS px | `zoom-desktop-200-*.png`, `zoom-phone390-200-*.png`, `zoom-phone320-200-*.png` (`*-add.png` is the loan repayment form) |

**Before and after (corrected screens).**

| Correction | Before (Phase 4, `final/`) | After (`final-phase5/`) |
|---|---|---|
| Budget text inside the dropdown to a block under the category | `add-expense-<width>.png` (text in the options list) | `add-expense-block-<width>.png` |
| Loan repayment had no budget information | none existed | `add-loan-repayment-<width>.png` |
| Investment take-out showed the hint | none captured; the Phase 4 note says it did | `add-investment-takeout-<width>.png` (no block) next to `add-investment-putin` |
| Long setup form on a phone | `settings-owner-<width>.png` | `settings-owner-<width>.png`, `settings-groups-*` |
| Progress bar contrast | `budget-owner-<width>.png`, `home-owner-<width>.png` | same names in `final-phase5/` |
| Double menu highlight | not captured | `menu-budgets-*`, `menu-budgets-settings-*` (before is described by the Phase 4 limitation) |
| Cancel a scheduled budget | refusal message only | `scheduled-cancel-confirm-<width>.png` |

**Measured, all 210 screen captures:** horizontal overflow 0; controls under 44 px high 0; exactly one `h1` per page.

**Browser checks (`browser-checks.json`):**

| Check | Result |
|---|---|
| 200% zoom, desktop (640 px) | No horizontal overflow on 7 pages |
| 200% zoom, phone (195 px) and small phone (160 px) | **Overflow of 20 px and 55 px on every page including Home.** Caused by the shared header menu (avatar and menu), not by budget content. Not changed: outside the budget module. Listed in section 7 |
| Keyboard only (Add entry) | Tab reaches Save in 11 stops at 390 and 1280; focus ring (2px outline) on every stop except the native date-picker button (drawn by the browser); typing "F" in the category list changes the block to Fuel |
| Bottom navigation overlap | Last control sits fully above the bar at 320x568, 390x844, 390x330 (short viewport standing in for the on-screen keyboard) and 1280x800 on Budget settings, Add entry and the cancel page. The real iOS or Android keyboard was **not** tested |
| Live block | Changing category updates it; a date before the budget empties it; take-out empties it |
| No scripts | The block shows; "Update budget" reloads with the same category and typed values |
| Contrast (measured) | Fill vs track: navy 11.35, over-budget red 5.16, coverage green 4.3. Bar outline vs page 3.78. All at least 3:1. Text contrast from Phase 4 unchanged (body 14.7, secondary 5.97, danger 6.47) |

**Component reuse:** shared `hero`, `group`, `kv`, `field`, `hint2`, `.pbar`; new styles are the contextual block (`.bind`, `.bkv`) and the group summary row (`details.barea`), written with the existing tokens.

## 5. Technical implementation

**Added:** `migrations/015_budgets.sql`, `src/budgets.ts`, `src/budget_screens.ts`, three test files plus `test/budget_hardening.test.ts`, `docs/screenshots-budget/`.
**Changed:** `src/app.ts` (register routes; Home card), `src/entries.ts` (budget block under the category, plus budget sentence in Saved), `src/loans.ts` (loan category), `src/views.ts` (two menu links), `src/ui_css.ts` (progress bar, coverage, block and group styles), `test/scoping.test.ts` (seeds the new tables).

**Routes:** `GET /budgets` and `GET /budgets/hint` (everyone signed in; sums only); `GET/POST /budgets/settings`, `GET/POST /budgets/disable` (switch off, or cancel when not started), `POST /loans/:id/category` (owner, 403 otherwise).

**Schema (015):** `budget_periods`, `budget_allocations` (versions: category, area, effective month, base, carry mode, active), `budget_audit` (insert-only); `loans.category_id`. Composite family foreign keys; `family_id default current_family()`; forced row-level security policy `family_lock` on all new tables; `hms_app` has no delete rights. DB triggers: a month that has begun cannot be inserted, edited or deleted; allocations are never deleted; periods cannot overlap. No month-snapshot table (plan decision #11).

**Formulas.** Available = base + carry. Carry out = reset 0; unused max(left, 0); unused and overspend left (negative allowed). Used = sum of expenses, investment put-ins and repayments of loans taken, voids excluded, by category and month. Percent = used / available in basis points, half away from zero, shown only when available > 0. Headline left = all available minus all used (including not budgeted). Coverage target = sum of available, each floored at 0.

**Month lifecycle.** First month is this or next month; periods end when switched off; re-enabling opens a new period. Actuals and carry are computed on demand each request from the ledger, so a backdated entry or void is reflected at once.

**Concurrency and audit.** Every save runs in one transaction under an advisory lock per family; the form carries `rev` (last change time) and a stale form is refused; each save writes one audit row. Double submit tested.

**Performance.** Synthetic five years (60 months) and about 1,800 entries: the month computes in under the 2 s limit asserted by the test (the whole test including seeding takes about 3 s; the calculation alone was not timed separately). A year of real use is far smaller. No index was added.

**Rollback.** `docs/BUDGET_ROLLBACK.sql` (016 and 015 together, tested on a throw-away database) and the procedure in `docs/BUDGET_RELEASE_AND_ROLLBACK.md`. Take a database backup before applying 015 in production.

**Phase 5 changes (files):** `migrations/016_budget_cancel.sql` (new); `src/budgets.ts` (`cancelScheduledBudget`; every period read ignores cancelled periods; the unused `categoryLeft` removed); `src/budget_screens.ts` (`budgetLine`, `entryBudgetHtml`, `/budgets/hint`, cancel confirmation, collapsible groups); `src/entries.ts` (names-only dropdown, block, `BIND_JS`, no-script button, selections kept, Saved sentence also for loan repayments); `src/views.ts` (single current link); `src/ui_css.ts` (bar contrast, block, group rows); `test/budget_phase5.test.ts` (new, 11 tests); `test/budget_home_add.test.ts` (Add entry assertions updated to the new design); `CLAUDE.md`; docs; `docs/screenshots-budget/` scripts and `final-phase5/`.

**Migration 016.** Adds `budget_periods.cancelled_at`; the "one start month" and "one open period" rules now ignore cancelled rows; the overlap trigger ignores them; a new trigger allows cancelling only an open period that has not started, once, and never lets a cancelled one change; the audit action list gains `cancel`. Nothing is deleted. Rollback is in the migration's comments. Take a backup before applying in production.

**Block data flow.** Server renders the block from the page's own query (category, loan, kind, date, typed values). The script calls `GET /budgets/hint` and swaps the fragment. The fragment uses the same `budgetMonth` figures as the Budget page and is sums only; a loan the member has no part in shows nothing (same visibility rule as the loans list).

**Dependencies:** none added.

## 6. Test evidence

| Run | Command | Result |
|---|---|---|
| Phase 4 final | `npm run typecheck`, `npm test` | 209 of 209 |
| Phase 5 build | `npm run typecheck`, then `npm test` (isolated container, throw-away PostgreSQL) | Typecheck exit 0. **220 tests, 220 pass, 0 fail, 0 skipped**, exit 0 at `9585bf4`. Final code commit `d585a72`: **221 tests, 221 pass, 0 fail, 0 skipped**, typecheck exit 0, test exit 0. Raw log: `docs/screenshots-budget/final-phase5/test-run-final.log` |

Phase 5 tests (`test/budget_phase5.test.ts`, 12): voided income recalculates coverage; opening balances and investment valuations change nothing; cancelling a scheduled budget (service level: owner only, history and every money table identical, audit row, amounts inactive not deleted, can be scheduled again, started budgets refused, database refuses editing a cancelled or started period, other family cannot cancel); cancel through the screens; the budget block (dropdown names only, sums only, typed values kept, no-script button, date decides the month, fragment); investments put-in versus take-out including the Saved sentence; loan repayments (category remaining, loan money in, loan given, loan without category, member without a part in the loan); hint permissions and family isolation (guessed foreign category id, signed out); one `id="bind"` per form; one current menu link; collapsible groups with all fields in the form; changing a loan category recalculates earlier months and carry while saved amounts stay.

Modified test: `test/budget_home_add.test.ts`, "Add entry" test: assertions moved from "Groceries (₹2,200.00 left)" in the option text to the block text, because the approved behaviour moved the information out of the option text. The same figures are asserted. No other existing assertion changed.

Earlier tests: 13 (`budgets.test.ts`), 8 (`budget_screens.test.ts`), 5 (`budget_home_add.test.ts`), 4 (`budget_hardening.test.ts`), scoping seed.

Browser coverage: Google Chrome (Chromium engine) via Playwright, scripts reproducible from `docs/screenshots-budget/`.

**Not run:** Safari/WebKit and Firefox (the Playwright builds are not installed on this machine, and installing them is a download that needs your separate yes), real iPhone and Android devices including the real on-screen keyboard and safe areas, VoiceOver, TalkBack and other screen readers, 200% zoom on a real phone (emulated by viewport width), load beyond the synthetic five-year run, an automated test of the live-update script itself (checked by the browser script, not by `npm test`).

## 7. Decisions, deviations and known limitations

**Owner-approved (plan section 11):** loan category on the loan; gross put-ins; edits next month; carry per category; coverage on effective amounts with negatives floored for the target; explicit zero versus not budgeted; off/on starts fresh; no alerts; shared bar and coverage additions; no month-snapshot table; hint beside the category; menu placement.

**Phase 5 decisions (owner-approved):** plan, migration 016 and the `CLAUDE.md` wording ("approve phase 5 plan, schema and CLAUDE.md").

**Remaining limitations and deviations:**

| # | Item | Severity | Impact / next step |
|---|---|---|---|
| 1 | Shared header menu overflows at 195 px and 160 px wide (a phone at 200% zoom): 20 px and 55 px, on every page including Home | Medium for large-text users, outside the budget module | Fix in the shared shell as its own small task |
| 2 | No CSRF tokens (app-wide, pre-existing) | Medium | Built on branch `csrf-protection` (see `docs/SECURITY_TASK_CSRF.md`); closed once merged. **Must be resolved before public production release** (gate G4); not a gate for staging acceptance |
| 3 | Safari/WebKit, Firefox, real devices, screen readers not tested | Medium for a production sign-off | Test on a real iPhone and Android phone before release |
| 4 | The native date-picker button inside date fields has no custom focus ring (the browser draws it) | Low | Browser-native |
| 5 | The block shows figures before the entry being typed ("Before this entry"); there is no live preview that subtracts the typed amount | Low | The Saved message states the figure after saving |
| 6 | A non-owner who creates a loan can set the category only when creating it | Low | Owner can change it later |
| 6b | Changing a loan category is retroactive (earlier months and carry move; saved amounts do not) | Info, by design | Documented in section 3; audit-logged |
| 7 | Cancelling leaves the cancelled period and its inactive amounts in the database (never deleted, by design) | Low | Visible only to the database owner |
| 8 | Editing a past month is refused by a database trigger; tested by switching the trigger off in a seed and back on | Low | Tested as far as a test can |
| 9 | No "before" capture of the double menu highlight or of Home and Add entry from the redesign tip | Low | Budget-off captures and the Phase 4 notes stand in |
| 10 | One-month budget override not built (by instruction) | Info | Design leaves room for it |

Resolved in Phase 5 (were limitations in Phase 4): hint in option text, hint on investment take-out, no loan hint, refusal to switch off a not-yet-started budget, double menu highlight, long setup form, bar contrast, untested voided income and valuations.

Outside scope: nothing. No existing business rule or dependency was changed. Loans gained one nullable column (approved with 015); migration 016 was approved separately.

## 8. Documentation and delivery checklist

| Item | State |
|---|---|
| `docs/BUDGET_MODULE_HANDOVER.md` | Done (this file), corrected at closure |
| `docs/BUDGET_FINAL_COMMIT.txt` | Exact final commit record |
| `docs/BUDGET_MODULE_PLAN.md`, `docs/BUDGET_PHASE5_PLAN.md` | Done (kept as the pre-build and Phase 5 plans) |
| `docs/PRD.md`, `docs/DATA_MODEL.md`, `docs/PROJECT_HANDOVER.md` | Updated; Budget marked development complete, owner acceptance and production approval pending |
| `CLAUDE.md` design standard | Done (owner-approved). Lives in the `budget-final` branch; it reaches the main folder when the branch is merged |
| Separate security task | `docs/SECURITY_TASK_CSRF.md` (not started) |
| Separate UI framework task | `docs/UI_FRAMEWORK_TASK_HEADER_OVERFLOW.md` (not started) |
| Deferred enhancement | `docs/BUDGET_DEFERRED_ONE_MONTH_OVERRIDE.md` (not built) |
| Staging acceptance checklist | `docs/BUDGET_STAGING_ACCEPTANCE_CHECKLIST.md` |
| Release, migration order, backup, rollback | `docs/BUDGET_RELEASE_AND_ROLLBACK.md`, `docs/BUDGET_ROLLBACK.sql`, `docs/BUDGET_FINAL_COMMIT.txt` |
| Migration approval | 015 ("approve schema and start phase 1"); 016 ("approve phase 5 plan, schema and CLAUDE.md"). Backup before staging and production: still to do |
| Git | Local branch `budget-final`, committed; nothing pushed, no PR, no deploy. Untracked `.DS_Store`, `screenshots-step2/`, `screenshots-step3/` in the main folder belong to the redesign thread and were left alone |
| Superseded screenshots | Phase 2 and 3 captures (`after/`, `phase3/`) were removed from the branch tip because `final/` replaces them; they stay in git history (`dc099a5`, `f2e675a`) |
| Release gates G1 to G6 | `docs/BUDGET_RELEASE_AND_ROLLBACK.md` section 3 (verified backup, isolated restore, rollback rehearsal, CSRF before public release, owner acceptance, production approval). **None completed yet** |
| Budget Module V1: Development complete | **Yes** |
| Staging acceptance | **Pending** |
| Production approval | **Pending** |

## 9. Production-readiness assessment (after Phase 5)

| Area | Assessment |
|---|---|
| Money correctness | Strong. All figures derived from the ledger; tested for carry, voids, backdating, large paise, opening balances, valuations, loans taken versus given. No stored balances. |
| Data safety | Strong. Past budget months frozen by the database; nothing deleted; every owner action audited; two migrations (015, 016) with rollback notes. Back up before applying. |
| Access and privacy | Strong for budgets. Members see sums only; hint route and pages tested for permissions and family isolation. The app-wide CSRF gap remains (separate task). |
| Usability | Good. Contextual block, no-script fallback, collapsible setup. Needs the owner's hands-on review. |
| Accessibility | Reasonable, not proven. Contrast, targets, keyboard, zoom 200% on desktop and bottom-navigation overlap pass in Chromium. Open: shell header at phone 200% zoom, WebKit, real devices, screen readers. |
| Performance | Fine at synthetic five years (about 1,800 entries) under 2 s per month; real data is smaller. |
| Verdict | **Development complete. Ready for owner acceptance testing on staging. Not recommended for production** until all release gates pass (`docs/BUDGET_RELEASE_AND_ROLLBACK.md` section 3): verified backup, successful isolated restore, rollback rehearsal, **CSRF protection resolved before public production release**, owner acceptance (including a real iPhone and Android pass) and explicit production approval. The shared header overflow remains a separate UI task and is not a gate. |

Deliverable paths (relative to the repository): `docs/BUDGET_MODULE_HANDOVER.md`, `docs/BUDGET_PHASE5_PLAN.md`, `docs/BUDGET_MODULE_PLAN.md`, `docs/BUDGET_RELEASE_AND_ROLLBACK.md`, `docs/BUDGET_ROLLBACK.sql`, `docs/BUDGET_STAGING_ACCEPTANCE_CHECKLIST.md`, `docs/BUDGET_DEFERRED_ONE_MONTH_OVERRIDE.md`, `docs/SECURITY_TASK_CSRF.md`, `docs/UI_FRAMEWORK_TASK_HEADER_OVERFLOW.md`, `docs/screenshots-budget/` (`seed-and-serve.ts`, `shots.mjs`, `checks5.mjs`, `final/`, `final-phase5/`), `migrations/015_budgets.sql`, `migrations/016_budget_cancel.sql`, `src/budgets.ts`, `src/budget_screens.ts`, `test/budget*.test.ts`, `CLAUDE.md`.
