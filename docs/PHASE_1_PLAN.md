# VeeduPay Phase 1 plan: loan and investment editing, list and notes

Covers CR-01, CR-02, CR-03, CR-07, CR-08. Status: PLAN ONLY. No code, no schema change, no dependency added. Nothing starts until the owner approves.

## 1. Starting point (verified)

| Item | Result |
|---|---|
| Branch and commit | `main` = `origin/main` = `368437a` (merge of PR #3 "ready-for-main") |
| Budget V1.1 hardening | Included. Commit `d0a2886` is an ancestor of `main`. Last migration is `017_budget_view.sql`, so the next is `018`. |
| Uncommitted files in the folder | `BUDGET_V1_1_HANDOVER.md` (root copy) and `docs/BUDGET_V1_1_PRODUCTION_PLAN.md`. Untracked, left alone. |
| Typecheck | Clean (`npm run typecheck`). |
| Tests | 253 items reported: 251 pass, 2 fail. See below. Counting the 2 tests inside the failed file, the full suite is 254, not the 253 in the spec. The extra test was not traced to a commit. |
| Runtime | Ran inside the existing `homefinance-app-1` container: Node 24.23.0, same major as the production image (`node:24-alpine`). This Mac has Node 26.7, which is NOT production, so I did not use it. Tests used the separate `hms_test` database; the dev `hms` data was not touched. |

The 2 failures are gaps in the old test container, not in the code:
- `brand.test.ts` (Inter font): the container has no `@fontsource/inter` package, so `/fonts` returns 404.
- `budget_v1_1_checks.test.ts` (2 tests, never ran): the container has no `/app/scripts` folder, so `budget_reconcile.sql` is missing.

So 251 are proven passing, 3 are unproven. Before Phase 1 code starts I will rebuild or refresh the test setup so all 254 run, and re-report.

## 2. What the schema and code show today

| Question | Answer |
|---|---|
| Is the loan end date nullable? | No. `loans.end_date date not null check (end_date >= start_date)`. CR-02 needs a migration (drop NOT NULL; the check still works with null). |
| Where else is the loan end date used? | Only `src/loans.ts`: the overdue flag, list sort order, the "ends" text and the detail page. No reminder or budget code reads it (Reminders have their own end date). Null needs handling in those 4 places and the type. |
| Loan fields now | direction, counterparty (the lender or borrower), total, paid_before, start, end, status, note (200 chars max in code), created_by, category_id (budget category, added in 015). |
| Loan "funding account" | Does not exist on the loan. Accounts live on each transaction. So no loan edit can touch an account, and the "restricted once transactions exist" rule is met by never touching transactions. |
| Investment fields now | name, kind (fd, mutual_fund, stock, gold, ppf, insurance, other), status, note (200 chars in code), created_by. Plus `investment_values` history. |
| Missing for CR-07 | institution, start date, maturity date, expected return, maturity amount, policy/folio/reference, and an investment-level category. None exist. Schema approval needed. |
| Investment category today | There is none on the investment. Each put-in entry carries its own category, and the budget reads that. |
| Loan category today | `loans.category_id`. The budget reads it live for every repayment (`CAT_EXPR` in `src/budgets.ts`). Changing it already re-classifies all history and carry on the next view, because nothing is stored. Only the owner can change it, and it is logged in `budget_audit`. |
| Investment "original amount" | Not stored. It is the sum of put-in entries. Editing never touches it. |
| Audit table | Only `budget_audit`, which is budget-only by design (fixed list of actions). Nothing audits loan or investment edits. |
| Concurrency token | None on loans or investments. |
| Who can change a loan or investment today | The owner, or the member who created it or recorded money on it (status, value, category). CR-01 and CR-07 say admin only for the new edit. |
| Notes today | Shown on the investment detail in a small hint line, HTML-escaped, but line breaks are lost and the note is cut at 200 characters. |
| Financial corrections | By void only (`voidEntry`). No transaction is edited in place. Phase 1 keeps it that way. |

## 3. Proposed changes

### 3.1 Schema: one migration, `018_loan_investment_edit.sql` (needs approval)

| Change | Purpose | Risk |
|---|---|---|
| `loans.end_date` drop NOT NULL | CR-02 | None to existing rows. |
| `loans.updated_at timestamptz not null default now()` | Stale-edit check (P1-12) | None. |
| `investments` new nullable columns: `institution text`, `start_date date`, `maturity_date date`, `expected_return_bp integer` (7.25% stored as 725), `maturity_paise bigint`, `reference text`, `category_id uuid` (type `investment`, same family-checked key as loans), `updated_at timestamptz not null default now()` | CR-07 | All empty for existing rows. Checks: maturity on or after start, amounts not negative. |
| New table `record_audit` (family, actor, `loan` or `investment`, record id, before and after as JSON, time). Insert-only, row-level security like `budget_audit`, no update or delete for the app role | Audit (P1-12) | New table, no existing row touched. |

Production is live, so the migration needs, before it runs: a verified backup (`scripts/backup-db.sh`), a restore into an isolated database, and a rollback rehearsal. The rollback script follows the `BUDGET_ROLLBACK.sql` pattern. One catch: putting NOT NULL back on `end_date` only works if no loan has a blank end date by then, so the rollback will refuse (or ask for a date) in that case. Staging first, as per the spec. Nothing is run against production by me.

### 3.2 Code (no new dependency)

| Area | Change |
|---|---|
| Loan edit (CR-01) | New `GET/POST /loans/:id/edit`, admin only. Editable: who with, budget category, note, start date, end date (optional). Not editable: total, amount already repaid, direction. Validation: end not before start; start not after the earliest linked entry. Category change goes through the existing `setLoanCategory`, so its audit and budget concurrency check are reused. |
| Optional end date (CR-02) | Create and edit accept blank, stored as null, shown as "Not specified". Not overdue, sorted last, no reminder. |
| Loan list (CR-03) | Filter links All, You owe, Owed to you (plain links, work without JavaScript). Two separate totals, never netted. Per-filter empty text. Closed and fully repaid loans keep their chips and stay in the list. |
| Investment edit (CR-07) | New `GET/POST /investments/:id/edit`, admin only. Editable: name, type, institution, category, start, maturity, expected return, maturity amount, reference, note. Not editable: invested amount (derived from entries), money entries, valuations. |
| Investment category (CR-07) | New optional `investments.category_id`. Budget rule: use the investment's category when set, otherwise the entry's own category as today. Existing numbers do not change until the owner sets one. Needs a one-line change to the shared budget category expression and its queries. |
| Category change confirmation | Before saving, a preview page: how many non-voided entries and how much money move, by month, from the old to the new category, with a note that carry-over is recalculated. Save only after the owner presses Confirm. Also written to `record_audit`. |
| Notes (CR-08) | Investment detail (and loan detail, same helper) shows the note in a multi-line block, escaped, line breaks kept, with "No notes" when empty. Note limit 200 to 1,000 characters (code only). |
| Audit and stale edits | Every save writes before and after to `record_audit`. The edit form carries the record's `updated_at`; if it changed meanwhile, the save is refused with "This was changed by someone else. Reload and try again." |
| Detail pages | "Last edited by NAME on DD/MM/YYYY" and a short edit-history list for the owner. |

### 3.3 Docs
Update `docs/PRD.md`, `docs/DATA_MODEL.md` (new columns, nullable end date, `record_audit`), `docs/PROJECT_HANDOVER.md`, and write `docs/PHASE_1_HANDOVER.md` as the spec requires. `CLAUDE.md` only if approved.

## 4. Screens

| # | Screen | New or changed |
|---|---|---|
| 1 | Loans list | Changed: filter links, two totals, per-filter empty states |
| 2 | Loan detail | Changed: Edit button (admin), "Not specified", notes block, last edited, history |
| 3 | Loan edit | New |
| 4 | Loan category change confirmation | New |
| 5 | New loan | Changed: end date optional |
| 6 | Investment detail | Changed: new fields, notes block, Edit button, last edited, history |
| 7 | Investment edit | New |
| 8 | Investment category change confirmation | New (same component as 4) |
| 9 | New investment | Changed: new optional fields |

All use the existing shared form, field, group, chip, banner and button components. No new component, no new style. Evidence at 320, 360, 390, 414, 768, 1024, 1280 px, keyboard, 200% zoom, bottom-bar overlap and measured contrast, as CLAUDE.md requires. Anything I cannot run (real devices, Safari, screen readers) will be named.

## 5. Test matrix

All tests use synthetic data and the money-logic style of the existing `loans.test.ts` and `investments.test.ts`.

| ID | What is proven | Tests (planned) |
|---|---|---|
| P1-01 | Admin edits allowed loan fields | Save each field; page shows it; ledger balances identical |
| P1-02 | Non-admin and cross-family IDs denied | Member, view-only and wrong-family POST and GET on edit routes get refused; row unchanged |
| P1-03 | Restricted fields cannot change by crafted POST | Extra `total`, `direction`, `before`, `status` fields ignored; values unchanged |
| P1-04 | Blank end date round-trips | Create blank, edit blank, edit to a date and back; shows "Not specified"; not overdue; sorted last |
| P1-05 | Invalid dates rejected | End before start; start after earliest entry; bad format; messages are actionable |
| P1-06 | List filters and totals reconcile | All, You owe, Owed to you; two totals equal the sum of open loans per direction; never netted; empty states; closed loans keep history |
| P1-07 | Investment allowed fields persist | Each new field saved and shown; basis-point and paise round trip; maturity before start rejected |
| P1-08 | Restricted investment edits rejected | Crafted invested, status, account or entry fields ignored; non-admin and cross-family denied |
| P1-09 | Notes visible and escaped | Script tag shown as text; line breaks kept; empty state; a user without notes access gets nothing |
| P1-10 | Metadata edits keep ledger | Balances, entries, voids and valuations identical before and after |
| P1-11 | Category change reconciles budget and carry | Old and new category totals move by exactly the preview amount for every month; carry recalculated; all 4 budget exception counts stay 0; unset investment category leaves numbers unchanged |
| P1-12 | Audit and stale edits | Before and after, actor and time recorded; no secrets in the record; second save with an old token refused; two simultaneous saves, one wins |
| Extra | Migration | Apply 018 to a copy with existing loans and investments; rows and totals unchanged; rollback rehearsal |
| Extra | Regression | Full existing suite (254), CSRF test of the new POSTs, Budget V1.1 and Reminders |

## 6. Decisions needed from the owner

| # | Decision | My recommendation |
|---|---|---|
| 1 | Approve migration 018 as listed in 3.1 (new columns, nullable end date, `record_audit`, `updated_at`) | Approve |
| 2 | Loan total, direction and "already repaid" in Phase 1 | Never editable. If wrong, close the loan and add a new one. Smallest and safest. Alternative: editable only while the loan has had no entry at all, including voided. |
| 3 | Investment-level category that overrides the entry category in the budget, only when set | Approve. It is the only way a category edit can reclassify history for investments, and it changes nothing until set. Alternative: skip category for investments in Phase 1 and drop part of P1-11. |
| 4 | Do voided entries block a date change? | No. Only non-voided entries limit the start date. Voided entries still block the amount and direction rules in decision 2. |
| 5 | Who can read notes | Admin and the member who created or recorded on that loan or investment. A member who only has View on a paying account would not see notes (they still see amounts, as today). |
| 6 | Note length 200 to 1,000 characters | Approve (code only, no schema) |
| 7 | Audit in a new `record_audit` table, not `budget_audit` | Approve. `budget_audit` is budget-only by design. |
| 8 | Stale-edit protection by `updated_at` token | Approve |
| 9 | Loan list totals ignore the filter (always show both, never netted) | Approve |
| 10 | Investment type change | Allowed any time, with a warning. Maturity fields are shown only for fixed deposit, PPF/NPS, insurance and other. A closed investment cannot change type. |
| 11 | Test setup | I refresh the test container (font package, scripts folder) so all 254 run. No dependency is added. |

## 7. Not in Phase 1
Interest, EMI, principal/interest split, credit facilities, insurance module, export, import and family migration (Phases 2 to 5). No push, no deploy, no production migration.
