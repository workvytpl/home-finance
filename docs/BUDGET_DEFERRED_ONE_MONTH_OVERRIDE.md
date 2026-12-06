# Deferred enhancement: one-month budget override (NOT built)

Status: **deferred by the owner. Nothing implemented in V1.** This note only preserves the idea and the design room that already exists.

| Item | Detail |
|---|---|
| What it would do | Let the owner change one category's amount (or reset its carry) for a single month without changing later months. Example: a one-off ₹20,000 medical month, then back to ₹5,000. |
| Why it is not in V1 | The spec allowed it to wait (BUD-06). V1 edits take effect from next month and never rewrite a started month. |
| Room already left | Amounts are stored as versions per category and effective month (`budget_allocations`). An override is the same row for one month followed by a row that restores the previous amount; or a small `budget_overrides` table read by `budgetMonth`. No existing table or calculation would need to be rebuilt. |
| Rules to decide first | Which months may be overridden (current and future only, as now); whether an override carries forward; how it shows on the Budget page and in the Add entry block ("one-off"); audit text; how it interacts with a cancelled or switched-off budget; whether the owner can undo it. |
| What it must keep | Integer paise; past months frozen by the database; owner-only changes; derived on demand; members see sums only; no new notifications. |
| Approval path | A new plan (user flow, screen layout, data change, acceptance criteria, test plan), the owner's approval, then its own thread. Needs a schema decision. |
