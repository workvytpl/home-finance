# VeeduPay: Project Handover

Purpose: lets an outside AI that has never seen this project write a precise, safe build prompt for the next feature. It describes what **really exists** in the code (checked on branch `inter-and-ci`, December 2026). Where the older docs (`docs/PRD.md`, `docs/DATA_MODEL.md`) differ, this file follows the code.

---

## 1. What VeeduPay is

| Item | Fact |
|---|---|
| What | A phone-first web app where a household tracks income and expenses. Formerly called "Home Management System (HMS)"; repo is `home-finance`, database role is still `hms_app` |
| Built by | VTeamTech. Production address planned: `hms.vteamtech.in` |
| Who uses it | Many separate "families". Each family has one owner (admin) and members (wife, uncle, etc.). One person has one login and can be in several families |
| Country | India. Currency INR only (₹1,23,456.78 style). Dates DD/MM/YYYY. Time zone fixed Asia/Kolkata |
| Device | Phones first (responsive web page, bottom tab bar). **Not** an installable app yet: no PWA manifest, no service worker, no offline |
| Out of scope so far | Bank sync, statement import, multi-currency, store app, loan interest/EMI, CAPTCHA, ownership handover, deleting a family |
| Brand | Navy `#0B2A55`, green `#6BBF59`, text `#1F2937`, muted `#6B7280`, border `#E5E7EB`. Wordmark "Veedu" navy + "Pay" green. Font Inter. Light theme only |

---

## 2. Tech stack and code layout

| Layer | Choice |
|---|---|
| Language / runtime | TypeScript, Node 24 running `.ts` files directly (no build step; `tsc` is only a type check) |
| Web | Express 5, forms posted normally (`application/x-www-form-urlencoded`), pages rendered on the server as HTML strings. **No React/Vue, no client framework, no JSON API, almost no JavaScript in the browser** |
| Database | PostgreSQL 17 via `pg`. Plain SQL, no ORM |
| Uploads | `multer` (receipt photos, memory storage, then written to disk) |
| Font | `@fontsource/inter` served from the app itself at `/fonts` |
| Login | Own code: scrypt password hashing, random cookie token (`sid`), only its hash stored, 30-day sessions. No login library |
| Dependencies (4 runtime) | express, multer, pg, @fontsource/inter. Dev: typescript and type packages. **Any new dependency needs approval** |

### Folders

| Path | What |
|---|---|
| `src/server.ts` | Start-up: runs migrations as the owner role, sets the `hms_app` password, switches to the `hms_app` connection, picks the mailer, listens on `PORT` |
| `src/app.ts` | `createApp()`: session check, active-family lookup, login, invite acceptance, Home, Members, Accounts, Categories routes, error page. Calls the `register…` functions of the other files |
| `src/db.ts` | Pool, `familyDb`, `requestDb` (the family-scoped handle), migration runner (`-- requires-backup` gate) |
| `src/ledger.ts` | **Money core**: `addEntry`, `voidEntry`, `balances`, per-account role checks, dashboard figures, visibility SQL for investments/loans |
| `src/entries.ts` | Add and Entries list pages, receipt upload/serve, void |
| `src/wallets.ts` | Wallet balances, allowance rules and confirmation, cash count, leakage |
| `src/investments.ts`, `src/loans.ts` | Those modules (pages and calculations) |
| `src/summary.ts` | Monthly Summary page |
| `src/charts.ts` | Server-drawn SVG donut and bar charts for Home |
| `src/signup.ts` | Open sign-up, email verification, "Welcome / create a family" |
| `src/profile.ts` | Profile page, forgot and reset password |
| `src/families.ts` | My families page, switch, rename, leave |
| `src/people.ts` | Create member, send invite, add an existing login to a family |
| `src/limits.ts` | Link wait, email caps, per-IP limit, a lock helper |
| `src/mail.ts` | Mailer: Zoho Mail API when configured, else prints to console (not in production) |
| `src/auth.ts`, `src/money.ts` | Password hashing and tokens; rupee parsing/formatting (`parseRupees`, `formatPaise`, `MAX_PAISE` = ₹100 billion) |
| `src/views.ts` | `html` template tag (auto-escapes), CSS string, icons, `layout()` (header, bottom tab bar), email templates |
| `migrations/001…013_*.sql` | Database history, run once each in name order |
| `test/` | 18 test files (about 106 test cases) plus `helpers.ts` |
| `docs/` | `PRD.md`, `DATA_MODEL.md`, `DEPLOY_COOLIFY.md`, `ZOHO_SETUP.md`, this file |
| `scripts/` | `backup-db.sh` (dump to `~/hms-backups`), `zoho-refresh-token.sh` |
| `Dockerfile`, `docker-compose.yml`, `.github/workflows/docker.yml` | Production image, local dev stack, image build workflow |

