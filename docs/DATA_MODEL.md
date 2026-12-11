# VeeduPay (earlier name: Home Management System, HMS): Data Model (v0.4: families, built)

Status: sections 1 to 8 describe the single-family base. **Section 9 is the families change, now fully built**: 9.1 to 9.10 are the design, 9.11 to 9.16 say what was actually built in each step (where they differ, the "as built" sections win).
Marks: **(DECIDED)** = you confirmed. **(GUESS)** = my assumption. **(OPEN)** = question for you (also in PRD.md section 11).

## 1. Core rules

| Rule | How it is kept |
|---|---|
| Money = whole paise (₹1 = 100) | Stored as Postgres `bigint`, named `*_paise`. Never decimal or float. The screen converts to ₹ only for display |
| Balances never stored | Always opening balance + sum of ledger entries |
| Every transaction balances | A transfer has two entries that add to zero. Other types have one entry (money entering or leaving the household) |
| Nothing hard-deleted | Edits and removals "void" a transaction (`voided_at`). Voided ones are ignored in every total |
| Dates | `date` for the day the money moved (India time); `timestamptz` for when it was typed in |
| Rates | Stored in basis points: 10.5% a year = `1050` |
| Primary keys | `uuid` |

## 2. Tables

(Short names. `pk` = primary key, `fk` = points to another table, `?` = optional.)

### People and login

| Table | Columns | Notes |
|---|---|---|
| `users` | id, email (unique), password_hash, email_verified_at?, created_at | One per login |
| `members` | id, name, phone?, date_of_birth?, is_admin, user_id? (unique, fk users), active | A person in the household. user_id is empty only until the invite is accepted; every member has a login (DECIDED). Exactly one admin (DECIDED). Phone and date of birth are optional, edited by the member on their own profile (DECIDED) |
| `invites` | id, email, member_id (fk), token_hash, expires_at, accepted_at?, invited_by (fk members) | Sign-up only works with a valid invite. Token stored hashed |
| `password_resets` | id, user_id (fk), token_hash (unique), expires_at, used_at?, created_at | Forgot password. One-time link, only the hash is stored; asking again voids older links; using it ends all the user's sessions. **Built with 60 minutes and no wait; proposed change to 10 minutes and a 60-second wait (section 9.10)** |
| `sessions` | token_hash (pk), user_id (fk), expires_at, created_at | Decided in Setup: random cookie token, only its hash is stored, 30 days. No login library; passwords use scrypt |

### Accounts and access

| Table | Columns | Notes |
|---|---|---|
| `accounts` | id, name, kind (`bank`/`cash`/`wallet`), member_id? (fk, only for wallet), opening_balance_paise, opening_date, status (`active`/`closed`) | Wallet = one per member, auto-created with the member. Opening balance may be negative; accounts may go negative with a warning (DECIDED). Closed accounts keep history |
| `account_access` | member_id, account_id, role (`view`/`add`/`add_own_edit`) — pk (member_id, account_id) | The admin needs no rows (sees all). A member's own wallet needs no row either |

### Categories

| Table | Columns | Notes |
|---|---|---|
| `categories` | id, name, type (`income`/`expense`/`investment`/`loan`), active, icon? (key from a built-in icon set; empty = type icon) | Admin-managed. Unique (type, name). Hide with active=false, never delete once used. Starter list seeded, e.g. Salary, Rent, Fuel, Tax, Groceries |

### Transactions and ledger

| Table | Columns | Notes |
|---|---|---|
| `transactions` | id, type (`income`/`expense`/`transfer`/`investment`/`loan`), subtype?, txn_date, amount_paise (> 0), category_id?, member_id, note?, receipt_path?, investment_id?, loan_id?, client_id (unique), created_by, created_at, voided_at?, voided_by?, void_reason? | `member_id` = who spent / received / handed over. `subtype`: investment → `put_in`/`take_out`; loan → `disburse`/`repayment`. `client_id` is made by the phone for each save, so a double-tap or retry cannot create two entries |
| `ledger_entries` | id, transaction_id (fk), account_id (fk), amount_paise (signed, not 0) | The only thing balances are added up from. Plus = money in, minus = money out |
| `audit_log` | id, at, by_member_id, table_name, row_id, action, before (json), after (json) | (GUESS) Written on every edit or void, so you can see who changed what |

Built in the Entries module: `transactions` with `receipt_path` (file name of the photo kept in the receipts folder, a Docker volume; 2 MB max, JPEG/PNG/WebP) but without `subtype`, `investment_id`, `loan_id` yet (added by the modules that need them), and `audit_log` not yet (no in-place edits exist; only void). A database trigger checks at commit that entries add up per type.

### Allowances and cash counts

| Table | Columns | Notes |
|---|---|---|
| `allowance_rules` | member_id (pk), amount_paise, day_of_month (1–28), from_account_id, active | Monthly allowance |
| `allowance_confirmations` | member_id, month (e.g. 2026-12), transaction_id — pk (member_id, month) | Created when the owner taps Confirm; the pk stops paying twice in a month |
| `cash_counts` | id, member_id, counted_on, amount_paise, created_by, created_at | The member's "count cash in hand" entries (DECIDED). Does not change any balance; only used for the leakage gap |

