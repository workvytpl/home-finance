# Budget Module V1: staging acceptance checklist

For the owner (and one family member) on **staging**, not production. Use test data only. Mark each line Pass / Fail / Not tried and write the date. Anything that fails: note the screen, what you did, and a screenshot. Release is described in `docs/BUDGET_RELEASE_AND_ROLLBACK.md`.

Before you start: staging has the backup taken, `/healthz` shows `ok`, you have one owner login and one member login (the member has Add on one account and no access to a second account). Create a staging family with three or more categories in each of Expenses, Investments and Loans.

## A. Financial calculations (use these exact numbers)

Today is month M. Set the budget to start in M.

| # | Do | Expect | Result |
|---|---|---|---|
| A1 | Budget settings: Rent ₹10,000 (leftovers: carry unused), Groceries ₹12,000 (start fresh), Mutual fund ₹10,000, loan category EMI ₹3,000. Review, then Save | Budget page shows all four; "Monthly amounts" ₹35,000.00 | |
| A2 | Add expense Rent ₹7,000 | Saved message says ₹3,000.00 left of ₹10,000.00. Budget page Rent: Left ₹3,000.00, 70% used | |
| A3 | Add expense Groceries ₹14,000 | Over by ₹2,000.00, red bar plus the words "Over by"; the entry still saves | |
| A4 | Add expense in a category with no amount (₹500) | Appears under "Not budgeted"; counts in the Expenses total and "Spent or put in" | |
| A5 | Add income ₹50,000 while the needed amount is ₹1,00,000 (or scale: set amounts so needed = 2 x income) | Coverage 50%, shortfall equals income; income ₹1,20,000 vs needed ₹1,00,000 gives 120% and ₹20,000 surplus | |
| A6 | Void the income entry | Coverage falls at once | |
| A7 | Transfer ₹5,000 between accounts; add an account with a large opening balance; record an investment value | None of the budget figures or coverage move | |
| A8 | Investment: put in ₹4,000, then take out ₹1,000 | Utilization shows ₹4,000 (put-in only). On the form, "Take out" shows no budget block | |
| A9 | Loan taken: add loan with category EMI, record Loan received ₹1,00,000, then Repayment ₹1,000 | The repayment form shows the EMI block; after saving, EMI left ₹2,000.00. Loan money in does not count. A loan **given** shows no budget | |
| A10 | Backdate an expense into last month (budget not on then) | Saves; no budget sentence; this month unchanged | |
| A11 | Next month (or change your device date on staging only if allowed): Rent carry-unused with ₹3,000 left | Rent available ₹13,000.00 (₹10,000 + ₹3,000). Groceries (start fresh) back to ₹12,000.00 | |
| A12 | Large amount: expense ₹12,34,567.89 | Shown with Indian grouping, no wrapping or cut-off on a phone | |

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
| B9 | Set and change a loan's category on the loan page | Saved; repayments before the change are re-labelled | |
| B10 | Home | Coverage card sits under the month picker; the three area rows match the Budget page | |
| B11 | Add entry: change category, then the date, then switch Expense / Investment / Loan | The block under the category updates each time; a date in a month before the budget shows nothing | |
| B12 | Add entry with JavaScript turned off (browser setting) | The block still shows; "Update budget" reloads it keeping what you typed; Save works | |
| B13 | Menu | Only one of Budget / Budget settings is highlighted on each page | |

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
| Functional workflows (A, B) passed | |
| Permissions (C) passed | |
| iPhone / Safari (D) passed | |
| Android (E) passed | |
| Open defects (list) | |
| **Owner acceptance on staging** | |
| **Production approval** (separate decision) | |
