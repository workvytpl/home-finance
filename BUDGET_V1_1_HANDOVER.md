# VeeduPay Budget V1.1 — Account-wise Utilization: Development Handover Report

Prepared 06/12/2026. Documentation only: no code, commit, push, merge or deploy was done for this report. Independent review and owner approval come next.

**Evidence legend.** Every status below uses one of these words and nothing is called "passed" without evidence.

| Word | Meaning |
|---|---|
| **Implemented** | Code exists (file and line given). Says nothing about correctness. |
| **Tested (A)** | An automated test covers it and passed in the run recorded in section 8. |
| **Verified (B)** | Checked in a scripted browser run on seeded synthetic data. Those screenshots date from 04/12/2026, **before** the follow-up, CSRF and header-fix merges (see 6.1). |
| **Pending (M)** | Not done. Needs a person, a device or an environment that was not available. |

Sources read: the approved spec `VEEDUPAY_BUDGET_V1_1_DEVELOPMENT_SPEC.md` (AB-01..AB-14, AC01..AC30), `docs/BUDGET_V1_1_PLAN.md`, the existing `docs/BUDGET_V1_1_HANDOVER.md` and `docs/BUDGET_V1_1_ACCEPTANCE.md` (which use older IDs BA-01..BA-18 and AT-01..AT-40), the source and tests at `2c98faa`, and the earlier gap analysis thread.

---

## 1. Executive summary

| Item | Status |
|---|---|
| Overall | **Development complete; awaiting independent review and owner acceptance.** Not on `main`. No staging or production run. |
| Reviewed code | Merge commit `2c98faaa92bd75ea3e5fefc3bbf8d9e8bce0a644` (checked out detached in a scratch worktree) |
| GitHub | `git ls-remote origin` returned `refs/heads/ready-for-main` = `2c98faa…` and `refs/heads/main` = `4d0cea8c4c7eac25eb00abf156480b65cb506110`. So V1.1 is on `ready-for-main` only |
| Merge parents | `2f75666` (ready-for-main before the merge: V1, CSRF, shared-CSS header fix, Coolify) and `45284f9` (V1.1 follow-up) |
| Underlying V1.1 commits | `06d6219`, `4fda387`, `e1340e7`, `45f4b5c` (branch `budget-v1-1-build`, tip `45f4b5c`), then `45284f9` (branch `budget-v1-1-followup`) |
| Baseline | `budget-final` `dc3ffea` (code frozen at `d585a72`) |
| Typecheck | `tsc` exit 0 at `2c98faa` (section 8) |
| Tests | **243 run, 243 pass, 0 fail, 0 skipped** at `2c98faa`; baseline `dc3ffea` 221/221 re-run now |
| Schema | One migration, `017_budget_view.sql` (nullable `members.budget_view jsonb`). No dependency added (`package.json` and lockfile unchanged between `dc3ffea` and `2c98faa`; the merge changed the `Dockerfile` for Coolify) |

**Implemented and tested (A):** consolidated family figures unchanged; account-wise utilization for expenses, investment put-ins and loan repayments; All / My / Custom account selection saved per person per family; owner sees all accounts, member sees own wallet plus View accounts; unbudgeted categories and uncategorized loans; closed accounts by month; per-category "By account" lists; drill-down to Entries; reconciliation script and a 100,000-entry timing test.

**Implemented with approved deviations:** area switch instead of tabs; drill-down to the Entries page instead of inline expansion; "Select all" = All accounts and "Clear selection" = forget saved choice (no empty selection, no separate Reset). Approved by the owner on 06/12/2026, as relayed by the coordinator.

**Pending:** independent code review; owner functional and visual acceptance (AT-40); real-device, Safari/WebKit, Android, screen-reader and measured-contrast checks; the owner's real-browser CSRF check; reconciliation script run on real staging data; screenshots regenerated on the merged code; backup, restore and rollback rehearsal (G1–G3); production approval.

**Blockers:** none in code that I found. Release is gated by the items above, not by a failing test.

**Outstanding issues I found while writing this report (none acted on):** see section 9, items U1–U6. The main ones: the screenshots and three repo documents are stale relative to the merged code, one test title still says 40%, and the 200% zoom check has not been repeated after the header fix.

---

## 2. Requirement compliance matrix

Line references are to `2c98faa`. "Tests" are files in `test/`. Titles of the V1.1 tests are quoted in section 8.3.

### 2.1 AB-01 to AB-14