Built in the Wallets module: all three tables as above. One addition to the draft: `cash_counts.created_at` (so two counts on the same day have an order; the latest wins). The monthly confirmation is a normal transfer made with a client_id derived from member + month, so a double tap cannot pay twice. Leakage gap = wallet balance as of the count's date minus the counted cash (positive = money missing). Given/logged/returned on the Wallets page are all-time totals.

### Investments

| Table | Columns | Notes |
|---|---|---|
| `investments` | id, name, kind (e.g. fd/mutual_fund/stock/gold/ppf/other), status (`active`/`closed`), note? | |
| `investment_values` | investment_id, as_of (date), value_paise — pk (investment_id, as_of) | Value typed in by hand. Latest row = current value |

Money in or out of an investment is a normal `transactions` row (type `investment`, with `subtype` and `investment_id`).

Built in the Investments module, differences from the draft: `investments.kind` is one of fd/mutual_fund/stock/gold/ppf/insurance/other; `investments.created_by` and `created_at`, `investment_values.created_by` and `created_at` added; `transactions.subtype` and `investment_id` added (both set together for investments, both empty otherwise). Seeded investment categories: Insurance policy (maturity), Fixed deposit, Mutual fund, Gold, PPF / NPS (plus the old "Investment"). Same date typed twice replaces that day's value; other dates stay as history.

### Loans

| Table | Columns | Notes |
|---|---|---|
| `loans` | id, direction (`taken`/`given`), counterparty, total_paise (> 0), paid_before_paise (default 0), start_date, end_date, status (`active`/`closed`), note? | Simple loan (DECIDED): no interest, no EMI. `paid_before_paise` = amount repaid before the app was used (GUESS). Interest/EMI columns can be added later |

Built in the Loans module, differences from the draft: `loans.created_by` and `created_at` added; `end_date` is required; `paid_before_paise` must not exceed the total; `transactions.loan_id` added (set together with `subtype` for loan entries, empty otherwise); loan entries have no category. Loan money in/out and repayments are written per section 3. Who sees a loan: same rule as investments (owner all; a member sees loans they created or recorded money on, or paid through an account they have View on).

## 3. How each transaction writes the ledger

"Account" below can be a bank, cash or wallet account.

| Type / subtype | Entries written | Counts as |
|---|---|---|
| Income | +amount on the account | Income |
| Expense | −amount on the account or wallet. `member_id` = who spent | Expense |
| Transfer | −amount on "from", +amount on "to" (different accounts) | Neither |
| Investment `put_in` | −amount on the account | Investment, not expense |
| Investment `take_out` | +amount on the account | Investment, not income |
| Loan taken, `disburse` | +amount on the account (optional: skip it for a loan that started before the app) | Neither |
| Loan taken, `repayment` | −amount on the account | Neither |
| Loan given, `disburse` | −amount on the account | Neither |
| Loan given, `repayment` | +amount on the account | Neither |

