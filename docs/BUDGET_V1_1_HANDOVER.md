# VeeduPay Budget V1.1: Final Hardening Handover

Prepared 06/12/2026 on branch `budget-v1-1-hardening` (cut from `ready-for-main` `2c98faa`). **Not pushed, not merged, not deployed. Staging has not been touched.**
Replaces the earlier handover text (branch `budget-v1-1-build`, 234/237 tests, "40%" wording, "no CSRF token"). The older screenshots in `docs/screenshots-budget-v1-1/` (04/12/2026) are **superseded**; the current set is `docs/screenshots-budget-v1-1-hardening/final/`.

**Evidence words.** *Tested (A)* = automated test, passed in the run in section 6. *Verified (B)* = scripted browser run on synthetic data, latest code, results in `final/browser-checks.json` and `final/browser-workflow-checks.json`. *Pending (M)* = needs a person, a device or staging.

## 1. Summary

| Item | Result |
|---|---|
| Code changed | Two defect fixes, each approved by the owner and in its own commit: H1 `src/entries.ts` (`91ba0f0`) and H2 one shared-CSS rule in `src/views.ts` (`9efe800`). No schema, dependency or budget-calculation change. `package.json`, lockfile and `migrations/` identical to `2c98faa` |
| Tests | **253 run, 253 pass**; typecheck exit 0. Baseline 243. +10 new tests |
| One flaky run | Run 1 of the same code failed `signup.test.ts` "a registered address gets the same answer and no email" (compares an `Expires` time to the second; failed across a second boundary). 3 of 3 reruns alone passed; run 2 of the whole suite passed. Not budget code. Logs: `final/test-run-1-with-flake.log`, `final/test-run.log` |
| Screenshots | 22 states x 7 widths = **154** on the latest code (re-run after the H2 fix), plus zoom and workflow images. 0 horizontal overflow, 0 undersized touch targets, 0 text-contrast failures, last content above the bottom bar in all |
| Reconciliation | Script run on throwaway test data: all four counts 0. **Staging: pending, not run** (needs your separate approval) |
| CSRF | Real-browser workflows on the preference save: valid saved; missing, invalid, other-session token and foreign Origin each refused with 403 and changed nothing |
| Defect H2 | **Fixed** (focus under the sticky bottom bar). One small residual at a 480px-high screen (section 5.1) |
| Not done | Safari/WebKit (skipped on your instruction), real phones and tablets, screen readers (section 7) |
| Readiness | Ready for owner acceptance on staging once you approve staging access for the reconciliation run. Not ready for production (gates in `docs/BUDGET_RELEASE_AND_ROLLBACK.md`) |

**Commits (oldest first):** `9cce6d7` test title only; `b8e92fd` 9 new tests; `2b24ef3` first screenshots and checks; `91ba0f0` H1 fix; `4f7cf4e` screenshots re-run, logs; `3e567a1` first final handover; `9efe800` H2 fix; `3776696` H2 test; then the evidence and documentation commit that updates this file (**`src/` is final from `9efe800`**). The documentation commit after it changes only `docs/`. **Exact final SHA: the tip of `budget-v1-1-hardening`, given in the report message and shown by `git rev-parse budget-v1-1-hardening`** (a file cannot contain the SHA of the commit that adds it).

## 2. AB-01 to AB-14

| ID | Requirement | Result |
|---|---|---|
| AB-01 | One consolidated family budget | Tested (A). Unchanged |
| AB-02 | Account-wise utilization per category and month | Tested (A) |
| AB-03 | Select all, Clear, Reset | **Approved deviation D2:** Select all = All accounts, Clear = forget saved choice; no empty selection, no separate Reset. Tested (A), Verified (B) |
| AB-04 | Owner analyzes all accounts | Tested (A) |
| AB-05 | Member analyzes only authorized accounts | Tested (A), Verified (B) |
| AB-06 | Family and selected shown together | Tested (A), Verified (B) |
| AB-07 | Filter on the Budget page only, all three areas | Tested (A). Area switch instead of tabs (D1) |
| AB-08 | All account types including cash, wallets, archived | **Now Tested (A):** T1 seeds bank, cash, wallet and a closed account (previously cash was untested) |
| AB-09 | Per user and family, survives login and month change, unauthorized removed | Tested (A) |
| AB-10 | Expand category to see accounts | Tested (A), Verified (B) |
| AB-11 | Drill-down to transactions with existing permissions | Tested (A). Opens the Entries page (D3). **H1 fixed:** bad or unauthorized filters now return nothing, not the whole list |
| AB-12 | Unbudgeted and uncategorized loan repayments | Tested (A), Verified (B) |
| AB-13 | Expenses, investment put-ins, repayments of loans taken | Tested (A) |
| AB-14 | Calculations, carry, coverage, Home unchanged | Tested (A): all 243 earlier tests pass; no calculation code changed |

