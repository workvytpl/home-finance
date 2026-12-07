# Budget V1.1: Account-wise Utilization Analysis. Technical plan (Gate 1)

Written 04/12/2026. Branch `budget-v1-1-plan`, created from `budget-final` (tip `dc3ffea`). Local only: nothing pushed, merged or deployed. **No application code has been written.** Waiting for the owner's approval (Gate 2).

## 1. In one paragraph

V1.1 adds an account filter to the existing Budget page. The family budget, family spending and "left" figures do not change at all. On top of them the page shows how much of each category's spending came from the accounts the person picked, one level down (which account), and one more level down (the actual entries, on the existing Entries page). The numbers come from the same ledger rules as V1 (one shared rule, not a second calculation). Members only ever see accounts they can already see today.

## 2. Checks done

| Check | Result |
|---|---|
| Documents read | CLAUDE.md, PRD (4D Budget), DATA_MODEL, PROJECT_HANDOVER, Budget V1 handover, plan and release docs |
| Code inspected | `src/budgets.ts` (calculation), `src/budget_screens.ts` (page), `src/entries.ts` (Entries page), `src/ledger.ts` (roles, visibility), migrations 001, 009, 010, 015, 016, shared UI (`views.ts`, `ui_css.ts`) |
| Test baseline (real run, throw-away database, 04/12/2026) | **221 tests, 221 pass, 0 fail, 0 skipped. Typecheck clean.** Matches the V1 handover. (The first run had 1 failure caused by my test setup missing the font package, not by the code; fixed in my setup and re-run.) |
| Branch base | `budget-final` already contains the finished UI redesign (phases 1 to 11), so the approved UI components are available. It does not contain the later Coolify deployment merge that `ready-for-main` has; that merge is a separate, later step. |

## 3. What the code does today (facts the plan relies on)