Checks the database enforces (constraints, not just app code)
- `amount_paise > 0` on transactions; entries are never 0.
- Transfer: exactly 2 entries summing to 0, different accounts.
- Every other type: exactly 1 entry, correct sign per the table.
- Expense and income need a category of the matching type. Transfer needs none.
- Wallet accounts only take entries from: expense (by the wallet's owner), transfer in/out, (GUESS) owner may also record an expense on a member's behalf.
- Voided transactions are excluded by every balance/report query.
- Editing amount, account or type after the fact: the entry is voided and a new one is written (so history stays intact). Changing only note or category edits in place and is logged in `audit_log`.

Who may write (checked in the server for every request)
- Admin: everything.
- Member: on an account only if their `account_access` role allows it (`add`, `add_own_edit`). Own wallet: always add; edit own. `view` and no row = read only / nothing.

## 4. How balances and reports are derived

Balance of an account or wallet = `opening_balance_paise` + sum of its non-voided `ledger_entries`.
Balance on a past date = the same, only counting entries with `txn_date` up to that date.

Household total money = sum of all account and wallet balances. Transfers cancel out, so they never change it.

| Report | How |
|---|---|
| Monthly spend by category | Sum `amount_paise` of non-voided `expense` transactions in the month, grouped by category. Excludes transfers, investments and loan money |
| Spend by member | Same, grouped by `member_id` |
| Spend by account | Same, grouped by the account of the entry |
| Income for the month | Non-voided `income` transactions |
| Investment vs expense | Month's `put_in` minus `take_out` shown beside month's expenses; never added together |
| Savings (simple) | Income − expenses (investments and loan repayments shown on separate lines) |
| Wallet balance | As above, for the member's wallet account |
| Cash given to member | Sum of transfers into that wallet in the period |
| Cash logged | Sum of expenses from that wallet in the period |
| Cash returned | Sum of transfers out of that wallet back to an account |
| Leakage | Given − logged − returned (= wallet balance for the period). Latest cash count versus wallet balance; the difference is shown as the gap |

Illustrative SQL (not final):

```sql
-- balance of one account
select a.opening_balance_paise + coalesce(sum(e.amount_paise), 0)
from accounts a
left join ledger_entries e on e.account_id = a.id
left join transactions t on t.id = e.transaction_id and t.voided_at is null
where a.id = $1
group by a.id;   -- (final version filters voided rows inside the join)
```

## 5. Investments

- Put in / take out are normal transactions with `investment_id`.
- Invested = sum of put_in. Withdrawn = sum of take_out.
- Current value = latest `investment_values` row, plus money put in (minus taken out) after that row's date (so a premium paid after the last update is not shown as a loss). If no value yet: invested − withdrawn, shown as "not updated".
- Gain/loss ₹ = current value + withdrawn − invested.
- Gain/loss % = gain ÷ invested × 100, rounded half away from zero to 2 places (computed in whole integers: 12.35% = 1235).
- Closing an investment = taking out everything and setting status closed; final gain stays on record.
- (GUESS) Interest/dividends received that are not reinvested are recorded as a `take_out`, so they appear in the returns. Say if you want them as income instead.
- Who sees and records (built): the owner everything. A member sees an investment they created or put money into, or one paid from an account they have View on. Recording money in/out needs add access to the paying account (bank or cash, not a wallet) and an investment of theirs. Closed investments take no new put-in.

## 6. Loans (simple)

Taken = you owe. Given = someone owes you. Same table, `direction` tells which.

- Create: counterparty, total, start date, end date, optional amount already repaid before the app.
- Each repayment is a normal transaction (type loan, subtype repayment, loan_id) and writes the ledger entry per section 3.
- Paid so far = `paid_before_paise` + sum of non-voided repayments.
- Remaining = total − paid so far. Never stored.
- Overdue = end date has passed and remaining > 0. Closed when remaining = 0 (the app proposes closing).
- Overpaying a repayment is blocked with a message (built). Closed loans take no new entries; closing is a button, not automatic.
- Later (not now): interest rate, EMI and a due-date schedule can be added as new columns/tables without changing the above.

## 7. Money tests planned (written during the build)

| Test | Expectation |
|---|---|
| Opening + income − expense | Balance equals hand-calculated paise |
| Transfer between accounts | Both balances change, household total unchanged, spend report unchanged |
| Transfer to wallet, then wallet expense | Wallet balance goes down by the expense; bank balance not touched again |
| Wallet below zero | Allowed, warning flag returned |
| Void a transaction | Balance and reports revert |
| Double submit with same `client_id` | Only one entry |
| Loan: total ₹1,00,000, paid before ₹20,000, repayments ₹30,000 | Paid ₹50,000, remaining ₹50,000; voiding a repayment restores remaining; repayments do not appear in spend reports |
| Investment put-in | Not in spend report; gain formula right |
| Large amounts | ₹99,99,99,999.99 survives without rounding |

## 8. Decided and still open

Decided: cash counts included; loans are simple (total, paid, remaining, period; no interest or EMI); bank/cash accounts may go negative with a warning; investments and loans both in MVP (investments first); investments may be recorded by anyone with add access to the account (changed from owner-only; loans follow the same rule); one admin; every member has a login.

Still open
1. Investment interest/dividends: as a take-out (assumed) or as income? (Not sure yet; assumption stays.)

Reminders are BUILT (section 9.17). They have no link to the ledger and create no ledger entries.

## 9. Families (BUILT, steps 1 to 6)

Idea in one line: reuse the existing `members` table as the "membership" (a person inside one family), add a `families` table, and put `family_id` on every table that holds household data. Smallest change that meets the 7 decisions.

### 9.1 New and changed tables

| Table | Change | Notes |
|---|---|---|
| `families` (NEW) | id, name, created_by (fk users), created_at | One row per family. Owner is found through `members.is_admin` (below), not stored twice |
| `users` | add phone?, date_of_birth? (moved from `members`); add last_family_id? (fk families) | A user = one login = one person. `last_family_id` is only a convenience for "open the family I used last" |
| `members` (this IS the membership table) | add family_id (fk, not null). `user_id` stays (empty until an invite is accepted). Unique (family_id, user_id). Drop the old unique on `user_id` alone. `name` stays, now meaning the name inside this family. Drop `phone`, `date_of_birth` (moved to `users`) | One row per person per family. `is_admin` keeps its column name but now means **owner of this family**. Role per family = `is_admin` (owner) or plain member. Wallet link is unchanged: `accounts.member_id` |
| `members` rules | Replace `one_admin` index with unique (family_id) where is_admin | One owner per family |
| `invites` | add family_id; unique pending invite per (family_id, email) | Invite for a new email: as today. Invite for an email that has a user: the membership row gets `user_id` at once and no invite token is needed |
| `sessions` | add family_id (fk, the active family) | Server-side "which family am I in". Checked on every request: the user must have an active `members` row in that family, else the session falls back to their last family or the "no family" screen. "Switch family" just changes this value |
| `password_resets` | none | Per person |

Answers to the asked structure: "family table, membership table (user, family, role, wallet)" = `families` + `members` (user_id, family_id, is_admin as role) + the wallet `accounts` row pointing at the member. No separate role table is needed because there are only two family roles.

### 9.2 Scoping every existing table

Rule: every table that holds household data gets a `family_id uuid not null`. Child tables get it too (not only through their parent), so a query without it is easy to spot and test.

| Table | Scoped by | Constraint change |
|---|---|---|
| `members` | family_id | Unique (family_id, user_id); one owner per family; unique (family_id, id) so others can point at it |
| `accounts` | family_id | Unique (family_id, id). `member_id` must be in the same family: foreign key on (family_id, member_id). One wallet per member stays |
| `account_access` | family_id | Foreign keys on (family_id, member_id) and (family_id, account_id), so access cannot cross families. Per-account roles work exactly as before inside a family |
| `categories` | family_id | Unique (family_id, type, name). Starter list is copied into each new family |
| `transactions` | family_id | `category_id`, `member_id`, `investment_id`, `loan_id`, `created_by` all use (family_id, id) foreign keys. `client_id` unique stays global (it is a random id from the phone) |
| `ledger_entries` | family_id | Foreign keys on (family_id, transaction_id) and (family_id, account_id). This is what stops an entry landing on another family's account. The existing commit-time "entries add up" trigger is unchanged |
| `allowance_rules` | family_id | pk stays member_id; (family_id, member_id) and (family_id, from_account_id) foreign keys |
| `allowance_confirmations` | family_id | Same pattern |
| `cash_counts` | family_id | Same pattern |
| `investments`, `investment_values` | family_id | Same pattern |
| `loans` | family_id | Same pattern |
| `audit_log` (planned) | family_id | Same pattern |
| `invites` | family_id | See 9.1 |
| `users`, `sessions`, `password_resets` | not family data | On the approved no-family-id list; sessions carry the active family |

How it is done in practice: each parent table gets `unique (family_id, id)` and each child points at the pair `(family_id, parent_id)`. Postgres then refuses any row whose parent is in another family, even if the app code has a bug. This is the main database-level protection.

### 9.3 Money rules inside a family

- Balances, ledger writing, reports and every check in sections 3, 4, 5, 6 are unchanged, computed per family. Households total money is per family.
- Wallet rules unchanged: one wallet per membership. If the same person is in two families they have two wallets, one in each, never linked.
- Reports always filter by the active family first.
- Per-account roles (`view`/`add`/`add_own_edit`) are rows in `account_access`, keyed by that family's member row and that family's account, so a person can have different roles on different accounts in each family. Owner needs no rows, as today.

### 9.4 Query rule in code

Every database call gets the active family from the session, never from a form field or URL. One small helper wraps queries so the family is always passed in; raw queries that skip it are not allowed in screen code (checked by a test that scans for them). **Second lock: Postgres row-level security (DECIDED, PRD F7), built in step 8.2.** On every table that has `family_id`, a policy says a row is visible and writable only when its `family_id` equals the family set for the current request. How: (1) the app connects with a normal database role that does not own the tables (owners skip the rule unless it is forced, so the tables also get `force row level security`); (2) every request runs in a transaction that first sets `app.family_id` from the session (`set_config(..., true)`, so it lasts only that transaction); (3) if it is not set, the policy matches nothing, so a forgotten filter returns no rows instead of everyone's. Migrations and the one-off data move run as the owner role. Tables without `family_id` (users, sessions, password resets, email_log) have no policy. Cost: one extra step per request and a second database role; tests must run as the normal role so they exercise the policies.

### 9.5 Migration plan for existing data (migration 009, one transaction)

| Step | What happens |
|---|---|
| 0 | Full database backup. Record balances per account and the count of rows per table |
| 1 | Create `families`. Insert one family "My Family" owned by the existing admin's user |
| 2 | Add `family_id` as nullable to every table in 9.2; set it to the new family id for every existing row |
| 3 | Make `family_id` not null; add the `unique (family_id, id)` constraints and the new composite foreign keys; swap the one-admin index for one-owner-per-family; swap the user_id unique |
| 4 | Move phone and date of birth from `members` to `users` (for members that have a user) |
| 5 | Add `sessions.family_id`; existing sessions are set to the new family |
| 6 | Add `users.last_family_id` = the new family for every existing user |
| 7 | Check: row counts and every account balance equal the step 0 numbers; if not, the whole transaction is rolled back and nothing changes |

Notes
- Nothing is deleted and no amounts change. Existing invites still work and now carry the family id.
- Other existing members (wife, uncle) keep their logins and wallets; they become members of "My Family".
- Removing `ADMIN_EMAIL`: the first-start admin creation is dropped. A new empty installation starts with no family; the first person who signs up creates one.
- Rollback: restore the step 0 backup.

### 9.6 New business rules

| Rule | How |
|---|---|
| Sign-up is open, email must be verified | `users.email_verified_at` required before a session is allowed (verified through a 10-minute one-time link, section 9.10). Unverified users cannot create a family or be added to one (an invite waits until verification) |
| Creating a family | One transaction: insert family, insert the creator's member row (is_admin), their wallet account, and copy the starter categories. Cap on families per creator (PRD F2) |
| Inviting an existing user | Insert a member row with `user_id` set; no password step; an info email is sent |
| Inviting a new email | Member row with `user_id` empty and an invite, as today. When the person signs up and verifies the same email, pending member rows for that email are linked to the new user |
| Same email, two members in one family | Blocked by unique (family_id, user_id) |
| Deactivating a member | `active=false`; their requests in that family fail from then on; history stays |
| Spam control | Rate limits by IP and email on sign-up, verification resend and invites (stored in a small `rate_limits` table, or in memory for the first build); purge unverified users older than 7 days |

### 9.7 What stays the same

Money in paise, ledger approach, voids, `client_id`, receipts (stored on disk; file names already random, but are checked against the family before serving), allowance, cash counts, investments and loans logic.

### 9.8 Test plan for this change

The money tests in section 7 run again per family. New ones: the seven leakage tests in PRD section 14 (two-family test, guess-the-id test, two families one person, schema check that every table has `family_id`, wrong-link refusal by the database, removed member, money tests inside a family), a migration test that loads a copy of the current data, runs 009 and compares balances, and a sign-up test (unverified cannot act; existing email gives the same neutral message).

### 9.9 Open questions

Answered by you (PRD section 11): F1 add at once; F2 max 3 families; F3 skipped (no ownership handover or family delete); F4 member can leave; F5 name per family, phone and date of birth per person; F6 "My Family"; F8 CAPTCHA deferred to v3; F9 email limits 60 per hour and 500 per day; F7 row-level security included; invite links stay 7 days. Nothing is open.


### 9.10 Email links and limits (decided; CAPTCHA deferred to v3)

| Table / setting | Definition | Notes |
|---|---|---|
| `email_verifications` (NEW) | id, user_id (fk), token_hash (unique), expires_at, used_at?, created_at | Same shape as `password_resets`. Link valid 10 minutes, once only. A new request sets `used_at` on older unused rows, so only the newest link works |
| `password_resets` | unchanged shape | Expiry changes from 60 to 10 minutes (code constant `RESET_MINUTES` becomes 10). The "used" check already exists |
| `invites` | add created_at if missing (needed for the wait) | Expiry stays 7 days (DECIDED). Re-inviting voids older links (already so) |
| 60-second wait | No new column: before sending, look at the newest row's `created_at` for that person (or invited email); if under 60 seconds old, refuse with "wait a moment" and send nothing | Applies to verification, reset and invite links. The check and the insert happen in one transaction so two quick taps cannot both pass |
| Used or expired link | Looked up by token hash; rejected if `used_at` is set, `expires_at` has passed, or the row was replaced | Using it marks `used_at` in the same statement as the action (compare-and-set), so a second click cannot reuse it |
| `email_log` (NEW, small) | id, to_email, kind, sent_at | Counts emails sent in the last hour and day against `MAX_EMAILS_PER_HOUR` and `MAX_EMAILS_PER_DAY`, and per-address and per-IP limits. Rows older than 30 days are purged. No message text stored |
| Settings (environment) | `MAX_EMAILS_PER_HOUR` (60), `MAX_EMAILS_PER_DAY` (500), `MAX_FAMILIES_PER_USER` (3), `LINK_MINUTES` (10), `RESEND_SECONDS` (60) | Never hard-coded, so they can change without a rebuild. |

Tests added: verification and reset links fail after 10 minutes, fail on second use, and an older link fails once a newer one is issued; a second request within 60 seconds sends nothing; the hourly and daily caps block sending; CAPTCHA tests wait for v3 (Turnstile keys and tests are future work). Existing reset tests that assume 60 minutes must be updated.

### 9.11 Step 1 as built (data move, migration 009)

Done: `migrations/009_families.sql`. Differences from 9.5, all to keep step 1 invisible:

| Point | What was built |
|---|---|
| Backup | `scripts/backup-db.sh` (full dump to `~/hms-backups`). The migration starts with `-- requires-backup`: on a database that already has data, the app refuses to apply it unless started with `HMS_MIGRATE_CONFIRMED=yes`, so an app restart cannot change real data before a backup |
| Check | Row counts of 15 tables, every account balance, and money totals (ledger, transactions, investment values, loans) are taken first and compared at the end, to the paisa. Any difference raises an error and the transaction rolls back |
| Empty database | The migration always creates "My Family" (even with no data), so the seeded starter categories have a family. Its `created_by` is empty if the owner has not accepted the invite yet (column is nullable). Step 3 moves the starter list into "create a family" and removes the empty-install family |
| Temporary shortcut | `family_id` columns default to `default_family()` (the one family), so existing screens keep working unchanged. Step 2 removes the function and the defaults and passes the active family on every insert |
| Added | `families`; `family_id` on members, invites, accounts, account_access, categories, transactions, ledger_entries, allowance_rules, allowance_confirmations, cash_counts, investments, investment_values, loans, sessions; `users.last_family_id`; unique (family_id, id) on the six parent tables and composite foreign keys for every link between data tables; one owner per family; unique (family_id, user_id) on members; category names unique per family |
| Not in step 1 | Moving phone and date of birth to `users` (needs the profile page to change, so it is part of 8.5). Invites' `created_at` and the new email tables (step 3) |

### 9.12 Step 2 as built (every query scoped, row-level security)

Done: `migrations/010_family_scope.sql`, `src/db.ts`, `src/app.ts`, `test/scoping.test.ts`.

| Point | What was built |
|---|---|
| Active family | Kept on the server session (`sessions.family_id`), set at login to the family last used (`users.last_family_id`), else any family where the person is active. Never read from a form or URL. Today every person has one family |
| Two roles | `hms_app` (plain role, not owner, no bypass) is what the running app uses. The owner role is used only for migrations and first start. `server.ts` sets the `hms_app` password at start from `APP_DB_PASSWORD` (default `hms_app`, fine for local only; set a real one in production) |
| Per request | Every statement runs in a transaction that first does `set_config('app.family_id', <id>, true)` (lasts only that transaction). Screens use one handle (`requestDb`) that does this; the raw pool is used only in `app.ts` for the lookups that happen before a family is known |
| Policies | `family_lock` on all 13 data tables and on `families` (`id = current_family()`): rows are visible and writable only when `family_id = current_family()`. `force row level security` on. Family not set = no rows. Sessions, users, password_resets are not family data and have no policy |
| Inserts | The step 1 shortcut `default_family()` is gone. `family_id` now defaults to `current_family()` (the request's family), so a missing family fails instead of landing somewhere; the policy refuses any other family. Sessions are written with an explicit family |
| Before a family is known | Two small fixed functions run as the owner: `login_family(user)` (which family to open) and `find_invite(token hash)`. They return only that |
| Families table | Read-only for the app (and only its own family) until step 8.4 adds "create a family" |
| Also changed | `transactions.client_id` is now unique per family (`unique (family_id, client_id)`), so one family can never clash with, or learn about, another's ids |
| Needs | The owner role must be a superuser (it is in Docker) so the two functions can read across families. A managed database without that needs a role with `bypassrls` for them |
| Tests | `test/scoping.test.ts`: schema check (every table has a family column and a forced policy, or is on the approved list), code check (only db.ts and server.ts touch the raw driver), no-family sees nothing, two-family read and write test on every table, wrong-link refusal, same client_id in two families, guess-the-id and every screen as A and as B, one person in two families, last-family login, removed member. All earlier tests run unchanged inside a family as `hms_app` |

### 9.13 Step 3 as built (open sign-up, links, limits)

Done: `migrations/011_signup.sql`, `src/signup.ts`, `src/limits.ts`, changes in `src/app.ts`, `src/people.ts`, `src/profile.ts`, `test/signup.test.ts`.

| Point | What was built |
|---|---|
| Sign-up | Email only first. A link (10 minutes, once) opens a page to choose the password, so nobody can claim an address they do not own. The answer is the same whether or not the address is registered, and nothing is sent for a registered one. The not-yet-verified account has an unusable password (`!`) and is purged after 7 days |
| Links | `email_verifications` (new). Verification and reset links: `LINK_MINUTES` (10), once only; a newer link voids older ones. Invite links stay 7 days. The old reset code (60 minutes, no wait) now follows the same rules |
| 60-second wait | `RESEND_SECONDS` (60), checked against the newest link of that person (sign-up, reset) or member (invite) inside a lock, so two quick taps cannot both send. Too soon: no email, no new link |
| Email caps | `email_log` (new). `MAX_EMAILS_PER_HOUR` (60) and `MAX_EMAILS_PER_DAY` (500) count every verification, reset and invite email. Past a cap nothing is sent or created. Sign-up and reset say nothing about it; invites tell the owner. Rows older than 30 days are purged. Sign-up attempts per IP: `MAX_SIGNUPS_PER_IP_HOUR` (10), in memory |
| No family yet | A verified person with no family can log in and sees "Welcome" with Create a family (their first name here becomes their name in that family). `sessions.family_id` is now allowed to be empty; if an invite later puts them in a family the session picks it up |
| Create a family | `create_family()` (owner role function, one transaction): family, owner member, own wallet, starter categories (copied from `starter_categories`). `MAX_FAMILIES_PER_USER` (3). The session switches to the new family. The menu and Switch family come in step 4 |
| Existing invites | Since 11/12/2026 an invite is joined only by accepting its link: verifying an address no longer attaches open invites (`link_pending()` stays in the database but is no longer called). An invite to an address with an unverified sign-up replaces it; to a verified login still says "already has a login" (step 5) |
| Removed | `ADMIN_EMAIL` and `ADMIN_NAME` (code, compose, `.env.example`, README). The empty family made by migration 009 on a new install is deleted by 011; a family with members or accounts is never touched. The existing family got its owner recorded in `created_by` |
| Not built | CAPTCHA (v3, as decided). Per-address limits beyond the 60-second wait and the caps. A visible "Create a family" link for people who already have one (step 4) |

### 9.14 Switch, rename, leave (step 8.4, BUILT)

Migration 012 adds two owner-run functions: `my_families(uid)` (the families a person is an active member of, with role) and `rename_family(uid, fid, name)` (owner only). Switching sets `sessions.family_id` and `users.last_family_id`, only to a family in `my_families`. Leaving sets the person's own `members.active = false` (not the owner); history stays. A session whose family no longer has the person active falls back to their last family, else the "no family" page.

### 9.15 Step 5 as built (invite existing logins, profile split)

Done: `migrations/013_person_profile.sql`, `addExistingUser` in `src/people.ts`, `src/profile.ts`, `test/invite_existing.test.ts`, `test/profile_move.test.ts`.

| Point | What was built |
|---|---|
| Profile split | `phone` and `date_of_birth` live on `users` and are gone from `members`. The migration copies them first (the family used last wins if a person had different values in two families), checks nothing was lost, then drops the old columns; any gap rolls everything back. The name stays per family (`members.name`) |
| Invite to a verified login | Inserts (or reactivates, if the person had left) the member row in the inviting family at once, with its own wallet and the chosen `account_access`. No `invites` row, no password step. One `added` row goes to `email_log` and the person gets the "you were added" email. Same 60-second wait and hourly/daily caps as other emails; when refused nothing is added |
| Invite to a new or unverified address | Unchanged: member row without a user, an `invites` row, 7-day link |

### 9.16 Step 6 as built (wrap-up)

No new tables. Checked and done:

| Point | Result |
|---|---|
| Leakage tests | `test/scoping.test.ts` now also sends every write route (edit, status, access, rename, toggle, resend, confirm, allowance, void, value, switch family) with the other family's ids, and checks nothing in that family changed and none of its text came back. It also checks the family pages list only the person's own families, and a person in two families sees both and no third |
| Leftovers | No `ADMIN_EMAIL`, `ADMIN_NAME`, `default_family()` or invite-only wording is left in code, screens, emails or README. The old names appear only in these docs and in migrations 009/010, as history of what was removed |
| Settings | All environment settings are listed in `.env.example` and in the README table (for the Coolify deploy): `DATABASE_URL`, `APP_URL`, `APP_DB_PASSWORD`, `RECEIPTS_DIR`, `MAX_EMAILS_PER_HOUR`, `MAX_EMAILS_PER_DAY`, `MAX_FAMILIES_PER_USER`, `MAX_SIGNUPS_PER_IP_HOUR`, `LINK_MINUTES`, `RESEND_SECONDS`, `HMS_MIGRATE_CONFIRMED` and the Zoho values. `docker-compose.yml` passes them through |
| Production notes | Set a real `APP_DB_PASSWORD` (the default is for local testing only). The database owner role must be a superuser (see 9.12). Before the first start on a database that already has data, take a backup (`scripts/backup-db.sh`) and start once with `HMS_MIGRATE_CONFIRMED=yes` |

### 9.17 Reminders (migration 014, BUILT in reminders-1 to reminders-4)

Five new family tables, tables only (no existing table or row changed, so no `requires-backup` gate). Every one has `family_id uuid not null default current_family()`, `unique (family_id, id)` where it is referenced, composite foreign keys, row-level security enabled **and forced**, and the `family_lock` policy. All five are in the `TABLES` list of `test/scoping.test.ts`, so the schema test proves the lock. None references `transactions`, `ledger_entries`, `accounts`, wallets, loans or investments.

| Table | Purpose | Key columns and rules |
|---|---|---|
| `reminders` | The definition | `created_by` (composite FK to members), `name` (1 to 80, trimmed), `amount_paise` (null or 1 to 1e13), `frequency` (once, weekly, monthly, quarterly, half_yearly, yearly, custom), `interval_n` (1 to 365), `interval_unit` (day, week, month, year; null for once), `start_date`, `day_of_month` (the day originally chosen), `end_date` (null or >= start), `status` (active, paused, archived), `share_scope` (private, all, selected), `all_permission` (view, edit), `generated_through` (cursor: every date up to here is created or deliberately skipped), `client_id`. A check ties each preset to its interval. `unique (family_id, client_id)` stops a double Save. Index `(family_id, status, generated_through)` for the cheap top-up check |
| `reminder_members` | Who a "selected" reminder is shared with | PK `(reminder_id, member_id)`, `permission` view or edit. "All" is a setting on the reminder, so it has no rows here |
| `reminder_occurrences` | One row per due date | `unique (reminder_id, due_date)` is the duplicate rule. `skipped_at` is set (never deleted) when a pause, archive or schedule change hides a future date |
| `reminder_notifications` | One row per person per occurrence: the independent status | `unique (occurrence_id, member_id)`. `status` pending, completed, cleared or withdrawn; check that `acted_at` is null exactly while pending. Partial index on pending rows |
| `reminder_actions` | Insert-only history | `action` completed, cleared or undone with `acted_at`. The code never updates or deletes these rows |

How it behaves
- **Generation:** no worker. On every authenticated page request one query checks whether any active reminder of the family is behind `today + 15`. If so, each is locked (`for update`), the missing dates are inserted with `on conflict do nothing`, one notification per current recipient is inserted the same way, and the cursor moves. Capped at 1,000 dates per reminder per run (the next request continues). "Today" is always passed in from TypeScript (`today()`, Asia/Kolkata); SQL `current_date` is never used.
- **Concurrency:** the row lock, the two unique keys and guarded one-statement updates (`update ... where status = <expected>`) make parallel top-ups, double taps and simultaneous actions safe. Only the first tap writes an action row.
- **Private from the owner:** `family_lock` knows only the family. Privacy between members of one family is enforced in the module's SQL (one shared visibility test) and by tests. The hosting or database administrator can always read the database.
- **Money:** the module has no import of the ledger code; a test scans the source for ledger words and another snapshots every non-reminder table before and after every reminder action.
- **Rollback:** drop the five tables in reverse order (nothing else depends on them).

### 9.18 Budgets (migration 015, BUILT in budget-final)

| Table / column | Purpose |
|---|---|
| `budget_periods` | When budgeting was on: `start_month`, `end_month` (null while on). One open period per family; periods cannot overlap |
| `budget_allocations` | A version of one category's monthly amount: `category_id`, `area` (expense, investment, loan), `effective_month`, `base_paise`, `carry_mode` (reset, unused, unused_overspend), `active`. Unique per family, category and month. A DB trigger refuses insert, edit or delete of any month before the current one, and any delete |
| `budget_audit` | Insert-only record of every owner action |
| `loans.category_id` (+ generated `category_type`) | Budget category of a loan; only loans of direction `taken` count, by their repayments. Nullable |
| `categories` unique (family_id, id, type) | Lets the new tables prove a category has the right type |

- **No stored totals.** Used amounts, carry and coverage are computed from transactions on every request, so a backdated entry or void is reflected immediately.
- **Money:** integer paise; percentages in basis points, display only.
- **Isolation:** `family_id default current_family()`, composite foreign keys, forced RLS policy `family_lock`, `hms_app` has no delete rights on the new tables. The scoping test covers them.
- **Cancel (migration 016):** `budget_periods.cancelled_at`; a period can be cancelled only while open and not started, once; cancelled periods are ignored by every read and never change. Audit action `cancel` added. Rollback in the migration's comments.
- **Rollback of 015:** `docs/BUDGET_MODULE_PLAN.md` section 6.

## 10. Budget V1.1: saved account selection (migration 017)

| Change | Detail |
|---|---|
| `members.budget_view jsonb` (nullable) | `{"mode":"all"\|"mine"\|"custom","accounts":[account ids]}`. A preference only, never money. A members row is one person in one family, so the choice is per person per family and is covered by the existing members row-level security. Every saved id is re-checked against current permissions on every page load. Rollback: `alter table members drop column budget_view;` |

## 11. Phase 1: loan and investment editing (migration 018, BUILT locally, not applied to production)

Plan and approvals: `docs/PHASE_1_PLAN.md`. Rollback: `docs/PHASE_1_ROLLBACK.sql`. The migration starts with `-- requires-backup`, so it is refused on a database that holds data unless `HMS_MIGRATE_CONFIRMED=yes`.

| Change | Detail |
|---|---|
| `loans.end_date` nullable | No end date = shown "Not specified", never overdue, listed after dated loans. The check `end_date >= start_date` still holds for null. Existing dates are untouched |
| `loans.updated_at`, `investments.updated_at` | Stale-edit token. The edit form carries it as text; a save made from an older page is refused. Set with `clock_timestamp()` on every edit |
| `investments` new nullable columns | `institution`, `start_date`, `maturity_date` (not before start), `expected_return_bp` (7.25% = 725), `maturity_paise`, `reference`, `category_id` (+ generated `category_type = 'investment'`, composite key to `categories (family_id, id, type)`) |
| `record_audit` (new, insert-only) | `family_id`, `actor_id`, `kind` (`loan` or `investment`), `record_id`, `old_value`, `new_value` (only the changed fields), `at`. Row-level security per family. The app role cannot update or delete |

Rules built on it:
- Only the owner edits a loan or an investment. Loan total, direction and "repaid before the app", and an investment's invested amount, entries, accounts and value history, are never changed by an edit. Entries are corrected by voiding.
- A loan's start date cannot be after its first non-voided entry. A voided entry does not hold it back.
- Budget category of an investment: when `investments.category_id` is set, every put-in counts under it (`CAT_EXPR` in `src/budgets.ts`); when empty, each entry's own category counts, as before. Loans already worked this way. A category change that moves existing entries shows what moves, month by month, and needs Confirm; it is written to `record_audit` (loans also to `budget_audit`). Nothing is stored: budget figures and carry are recomputed.
- Notes (up to 1,000 characters, line breaks kept) are shown only to the owner and the member who created or recorded on that loan or investment. Members who can only see it through View access on a paying account do not see notes.
- Maturity date and amount only for fixed deposit, PPF / NPS, insurance and other. A closed investment keeps its type.

## 12. Phases 2 to 5 (migrations 019 to 023, BUILT locally, not applied to production)

Plan: `docs/PHASES_2_TO_5_PLAN.md`. Handovers: `docs/PHASE_2_HANDOVER.md` to `docs/PHASE_5_HANDOVER.md`. Rollbacks: `docs/PHASE_2_ROLLBACK.sql` (019 and 020), `PHASE_3_ROLLBACK.sql`, `PHASE_4_ROLLBACK.sql`, `PHASE_5_ROLLBACK.sql`.

| Migration | Adds |
|---|---|
| 019 | `transactions.interest_paise` (integer paise, only on a loan repayment, never more than the amount); the ledger entry stays one line for the total |
| 020 | account kind `credit`; `credit_facilities`, `credit_facility_rates` (effective-dated), `credit_facility_charges` (one confirmed charge per period); audit kind `facility` |
| 021 | `insurance_policies`, `insurance_policy_members`, `insurance_payments`, `insurance_receipts`, `insurance_documents`; audit kind `insurance` |
| 022 | `export_audit`, `import_batches`, `import_rows`, `import_mappings`; `transactions.import_batch_id`, `source_ref` |
| 023 | `families.source_package_id`, `families.source_family_id`; `migration_exports`, `migration_imports` (installation-level, no `family_id`, insert-only); `migration_create_family()`, `in_migration()`; the two budget guard triggers skip only inside the transaction that created a migrated family |

Rules: balances stay derived from the ledger. A credit facility's utilization is the negative of its account balance. A premium or split repayment is still one transaction with ledger lines that add up. A migrated family is an ordinary family with new ids. Every table with `family_id` must be declared in the migration section registry (`src/migration.ts`), and a test fails if one is not.
