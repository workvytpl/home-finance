# Budget Module V1: staging acceptance checklist

For the owner (and one family member) on **staging**, not production. Use test data only. Mark each line Pass / Fail / Not tried and write the date. Anything that fails: note the screen, what you did, and a screenshot. Release is described in `docs/BUDGET_RELEASE_AND_ROLLBACK.md`.

**Release gates (must all be done before this checklist and before any production release):** see `docs/BUDGET_RELEASE_AND_ROLLBACK.md` section 3. In short: a verified backup, a successful restore into an isolated database with matching counts, and the rollback script rehearsed on the restored copy.

Before you start: staging has the verified backup, `/healthz` shows `ok`, you have one owner login and one member login (the member has Add on one account and no access to a second account). Create a staging family with three or more categories in each of Expenses, Investments and Loans.

## A. Financial calculations (use these exact numbers)

Use **one dedicated staging family** for A1 to A10 and A12 (call it "Calc-1", with an owner and a member, two bank accounts, and one investment). Do not reuse it for anything else. Use a **second dedicated family** ("Calc-2") for A5b if you want coverage figures that do not depend on what A2 to A4 entered. Dates below are today's date unless stated.

Setup amounts (Calc-1, started this month): Rent ₹10,000 (leftovers: carry unused), Groceries ₹12,000 (start fresh), Mutual fund ₹10,000, loan category EMI ₹3,000. **Needed this month = ₹35,000.00** (10,000 + 12,000 + 10,000 + 3,000; no carry in the first month).

| # | Do | Expect | Result |
|---|---|---|---|
| A1 | Budget settings: enter the four amounts above. Review, then Save | Budget page shows all four; "Monthly amounts" ₹35,000.00; coverage "needed" ₹35,000.00 | |
| A2 | Add expense Rent ₹7,000 | Saved message: ₹3,000.00 left of ₹10,000.00. Budget page Rent: Left ₹3,000.00, 70% used | |
| A3 | Add expense Groceries ₹14,000 | Over by ₹2,000.00, red bar plus the words "Over by"; the entry still saves | |
| A4 | Add expense in a category with no amount (₹500) | Appears under "Not budgeted"; counts in the Expenses total and in "Spent or put in" | |
| A5 | Add income ₹17,500, then another income ₹24,500 (total ₹42,000) | After the first: **50%** covered, ₹17,500.00 still needed. After both: **120%** covered, ₹7,000.00 more than needed (₹42,000 against ₹35,000) | |
| A5b | (Optional, separate family Calc-2 with the same four amounts and no spending) Add income ₹17,500 | 50% covered, ₹17,500.00 still needed, with no other entries in the family | |
| A6 | Void the ₹24,500 income | Coverage returns to 50% and ₹17,500.00 still needed | |
| A7 | Transfer ₹5,000 between accounts; add an account with a large opening balance; record an investment value | None of the budget figures or coverage move | |
| A8 | Investment: put in ₹4,000, then take out ₹1,000 | Utilization shows ₹4,000 (put-in only; Mutual fund left ₹6,000.00). On the form, "Take out" shows no budget block | |
| A9 | Loan taken: add a loan with category EMI, record Loan received ₹1,00,000, then Repayment ₹1,000 | The repayment form shows the EMI block; after saving, EMI left ₹2,000.00. Loan money in does not count. A loan **given** shows no budget | |
| A10 | Backdate an expense into last month (budget not on then) | Saves; no budget sentence; this month unchanged | |
| A11 | Carry-forward: use seeded history, not the device date (below) | The values in the table under A11 | |
| A12 | Expense ₹12,34,567.89 in Calc-1 | Shown with Indian grouping, no wrapping or cut-off on a phone | |

**A11 without changing any date.** Past months cannot be created in the app (by design), so carry-forward over several months is checked with seeded history on a **throw-away database that is not staging and not production** (the seed lifts the past-month rule for itself only). The same rules are also covered by automated tests AT-06/07/08 (`test/budgets.test.ts`, "AT-06/07/08: carry examples for all three modes").

1. Start a throw-away PostgreSQL: `docker run -d --name budget-seed-db -e POSTGRES_USER=hms -e POSTGRES_PASSWORD=hms -e POSTGRES_DB=hms -p 55432:5432 postgres:17-alpine`
2. From the repository root: `DATABASE_URL=postgres://hms:hms@localhost:55432/hms node docs/screenshots-budget/seed-and-serve.ts`
3. Open `http://localhost:3199/__login/history`, then use the month picker. "History Family" has a budget that started three months ago (Groceries ₹10,000 carry unused and overspending; Fuel ₹3,000 carry unused; Rent ₹20,000 start fresh).
4. Remove it afterwards: `docker rm -f budget-seed-db`.

Expected (months are relative to today; "this month" = M):

| Month | Groceries (avail / used / result) | Fuel (avail / used) | Rent (avail / used) |
|---|---|---|---|
| M-3 (first) | ₹10,000 / ₹14,000 / over ₹4,000 | ₹3,000 / ₹1,000 | ₹20,000 / ₹0 |
| M-2 | ₹6,000 / ₹9,000 / over ₹3,000 | ₹5,000 / ₹0 | ₹20,000 / ₹20,000 |
| M-1 | ₹7,000 / ₹10,000 / over ₹3,000 | ₹8,000 / ₹0 | ₹20,000 / ₹0 |
| M (this month) | ₹7,000 / ₹2,500 / left ₹4,500 | ₹11,000 / ₹0 | ₹20,000 / ₹0 |