## 3. AC01 to AC30

| AC | Result | Evidence |
|---|---|---|
| 01 first open, all selected, reconciles | Tested (A) | T8 (every month, category, area), AT-04/05/08 |
| 02 HDFC+SBI example | Tested (A) | AT-04/06/07 (title corrected to 50%) |
| 03 one / all / clear | Tested (A). Reset and empty selection are approved deviation D2 | T5 saves all, mine, custom, clear |
| 04 month switch keeps selection | Tested (A), Verified (B) | owner page test; B drill-down return |
| 05 logout/login restores | Tested (A) | AT-16/18/20/21 |
| 06 different user/family | Tested (A) | same |
| 07 revoked access | Tested (A), Verified (B) | AT-13..20; T6 revokes and rechecks page and drill-down; screenshot 17 |
| 08 member limited | Tested (A), Verified (B) | screenshots 14, 15 |
| 09 add-only | Tested (A), Verified (B) | screenshot 16; T6 |
| 10 forged ids | Tested (A) | T6 (accounts, categories, areas, other family) |
| 11 expand category and account | Tested (A) | AT-22/23/39 |
| 12 restricted individual entries | By construction; Tested (A) via T6 | |
| 13 cash and other types | **Now Tested (A)** | T1 |
| 14 archived with history | Tested (A), Verified (B) | closed-by-month test; T1; screenshot 11 |
| 15 expense without budget | Tested (A), Verified (B) | screenshot 09 |
| 16 zero budget and overspend | Tested (A), Verified (B) | screenshot 09 (Rent over by ₹1,200.00) |
| 17 investment put-in / take-out | Tested (A) | AT-04/05/08; T4 |
| 18 loan taken / given / repayment | Tested (A) | same; T3, T4 |
| 19 transfer, opening, valuation, income, reminder | **Now Tested (A)** | T4 (also at account level) |
| 20 void, backdate, reclassify loan | **Now Tested (A)** | T2 (backdate, void, before start), T3 (category history and carry) |
| 21 no double counting | Tested (A) on synthetic data; script run on throwaway data (0/0/0/0). **Staging data: pending** | T3, T8, reconcile script |
| 22 negative carry and coverage unchanged | Tested (A) | V1 tests; AT-30/31/32 |
| 23 disabled / scheduled / history | **Now Tested (A) with saved preferences** | T7; screenshots 21, 22 |
| 24 no activity, no accounts | Tested (A), Verified (B) | screenshot 18 |
| 25 long names, large INR | **Verified (B)** | screenshots 10, 13 at 7 widths (₹1,23,45,678.00 on a 100-character account name), 0 overflow |
| 26 keyboard and no JavaScript | **Verified (B)**; H2 found and fixed. Screen reader not tested | section 5 |
| 27 Home and Add entry unchanged | Tested (A) | AT-30/31/32 |
| 28 large history, bounded queries | Tested (A) | AT-37, timing test |
| 29 preference write changes nothing financial | **Now Tested (A)** | T5 (row count and checksum of 10 tables and all other member fields) |
| 30 regression and typecheck | Tested (A) | 253/253, tsc 0 |

## 4. Gap resolution (items listed in the earlier review)