| ID | Requirement (short) | Status | Source | Test evidence | Notes |
|---|---|---|---|---|---|
| AB-01 | One consolidated family budget | Implemented, Tested (A) | `budgetMonth` in `src/budgets.ts` (only change: shared `COUNTED`/`CAT_EXPR` text, lines ~60–66, ~97–99) | `budget_accounts.test.ts` "AT-04/06/07", "AT-30/31/32" | Per-account budgets are not created |
| AB-02 | Account-wise utilization per category and month | Implemented, Tested (A) | `budgetByAccount` `src/budget_accounts.ts:18` | "AT-04/05/08/09/10/11/24/26" | One grouped query |
| AB-03 | Multi-select with Select all, Clear all, Reset | **Partly** (deviation D2, approved) | `selector` `src/budget_screens.ts` (buttons `op=all`, `op=clear`); `clearSelection`, `saveSelection` in `src/budget_accounts.ts:88,93` | "AT-13/14/15/19/20", "AT-16/18/20/21" | Select all saves mode All. Clear selection forgets the saved choice, which returns to All. There is **no empty selection** and no separate Reset; Clear acts as Reset. Custom needs at least one account (`'Choose at least one account.'`). Buttons submit a form, no JavaScript |
| AB-04 | Admin analyzes all accounts | Implemented, Tested (A) | `analyzable` `src/budget_accounts.ts:38` | "who may analyze…" | Closed accounts only if spending that month |
| AB-05 | Member analyzes only authorized accounts | Implemented, Tested (A) | `analyzable` uses `myAccounts` filtered by `canSee` (own wallet, View) | "AT-02/20/21/38", "AT-02/38" | Add and add-own-edit give no analysis |
| AB-06 | Family and selected shown together, no account budget implied | Implemented, Tested (A), Verified (B, old wording) | `acctBlock` `src/budget_screens.ts` ("Selected accounts" line, separate bar `.pbar.sel`) | "AT-04/06/07", "owner page" | Selected bar labelled "of family spending" |
| AB-07 | Filter on Budget page only, all three areas | Implemented, Tested (A) | Selector rendered only in `GET /budgets`; summary covers all areas; account detail under the chosen area | "owner page", "AT-30/31/32" | Home does not read the selection |
| AB-08 | All account types incl. cash, wallets, archived with activity | Implemented; **cash-kind not exercised in tests** | `analyzable`; `accIcon` handles bank, wallet, other | Tests seed bank and wallet accounts only (`budget_accounts.test.ts` setup); closed account "OLD" | A "cash" account kind was not found in the test seed; I did not check the browser seed beyond a text search that found none |
| AB-09 | Selection per user and family, survives logout/login and month change, unauthorized removed | Implemented, Tested (A) | `members.budget_view`; `loadSaved`, `resolveSelection` (`:74`) | "AT-16/18/20/21", "AT-13/14/15/19/20" | A `members` row is one person in one family, so storage is per person per family. Revalidated on every read |
| AB-10 | Expand category to see account contributions | Implemented, Tested (A), Verified (B) | `acctBlock` "By account" `<details>` | "AT-04/05/08/…" | Shown under the active area only (D1) |
| AB-11 | Drill-down to individual transactions, existing permissions | **Partly** (deviation D3, approved) | `entriesHref` `src/budget_screens.ts`; `/entries` filters `src/entries.ts:149–176` | "AT-22/23/39" | Links to `/entries?month&account&budget&category`; not an inline expansion. Same `COUNTED` rule, same existing visibility rule, 300-row cap with notice |
| AB-12 | Unbudgeted and uncategorized loan repayments | Implemented, Tested (A), Verified (B) | `CAT_EXPR` (`src/budgets.ts`), "Not budgeted" chip | "AT-11/28/29" | Category `none` supported in drill-down |
| AB-13 | Expenses, investment put-ins, repayments of loans taken | Implemented, Tested (A) | `COUNTED` `src/budgets.ts:64` | "AT-04/05/08/…" | Take-outs, disbursements, loans given excluded in test data |
| AB-14 | Existing calculations, carry, coverage, Home unchanged | Implemented, Tested (A) | `homeBudget` untouched; V1 suite | "AT-30/31/32" and all 221 V1 tests | Two V1 assertions loosened (D4) |

### 2.2 AC01 to AC30