### How screens and routes work

- Each module exports `registerX(app, ctx)` which adds Express routes (`app.get('/loans')`, `app.post('/loans')`, …). The context gives `pool` (the family-scoped DB handle), `page()`, `flash()`, `bad()`, `needLogin`, `needAdmin`.
- A screen is a function that returns `html\`...\`` (values are HTML-escaped automatically; nested `html` and arrays pass through) wrapped by `layout()`.
- Feedback to the user is a one-shot "flash" cookie (`ok:…` or `err:…`) shown above the page title.
- Money is typed as rupees in a text field, converted with `parseRupees` to paise on the server, shown with `formatPaise`.
- Guards: `needLogin` (any member of the active family), `needAdmin` (owner only), `needUser` (verified login, may have no family).
- Not found, not allowed: a row of another family answers **404 "not found"**, never "not allowed".

### Routes by area

| Area | Routes |
|---|---|
| System | `GET /healthz`, `/fonts/*` |
| Login | `/login`, `/logout`, `/signup`, `/verify/:token`, `/welcome`, `POST /family`, `/forgot`, `/reset/:token`, `/invite/:token` |
| Home | `/` (query `?month=YYYY-MM`) |
| Entries | `GET/POST /add`, `/entries`, `POST /entries/:id/void`, `GET /receipts/:id` |
| Wallets | `/wallets`, `POST /wallets/count`, `/wallets/:id/allowance`, `POST /wallets/:id/confirm` |
| Investments | `/investments`, `/investments/new`, `/investments/:id`, `POST …/value`, `POST …/status` |
| Loans | `/loans`, `/loans/new`, `/loans/:id`, `POST …/status` |
| Reminders | `/reminders` (`?status=` active, paused or archived), `/reminders/new`, `GET /reminders/preview` (live sentence, read only), `POST /reminders`, `/reminders/:id`, `/reminders/:id/edit`, `/reminders/:id/sharing`, `/reminders/:id/archive` (confirmation page), `POST /reminders/:id/status` (pause, resume, archive) |
| Notification Centre | `/notifications` (`?tab=` overdue, upcoming or done), `POST /notifications/:id/complete`, `/clear`, `/undo` |
| Summary | `/summary` |
| Owner only | `/members`, `POST /members/invite`, `/members/:id/resend`, `/accounts…`, `/categories…` |
| Families / profile | `/families`, `POST /families/switch`, `/families/rename`, `/families/leave`, `/profile` |

---

## 3. Core rules every change must follow