Why: Groceries carries its overspending (10,000 - 4,000 = 6,000; 6,000 - 3,000 = 3,000 taken off 10,000 = 7,000). Fuel carries unused money (3,000 - 1,000 = 2,000 added; then 5,000 and 8,000 carried). Rent starts fresh every month. Needed in M = ₹38,000.00. Screenshots: `docs/screenshots-budget/final-phase5/history-*.png`. M-4 shows "No budget in this month".

## B. Functional workflows (owner)

| # | Do | Expect | Result |
|---|---|---|---|
| B1 | First-time setup, review step, then save | Review writes nothing; Save shows a confirmation | |
| B2 | Type a bad amount ("12abc") | Form returns with a message and your typed values kept | |
| B3 | Change an amount | Message says it applies from next month; this month unchanged (except the very first month) | |
| B4 | Stop a category (clear the amount) | It stops from next month; its history stays | |
| B5 | Setup page on a phone | Expenses open, Investments and Loan repayments collapsed; tapping opens them | |
| B6 | Schedule the budget for next month, then **Cancel the scheduled budget** | Confirmation says nothing else changes; afterwards the budget is off; no entries or balances moved; you can schedule it again | |
| B7 | Switch the budget off (when started) | Stays on until the end of this month; past months stay visible | |
| B8 | Switch on again | New period, no back-fill, no carry across the gap | |
| B9 | Set a loan's category on the loan page, then change it to another loan category (use Calc-1 with a repayment already recorded) | Saved. **Earlier months move too:** the repayment leaves the old category's utilization and appears under the new one in every month it was made, and later carry-forward follows. Saved monthly amounts never change. See the note below the table | |
| B10 | Home | Coverage card sits under the month picker; the three area rows match the Budget page | |
| B11 | Add entry: change category, then the date, then switch Expense / Investment / Loan | The block under the category updates each time; a date in a month before the budget shows nothing | |
| B12 | Add entry with JavaScript turned off (browser setting) | The block still shows; "Update budget" reloads it keeping what you typed; Save works | |
| B13 | Menu | Only one of Budget / Budget settings is highlighted on each page | |

**Note on B9 (loan category changes are retroactive).** The category belongs to the loan, and utilization and carry are calculated from the entries every time a page opens. So changing a loan's category recalculates the previous months in which that loan was repaid, including months that are already finished, and any carry-forward that came out of them. A loan with no category shows its repayments as "Loan repayments (no category)" under Not budgeted until a category is set. Every change is recorded in the audit log. If a family wants history frozen, they should not change a loan's category after repayments have been made.

## C. Permissions and privacy

| # | Do (as the member unless stated) | Expect | Result |
|---|---|---|---|
| C1 | Open Budget and Home | Sums per category only; no account names, people or notes | |
| C2 | Open `/budgets/settings` and `/budgets/disable` directly | Refused (not allowed) | |
| C3 | Add entry as member | Block shows; entry never blocked even when over budget | |
| C4 | Member cannot see the second account's entries anywhere, including through budget figures | No account or entry details revealed | |
| C5 | A member with no part in a loan opens its repayment form URL | No category or budget shown | |
| C6 | Second family (if available): its budget and categories are not visible from the first | Nothing from the other family appears | |
| C7 | Signed out | Budget pages and the hint address send you to sign in | |

## D. iPhone / Safari (real iPhone, Safari)

Test at normal text size, then with large text (Settings, Display, Text Size) and Safari zoom 200%.

| # | Do | Expect | Result |
|---|---|---|---|
| D1 | Budget, Budget settings, Add entry (expense, investment, loan), Home, cancel page | No sideways scrolling; text readable; numbers not cut off | |
| D2 | Open Add entry; tap a field so the keyboard appears | The Save button and the budget block can be scrolled fully above the bottom bar and the keyboard | |
| D3 | Date field and the category list | Native pickers open; the block updates after choosing | |
| D4 | Collapsible groups on settings | Tap to open and close; fields keep what you typed | |
| D5 | Rotate to landscape | Layout holds; bottom bar does not cover content | |
| D6 | Notch / home bar | Header and bottom bar clear the notch and home indicator | |
| D7 | VoiceOver on the Budget page and the block | Headings, labels and amounts are read in a sensible order; the bar's meaning is also in words | |
| D8 | Private browsing / cookies blocked | Sign-in still works as before (no budget-specific change) | |

## E. Android (real phone, Chrome)

Repeat D1 to D7 on Chrome for Android (TalkBack for D7). Also: the Back button returns to the previous screen; the on-screen keyboard does not hide Save.

| # | Result |
|---|---|
| E1 to E7 | |

## F. Also try (optional)

Firefox desktop; Safari on Mac; a tablet; browser zoom 200% on a laptop. **Known issue (separate task):** at phone 200% zoom the shared header menu is slightly wider than the screen on every page (`docs/UI_FRAMEWORK_TASK_HEADER_OVERFLOW.md`). Do not fail the budget module for that; note whether it is worse on budget pages.

## G. Sign-off

| Item | Name / date |
|---|---|
| Release gates G1 to G3 passed (verified backup, isolated restore, rollback rehearsal) | |
| Functional workflows (A, B) passed | |
| Permissions (C) passed | |
| iPhone / Safari (D) passed | |
| Android (E) passed | |
| Open defects (list) | |
| **Owner acceptance on staging** | |
| CSRF protection resolved (gate G4, before public production release) | |
| **Production approval** (separate decision) | |