| AC | Status | Evidence | Notes |
|---|---|---|---|
| AC01 first open, all selected, reconciles | Tested (A) | "owner page" (All by default), "AT-04/05/08…" (rows equal V1 figures) | |
| AC02 HDFC+SBI: selected ₹6,000, family ₹12,000, remaining ₹3,000 | Tested (A) | "AT-04/06/07" | Percentage now **50%** (selected ÷ family used) per follow-up `45284f9`. **The test title still reads "6,000 of 15,000 is 40%"**, which is stale (U3) |
| AC03 one/all/clear/reset | **Partly** | "owner page", "AT-13/14/15…" | No empty "clear all", no separate Reset (D2) |
| AC04 month switch keeps selection | Tested (A), Verified (B) | "owner page"; B: `afterApplyUrl`/`backUrl` in `browser-checks.json` | Closed-account saved choice dropped for that view only, returns in a month with spending |
| AC05 logout/login restores | Tested (A) | "AT-16/18/20/21" (second login of same person) | |
| AC06 different user/family | Tested (A) | "AT-16/18/20/21" (Asha in family B, other-family login) | |
| AC07 revoked access removed | Tested (A) | "AT-13/14/15/19/20", "AT-02/20/21/38" | |
| AC08 member limited accounts | Tested (A), Verified (B) | "AT-02/20/21/38"; screenshot `restricted-member-*` | |
| AC09 add-only account | Tested (A), Verified (B) | "AT-02/38"; screenshot `add-access-only-member-*` | Add-only member sees only her own wallet and family totals |
| AC10 forged IDs | Tested (A) | "AT-13/14/15/19/20", "AT-16/18/20/21", "AT-02/20/21/38" | Foreign-family and non-UUID ids refused by `saveSelection`; invalid drill-down values ignored (`src/entries.ts`). No test forges a **transaction** id because no V1.1 route takes one |
| AC11 expand category and account | Tested (A) | "AT-22/23/39" | Account level is a link to Entries (D3) |
| AC12 restricted individual entries | **Not applicable by construction** | Analyzable = own wallet or View, and Entries shows every entry on those accounts (`src/entries.ts` visibility clause) | No narrower-than-aggregate case exists, so no "limited drill-down" message was built. Not separately tested as a distinct scenario |
| AC13 cash and other types | **Partly** | Bank and wallet in tests | See AB-08 |
| AC14 archived with history | Tested (A) | "closed accounts follow the selected month" (follow-up), screenshot `archived-account-listed-*` (pre-follow-up) | |
| AC15 expense without budget | Tested (A), Verified (B) | "AT-11/28/29", `unbudgeted-breakdown-*` | |
| AC16 explicit zero and overspend | Tested (A), Verified (B) | V1 tests; "AT-11/28/29"; screenshot shows Rent "Over by ₹1,200.00", "No percentage: the family budget is zero" | |
| AC17 investment put-in/take-out | Tested (A) | "AT-04/05/08…" (₹3,000 take-out not counted) | |
| AC18 loan taken/given/repayment | Tested (A) | same test (disbursement and loan given not counted; uncategorized loan counted) | |
| AC19 transfer/opening/valuation/income/reminder | **Partly** | Transfer and income in test setup and excluded; opening balances, valuations, reminders are excluded by the `COUNTED` text (`type` and `subtype` allow-list) | No V1.1 test seeds a valuation or a reminder |
| AC20 void/backdate/reclassify loan | **Partly** | Void: "AT-04/05/08…". Backdate and loan reclassification: V1 tests (`d585a72`) | No V1.1-specific backdate or reclassification test (acceptance AT-27 is marked Partial) |
| AC21 no double counting | Tested (A) for synthetic data; **legacy data not run** | One ledger line per counted entry; "reconciliation: legacy-shaped synthetic data…" in `budget_v1_1_checks.test.ts` | `scripts/budget_reconcile.sql` has **not** been run on real staging or production data |
| AC22 negative carry and coverage unchanged | Tested (A) | V1 tests and "AT-30/31/32" | |
| AC23 disabled/scheduled/history | Tested (A) | V1 tests; selector is not shown when the budget is off (`m.state === 'off'` returns early) | No V1.1-specific test |
| AC24 no activity / no authorized accounts | Tested (A), Verified (B) | "AT-11/28/29", `empty-zero-spending-*`; `analysis()` returns null when nothing is allowed | "No authorized accounts" shows the V1 view with a note, tested through the Add-only member |
| AC25 long names, large INR | **Partly** | B: 7 widths, 0 of 112 screenshots with horizontal overflow (`browser-checks.json`); CSS uses `overflow-wrap:anywhere` | Long names are covered by the CSS rules; I did not find a screenshot dedicated to a very long account name |
| AC26 keyboard / no-JS | **Partly** | B: focus reaches selector, 2px solid outline, Enter opens, Apply saves, Back keeps choice. All controls are plain forms and links | No browser run with JavaScript disabled; the V1 "no script on budget pages" test is the only no-JS evidence. Screen reader not tested |
| AC27 Home/Add entry unchanged | Tested (A) | "AT-30/31/32" | Add entry changed only by the CSRF token (separate task). Shared CSS received V1.1 rules and the header fix. No before/after visual diff of Home was made |
| AC28 large history, bounded queries | Tested (A) | "AT-37" query count; timing test (section 7.7) | Drill-down capped at 300 rows. Page size 1.5 MB at 60×80 (U5) |
| AC29 preference write changes nothing financial | **Partly** | Write path is one `update members set budget_view` (`src/budget_accounts.ts:89,103`); authorization by `analyzable` | No test asserts that ledger and budget tables are unchanged after a save |
| AC30 full regression and typecheck | Tested (A) | 243/243, tsc clean (section 8) | Two V1 assertions loosened (D4); the owner approved them |

