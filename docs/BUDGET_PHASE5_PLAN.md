# Budget Phase 5 (final hardening): implementation plan

Status: **PLAN ONLY. No code written.** Continues on `budget-final` (`1dbe413`). Needs owner approval, including the two items marked **APPROVAL** below.

## 1. Schema or dependency changes (approve separately)

| Item | Needs | Why |
|---|---|---|
| Cancel a scheduled (not started) budget | **APPROVAL: schema change, migration 016** | Today the database allows no delete of a period and the audit table only accepts five action names. Proposed: add `budget_periods.cancelled_at timestamptz`; change the "one start month per family" rule to ignore cancelled rows; add `'cancel'` to the audit action list. Nothing is deleted. Rollback script included. Alternative with no schema change: none that is clean (an end month before the start is refused by the existing check). |
| Anything else | No schema change | Indicator, collapsible groups, contrast, nav fix are app code and CSS only. |
| Dependencies | **None** | The live indicator is a few lines of plain script in the page, same style as the existing receipt resizer. |

## 2. Functional corrections

| # | Change | How | Rules kept |
|---|---|---|---|
| F1 | Loan repayments show the category's remaining budget | The Add form's Loan type gets a "Budget" indicator based on the chosen loan's category (only loans taken, repayment only). Saved message also says it. Loan given, loan money in, or a loan with no category: no indicator (no-category loans say "Not in the budget yet" for the owner only) | Same `budgetMonth` figures, no new maths |
| F2 | Investment utilization only for contributions | Indicator shows only when "What happened" is Put in; hidden for Take out (and the Saved sentence likewise). Fixes known limitation #2 | Gross put-ins unchanged |
| F3 | Owner can cancel a scheduled budget | New confirmation step on `/budgets/disable` when the budget has not started: "Cancel scheduled budget". Marks the period cancelled and its future amounts inactive in one locked transaction with an audit row. Budget is then simply off and can be set up again for the same month. Owner only; refused once the first month has begun | Past months, started periods, transactions and carry untouched. Nothing deleted |

## 3. UI/UX

| # | Change | How |
|---|---|---|
| U1 | Clean contextual indicator replaces text inside dropdown options | Options show just the category name. Below the category (or loan) field a small "Budget" block with allocated, used, left, a progress bar and the month it applies to. Uses the shared `hint2`, `kv` and `.pbar` styles, no new component family |
| U2 | Updates when category, date or type changes | Small inline script reads a new read-only route `GET /budgets/hint` (category or loan, entry type, subtype, date; returns an HTML fragment of sums only; same permissions as the Budget page, 403/empty when the budget is off). Month comes from the chosen date, so a backdated entry shows that month |
| U3 | No-JS fallback | The block is rendered on the server for the current selection. Without scripts a labelled "Update budget" button (`formmethod=get`) re-opens Add entry with the same category, date and type chosen, showing the block. Saving always works; the Saved message still states what is left |
| U4 | Budget settings on mobile | Each area (Expenses, Investments, Loan repayments) becomes a native `<details>` group with a summary line ("Expenses, 8 categories, 5 budgeted"). Groups with errors or changes open by default; first group open. Works without JS; every field stays in the form so nothing is lost on save |
| U5 | Progress bar contrast | Track darkened and a 1px outline added so the bar meets 3:1 for graphics, all fills measured again (green fill moves to the approved darker semantic green `#217A35`). Meaning stays in text |
| U6 | Duplicate nav highlight | Menu marks only the most specific link as current: Budget settings on `/budgets/settings`, Budget on `/budgets` |
| U7 | Design system | Reuse only existing tokens and primitives. No new control styles beyond the `<details>` summary row, styled like existing group rows |

## 4. Tests to add (automated, in `test/budget_phase5.test.ts`)

1. A voided income entry is removed from Monthly Budget Coverage.
2. Opening balances do not change utilization or income coverage.
3. Investment valuations do not change utilization or income coverage.
4. Take-out: no contribution indicator on Add entry or in the Saved message; Put in: indicator present.
5. Loan repayment of a loan taken: correct category remaining; loan given and no-category loan: no figure.
6. Hint route: owner and member allowed (sums only, no account or person names), closed when the budget is off, family isolation with a guessed category or loan id, backdated date uses that month.
7. Cancel scheduled budget: only the owner, only before the first month; transactions, ledger, accounts and historical budgets byte-identical before and after (snapshot compare); can be re-enabled for the same month; double submit safe.
8. Account permissions and family isolation unchanged: existing scoping test extended to `cancelled_at`.
9. Menu highlights exactly one budget link on each budget URL.
10. No-JS: Add entry re-renders with the indicator when the update button's GET is used.

Plus: full suite and typecheck, existing assertions untouched.

## 5. Browser and accessibility testing

Real browser at 320, 360, 390, 414, 768, 1024, 1280 for every corrected screen, **before and after** captures (before = current `final/` set; after = `final-phase5/`). Add: 200% zoom (320 px viewport at 2x device scale and CSS zoom on desktop), keyboard-only walk through Add entry, Budget settings (including the collapsible groups) and the cancel flow, bottom-navigation overlap (last control and the indicator reachable above the bar with the on-screen keyboard emulated by a shrunken viewport), re-measured contrast of every budget colour pair.
**Safari/WebKit:** Playwright's WebKit build will be tried; if it cannot be installed or run offline it will be reported as not performed. **Cannot be done here regardless:** real iPhone Safari with a real keyboard and safe areas, Android, screen readers (VoiceOver/TalkBack). These will be listed explicitly as not run.

## 6. Deliverables

Updated `BUDGET_MODULE_HANDOVER.md` (full BUD and AT matrices, status only where evidence exists), actual test results and logs, before/after screenshots, a full screenshot set for all Budget screens at mobile and desktop widths, files changed, remaining limitations, a refreshed production-readiness assessment. The CSRF gap is written up as a separate security task (`docs/SECURITY_TASK_CSRF.md`, description only, no code). No one-month override. No push, merge or deploy.

## 7. Proposed CLAUDE.md changes (for approval, not applied)

Today section 7 already says the standard "applies to every future module and change". Proposed edits:

1. Change the heading line to: "**VeeduPay UI/UX standard: a permanent requirement for ALL modules, existing and future.**"
2. Add: "Any change to an existing screen must bring that screen up to this standard or leave it no worse. Do not ship a screen with outdated controls, one-off styles or a second component for something the shared set already does."
3. Add a "Done" checklist line: "A UI change is not finished until screenshots at 320, 360, 390, 414, 768, 1024 and 1280 px, keyboard and 200% zoom checks, and contrast measurements are in the handover, with anything not tested listed."
4. Add the budget bullet from `docs/screenshots-budget/CLAUDE_MD_PROPOSAL.md` (budget figures derived on demand; sums only for members; owner-only changes; reuse `.pbar`; meaning always in words; test dates in 2090), minus the test-date sentence, which belongs in the test README rather than design rules.
5. Add: "Known security gap to fix as its own task: no CSRF tokens (SameSite=Lax only). Do not hide it inside feature work."

## 8. Order of work and approvals

1. Approve this plan and migration 016 (or say "no schema change" and F3 is dropped).
2. Build in this order: tests first for items 1 to 3 (no code change needed to pass, they prove existing behaviour), F2, F1, U1 to U3, F3 and migration, U4 to U6.
3. Regression, browser and accessibility runs, handover, report. Then your review; `CLAUDE.md` is applied only after your separate yes.