| # | Rule | How it is enforced |
|---|---|---|
| 1 | **Money is integer paise.** ₹1 = 100. Columns are `bigint` named `*_paise`. Never decimal/float in storage or maths. Rates in basis points (10.5% = 1050). Percentages computed in whole integers | Type parser turns bigint into JS number (safe below `MAX_PAISE` = 1e13); tests include ₹99,99,99,999.99 |
| 2 | **Balances are never stored.** Balance = account opening balance + sum of its non-voided `ledger_entries`. Loan "remaining", investment "current value" etc. are also derived | Use `balances()` in `src/ledger.ts`; never add a balance column |
| 3 | **Every transaction writes the ledger.** Transfer = 2 entries summing to 0. Every other type = 1 entry. The database checks this at commit with a trigger | Always create entries through `addEntry()`; do not insert into `transactions`/`ledger_entries` by hand |
| 4 | **Nothing is hard-deleted.** "Delete" means **void** (`voided_at`, `voided_by`, `void_reason`). Every total ignores voided rows. To change an amount, account or type: void and add a new entry | `voidEntry()` |
| 5 | **Transfers, investments and loans are not spend.** Spend reports count only `expense`. Income reports count only `income`. Investment and loan money is shown on separate lines, never added to spend or income | See table in section 4 |
| 6 | **Double-tap safe.** Each save carries a random `client_id`; unique per family | `addEntry` returns `duplicate: true` rather than a second entry |
| 7 | **Families are fully separate.** Every table holding household data has `family_id uuid not null`, child tables point at `(family_id, parent_id)` so the database refuses cross-family links | Migrations 009/010 |
| 8 | **The active family comes only from the server session** (`sessions.family_id`), never from a form field or URL | `app.ts` login check, `inFamily()` |
| 9 | **Row-level security (RLS) is a second lock.** The running app connects as the limited role `hms_app` (not owner, no bypass). Every statement runs in a transaction that first runs `set_config('app.family_id', …, true)`. Each family table has policy `family_lock` and `force row level security`. No family set means no rows | `familyDb()` in `src/db.ts`. Screens must use the `pool` handle they are given. **Only `db.ts` and `server.ts` may touch the raw `pg` driver** (a test scans for this) |
| 10 | **Roles per account.** Owner: everything in that family. Member roles per account: `view`, `add`, `add_own_edit`. A member's own wallet needs no access row. A member sees only their own wallet/entries unless given View on an account | `myAccounts()`, `canAdd()`, `VISIBLE` SQL in `ledger.ts` |
| 11 | **Dates.** `date` columns are `YYYY-MM-DD` strings (India day). "Today" is `today()` in `src/people.ts` (Asia/Kolkata) | |
| 12 | **Bank, cash and wallet balances may go negative.** The app returns a warning, it does not block | |

### How to add a new table safely (checklist)

1. New file `migrations/014_<name>.sql` (next number; files run once, in name order; never edit an old migration).
2. Table has `family_id uuid not null default current_family()` and `unique (family_id, id)`.
3. Links to other family tables are **composite**: `foreign key (family_id, thing_id) references thing (family_id, id)`.
4. Turn on and force RLS and add the policy, copying migrations 010/011:
   `alter table x enable row level security; alter table x force row level security; create policy family_lock on x using (family_id = current_family()) with check (family_id = current_family());`
5. No grant needed: migration 010 set default privileges so `hms_app` gets select/insert/update/delete on new tables automatically.
6. Amount columns are `bigint … _paise` with checks (`> 0` where it applies).
7. Add the table name to `TABLES` in `test/scoping.test.ts` and extend its two-family read/write test and guess-the-id test for any new route.
8. If the table is **not** family data (rare, e.g. login or email limits), it must be added to `NOT_FAMILY_DATA` in the same test, and the person must approve that.
9. The **schema test** (`test/scoping.test.ts`, "every table is either on the approved list or has a family column, and every family table is locked") **fails** if a table has no `family_id` and is not on the approved list, or lacks forced RLS and a policy.
10. If the migration changes existing data, begin the file with `-- requires-backup` (the app then refuses to apply it on a database that holds data unless `HMS_MIGRATE_CONFIRMED=yes`), and add a before/after check like migration 009.
11. New routes: guard with `needLogin`/`needAdmin`, check the role per account, return 404 for another family's ids, and add a test.
12. Update `docs/DATA_MODEL.md` (and `docs/PRD.md` if user-visible).

---

## 4. Features by module (from the user's side)

### Login, sign-up, families

| Feature | How it works |
|---|---|
| Open sign-up | Anyone enters an email on `/signup`. They get an "Account Activation" email with a link (valid 10 min, one use). The link opens a page to choose a password. Same neutral message whether or not the address is already registered |
| Log in | Email and password. Unverified accounts cannot log in |
| Forgot password | `/forgot` sends a "Password Reset" link (10 min, one use). Using it ends all other sessions |
| Welcome | A verified person with no family sees "Create a family". Their first name there becomes their name in that family |
| Create family | Name only. In one transaction: the family, the creator as owner, their wallet, a copy of the starter categories. Max 3 per person (`MAX_FAMILIES_PER_USER`) |
| Switch family | Top-right menu lists the person's families with role. Header always shows the active family name. App reopens the last family used |
| My families page | Owner renames; a member can leave (owner cannot). Leaving sets the member inactive, history stays. Deleting a family and handing over ownership are **not built** |
| Invite | Owner enters name + email and picks account access. New email: member row + invite email, link valid 7 days, one use. Existing login: gets a "Family invitation" email; on the link, signed in with that email, Join or No thanks (nothing changes until Join). Sign-up never joins a family by itself |
| Profile | Name is per family; phone and date of birth are per person (on `users`) |