Counts: **Tested (A)** fully: AC01, 02, 04–11, 14–18, 22–24, 27, 28, 30. **Partly:** AC03, 13, 19, 20, 21, 25, 26, 29. **By construction, not separately tested:** AC12. (AC02, 04 and 30 carry the notes above.)

---

## 3. Functional implementation

| Topic | What the code does | Evidence |
|---|---|---|
| Account-wise utilization | `budgetByAccount` sums `transactions.amount_paise` for counted entries joined to their single `ledger_entries` line, grouped by account, area, category, for one month and only the given account ids | Tested (A) |
| Multi-account selection | `<details class="asel">` with three modes (All, My accounts, Custom with checkboxes), POST to `/budgets/accounts`, then redirect to `/budgets?month&area` | Tested (A), Verified (B) |
| Persistence | `members.budget_view` JSON `{"mode":"all"\|"mine"\|"custom","accounts":[…]}`. All and My are stored as words so they follow account changes; Custom stores ids (max 200) | Tested (A) |
| Consolidated vs selected | Family lines come from `budgetMonth` unchanged. Under each category of the active area: "Selected accounts" amount, a share line and a separate green bar labelled "of family spending" | Tested (A) |
| Drill-down | Category → "By account" row → `/entries?month&account&budget=<area>&category=<id\|none>`; account card → `budget=all`. "Back to Budget" is built server-side and keeps month and area | Tested (A). Deviation D3 |
| Unbudgeted | Listed with a "Not budgeted" chip; no percentage; explicit zero budget shows "No percentage: the family budget is zero" | Tested (A) |
| Account types and archived | Bank, wallet and other kinds listed; closed accounts only if counted spending in the viewed month, shown with a "Closed" chip | Tested (A); cash kind not exercised (AB-08) |
| Admin vs member | Owner: all accounts. Member: own wallet plus View accounts. Add / add-own-edit: none | Tested (A) |
| Not changed | Home, Add entry, budget set-up and cancel screens, carry-forward, coverage | Tested (A) |

---

## 4. Financial accuracy

**Method.** One counting rule, kept as two SQL text constants in `src/budgets.ts`:
`COUNTED` = not voided, and (expense, or investment `put_in`, or loan `repayment` on a loan with `direction = 'taken'`);
`CAT_EXPR` = loan's category for loans, else the entry's category.
The family query (`budgetMonth`), the per-account query (`budgetByAccount`), the closed-account eligibility query, the "My accounts" query and the Entries drill-down all interpolate the same constants. All amounts are integer paise (`safe()` guards sums).

| Question | Answer | Evidence |
|---|---|---|
| Reconciles with family utilization? | Rows over all allowed accounts equal the family figure per category and in total, in the test data | Tested (A) "AT-04/05/08/…" |
| Voided | Excluded by `t.voided_at is null` | Tested (A) |
| Backdated | Counted by `txn_date`, month by month, same as V1 | V1 tests; no V1.1-specific test |
| Investments | Put-in counts; take-out does not | Tested (A) |
| Loans | Repayment of a loan taken counts under the loan's category (uncategorized allowed); disbursement and loans given do not | Tested (A) |
| Duplicate counting | The per-account query joins `ledger_entries` on `transaction_id`. A counted expense, put-in or repayment has exactly one ledger line. Transfers (two lines) are not counted at all. Split funding does not exist in the app | Tested (A) on synthetic data; `scripts/budget_reconcile.sql` returns four counts that must be 0: counted entries without a ledger line, their paise, with several lines, with a wrong amount. The synthetic test returns 0/0/0/0 and, with a deliberately line-less 40.00 expense inserted, reports 1 and 4,000 paise. **Not run on real data** |
| Missing attribution | An entry with no ledger line would be in the family figure and in no account. The script finds these; nothing was run on legacy data | Pending (M) |
| Allocations, carry, remaining, Coverage unchanged | `budgetMonth` logic is untouched except for substituting the constants; Home and coverage code untouched; all 221 V1 tests pass at the merge | Tested (A) |
| Filtered remaining | Not shown. Only family remaining is shown | By design (spec §4) |

**Contribution percentage.** Follow-up `45284f9` changed it from selected ÷ family budget to **selected ÷ family used** (6,000 of 12,000 = 50%). Zero-budget and unbudgeted categories show no percentage (approved, D4).

---

## 5. Security and permissions