| # | Gap | Resolution |
|---|---|---|
| U1 | Screenshots predate merged code, old "40%" wording | Regenerated, 154 images on latest code, new folder; old set kept |
| U2 | Docs stale (nothing pushed, branch, 234/237, CSRF) | `BUDGET_V1_1_HANDOVER.md` (this), `BUDGET_V1_1_ACCEPTANCE.md`, `BUDGET_RELEASE_AND_ROLLBACK.md`, `PRD.md`, `PROJECT_HANDOVER.md` corrected. `DATA_MODEL.md` already described migration 017; unchanged |
| U3 | Test title said 40%, asserted 50% | Fixed, title only |
| U4 | Acceptance AT-04 said 40% | Fixed |
| U5 | Page size with very large account x category counts | Left as a documented limitation (no performance work, per scope) |
| U6 | Cash account never tested | T1 |
| 200% zoom after header fix | Verified (B), section 5 |
| Contrast never measured | Measured, section 5 |
| JavaScript-off never run | Run, section 5 |
| Real-browser CSRF | Run locally; the owner's own check on staging is still pending (section 5) |
| Reconciliation on real data | Pending staging approval |

## 5. Verification results

### 5.1 UI/UX (Chrome via Playwright, synthetic data, widths 320, 360, 390, 414, 768, 1024, 1280)

States, each at all 7 widths: 01 default All; 02 selector open; 03 saved My; 04 saved Custom; 05 summary open; 06-08 expense, investment, loan breakdowns; 09 unbudgeted and overspent; 10 long account name and large INR; 11 archived account listed; 12-13 drill-down (also long name); 14-15 restricted member; 16 add-only member; 17 revoked permission; 18 empty; 19 error (invalid selection); 20 error (page expired); 21 budget switched off; 22 budget scheduled.

| Measure | Result (154 screenshots) |
|---|---|
| Horizontal overflow | 0 |
| Last content above the bottom bar at the bottom of the page | 0 failures |
| Touch targets under 44px | 0 |
| Text contrast (4.5:1, 3:1 for large text), computed colours on real backgrounds | 0 failures. Lowest normal text 4.51:1 ("Nothing budgeted here yet"); lowest large text 3.5:1 (logo) |
| Graphics (3:1) | Progress fill vs track 4.3:1, track edge 3.78:1, field border 3.53:1 (lowest). Overspent fill vs track 11.35:1 |
| 200% zoom (layout = half-width viewport at 2x) | After the header fix: no overflow and no header overflow at 640, 384, 195 CSS px. At 160 CSS px (a 320px screen at 200%) the "n of m selected" legend extends past the edge by a few pixels; this is below the 320px reflow requirement, noted, not a defect. 400% of 1280 (320 CSS px): no overflow |
| JavaScript disabled | Selector opens, custom Apply, Select all, Clear, drill-down and Back (keeps month and area), breakdown opens: all work |
| Keyboard | Selector reachable by Tab, Enter opens, Apply and Back by Enter keep the choice, focus ring 2px solid on every stop but one (the unlabelled stop is a skip target) |
| Screenshot note | Full-page captures show the sticky bottom bar once, part-way down; this is an artifact of capturing, not an overlap on the page |

**Defect H2: fixed (owner approved).** The bottom navigation is `position: sticky` and the page had no `scroll-padding-bottom`, so tabbing could leave the focused control under the bar (before the fix, on `/budgets` with all sections open, 68 tab stops: 13 under the bar at 320x800, 10 at 390x800, 10 at 1280x800, 14 at 320x480; for example "Apply" at 751-795px under a bar starting at 743px). Fix: one rule in the shared stylesheet, `html{scroll-padding-bottom:calc(72px + env(safe-area-inset-bottom))}` (bar is 57px), commit `9efe800`; test T9 checks the rule is served. **After the fix, same check: 0 under the bar at 320x800, 390x800 and 1280x800; 2 at 320x480** (the "Budget" and "Log out" items of the top menu, which sit near the end of the page; not part of the V1.1 screens; not fixed, no further change made). Other pages gain the same scroll padding; no page layout changed (154 screenshots re-run: 0 overflow, 0 small targets, 0 text-contrast failures, content above the bar).

### 5.2 Security