### Setup (owner only)

| Feature | How it works |
|---|---|
| Members | List, invite, resend, deactivate/reactivate. Each member gets their own wallet account automatically |
| Accounts | Kinds `bank`, `cash`, `wallet`. Opening balance (may be negative) and opening date. Active/closed (closed keeps history). Owner edits name/opening balance and sets per-member access (`view`, `add`, `add_own_edit`) |
| Categories | Types `income`, `expense`, `investment`, `loan`. Owner adds, renames, hides (never deleted). Each has an icon picked from a built-in set (default is the type icon). Names unique per family and type. New families get the starter list (Salary, Rent, Fuel, Tax, Groceries, investment categories, etc.) |

### Entries

| Feature | How it works |
|---|---|
| Add (`/add`) | Tabs for Expense, Income, Transfer, Investment, Loan (`/add?type=…`; the Investments and Loans pages link into it). Amount first, then account/wallet (last one used is remembered), category, date, note, optional receipt. Only the owner sees a "Spent by" choice (to record for another member) |
| Expense | Debits a bank/cash account or the spender's wallet. Always records who spent it |
| Income | Credits an account |
| Transfer | Between two accounts, or from an account to a member's wallet. No category. Not spend |
| Investment entries | Put in (money out of account) / take out (money in). Not spend, not income |
| Loan entries | Loan taken: money in (disburse) / out (repayment). Loan given: money out / in. Not spend, not income |
| Receipt photo | JPEG, PNG or WebP, max 2 MB, stored in `RECEIPTS_DIR` with a random file name, served only after checking the entry belongs to the family and the viewer may see it |
| Entries list | Filter by month and account. Shows voided entries to the owner. Members see only entries they created or on accounts they can view |
| Void | Marks an entry void (with optional reason). Balances and reports revert. **There is no edit of amount, account or type** (void and re-add). No audit-log table exists |

### Wallets, allowances, cash leakage

| Feature | How it works |
|---|---|
| Wallet | One per member per family. Balance derived from the ledger. May go negative with a warning |
| Allowance | Owner sets amount, day of month (1 to 28), and paying account per member. Each month the owner taps **Confirm**, which makes a normal transfer (client id derived from member + month, so it cannot pay twice). Nothing moves automatically. Ad hoc money is just a normal transfer to the wallet |
| Cash count | A member enters the cash they actually hold. Does not change balances |
| Leakage | Given (transfers in) minus logged (wallet expenses) minus returned (transfers out) = wallet balance. Gap = wallet balance as of the count's date minus counted cash (positive = money missing). Page totals are all-time |

### Investments

- Create an investment: name and kind (fd, mutual_fund, stock, gold, ppf, insurance, other). Active or closed.
- Record money put in / taken out (needs add access to the paying bank or cash account; wallets cannot pay).
- Type the current value by hand with a date (same date again replaces that day; other dates stay as history). No live prices.
- Shows invested, withdrawn, current value, gain/loss in ₹ and % (current value + withdrawn − invested; % rounded half away from zero to 2 places). Money put in after the last value date is added to the value so a fresh premium does not look like a loss. If no value yet: shown "not updated".
- Closed investments take no new put-in. Visibility: owner sees all; a member sees investments they created, put money into, or paid from an account they can View.

### Loans

- Simple, both directions: taken (you owe) and given (owed to you). **No interest, no EMI schedule.**
- Fields: counterparty, total, start date, end date (required), amount already repaid before using the app (cannot exceed total).
- Record the loan money itself and each repayment. Paid so far = paid before + non-voided repayments. Remaining = total − paid (never stored). Overpayment is blocked. Overdue = end date passed and remaining > 0. Closing is a button. Closed loans take no new entries.
- Visibility same rule as investments.

### Home, Summary, navigation