| Area | Mechanism | Evidence |
|---|---|---|
| Account-level authorization | Every id from a form or the saved value is checked against `analyzable()` (`saveSelection`, `resolveSelection`); `budgetByAccount` receives only allowed ids. Names and ids of other accounts are never rendered | Tested (A): member and Add-only pages searched for secret names and ids |
| Transaction-level authorization | Drill-down reuses the existing Entries visibility clause; the `budget`, `category` and `account` query values are validated (enum, UUID, or `none`); an `account` value not in the viewer's `myAccounts` is ignored | Tested (A) "AT-22/23/39". No V1.1 route accepts a transaction id |
| Cross-family isolation | `members` is family-scoped by existing row-level security; foreign-family account id refused; other-family login sees nothing | Tested (A) |
| Filter-preference isolation | Stored on the person's own `members` row; read and written with `memberId` of the signed-in actor; second login of the same person sees it, other people and families do not | Tested (A) |
| Direct URL and request tests | Foreign account ids in POST, malformed ids, bad modes, empty Custom, invalid month, invalid `budget`/`category` values on Entries | Tested (A) for the ones above. **Not done:** a scripted run of forged requests against a real browser session; no external penetration test |
| CSRF | `POST /budgets/accounts` is covered by the app-wide guard (`src/csrf.ts`, `app.use(csrfGuard(appUrl))`). `test/csrf.test.ts` "sample of every module" asserts 403 without a token for `/budgets/accounts` | Tested (A). **Owner's real-browser CSRF check is still pending.** The older handover text saying the preference save has no token is out of date |
| RLS and raw DB | All queries go through the request `Db` (family-scoped). No raw owner pool in the new code | Read in source |

Test-suite note: the merge added a global `fetch` wrapper in `test/helpers.ts` that adds the CSRF token to form posts in older tests. V1.1 tests therefore pass through the real CSRF guard with a valid token; only `test/csrf.test.ts` sends token-less requests.

---

## 6. UI/UX implementation

**CLAUDE.md compliance (read from `CLAUDE.md` at the merge):** shared tokens only in the new CSS (`src/ui_css.ts`, "Budget V1.1" block); native `<details>`, radios, checkboxes and forms (no JavaScript, as the V1 test "no script on budget pages" requires); existing `.pbar`, `.kv`, `.lrow`, chips and `group()` primitives reused; no dependency, schema change beyond the one column, no new nav item; five-tab navigation, family context and bell unchanged. Every bar has its meaning in words beside it. **Not evidenced:** measured contrast, the "Done means evidenced" list in full (see 6.3).

### 6.1 Screenshots

Folder `docs/screenshots-budget-v1-1/final/` (117 files: 112 PNG at 320, 360, 390, 414, 768, 1024, 1280 for 16 states, 2 zoom PNGs, `browser-checks.json`, two test logs). Naming: `<state>-<width>.png`.

| State | Files | Shows |
|---|---|---|
| Default | `budget-default-*` | Selector collapsed, family figures |
| Account selector open | `account-selector-*` | Modes, checkboxes, Select all / Clear / Apply |
| All / My / Custom | `mode-all-*`, `mode-mine-*`, `mode-custom-selector-*` | The three modes |
| Summary | `summary-collapsed-*`, `summary-expanded-*` | Account cards with three areas |
| Expanded categories | `expense-breakdown-*`, `investment-breakdown-*`, `loan-breakdown-*`, `unbudgeted-breakdown-*` | "Selected accounts", "By account" |
| Drill-down | `drill-down-*` | Entries filtered, "Back to Budget" |
| Restricted member / Add-only | `restricted-member-*`, `add-access-only-member-*` | Permission views |
| Archived | `archived-account-listed-*` | Closed chip |
| Empty | `empty-zero-spending-*` | Zero spending |
| Zoom | `zoom-200-*` (320, 390) | 160 and 195 CSS px emulation |

I opened `expense-breakdown-390.png`: it shows an overspent row (Rent, "Over by ₹1,200.00", "No percentage: the family budget is zero"), Not budgeted rows, and "Selected accounts … 40% of the family budget" for Groceries.

**Important caveats**

1. These screenshots were taken on 04/12/2026 (commit `e1340e7`). They show the **old wording** ("40% of the family budget"). Follow-up `45284f9` changed it to "50% of the family's spending in this category" and the bar's label; the screenshots were not regenerated. The merge also added the shared-header fix and CSRF forms. **No screenshot of the merged code exists.**
2. In the 04/12 run, 200% zoom emulation still overflowed sideways (`overflowAtZoom200Equiv320: true`, `…390: true`) because of the shared header. The header fix (`2f75666`, "no sideways overflow at 160 and 195px") was merged afterwards; I did **not** re-run the zoom check.
3. Full-page captures show the fixed bottom navigation mid-page; that is how a browser captures a fixed bar.

### 6.2 State coverage

| State | Evidence |
|---|---|
| Empty (zero spending, no authorized accounts, My accounts with no match) | Screenshot and tests |
| Overspent | Screenshot (Rent) and V1 tests |
| Loading | **Not applicable**: server-rendered, no client loading state |
| Error | Flash messages for invalid selections are tested (A); **no screenshot of an error state** and no screenshot of the "some accounts no longer available" warning |
| Account multi-select interaction | Screenshots of the open panel; keyboard run (B) |
| Negative carry | V1 screenshots in `docs/screenshots-budget/`; none new for V1.1 |
| Long names | CSS only; no dedicated screenshot |
| Desktop 1024 and 1280, mobile 320–414, tablet 768 | Present for all 16 states |