1. **One engine.** `budgetMonth()` works out every budget figure from transactions on demand. It counts, once per business event, non-voided: expenses, investment put-ins, and repayments of loans taken (by the loan's category). Nothing is stored.
2. **One ledger line per counted entry.** `addEntry()` is the only place that writes transactions, and an expense, put-in or repayment always writes exactly one ledger line, on the account paid from. So "the payment-source account" of any counted entry is simply its ledger line's account, and joining to it cannot double-count.
3. **Budget screens show family sums only.** Members never see accounts, people or notes (CLAUDE.md budget rule, V1 tests, and on-screen text). V1.1 deliberately relaxes this, only for accounts the person is already allowed to see (see section 5). This needs an approved wording change in CLAUDE.md and on the setup screen.
4. **Roles.** `account_access` roles are `view`, `add`, `add_own_edit`; plus the owner (all accounts) and "own" (a member's own wallet). `canSee` = owner, own wallet, or `view`. Only wallets have an owner (`accounts.member_id`); bank and cash accounts do not.
5. **Account kinds** are only bank, cash and wallet. There are no credit cards, so that line of the spec has nothing to build. Archived = `status = 'closed'`.
6. **Entries page** filters only by month and account today. It already hides entries a member may not see, and shows at most 300 rows. It has no category, area or subtype filter.
7. **Saved preferences:** nothing exists for per-user view settings. (Only `users.last_family_id` and a `lastacc` cookie.)
8. **Row-level security:** every family table has a `family_id` policy; the app connects as a limited role. A new column on `members` is covered by the existing `members` policy.

## 4. Technical approach (no second engine)

### 4.1 Calculation

- Move the V1 eligibility rule (the `where` conditions that decide what counts) into one shared SQL fragment. `budgetMonth()` keeps using it with identical behaviour; the new function uses the same fragment.
- New function `budgetByAccount(db, month, allowedAccountIds)`: one query, **for the selected month only**, grouped by account, area and category, joining the single ledger line. It only ever receives account ids the person may analyze, so unauthorized rows are never loaded into the app, let alone rendered.
- Family figures (budget, family utilization, remaining, percentage, carry) come from the **unchanged** `budgetMonth()`. Account selection can never alter them (BA-06, AT-06, AT-07).
- Selected utilization = sum of the selected accounts' rows. Percentage = existing `pctBp(selected, effective)`, shown only when the family budget is above zero.
- Integer paise throughout; existing `safe()` guards. No floating point.
- **Proof of "no second engine":** a test asserts that, with every account selected by an owner, the account rows add up exactly to V1's actual for every category, area and total (AT-05, AT-24).
- Alternative considered and rejected: adding the account to V1's own grouped query. It would reuse even more code, but it changes the most important V1 function and every month of carry-forward data runs through it. Keeping V1's query structurally untouched is safer.

### 4.2 Who may analyze which account (role mapping)

| Existing access | Can analyze in Budget? | Shown in selector | Drill-down to entries |
|---|---|---|---|
| Owner (family admin) | Yes, every account including closed ones and other members' wallets | Yes | All entries (existing Entries rules) |
| Member's own wallet (`own`) | Yes | Yes | All entries on it |
| `view` on an account | Yes | Yes | All entries on it |
| `add` | **No** (entry permission does not grant analysis) | **No. Name never sent** | Not offered |
| `add_own_edit` | **No** | **No** | Not offered |
| No access | No | No | No |

The family totals stay visible to everyone, exactly as in V1, including spending from accounts the person cannot analyze. Their contribution is never named, itemized or shown as an "other accounts" figure.

This mapping is computed once on the server from `myAccounts()` + `canSee()` (the existing mechanism). Every account id from the URL, the form or the saved preference is checked against it.

### 4.3 Selection modes

| Mode | Meaning | Stored as |
|---|---|---|
| All accounts | Every account the person may analyze, now and in future (new accounts join automatically) | the word `all` |
| My accounts | **Needs owner decision, see 9.2.** Recommended: own wallet plus analyzable accounts the person has recorded at least one counted entry on | the word `mine` (worked out live) |
| Custom | The ticked accounts. Newly created accounts are not added automatically | the list of account ids |

First-time default: All accounts.

Closed accounts: shown in the selector (marked "Closed") only if they have counted spending in any month, so the list is not cluttered. Included automatically in "All accounts" when the person may analyze them.

### 4.4 Saving the selection (needs approval, three options)

| Option | What it is | Pros | Cons |
|---|---|---|---|
| **A (recommended): one new column on `members`** | `members.budget_view jsonb` (null = default). Holds `{mode, accounts[]}` | A member row is already one person in one family, so "separate per user and family" is automatic. Existing row-level security already covers it. One small migration, trivially reversible | Schema change (needs your OK) |
| B: a new small table | `budget_account_prefs(family_id, member_id, mode, account_ids)` with its own row-level security | Cleaner if more saved view settings follow | Larger migration for the same result |
| C: no database change | A cookie per browser | No schema change | Lost on another phone, or if cookies are cleared. Weaker than "remember across sessions" |

For A: migration `017_budget_view.sql` (`alter table members add column budget_view jsonb`), plus a rollback SQL statement added to `docs/BUDGET_RELEASE_AND_ROLLBACK.md`. It stores a preference only, never money, and no existing row changes.

Rules, any option: every saved id is checked against the current allowed set on every page load; revoked or foreign ids are dropped silently (never shown, never widened); if a custom list becomes empty the page falls back to All accounts with a one-line notice. A saving request with an unknown, foreign or unauthorized id is refused with a plain message. Maximum list length is bounded.

### 4.5 Page structure

1. Existing header and month picker. 2. New account selector (closed label: "All accounts", "My accounts" or "3 accounts selected"). 3. Existing coverage card and family summary (unchanged). 4. New collapsible account-wise summary. 5. Area switch (Expenses, Investments, Loan repayments). 6. Category cards. 7. Per-category account breakdown, collapsed by default. 8. Drill-down links.

Month and area live in the page address (`/budgets?month=2026-12&area=expense`), so switching them keeps the selection because the selection is saved on the server, not in the address.

## 5. Impacted files

| File | Change |
|---|---|
| `src/budgets.ts` | Shared eligibility fragment; `budgetByAccount()`; `resolveSelection()` (modes, validation, pruning). V1 behaviour unchanged |
| `src/budget_screens.ts` | Account selector, summary, category cards with breakdown, `POST /budgets/accounts` (save selection), area switch |
| `src/entries.ts` | New optional filters for drill-down (budget area and category) using the same shared fragment; "Back to Budget" link; "showing latest 300" note |
| `src/ui_css.ts` | A few shared styles (selector panel, account card, segmented bar, selected-amount bar) built from existing tokens |
| `src/views.ts` | Only if a small shared helper is needed (e.g. a segmented bar) |
| `migrations/017_budget_view.sql` | Only if option A or B is approved |
| `test/budget_accounts.test.ts` (new) and additions to `test/budget_screens.test.ts` | See section 8 |
| Docs | See section 10 |

Not touched: Home dashboard code, setup/allocations/audit code, carry-forward code, ledger writing code, roles.

## 6. Drill-down and the return path

- Link from an account row: `/entries?month=2026-12&account=<id>&budget=expense&category=<id>` (`category=none` for loan repayments whose loan has no category).
- Entries applies the same shared eligibility fragment plus the area and category, so the list is exactly the entries behind the number. Voided entries are excluded in this mode (they are not counted).
- Existing Entries permissions stay: the account must be one the person can see, and the usual per-entry visibility still applies. For `view` and own-wallet accounts that is every entry on the account, so the list adds up to the figure. Nothing is bypassed.
- Return: Entries shows "Back to Budget" built by the server from the validated month and area only (never a free web address). The selection comes back because it is saved.
- Limits to know: Entries shows 300 rows at most. Plan: add "Showing the latest 300 of N" so a long list never silently disagrees with the number. For the owner, V1's Entries normally shows voided rows with a tag; the drill-down hides them.

## 7. Edge cases (expected behaviour)

| Case | Behaviour |
|---|---|
| No eligible accounts (member with only Add access) | Selector and summary hidden; a one-line note; family figures shown as today; no account names anywhere |
| No selected accounts | Cannot be saved ("Choose at least one account"). A saved list that became empty falls back to All with a notice |
| Selected account with zero spending | Listed with ₹0; never hidden |
| Account closed after spending | Still selectable and included when the person may analyze it; marked "Closed" |
| Permission revoked after saving | Dropped on the next page load, never shown; saved value corrected on next save |
| Newly created account | Joins All accounts automatically; not added to Custom; My accounts follows its rule |
| Ownership change | "My accounts" is worked out live; Custom keeps ids but only those still allowed |
| Family switch | Selection is per person per family; the other family's list is never read |
| Month / area switch | Selection kept (saved server-side) |
| Zero allocated budget | Family budget ₹0 shown as "₹0 budget"; no percentage; clearly different from "Not budgeted" |
| Unbudgeted category | Appears with selected amount and breakdown, "Not budgeted", no percentage; included in summary |
| Uncategorized qualifying entry | Loan repayment with no category appears as "Loan repayments (no category)" as in V1 |
| Overspent category | Family bar capped, words say "Over by"; selected % can exceed 100% in words |
| Carry-forward | Family "available" already includes carry; selected % is against that effective amount; carry itself untouched |
| Voided entries | Excluded (same fragment), also from drill-down |
| Backdated entry | Counted in the month of its date; recalculates on the next load (nothing stored) |
| Historical loan category change | Follows V1 behaviour exactly (category taken from the loan today) |
| Budget off or not started in month | V1 "no budget" state; no account section |
| Excluded entries (income, transfers, take-outs, loan money in, loans given) | Never counted, because the same fragment is used |
| Drill-down with restricted visibility | Existing Entries rules apply; account links only offered for analyzable accounts |
| Tampered address (foreign or unknown account id, bad month or area) | Safely ignored or refused; no data from other families (row-level security) |

## 8. Test plan (AT-01 to AT-40)

Types: **A** automated server test, **S** screenshot or browser check, **M** manual owner check, **R** existing regression suite.

| AT | How | AT | How |
|---|---|---|---|
| 01 admin selects all | A | 21 cross-family access prevented | A (two families) |
| 02 member authorized only | A | 22 drill-down filters | A |
| 03 multiple at once | A | 23 drill-down permissions | A |
| 04 selected utilization correct | A (spec example 15,000 / 12,000 / 6,000) | 24 summary reconciles | A |
| 05 contributions reconcile | A (against V1 totals) | 25 summary covers three areas | A |
| 06 family utilization unchanged | A | 26 voided excluded | A |
| 07 remaining unchanged | A (must not show 9,000) | 27 backdated | A |
| 08 expense breakdown | A | 28 zero budget, no bad percent | A |
| 09 investment attribution | A | 29 empty / zero spending | A |
| 10 loan repayment attribution | A | 30 Home unchanged | A (exact-output comparison of the Home budget block) and R |
| 11 unbudgeted | A | 31 carry unchanged | A and R |
| 12 archived accounts | A | 32 coverage unchanged | A and R |
| 13, 14, 15 the three modes | A | 33 setup unchanged | R |
| 16 persists after logout/login | A (log out, in again, same selection) | 34 V1 tests pass | R: all 221 |
| 17 persists across month and area | A | 35 responsive layouts | S: 320, 360, 390, 414, 768, 1024, 1280 |
| 18 isolation users and families | A | 36 accessibility | A (labels, order) plus S/M (keyboard, 200% zoom, contrast measured) |
| 19 revoked respected | A | 37 performance | A (query count and timing on a large seeded month) |
| 20 bad ids rejected | A | 38 no unauthorized data in HTML | A (searches the page for names and amounts) |
| 39 return keeps context | A | 40 owner acceptance | M (Gate 5) |

Existing V1 tests assert that members see no account names on the Budget page. Their fixture member has only Add access, which remains "cannot analyze", so I expect them to pass unchanged. If any must change because of the approved relaxation, I will list it explicitly and never weaken a test silently.

The handover will separate automated results from manual or browser checks and will not claim a device, accessibility or security check that was not run.

## 9. Decisions, flags and ambiguities for the owner

### 9.1 Needs approval (as the spec requires)

| # | Item | Recommendation |
|---|---|---|
| 1 | **Database change** for saved selection (section 4.4) | Option A: one nullable column on `members`, migration 017, with rollback |
| 2 | **CLAUDE.md Budget rule** currently says "members never see accounts". V1.1 changes this for accounts the member can already see. Also the setup page text "Who sees what" and the Budget footer note | Approve a precise rewording; I will draft it |
| 3 | **New dependencies** | None needed |
| 4 | **Architecture changes** | None: same server-rendered pages, same engine, new query beside it, small shared SQL fragment |

### 9.2 Ambiguous in the spec (my default shown, please confirm)

1. **"My accounts".** Only wallets have an owner; bank and cash accounts do not. Options: (a) own wallet only; (b) own wallet plus analyzable accounts I have recorded a counted entry on (recommended: useful for the owner too, no schema change); (c) own wallet plus all accounts I have View on (for most members this equals All accounts).
2. **Tabs.** The V1 page shows the three areas stacked, not as tabs. The spec says tabs. I recommend a three-way switch (existing control) so the longer account detail stays readable; the family summary at the top stays on every tab. Alternative: keep stacked areas.
3. **Selector style.** The spec allows a bottom sheet or a responsive panel. I recommend a native panel that opens in the page (works without scripts, cannot cover the bottom navigation or the keyboard). A true bottom sheet needs script and extra overlap testing.
4. **"Clear selection".** Proposed: unticks everything on the panel (needs a tiny script; without scripts the "All accounts" choice covers it). An empty selection is never saved.
5. **Selected-account bar colour.** Needs a visually distinct but on-brand indicator from existing tokens; meaning is always also in words. The three-segment account bar needs three distinguishable tones; I will reuse existing tokens and measure contrast, and ask first if a new token is needed.
6. **Credit cards.** Not supported by the app today, so nothing to build.
7. **Preference writes have no CSRF token** (the app-wide gap; `docs/SECURITY_TASK_CSRF.md`). The new save action only changes a view preference, so I judge the risk low, but it is another reason to schedule the CSRF task before public release.

### 9.3 Performance (no N+1)

Today a Budget page makes about five fixed queries. V1.1 adds a constant two or three: the person's account list (existing function), one month-only grouped account query, and the saved selection (read together with the person's own record, so likely none extra). No loop runs a query per category or per account. The existing index on `ledger_entries(account_id)` and the date index on transactions cover the new query. AT-37 will measure query count and time on a large seeded month against V1.

## 10. Documentation updates

| Document | Update |
|---|---|
| `docs/PRD.md` | New section 4E "Account-wise utilization (V1.1)" as an incremental enhancement; 4D left as the finalized V1 record |
| `docs/DATA_MODEL.md` | The new column, if approved |
| `docs/PROJECT_HANDOVER.md` | Module list and run notes |
| `docs/BUDGET_MODULE_HANDOVER.md` | One pointer line only; V1 release and acceptance records preserved |
| `docs/BUDGET_V1_1_ACCEPTANCE.md` (new) | AT-01 to AT-40 checklist, kept apart from the V1 checklist |
| `docs/BUDGET_RELEASE_AND_ROLLBACK.md` | Migration 017, backup before, rollback statement |
| `CLAUDE.md` | Budget rule reworded (only after approval) |
| `docs/BUDGET_V1_1_HANDOVER.md` (new, at the end) | The 23 sections the spec requires, with screenshots and evidence |

## 11. Build order after approval (one module, one thread)

1. Shared rule, `budgetByAccount`, selection rules, migration, with their tests.
2. Entries filters, back link, 300-row note, with tests.
3. Selector, summary, category cards, area switch.
4. Security and performance tests, screenshots (all widths, keyboard, 200% zoom, contrast), docs, handover.

I will stop and report after each step if you prefer; the spec's gates stay as written (no push, merge or deploy without approval).

## 12. What I did not do or verify

No code was changed. No browser, device, accessibility or performance testing is claimed in this plan: those are planned for Gate 3. The baseline run used a throw-away database and a copy of the branch, not your development database.