| Feature | How it works |
|---|---|
| Home (`/`) | Month filter; account and own-wallet balances; month income, expense, savings; investments and loans cards; donut of expense by category; 6-month income/expense bars (server-drawn SVG); quick Add button |
| Summary (`/summary`) | Monthly: income, expenses, savings (income − expenses); investment net (put in − take out) shown beside, never added to spend; loan lines; expense by category, by member, by account |
| Bottom tab bar | Home, Entries, Wallets, Investments, Loans (unchanged by reminders) |
| Reminders and bell | Header bell with count badge, Notification Centre, Reminder Management, Home "Reminders" card. Notification-only, never touches money. Full behaviour: PRD section 4C; tables: DATA_MODEL 9.17; review report: `docs/REMINDERS_MODULE_HANDOVER.md` |
| Header menu (avatar) | Family switcher, My profile, Reminders, Summary; owner section: Accounts, Members, Categories; Log out |
| Inter font | Self-hosted woff2 (latin 400 to 700), one-year cache, no external font request |
| Email | Zoho Mail API (India) when `ZOHO_*` are set, else the email is printed to the console outside production (nothing is printed in production; sending fails). Sender name "VeeduPay", subjects "Account Activation", "Password Reset", "Added to a family", sign-off "Rgds, VeeduPay Team" |

---

## 5. Data model summary

Postgres, 14 migrations. Primary keys are `uuid`. Details and column lists: `docs/DATA_MODEL.md` (sections 2 and 9; section 9 as-built wins).

| Table | One line | Key relations |
|---|---|---|
| `users` | One login per person: email, password hash, verified time, phone, date of birth, `last_family_id` | Not family data |
| `sessions` | Cookie token hash, 30 days, and the active `family_id` (may be empty) | → users, families. Not family data |
| `password_resets` | One-time reset links (hash only) | → users. Not family data |
| `email_verifications` | One-time sign-up links (hash only) | → users. Not family data |
| `email_log` | Which emails were sent (kind, time) for caps and waits; no text | Not family data |
| `starter_categories` | Reference list copied into each new family | Not family data |
| `families` | A household | Created by a user |
| `members` | A person inside one family (this is the membership). `is_admin` = owner. Name is per family, `active` flag | family, user. One owner per family; unique (family, user) |
| `invites` | Pending invite (hash only, 7 days) | family, member |
| `accounts` | `bank`, `cash` or `wallet` with opening balance, status | family; wallet → member |
| `account_access` | Per-member role on an account | (family, member), (family, account) |
| `categories` | Name, type, icon, active | family |
| `transactions` | One row per business event: type, subtype, date, amount, category, member, note, receipt, client id, void fields, optional investment/loan link | family; category, member, investment, loan |
| `ledger_entries` | Signed amounts per account; the only source of balances | (family, transaction), (family, account) |
| `allowance_rules` | Monthly allowance per member | member, paying account |
| `allowance_confirmations` | One per member per month; stops double payment | member, transaction |
| `cash_counts` | Member's counted cash by date | member |
| `investments` | Name, kind, status | family |
| `investment_values` | Hand-typed value history (investment, date) | investment |
| `loans` | Direction, counterparty, total, paid before, dates, status | family |
| `reminders` | Reminder definition and schedule, creator, status, sharing scope, generation cursor | family; creator → member. No money link |
| `reminder_members` | People a "selected" reminder is shared with, with view or edit | reminder, member |
| `reminder_occurrences` | One row per due date; `unique (reminder_id, due_date)`; `skipped_at` hides without deleting | reminder |
| `reminder_notifications` | Each person's own status for each date: pending, completed, cleared, withdrawn | occurrence, member |
| `reminder_actions` | Insert-only log of completed, cleared, undone | notification |

Transaction types: `income`, `expense`, `transfer`, `investment` (subtype `put_in`/`take_out`), `loan` (subtype `disburse`/`repayment`). Ledger signs: income +, expense −, transfer −/+, put_in −, take_out +, loan taken disburse + / repayment −, loan given disburse − / repayment +.

Database helper functions run as the owner role because they must read across families: `login_family(user)`, `find_invite(hash)`, `my_families(user)`, `rename_family(...)`, `create_family(...)`, `link_pending(...)`, `current_family()`.

---

## 6. Security and limits