### 6.3 Accessibility and responsive results (what was and was not measured)

| Check | Result |
|---|---|
| Horizontal overflow at 7 widths | B: none in 112 screenshots (`browser-checks.json`, field `overflowX`) — before the merge |
| Keyboard | B: Tab reaches the selector, 2px solid focus outline, Enter opens, Apply saves, Back from Entries keeps the choice |
| Touch targets | B/C: labels, buttons, summaries and links ≥ 44px; native checkbox/radio 22px inside 44px labels |
| 200% zoom | B emulated at 160/195 CSS px: sideways scroll caused by the old header; **re-test pending** |
| Contrast | **Not measured.** Colours are existing tokens (navy, green, amber); the 3:1 and 4.5:1 ratios were not measured on rendered pixels |
| Bottom-navigation overlap on a real device | **Not tested** |
| Screen reader (VoiceOver, TalkBack, NVDA) | **Not tested** |
| Safari/WebKit, Android Chrome, real phones and tablets | **Not tested** (Chrome via Playwright only) |
| No-JS in a browser | **Not run**; design is JS-free |
| Required widths for the "Done means evidenced" rule | 320, 360, 390, 414, 768, 1024, 1280 all captured, on pre-merge code |

---

## 7. Technical implementation

### 7.1 Files (diff `dc3ffea..2c98faa`, excluding screenshots)

| File | Change |
|---|---|
| `src/budget_accounts.ts` (new, 104 lines) | `budgetByAccount`, `analyzable`, `myOwn`, `parseSaved`, `resolveSelection`, `loadSaved`, `clearSelection`, `saveSelection` |
| `src/budgets.ts` | `COUNTED`, `CAT_EXPR` constants; `budgetMonth` uses them (no logic change) |
| `src/budget_screens.ts` | Selector, summary, per-category block, `POST /budgets/accounts`, area switch |
| `src/entries.ts` | Drill-down filters (`budget`, `category`), 300-row notice, back link; also CSRF check on the multipart route |
| `src/ui_css.ts` | V1.1 block; also the narrow-width header fix |
| `migrations/017_budget_view.sql` (new) | Section 7.2 |
| `scripts/budget_reconcile.sql` (new) | Read-only reconciliation |
| `src/csrf.ts`, `src/app.ts` | CSRF guard (separate task, in the merge) |
| `test/budget_accounts.test.ts` (new, 302 lines), `test/budget_v1_1_checks.test.ts` (new, 108), `test/csrf.test.ts` (new, 114) | Tests |
| `test/budget_screens.test.ts` (2 assertions), `test/notifications.test.ts`, `test/helpers.ts` | Adjusted; helpers add token wrapper |
| `CLAUDE.md`, `docs/PRD.md` (4E), `docs/DATA_MODEL.md` (section 10), `docs/PROJECT_HANDOVER.md`, `docs/BUDGET_RELEASE_AND_ROLLBACK.md` (V1.1 addendum), plus V1.1 plan, acceptance and handover docs | Documentation |

### 7.2 Database

`017_budget_view.sql`: `alter table members add column budget_view jsonb;` Nullable, no existing row changes, covered by existing `members` row-level security. Rollback (V1.1 code first): `alter table members drop column budget_view;`. Applied by the test runner to throw-away databases only.

### 7.3 Routes

| Route | Change |
|---|---|
| `GET /budgets` | Adds selector, summary, per-category blocks; `?area=` |
| `POST /budgets/accounts` (new) | Saves, or clears, the selection; `needLogin`; CSRF-guarded |
| `GET /entries` | New optional `budget`, `category` filters |

No new service layer: `src/budget_accounts.ts` is the service.

### 7.4 Preference storage

Option A of the plan: one JSON column on `members` (see 7.2), chosen over a new table to avoid a new table and policy.

### 7.5 Dependencies

None added. `package.json` and `package-lock.json` have no diff between `dc3ffea` and `2c98faa` (`git diff --stat` printed nothing for them).

### 7.6 Technical decisions

| Decision | Reason |
|---|---|
| Shared `COUNTED`/`CAT_EXPR` text | One rule for family, account, drill-down; prevents divergence |
| Per-account query joins the single ledger line | No double counting for transfers or multi-leg entries |
| All/My stored as words | Follows newly authorized or closed accounts without rewriting the preference |
| Saved Custom ids revalidated on every read; never rewritten when dropped | Revoked access disappears at once; a closed-account choice returns when it has spending again |
| Area switch, not tabs | A V1 test requires all three areas on the page |
| Select/Clear as saving buttons | A V1 test forbids scripts on budget pages |
| Drill-down to Entries | Reuses existing visibility rules and avoids a second transaction list |

### 7.7 Query performance and scalability