| Check | Result |
|---|---|
| Valid token (real browser form submit) | 302, "Account selection saved", selection stored |
| Token removed from the form | 403 "Page expired", selection unchanged |
| Token altered | 403, unchanged |
| Token from another person's session | 403, unchanged |
| Valid token, foreign `Origin` header | 403, unchanged |
| Direct POST without token / signed out | 403 / 403 |
| Direct POST with valid token | 302, saved |
| Every `method="post"` form on the Budget page carries a token | 3 of 3 |
| Authorization | T5, T6 and AT-02/10/13/16/20/21/38/39 pass: forged accounts, categories, areas, another family, Add-only, revoked access |
| **Pending (M, you):** same valid/missing/invalid steps once in your own browser on staging (HTTPS cookie flags) | Not done |

### 5.3 Reconciliation

`scripts/budget_reconcile.sql` is unchanged (one read-only select). On throwaway test data: `counted_without_ledger_line` 0, `paise_without_ledger_line` 0, `counted_with_several_lines` 0, `counted_with_wrong_amount` 0 (`final/reconcile-throwaway.txt`). **Staging: pending.** It needs your approval of staging access and of running it; I will prepare the exact read-only command first. Any non-zero count is reported, never repaired.

## 6. Automated tests

`npx tsc` exit 0. `npm test`: **253 tests, 253 pass, 0 fail, 0 skipped, 0 todo** (`final/test-run.log`, run after both fixes; an earlier run of the code before the H2 fix hit an unrelated flaky sign-up test, kept in `final/test-run-1-with-flake.log`). Throwaway Postgres 17 container and Node 26, no live data.

| Count | Tests |
|---|---|
| Baseline `2c98faa` | 243 |
| `test/budget_v1_1_hardening.test.ts` | +10 = 253 |

New tests: T1 account types incl. cash (AB-08, AC13); T2 backdated entries (AC20); T3 loan category history and carry (AC20, AC21); T4 exclusions incl. reminders (AC19); T5 preference save changes nothing financial (AC29); T6 forged accounts, categories and filters (AB-11, AC08-10); H1 test: invalid or unauthorized filter returns no entries (AB-11); T7 disabled and scheduled with saved preferences (AC23); T8 family = sum of account rows for every month, category, area, any subset (AC01, AC21); T9 (H2) shared stylesheet scroll padding clears the bottom bar.

## 7. Remaining limitations (not done, not claimed)

| Not done | Why |
|---|---|
| Safari/WebKit | Skipped on your instruction. **Not tested** |
| Real iPhone, Android phone, tablet; real keyboard and safe-area behaviour | No device available |
| Screen readers (VoiceOver, TalkBack, NVDA) | None available |
| Reconciliation on staging | Awaiting your approval |
| Your own browser CSRF check on staging | Yours to do |
| Backup, restore and rollback rehearsal (G1-G3) | Release step, not run |
| Page size at very large account x category counts (U5) | Documented, no optimization per scope |
| Two top-menu items still sit under the bar at a 480px-high screen (residual of H2) | Not part of the V1.1 screens; noted |
| Deferred enhancements | Inline expansion, true empty selection and Reset, zero-budget percentage, `ledger_entries(transaction_id)` index |

## 8. Readiness

| Stage | Assessment |
|---|---|
| Owner acceptance on staging | **Ready**, after you approve staging access for the reconciliation run |
| Production | **Not ready, by design.** Needs staging acceptance, G1-G3 rehearsals, G4 (CSRF merged; real-browser check on staging), G5, G6, and your explicit approval. Branch is not pushed |

## 9. Approved deviations (06/12/2026)

D1 area switch instead of tabs; D2 Select all = All, Clear = forget, no empty selection or Reset; D3 drill-down opens the Entries page; D4 two V1 assertions loosened in `test/budget_screens.test.ts`. No unapproved deviations.

## 10. Reproduce

```
DATABASE_URL=postgres://hms:hms@localhost:55432/hms npm test
DATABASE_URL=postgres://hms:hms@localhost:55432/hms_shots node docs/screenshots-budget-v1-1-hardening/seed-and-serve.ts
cd docs/screenshots-budget-v1-1-hardening && node shots.mjs final && node checks.mjs final   # needs playwright-core and Google Chrome
```