| Item | Value (setting) |
|---|---|
| Verification and reset links | Valid 10 minutes, one use, newer link voids older (`LINK_MINUTES`) |
| Invite links | 7 days, one use |
| Resend wait | 60 seconds per person or invited email; too soon = no email sent (`RESEND_SECONDS`) |
| Email caps | 60 per hour, 500 per day, all kinds (`MAX_EMAILS_PER_HOUR`, `MAX_EMAILS_PER_DAY`). Sign-up links may use only half of each cap. Past a cap: nothing sent; sign-up and reset stay silent, invites tell the owner |
| Sign-up and reset per network address | 10 per hour each, kept in memory (`MAX_SIGNUPS_PER_IP_HOUR`, `MAX_RESETS_PER_IP_HOUR`). The app trusts one proxy hop for the visitor address |
| Login guessing | 10 wrong passwords per email or per address, then a 15-minute wait, kept in memory (`MAX_LOGIN_FAILS`, `LOGIN_WAIT_MINUTES`). Unknown emails take the same time to answer |
| Browser headers | HSTS (https), X-Frame-Options DENY, CSP frame-ancestors none, nosniff, Referrer-Policy same-origin, Cache-Control no-store (fonts excepted) |
| Change password | On My profile; needs the current password and logs out every other device |
| Migration packages | Passphrase memory setting capped at 2^17 (about 128 MB); one export or import at a time |
| Families per person | 3 (`MAX_FAMILIES_PER_USER`) |
| Unverified accounts | Purged after 7 days. Email log rows purged after 30 days |
| Passwords | scrypt; session token and link tokens stored only as hashes |
| Receipts | 2 MB, JPEG/PNG/WebP, random names, family-checked on download |
| Account enumeration | Sign-up and login give neutral messages |
| Removed member | Membership is checked on every request, so access ends at once |
| Not built | CAPTCHA (planned v3, Cloudflare Turnstile); per-address limits beyond the wait and caps |

---

## 7. Run, test, migrate locally

Needs Docker Desktop. `node_modules` and the database live in Docker, not in the folder.

| Task | Command |
|---|---|
| Start app + database | `docker compose up -d --build` then open http://localhost:3000 |
| Tests | `docker compose run --rm app npm test` (see the real count in docs/REMINDERS_MODULE_HANDOVER.md section F; 23 files; runs serially against a throwaway `hms_test` database; needs the database service up) |
| Type check | `docker compose run --rm app npm run typecheck` |
| Stop (keep data) / wipe | `docker compose down` / `docker compose down -v` |
| Back up before a data-changing migration | `scripts/backup-db.sh`, then start once with `HMS_MIGRATE_CONFIRMED=yes` |

**Migrations** run automatically at start-up, each file once, in name order, as the owner role. A new install starts with no family: the first person to sign up creates one.

### Environment variables

| Name | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | required | Postgres URL of the **owner** (superuser) role; migrations and start-up only |
| `APP_URL` | `http://localhost:3000` | Used in email links; https turns on secure cookies |
| `APP_DB_PASSWORD` | `hms_app` | Password of role `hms_app`, set at every start. Must be strong in production |
| `PORT` | 3000 | Listen port |
| `RECEIPTS_DIR` | `./receipts` (`/data/receipts` in the image) | Receipt photos; needs a persistent volume |
| `MAX_EMAILS_PER_HOUR` / `MAX_EMAILS_PER_DAY` | 60 / 500 | Email caps |
| `MAX_FAMILIES_PER_USER` | 3 | Families one person may create |
| `MAX_SIGNUPS_PER_IP_HOUR` | 10 | Sign-up attempts per address per hour |
| `MAX_RESETS_PER_IP_HOUR` | 10 | "Forgot password" requests per address per hour |
| `MAX_LOGIN_FAILS` / `LOGIN_WAIT_MINUTES` | 10 / 15 | Wrong passwords per email and per address before a wait |
| `LINK_MINUTES` / `RESEND_SECONDS` | 10 / 60 | Link life and resend wait |
| `HMS_MIGRATE_CONFIRMED` | empty | `yes` only once, after a backup, for `requires-backup` migrations on a database with data |
| `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN`, `ZOHO_ACCOUNT_ID`, `ZOHO_FROM` | empty / `info@vteamtech.in` | Real email (see `docs/ZOHO_SETUP.md`). Secrets never go in git or chat |