Synthetic month: 100,000 counted expenses, 60 accounts, 80 categories, 20 budgeted; Docker on a Mac, single run, warm; from the existing handover and `test/budget_v1_1_checks.test.ts`. **I did not re-time it for this report**; the test did pass in my run (section 8).

| Step | Time |
|---|---|
| `budgetMonth` | 158 ms |
| `analyzable` | 3 ms |
| `budgetByAccount` (60 accounts) | 197 ms |
| `GET /budgets` (5 runs) | 376, 385, 388, 395, 453 ms; median 388 ms |
| Page size | ≈ 1.5 MB HTML |

The test fails only above 3 s for the page or 2 s for a service call (regression guard, not a target). Query count: at most 4 and independent of accounts and categories ("AT-37"). Known limits: page size grows with accounts × categories (U5); `ledger_entries(transaction_id)` has no index (V1 core, owner decided not to add one).

---

## 8. Testing and regression

### 8.1 Environment (throwaway; no live data)

Detached git worktree of `2c98faa` in the session scratchpad; `npm ci` from the lockfile (0 vulnerabilities); Node v26.7.0; a **new** container `postgres:17-alpine` named `vp-handover-throwaway` on port 55432 with a new database. The test helper drops and recreates `hms_test` inside it. The existing containers (`homefinance-db-1` etc.) were not touched.

### 8.2 Commands and raw output

```
$ npx tsc            (at 2c98faa)
(no output)
tsc exit=0
```

```
$ DATABASE_URL=postgres://hms:hms@localhost:55432/hms npm test      (at 2c98faa, "merged code")
> node --test --test-concurrency=1 "test/**/*.test.ts"
...
ℹ tests 243
ℹ suites 0
ℹ pass 243
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 82739.555875
exit=0
```

```
$ same command at dc3ffea (Budget V1 baseline)
ℹ tests 221
ℹ pass 221
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 45816.511875
exit=0
```

Full logs kept in the scratchpad (`test.txt`, `test-baseline.txt`, `typecheck.txt`). Earlier logs in the repo: `docs/screenshots-budget-v1-1/final/test-run-final.log` (234) and `test-run-followup.log` (237).

### 8.3 Test count reconciliation

| Step | Tests |
|---|---|
| V1 baseline (`dc3ffea`), re-run today | 221 |
| + `budget_accounts.test.ts` 14 tests | 235 |
| + `budget_v1_1_checks.test.ts` 2 tests (reconciliation, timing) | 237 |
| + `csrf.test.ts` 6 tests (separate task, in the merge) | **243** |

(The first handover said 234 = 221 + 13; the follow-up then added the closed-account-by-month test and the two checks, +3 = 237. Arithmetic 221+14+2+6 = 243 matches the run.)

V1.1 test titles (`budget_accounts.test.ts`): "AT-04/05/08/09/10/11/24/26: account rows add up…", "AT-04/06/07: the spec example…", "who may analyze…", "closed accounts follow the selected month…", "\"My accounts\"…", "AT-13/14/15/19/20: modes resolve…", "AT-16/18/20/21: saving is checked…", "AT-37: the number of queries does not grow…", "AT-01/03/13/15/16/17/06/07: owner page…", "AT-11/28/29: unbudgeted categories…", "AT-02/20/21/38", "AT-02/38", "AT-22/23/39", "AT-30/31/32". `budget_v1_1_checks.test.ts`: "reconciliation: legacy-shaped synthetic data…", "timing: a large synthetic month…".

### 8.4 Regression and what was not run

| Item | Status |
|---|---|
| Existing modules (ledger, wallets, loans, investments, reminders, entries, summary, home, auth, profile, families) | Included in the 243; all pass |
| Money-logic tests | Included; pass |
| Security tests (scoping, families, CSRF) | Included; pass |
| Typecheck | Clean |
| Browser run on merged code | **Not run** |
| Real devices, Safari/WebKit, Android, screen reader, pixel contrast | **Not run** (no such environment in this session) |
| Reconciliation script on staging or production data | **Not run** |
| Backup, restore and rollback rehearsal (G1–G3) | **Not run** |
| Owner's real-browser CSRF check | **Not run** |

---

## 9. Deviations and known limitations

### 9.1 Approved deviations (owner, 06/12/2026, as relayed: "all oki", confirmed yes)

| # | Deviation | Spec text |
|---|---|---|
| D1 | Area switch (Expenses / Investments / Loan repayments) chooses which area shows account detail; areas stay stacked, not tabs | AB-07, §5 |
| D2 | Select all = All accounts; Clear selection = forget saved choice (back to All). No empty selection, no separate Reset. Both buttons submit a form | AB-03 |
| D3 | Drill-down opens the existing Entries page filtered by month, account, area, category; no inline expansion | AB-11 |
| D4 | Two V1 assertions in `test/budget_screens.test.ts` loosened: (a) the Fuel row check now permits the new "Selected accounts" line and still forbids a percentage; (b) the setup-page text matches the approved "Who sees what" wording. Zero-budget categories keep no percentage. No `ledger_entries` index | AC30, §7 |