---

## 8. Deployment and Git state

| Item | State |
|---|---|
| `Dockerfile` | Multi-stage: `dev` (used by compose), `check` (runs `tsc`; build fails if types fail), final production image (`node:24-alpine`, non-root, port 3000, `/data/receipts`) |
| `/healthz` | Returns `ok`; built into the image's health check |
| Coolify | Guide `docs/DEPLOY_COOLIFY.md`: PostgreSQL resource (superuser URL), app from Dockerfile or from the published image, domain, volume `/data/receipts`, env vars, daily backups, rollback. **Never tested on a real Coolify** |
| GitHub workflow | `.github/workflows/docker.yml`: pull request = build only; push to `main` = build and publish `ghcr.io/workvytpl/home-finance` (`latest` + short commit id). **Has not run yet** (only checked as valid YAML). Pushing a workflow file needs a token with the Workflow permission |
| Remote | `origin` = `https://github.com/workvytpl/home-finance.git` |

**Branches (chain; each builds on the previous):** `setup-module` → `entries-module` → `wallets-module` → `summary-module` → `investments-module` → `loans-module` → `nav-module` → `profile-module` → `zoho-module` → `families-plan` → `families-step1` … `families-step6` → `email-polish` → `coolify-ready` → **`inter-and-ci` (latest, the full app)**.

| Pushed to GitHub | Not pushed |
|---|---|
| `main` (only the first docs commit), `setup-module`, `entries-module`, `email-polish`, `coolify-ready`, `claude/project-thread-lvfpzo` | `inter-and-ci` (Inter font + workflow), and all of wallets, summary, investments, loans, nav, profile, zoho, families-* branches. **`main` does not yet contain the app.** Nothing has been merged |

Local branch `handover-doc` (this document) is also not pushed.

---

## 9. Known gaps and shortcuts

| Gap | Where it comes from |
|---|---|
| Not an installable PWA (no manifest, icon or service worker) despite the plan; online only, no offline entry | PRD vs code |
| Receipt photos are shrunk in the browser by a small inline script before upload (not tested); the server enforces 2 MB | `entries.ts` |
| Entries cannot be edited, only voided and re-added. No `audit_log` table | DATA_MODEL |
| Per-account role `add_own_edit` allows voiding own entries; there is no edit screen | `ledger.ts` |
| Loans: no interest, no EMI, no schedule; owner/add-access rule instead of owner-only | PRD decision |
| Investment interest/dividends: assumed to be a take-out, not income (still an open question) | PRD section 11 |
| Investment values are typed by hand; no live prices | Decision |
| Family: no delete, no ownership handover | Decided to skip |
| Sign-up IP limit is in memory (resets on restart, not shared across servers) | `limits.ts` |
| CAPTCHA deferred to v3; only email verification, waits, caps and IP limit protect open sign-up | Decided |
| Owner database role must be a superuser (helper functions read across families); a managed DB without it needs a role with `bypassrls` | DATA_MODEL 9.12 |
| `APP_DB_PASSWORD` default `hms_app` is only for local use | Migration 010 |
| Migration 009 left a temporary "one family default" shortcut, removed in 010 | History only |
| Coolify steps and the GitHub workflow are untested in real life; receipts folder has no automatic backup | Deploy guide |
| Docs (`PRD.md`, `DATA_MODEL.md`) still contain pre-families text in places (e.g. "admin", invite-only wording); section 9 of DATA_MODEL and this file win | Docs |
| Reminders: no email, push, SMS or WhatsApp; no restore of an archived reminder; no ownership transfer when a creator leaves; privacy between members of one family is enforced in module SQL and tests, not by a database lock; reminders list shows only a short schedule on cards (full sentence on the details page); no favicon (browser asks `/favicon.ico`, answered 404) | `docs/REMINDERS_MODULE_HANDOVER.md` G |
| Zoho token helper and setup are manual (about 10 minutes) | `docs/ZOHO_SETUP.md` |
| Public address `hms.vteamtech.in` kept although the app is now called VeeduPay | PRD decision 8 |

---

## 10. Working rules set by the owner