### 9.2 Unapproved deviations

None identified. Items below are discrepancies, not owner-approved choices:

### 9.3 Findings from this review (U1–U6, none acted on)

| # | Finding |
|---|---|
| U1 | **Screenshots predate the merged code** (old "40% of the family budget" wording, pre-header-fix, pre-CSRF). Regeneration needed for sign-off |
| U2 | **`docs/BUDGET_V1_1_HANDOVER.md` is stale:** says "nothing is pushed", base `budget-final`, 234/237 tests, "no CSRF token on the new preference save". `docs/PRD.md` 4E says "build branch … not pushed". `docs/BUDGET_RELEASE_AND_ROLLBACK.md` header says nothing pushed. I did **not** edit them (documentation changes need approval; this report is separate) |
| U3 | Test title in `budget_accounts.test.ts` still says "6,000 of 15,000 is 40%" although it asserts 50% |
| U4 | `docs/BUDGET_V1_1_ACCEPTANCE.md` marks AT-04 as "6,000 of 15,000 = 40%", AT-37 partial; it predates the follow-up |
| U5 | Page size: the collapsed "By account" lists put every account row of every category in the HTML (≈1.5 MB at 60×80). Fine for a household; needs a cap or on-demand loading if families can grow that large |
| U6 | The first handover's BA-08 says cash accounts are included, but no test seeds a cash-kind account |

### 9.4 Known defects

None found in this review's run. **Not proven absent:** layout defects on real devices, Safari, screen readers; legacy-data attribution exceptions.

### 9.5 Deferred enhancements

Inline transaction expansion; a true empty selection and a separate Reset; percentage for zero-budget categories; a `ledger_entries(transaction_id)` index (insert-speed finding, V1 core); cap or on-demand loading for the "By account" lists; a desktop table for the summary (cards at every width today).

### 9.6 Risks

| Type | Risk |
|---|---|
| Security | CSRF merged and unit-tested; real-browser check pending. Public production release was gated by CSRF in G4 |
| Performance | Page size at very large account × category counts (U5); inserts on a very large ledger (no index) |
| Usability | Area switch plus collapsed lists need a few taps; closed accounts appear only in months with spending; saved Custom choice that names an ineligible closed account is dropped for that view only |
| Accessibility | Contrast, screen reader, zoom re-test not done |

---

## 10. Documentation and release readiness

| Item | Status |
|---|---|
| `docs/PRD.md` 4E | Present; wording on branch/push is stale (U2) |
| `docs/DATA_MODEL.md` section 10 | Present: `members.budget_view` |
| `docs/PROJECT_HANDOVER.md` | Updated in the build; its Budget row still describes V1 |
| CLAUDE.md | Approved wording present; CSRF section replaced the "known gap" text. Compliance review in section 6 |
| Migration | `017` only, forward-only, nullable column. `scripts/budget_reconcile.sql` is read-only |
| Backup / restore / rollback | Procedure in `docs/BUDGET_RELEASE_AND_ROLLBACK.md` (V1.1 addendum, section "G1–G3"). Rollback: deploy previous code, then `alter table members drop column budget_view;`. **No rehearsal has been run** |
| Staging acceptance checklist | `docs/BUDGET_V1_1_ACCEPTANCE.md` (AT-01..40; AT-40 pending) and `docs/BUDGET_STAGING_ACCEPTANCE_CHECKLIST.md` (V1). Neither has been executed on staging |

### Production readiness: **not ready, by design.** Required before release

1. Independent code review and owner approval of this report.
2. Regenerate screenshots on the merged code; re-run 200% zoom, keyboard, no-JS.
3. Measured contrast; Safari/WebKit, Android and real-phone checks; screen reader pass.
4. Run `scripts/budget_reconcile.sql` on staging data; all four counts must be 0.
5. Owner real-browser CSRF check.
6. G1 backup, G2 isolated restore, G3 rollback rehearsal on staging, then again for production.
7. Staging acceptance checklist signed (AT-40).
8. Explicit written production approval. Nothing was pushed, merged or deployed by this work.

---

## Appendix A. Cleanup and what this report changed

- This file is the only repo-folder change. It is **uncommitted** and untracked, at the repository root; the existing `docs/BUDGET_V1_1_HANDOVER.md` was left as it is.
- Scratch resources (a git worktree and one Docker container) were created for the test runs and removed after the run.
- Pre-existing untracked items in the folder (`.DS_Store`, `screenshots-step2/`, `screenshots-step3/`) were not touched.

## Appendix B. Not done in this review

I read source, tests, docs and screenshots and ran typecheck and the suite. I did not audit every assertion line by line (AC mapping is by test title and the cited code), did not re-time the large-month test beyond its passing, did not open a browser, and did not run the reconciliation script.