- **Ask for approval before:** choosing or changing the tech stack, **changing the data model** (new tables or columns), **adding a dependency**, **deleting data or files**, **pushing** to GitHub.
- Do not start building until the person says start. **One module per thread.**
- Keep the smallest solution that meets the request. No features nobody asked for.
- Talk in **plain language**; the person is not a developer. Concise, with tables and short lists.
- **Every build includes a small test of the money logic** (balances, transfers, and so on) and ends with a report: **what changed, what was tested, what was skipped.**
- Keep `docs/PRD.md` and `docs/DATA_MODEL.md` up to date when decisions change.
- Never put secrets, tokens, passwords or real user emails in code, docs or chat.

---

## 11. How to write a good build prompt for this project

A good prompt contains:

1. **Goal**: one sentence, in the owner's words.
2. **User-visible behaviour**: which screen, who sees it (owner or member), what they tap, what they see, error and empty cases, phone layout. Use words from section 4.
3. **Rules to respect**: name the ones from section 3 that apply (paise, ledger, void not delete, family scope + RLS, roles per account, not counted as spend).
4. **Data changes needing approval**: list every new table or column and say "propose the data model change first and wait for my OK". Same for any new dependency.
5. **Acceptance checks**: concrete, testable (for example "after voiding, the balance returns to ₹X").
6. **Tests required**: money-logic test, the two-family leakage test for new routes, schema test still green, existing tests still pass.
7. **Out of scope**: what must not be touched.
8. **Report back**: what changed, what was tested, what was skipped; docs updated; nothing pushed.

### Fill-in template

```
GOAL
<one sentence>

WHO AND WHERE
Who uses it: <owner / member with which role>
Screen(s): <new page or existing page>, phone first
Behaviour step by step: <what they tap and see>
Edge cases: <empty list, wrong amount, someone without access, voided entry>

RULES TO FOLLOW (VeeduPay)
- Money in integer paise; balances derived from ledger entries; create entries only via addEntry()
- Void, never delete; reports ignore voided rows
- <Is it spend / income / neither?>
- Every new table: family_id, composite foreign keys, forced RLS + policy, added to the scoping test
- Active family from the session only; other family's ids answer 404
- Roles per account respected: <who may do what>
- No new dependency unless approved

DATA CHANGES (ASK ME FIRST)
Proposed new tables/columns: <list>. Stop and show me before building.

ACCEPTANCE CHECKS
1. <check>
2. <check>

TESTS
Money-logic test for <...>; two-family leakage test for new routes; all existing tests pass; typecheck passes.

OUT OF SCOPE
<list>

REPORT BACK
What changed, what was tested, what was skipped. Update docs/PRD.md and docs/DATA_MODEL.md. Do not push.
```

---

## 12. Planned next features (context only, **NOT built**)

| Feature | Idea (from the PRD, not designed in detail) |
|---|---|
| ~~Reminders (recurring expenses)~~ | **BUILT** on branches `reminders-1` to `reminders-4` (not pushed): notification-only; it does **not** create the expense. Possible later ideas: a "Record as expense" button that only opens the normal Add screen pre-filled; email or push alerts. Each needs approval first |
| ~~Budgets~~ | **Budget Module V1: development complete; staging acceptance pending; production approval pending.** Branch `budget-final` (from `ui-phase-11`, not pushed); release gates incl. CSRF before public release in `docs/BUDGET_RELEASE_AND_ROLLBACK.md`; (`docs/BUDGET_STAGING_ACCEPTANCE_CHECKLIST.md`, `docs/BUDGET_RELEASE_AND_ROLLBACK.md`). See `docs/BUDGET_MODULE_HANDOVER.md`. Budget V1.1 (account-wise utilization, migration 017; merged into GitHub `ready-for-main` `2c98faa`; final hardening on local branch `budget-v1-1-hardening`, not pushed; 253 of 253 tests; CSRF now merged, owner's staging check pending; owner acceptance and staging reconciliation pending): see PRD 4E and `docs/BUDGET_V1_1_HANDOVER.md`. Migrations 015 and 016 (016 = cancel a scheduled budget); files `src/budgets.ts`, `src/budget_screens.ts`; routes `/budgets`, `/budgets/settings`, `/budgets/disable`, `/loans/:id/category`. Not built: alerts, one-month override screen |
| Also parked | Loan interest/EMI, store mobile app, CAPTCHA (v3), Excel export, tax reports |
