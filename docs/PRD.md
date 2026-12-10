# VeeduPay (earlier name: Home Management System, HMS): Product Requirements (v0.4: families, built)

Developed by: VTeamTech
Production URL: hms.vteamtech.in
Status: v0.4 **families is built** (sections 4A, 14 and build step 8, all six steps done). What is written here matches what was built; DATA_MODEL section 9 lists the details per step.
Marks: **(DECIDED)** = you confirmed. **(GUESS)** = my assumption, please confirm or correct. **(OPEN)** = a question, listed again at the end.

## 1. What this is

A phone-first app for one Indian household to track income and expenses.

| Item | Decision |
|---|---|
| Households | Many "families", fully separate (v0.4). Each family is like its own small app: its own accounts, wallets, categories, investments, loans and reports |
| Users | Anyone can sign up. A person has one login and can belong to several families, with a different role in each |
| Currency / dates | INR only, shown as DD/MM/YYYY, amounts like ₹1,23,456.78 |
| Device | Phones (installable web app, "PWA"). A store app comes much later and reuses the same backend |
| Stack (approved) | TypeScript, Node.js, PostgreSQL |
| Where it runs | First on the owner's computer in Docker for testing, later on the owner's Coolify cloud at hms.vteamtech.in |
| Email | Invites and verification sent through the existing Zoho Mail account using its API (DECIDED) |

## 2. Goals and non-goals

Goals
- Know the true balance of every bank account, cash pile and member wallet at any time.
- Log an expense in under 10 seconds on a phone.
- Show where money went each month: by category, member and account.
- Keep investments and loans visible without mixing them into spending.
- Show how much cash each member was given versus what they logged (cash leakage).

Out of scope for MVP
- Bank sync or statement import, multi-currency. (Budgets were out of scope; now built, section 4D.) (Multiple households were out of scope in v0.3; now in scope as families, section 4A.)
- The store (Play Store / App Store) mobile app.
- Loan interest and EMI tracking (loans are kept simple for now, see section 6).
- Recurring expenses (see "Future modules" below), tax reports, data export to Excel.

## 3. Words used in this app

| Word | Meaning |
|---|---|
| Family | A separate household space inside the app. Has one owner and its own data. Nothing is shared between families |
| Owner | The person who created the family. One per family. Replaces the old "admin" |
| Account | A place money sits: a bank account, a cash box, or a wallet |
| Wallet | A member's spending money (allowance). Technically an account that belongs to one member |
| Transfer | Money moved between accounts, or from an account to a wallet. Not spending |
| Expense | Money gone out of the household. Always has "who spent it" |
| Ledger | The list of all entries. Balances are always added up from it, never typed in or stored |

## 4. People and access

Login and sign-up (CHANGED in v0.4, replaces invite-only sign-up)
- Open sign-up: anyone can sign up with their email. They must verify the email (link sent by email) before they can log in or do anything. Then they set a password. (GUESS: password login; emailed link for reset; no Google login in MVP.)
- One login per person, for all their families. No second password when someone is added to another family.
- After first login a person with no family sees two choices: **Create a family** or "Wait for an invite". Invites that arrived before sign-up show up automatically once the email is verified.
- The old `ADMIN_EMAIL` auto-owner is removed. Nobody is made owner automatically; you become owner of a family by creating it.
- Outgoing email goes through your existing Zoho Mail account using the Zoho Mail API (DECIDED). Setup needs from you later: the sending address and a Zoho API client (see docs/ZOHO_SETUP.md).

Roles (inside one family)

| Who | Can do |
|---|---|
| Owner (one per family) | Everything in that family: all accounts, members, reports, categories, invites, assign access |
| Member | Only what the owner of that family assigned |

A person can be owner of one family and a plain member of another. Roles and account access are per family and never carry across.

The owner gives each member, per account, one of (unchanged):

| Per-account role | Can do on that account |
|---|---|
| View only | See balance and entries |
| Add entries | Add entries; cannot change anything afterwards |
| Add and edit own | Add entries and edit/void the ones they added |

Rules for members (unchanged, now "in that family")
- A member always has their own wallet in each family they belong to: they can add expenses against it and see its balance and entries, without needing account access.
- A member sees only their own wallet and own expenses, unless given View access to an account.
- Only the owner can: create/close accounts, manage categories, invite, change roles, record loans (owner only in MVP). Investments: anyone with add access to the paying account. One owner per family. Every member has a login.
- (GUESS) Nothing is ever hard-deleted. "Delete" means void.

## 4A. Families (BUILT, steps 8.1 to 8.6)

| # | Rule | Status |
|---|---|---|
| 1 | One login per person works across all their families. "Switch family" sits in the top-right menu | DECIDED |
| 2 | One owner per family. A person can own one family and be a plain member of another, with a different role and accounts in each | DECIDED |
| 3 | Any signed-up user can create their own families and becomes that family's owner | DECIDED |
| 4 | All existing data moves into the current user's first family (named "My Family", owner can rename) | DECIDED |
| 5 | Inviting an email that already has a login just adds that person to the family. No new password | DECIDED |
| 6 | Families are fully separate: own accounts, wallets, categories, investments, loans, reports. Nothing shared | DECIDED |
| 7 | Open public sign-up with email verification | DECIDED |

How it works for the user
- **Always one active family.** Everything on screen (Home, Entries, Wallets, Summary, Investments, Loans, Members) belongs to the active family. There is no combined view across families.
- **Switching.** Top-right menu shows the active family name and a "Switch family" list (family name plus your role there). Choosing one reloads the app in that family. The app remembers the last family used and opens it next time.
- **Always visible.** The header shows the active family's name, so nobody logs an expense in the wrong family by mistake.
- **Creating a family.** Menu, "Create a family": enter a name. The app creates it with you as owner, your wallet, and the starter category list. A person can create at most 3 families (DECIDED; a setting).
- **Inviting.** Owner enters the member's name and email, as today.
  - New email: the person gets an email, verifies, sets a password, and joins.
  - Email that already has a login: the person gets a "Family invitation" email with a link. Signed in with that email, they choose Join or No thanks; nothing changes until they join. (CHANGED 11/12/2026 after the security audit: consent to join, replaces "added at once".)
- **Names and profile.** The name shown inside a family is set per family (so "Uncle" can be "Ravi" elsewhere). Phone and date of birth belong to the person, not the family, and are edited once on the profile page.
- **Leaving / removing.** The owner can deactivate a member in their family (history stays, nothing deleted). A member can leave a family themselves (not the owner). Deleting a family and handing over ownership are skipped for now (DECIDED).

What changes for existing screens

| Screen | Change |
|---|---|
| Login / accept invite | Becomes login plus a sign-up page with email verification. Invite link for a new email still lets them set a password |
| (new) No family yet | Create a family, or wait for an invite |
| (new) Create family | Name, then you are the owner |
| Header / top-right menu | Shows family name; adds "Switch family" and "Create a family"; role shown per family |
| Home, Entries, Wallets, Summary, Investments, Loans | No visual change, but only show the active family's data |
| Accounts, Members and invites, Categories | Owner of the active family only. Invite adds existing users without a password step |
| Profile | Name stays per family; phone and date of birth are per person |
| Everything else | Unchanged |

## 4B. Email links and sending limits (NEW, decided; CAPTCHA deferred to v3)

Link rules (apply to email verification, password reset and member invites)

| Rule | Email verification | Password reset | Member invite |
|---|---|---|---|
| Works for | 10 minutes (DECIDED) | 10 minutes (DECIDED) | 7 days (DECIDED: stays 7 days) |
| Works how many times | Once. A used link never works again (DECIDED) | Once (DECIDED) | Once (already so) |
| Asking for a new link | At most one per 60 seconds per person (DECIDED, same wait as the others) | At most one per 60 seconds per person (DECIDED) | At most one per 60 seconds per invited email (DECIDED) |
| New link requested | Older links stop working at once | Older links stop working at once (already so) | Older links stop working at once (already so) |

- If someone asks too soon, they see "Please wait a moment before asking again" with no extra email sent.
- An expired, used or replaced link shows one clear message and a button to ask for a new link.
- **The existing password reset must change** to match: today it lasts 60 minutes and has no 60-second wait. The change is part of build step 8.3.
- Using a reset link still ends all the person's other sessions (already so).

CAPTCHA (DEFERRED to a later version, v3)
- Not in the first build. Without it, open sign-up is protected only by email verification, the 60-second wait, per-address and per-IP limits and the daily email cap (below).
- Future work: Cloudflare Turnstile (free) on the sign-up, "send me a reset link" and "resend verification" forms. It is an external service, so it will need your approval and two keys before it is built.

Daily email cap (answer to F9, DECIDED)
- A single setting `MAX_EMAILS_PER_DAY` (environment, not fixed in code), counting all verification, reset, invite and "you were added" emails sent by the app. When reached, new requests show "try again tomorrow" and nobody is emailed.
- Limits (DECIDED): **60 emails per hour and 500 per day**, as two settings (`MAX_EMAILS_PER_HOUR`, `MAX_EMAILS_PER_DAY`). Change them in the environment if the Zoho plan changes. When either is reached, new requests show "try again later" and nobody is emailed.
- Per person and per network address limits sit under the daily cap (for example 5 sign-ups per hour per address), also as settings.
- The owner of the app can raise the cap later by changing the setting, no rebuild.

## 4C. Reminders and Notification Centre (BUILT, reminders-1 to reminders-4)

Notification only. A reminder never creates an entry, never touches an account, wallet, loan or investment, and never records a payment. "Mark as completed" means "I did the task", nothing else. (An older line in this file said completing could also create the expense. That is **not** built and **not** planned.)

| Topic | What it does |
|---|---|
| Where | Header bell (before the avatar) with a count badge (99+ cap) opens the Notification Centre `/notifications`. Reminder Management is `/reminders`, linked from the avatar menu and from the Centre ("Manage reminders"). Home has a "Reminders" card (Overdue and Next 15 days) above the month filter, never filtered by month. The bottom bar is unchanged |
| A reminder | Name (up to 80 characters), optional expected amount (INR, integer paise, informational only), how often, first due date, optional end date, who can see it |
| How often | One-time, Weekly, Monthly (day 1 to 31 and starting month), Quarterly, Half-yearly, Yearly (all take a first due date), Custom (every 1 to 365 days, weeks, months or years). The form shows only the fields that apply and a live sentence ("On the 31st of every month, starting 31/01/2027.") with the next 5 dates and, for a past first date, "This will create N overdue items" |
| Rules | Every date is counted from the first date, never from the previous one, so late or early completion changes nothing. A 29th/30th/31st uses the last day of a short month and returns to its day later; 29 February becomes 28 February in non-leap years. End date is inclusive. Nothing waits for an earlier date to be completed. First due date may be at most 12 months in the past. Dates are India (Asia/Kolkata) days shown DD/MM/YYYY |
| Who sees it | **Private** (only the creator, not even the owner; others get "not found"), **All family members** (new members get later items only), or **Selected members** (active members only). The creator always keeps access |
| Permissions | Creator: everything, and the only one who changes sharing. View and edit: edit, pause, resume, archive. View only: see. Everybody who is a recipient can complete, clear and undo **their own** notification, whatever the reminder permission is. Nobody can touch someone else's notification |
| Occurrences | Each due date is stored once; each recipient has their own notification for it with their own status: pending, completed, cleared (or withdrawn if they were removed before the date). Other people see "Asha marked this as completed on dd/mm/yyyy hh:mm" but never someone else's Cleared |
| Notification Centre | **Overdue** (before today, no limit, oldest first, "N days overdue"), **Upcoming** (today to today + 15 days, every occurrence on its own card, "Due today" or "In N days"), **Completed** (this person's latest 50, labelled Completed or Cleared, with the time and Undo). Actions: Mark as completed, Clear, Undo. Undo puts the item back in Overdue or Upcoming by today's date, or hides it until it enters the window |
| Lifecycle | Active, Paused, Archived (plus "Ended" shown when the end date has passed). Pause: future dates are hidden (kept, not deleted), overdue items stay, and the paused days are never back-filled after Resume. Resume: continues the original schedule. Archive: asks for confirmation, is final (no restore), stops new dates, keeps history, and overdue items stay actionable |
| Editing | Name and amount apply at once. A changed schedule applies from tomorrow; today and earlier dates stay. Sharing changes: new people get items due today or later; removed people lose unactioned items due today or later and keep overdue items and history |
| Catching up | There is no background job. Whenever any page is opened the app tops up every active reminder of that family from where it stopped to today + 15 days. After weeks of nobody opening the app, the first page creates all the missed dates as Overdue |
| Leaving | A member who is deactivated loses access at once and gets nothing new; their history stays; if they return they see their own reminders again. If a creator leaves, the reminder is not transferred: private ones stay hidden, shared ones carry on for the others, View and edit people can still edit, pause or archive, and nobody can change sharing until the creator returns |
| Not built (on purpose) | Email, push, SMS, WhatsApp alerts; automatic payment or expense recording; loan, investment or budget links; restore of an archived reminder; reminder times of day; ownership transfer |

Known limitations are listed in docs/REMINDERS_MODULE_HANDOVER.md section G.

## 4D. Family budget (Budget Module V1: development complete; staging acceptance pending; production approval pending; branch `budget-final`)

Optional per family; only the owner sets it up. Detail and evidence: `docs/BUDGET_MODULE_HANDOVER.md`.

| Topic | What it does |
|---|---|
| Areas | Three only: Expenses, Investments (money put in), Loan repayments (loans taken only). No income budget |
| Setting amounts | One monthly amount per category; edits take effect next month; typed ₹0 is different from not budgeted |
| Leftovers | Per category: reset (default), carry unused, carry unused and overspending |
| Not budgeted | Spending in a category with no amount is shown separately and counts in the totals |
| Coverage | Income received this month against the amounts needed this month (rupees and percent). Counts income only |
| Who sees what | Everyone sees sums and each category's left amount; never accounts, people or notes. Only the owner changes anything |
| Entries | Never blocked, even when over budget. Add entry shows "left" beside each category |
| Switch off and on | History stays; on again starts a new period, no back-fill, no carry across the gap. A scheduled budget that has not started can be cancelled |
| On Add entry | A block under the category (or loan repayment) shows allocated, used and left for the entry's month; put-ins only for investments; loans taken only. Works without JavaScript |
| Not built | Alerts or notifications, one-month override screen (deferred: `docs/BUDGET_DEFERRED_ONE_MONTH_OVERRIDE.md`), weekly or yearly budgets, per-account or per-member budgets |

## 5. Transaction types

| Type | Effect | In spend reports? |
|---|---|---|
| Income | Money into an account | No (shown as income) |
| Expense | Money out of an account or a member wallet, with who spent it | Yes |
| Transfer | Money from one account/wallet to another | No |
| Investment | Money put into (or taken out of) an investment | No (shown separately) |
| Loan | Loan taken or given, and repayments | No (money borrowed/lent and repaid is not spending or income) |

Every entry has: date, amount, category (not for transfers), account or wallet, member, note, optional receipt photo.

Wallets may go negative; the app shows a warning (decided). Bank and cash accounts also may go negative with a warning (DECIDED).

## 6. Key behaviours

Cash to members and leakage
- Owner gives cash = a transfer from an account to the member's wallet. Ad hoc any time, or monthly allowance (see below).
- The member logs each spend against their wallet. Wallet balance goes down.
- Leakage report per member: cash handed out, minus expenses logged, minus cash returned = money not explained. Without a count this equals the wallet balance. So there is a "count cash in hand" button (DECIDED): the member enters the cash they actually hold, and any gap between that and the wallet balance is shown as true leakage.

Monthly allowance
- (GUESS) Owner sets an allowance per member (amount, day of month, paid from which account). Each month the app shows "Allowance due" and the owner taps Confirm, which creates the transfer. It does not move money silently.

Investments
- Create an investment (name, type such as FD, mutual fund, stock, gold, PPF).
- Record money put in and money taken out. Update the current value by hand whenever you like (no live prices in MVP).
- Shows: invested, withdrawn, current value, gain/loss in ₹ and %.

Loans
- Both directions: loans taken (you owe) and loans given (owed to you).
- Kept simple for now (DECIDED): no interest rate and no EMI schedule.
- Enter who, total amount, start date and end date (the period), and optionally how much was already repaid before you started using the app.
- Record each repayment. The app shows total, paid so far, remaining, and whether the end date has passed.
- Interest and EMI tracking may come later; the data model leaves room.

## 7. Screens (phone, in MVP order)

| # | Screen | Purpose |
|---|---|---|
| 1 | Sign up / login / accept invite | Email, verify, password. Open sign-up (v0.4) |
| 2 | Home | Balances of accounts and my wallet, quick "Add" button, this month at a glance |
| 3 | Quick add | Amount first, then wallet/account (remembers last), category (recent first), note; Save. Target under 10 seconds |
| 4 | Add income / transfer | Same style as quick add |
| 5 | Entries list | Filter by month, account, member, category; tap to see/edit/void |
| 6 | Wallets and leakage | Per member: given, logged, returned, remaining, cash count and gap |
| 7 | Monthly summary | By category, by member, by account; investments shown apart from expenses |
| 8 | Accounts (owner) | Create, close, opening balance, who has access and role |
| 9 | Members and invites (owner) | Invite, set allowance |
| 10 | Categories (owner) | Add/rename/hide, with type |
| 11 | Investments | List, detail, update value |
| 12 | Loans | List, detail (total, paid, remaining, period), record repayment |
| 13 | No family yet / Create family | New in v0.4 |
| 14 | Switch family (top-right menu) | New in v0.4. Family name always shown in the header |

## 8. Build order (one module per build thread, only when you say start)

| Step | Module | Includes |
|---|---|---|
| 0 | Project skeleton | Docker, database, empty app, tests running. No features |
| 1 | Setup | Login/invites, members, accounts and roles, categories |
| 2 | Entries | Income, expense, transfer, ledger and balances |
| 3 | Wallets | Wallet balances, allowance, cash leakage |
| 4 | Summary | Monthly reports |
| 5 | Fast entry | Phone polish, PWA install, receipt photo |
| 6 | Investments | Value and returns |
| 7 | Loans | Both directions: total, paid, remaining, period |

Both are in the MVP; investments first, then loans (DECIDED).

Families (v0.4, BUILT): added as step 8 after the existing modules. It touches every table, so it is split into small steps and the existing tests must pass at each one.

| Step | Module | Includes | Visible change |
|---|---|---|---|
| 8.1 | Data move | Back up. Add family and membership tables, move all existing data into "My Family", add the family column to every table | None |
| 8.2 | Scope every query | Every screen and query only sees the active family. Add database row-level security as a second lock, and the two-family leakage tests. **BUILT** (DATA_MODEL 9.12) | None (still one family) |
| 8.3 | Open sign-up | Public sign-up, email verification (10-minute one-time link), the link rules in section 4B (this also changes the existing password reset), spam limits, "no family yet" screen. Remove `ADMIN_EMAIL`. **BUILT** (DATA_MODEL 9.13) | Sign-up page; reset link now expires in 10 minutes |
| 8.4 | Create and switch | Create a family, Switch family menu, family name in header, owner renames, member leaves. **BUILT** (migration 012; `src/families.ts`; `/families` page) | New menu items |
| 8.5 | Invite existing users | Invite adds someone who already has a login, no password step; per-family names; profile split | Invite behaves differently. **BUILT** (migration 013; `addExistingUser` in `src/people.ts`; DATA_MODEL 9.15) |
| 8.6 | Wrap-up | Docs, README, Zoho sending limits check, full leakage test pass. **BUILT** (DATA_MODEL 9.16) | None |

Each step is its own build thread and ends with the usual report.

Every module ends with a small test of the money logic and a report of what changed, what was tested, what was skipped.

## 9. Non-functional rules

- Money is whole paise (₹1 = 100 paise), never decimals. See DATA_MODEL.md.
- Balances are never stored; always added up from entries.
- Phone-first layout; works on slow mobile data. (GUESS) Online only in MVP, no offline entry; a double-tap on Save must not create two entries.
- Receipt photos shrunk on the phone before upload (GUESS: about 200 KB each), stored on the server disk.
- Daily database backup on Coolify (DECIDED).
- Every database query must be limited to the active family (see section 14 for how this is enforced and tested).
- Time zone fixed to India (Asia/Kolkata). Financial year April to March only matters if tax reports are added later.

## 10. Decided since v0.1

| # | Question | Answer |
|---|---|---|
| 1 | Email service | Zoho Mail via its API |
| 2 | Cash-in-hand count button | Yes |
| 3 | Members record loans/investments | Investments: anyone with add access to the account. Loans: owner only for now; confirm before that module |
| 4 | Loan interest | Not tracked for now; loans are total / paid / remaining / period only |
| 5 | Investments and loans | Both in MVP, investments first |
| 6 | Bank/cash accounts negative | Yes, with warning |
| 7 | Daily backups on Coolify | Yes |
| 8 | App name / URL | **VeeduPay** (renamed from "Home Management System", HMS; the wordmark was briefly "Houseer"). Address stays hms.vteamtech.in for now |
| 9 | Families (v0.4) | Decisions 1 to 7 in section 4A: one login, owner per family, anyone can create families, existing data into the first family, invite adds existing users without password, families fully separate, open sign-up with email verification. This replaces invite-only sign-up |

## 11. Still open

1. Zoho details: sending address, and which Zoho region (.in or .com) your account is on. Needed at the Setup module, not before.
2. Investment interest/dividends: recorded as money taken out (assumed) or as income? You were not sure; I keep the assumption until you decide.
3. Re-confirm owner-only loans/investments before those modules.

Also decided: one owner per family; every member has a login.

Families (v0.4), your answers

| # | Question | Answer |
|---|---|---|
| F1 | Invited person who already has a login: added at once, or accept first? | **Accept first** (Join / No thanks on the invite link). Changed 11/12/2026 after the security audit; was "added at once" |
| F2 | Limit on families one person can create | **3** (DECIDED). Kept as a setting so it can be raised |
| F3 | Ownership handover and deleting a family | **Skipped** for now (DECIDED). Not in this version |
| F4 | Member can leave a family themselves | **Yes** (DECIDED). Not available to the owner |
| F5 | Name per family; phone and date of birth per person | **Yes** (DECIDED) |
| F6 | Existing data goes into a family called "My Family", owner renames it | **Yes** (DECIDED) |
| F7 | Database row-level security as a second lock | **Yes, include it** (DECIDED). Built in step 8.2 together with the query scoping, see DATA_MODEL 9.4 |
| F8 | CAPTCHA on sign-up | **Deferred to v3** (DECIDED). Cloudflare Turnstile stays as future work, see section 4B |
| F9 | Zoho daily sending limit | **60 per hour and 500 per day** (DECIDED). Both are settings, not fixed in code, see section 4B |

Decided since: invite links stay valid 7 days; email limits are 60 per hour and 500 per day (settings); row-level security is included; CAPTCHA is deferred to v3.

## 12. Future modules (not in MVP)

| Module | Idea |
|---|---|
| Reminders: ideas not built | See 4C. Reminders are BUILT and notification-only. Possible later ideas (none designed, each needs your approval): a "Record as expense" button that opens the normal Add screen pre-filled (never automatic), email / push / WhatsApp alerts, a reminder linked to a loan EMI, restoring an archived reminder, handing a reminder to someone when its creator leaves |
| Loan interest / EMI | Optional detail on loans |
| Store mobile app | Reuses the same backend |

## 13. Branding (from the VTeamTech email signature)

| Item | Value |
|---|---|
| Primary (headers, buttons, links) | Navy `#0B2A55` |
| Accent (highlights, positive/active states, small labels) | Green `#6BBF59` |
| Body text | `#1F2937` |
| Muted text | `#6B7280` |
| Borders / dividers | `#E5E7EB` |
| Font | Inter (fallback Segoe UI, Arial, sans-serif) |
| Logo | Bold wordmark: "vteam" in navy, "tech" in green, tight letter spacing. The app itself shows "Veedu" in navy and "Pay" in green (VeeduPay) |

Where used
- App header and login screen show the wordmark; the PWA icon and splash use navy with the green accent.
- Invite and verification emails use the same colours and wordmark, with "Developed by VTeamTech" in the footer.
- Footer on login/about screen: "Developed by VTeamTech".
- (GUESS) Money in/out use green and a separate red for negative/warnings; the red is not a brand colour. Text on green must be checked for readability (use navy text on green, not white).
- (GUESS) Light theme only in MVP.

## 14. Risks of the families change

| Risk | Why it matters | What we do |
|---|---|---|
| Data leaking between families | Money data is private. One missed filter shows another family's balances | Three locks: (1) the server decides the active family from the logged-in session, never from the page or a URL; (2) every table holds the family, and links between tables (entry to account, wallet to member and so on) are checked by the database so a row cannot point into another family; (3) automated leakage tests. Details below |
| Spam or fake sign-ups | Open sign-up lets bots create accounts, fill the database, and burn your Zoho sending limit | Email must be verified before anything works; one new link per 60 seconds; limits per address and per IP; a daily cap on emails sent; unverified accounts deleted after 7 days; cap of 3 families per person and a limit on invites per family per day |
| Finding out who has an account | Sign-up and login messages can reveal whether an email is registered | Same neutral message either way ("check your email") |
| Wrong-family entry | Person with two families logs an expense in the wrong one | Family name always in the header; the app opens in the last used family |
| Mistakes in the data move | All existing data must land in "My Family" with nothing lost | Full backup first; the move runs in one transaction (all or nothing); a check compares balances before and after, per account, to the paisa |
| Invite abuse | Someone adds a stranger's email to a family to send them mail | The invite email is short and only sent from your Zoho address; invite limits per day; owner only |
| Removed member still sees data | After removal, access must end immediately | Access is checked on every request against the current membership; deactivating ends it at once and ends their sessions |

How leakage is tested (automated, run on every build)
1. **Two-family test.** Create families A and B with a user in each, and some data in every table (accounts, wallets, entries, categories, investments, loans, allowances, cash counts, invites). Log in as A's owner and as A's member: open every screen and every report and check that no id, name or amount belonging to B appears.
2. **Guess-the-id test.** As a user of A, request B's rows directly (an entry, account, loan, investment, member) by their ids on every route. The answer must be "not found", not "not allowed", so it does not even confirm they exist.
3. **Two families, one person.** A person who is owner in A and plain member in B: after switching, they see only that family's data and only that role's rights.
4. **Schema check.** A test lists every table in the database and fails if a table has no family column and is not on the short approved list (users, sessions, password resets).
5. **Wrong-link check.** Try to insert an entry on an account of another family; the database must refuse it.
6. **Removed member.** After deactivation, every request from them fails.
7. **Existing money tests.** All current balance, transfer, wallet, investment and loan tests run again inside a family and must still pass unchanged.

## 4E. Account-wise utilization (Budget V1.1, incremental on 4D; branch `budget-v1-1-hardening` (final hardening, cut from `ready-for-main` `2c98faa`), not pushed; 253 of 253 tests; owner acceptance on staging pending; see `docs/BUDGET_V1_1_HANDOVER.md`)

An analysis filter on the existing Budget page. The family budget, utilization, remaining, carry, coverage and Home are unchanged. Plan: `docs/BUDGET_V1_1_PLAN.md`; evidence: `docs/BUDGET_V1_1_HANDOVER.md`; checklist: `docs/BUDGET_V1_1_ACCEPTANCE.md`.

| Topic | What it does |
|---|---|
| Selector | All accounts (default), My accounts (own wallet plus allowed accounts the person has recorded a counted entry on), Custom. Saved per person per family |
| Who may analyze | Owner: every account. Member: own wallet and accounts with View access. Add and Add-own-edit never grant analysis. Closed accounts with counted spending are listed as Closed |
| Category cards | Family figures as before, plus "Selected accounts" amount and its share of the family's spending in the category (selected used ÷ family used; none for unbudgeted or zero budgets) and a collapsed "By account" list under the chosen area |
| Summary | Collapsed "Account-wise utilization": per selected account Expenses, Investments, Loan repayments (all three areas) |
| Drill-down | Each account amount opens Entries filtered by month, account, area and category; Back returns to the same month and area |
| Not built | Per-account budgets, carry or remaining; new account types; Home changes |

## Phase 1 additions (loans and investments), built locally, not yet released

| Item | Behaviour |
|---|---|
| Edit loan (owner only) | Who with, start date, optional end date, notes, budget category. Total, direction and entries cannot be changed. Date and category checks show what to fix |
| Optional loan end date | Blank is allowed on create and edit and shows "Not specified". No due date, never overdue, no reminder |
| Loans list | Filter All / You owe / Owed to you. The two totals (still owe, still owed to you) always show, are separate and are never netted. Closed and fully repaid loans stay listed with a label |
| Edit investment (owner only) | Name, type, institution, start and maturity dates, expected return, maturity amount, reference, notes, budget category. Invested amount, entries and values cannot be changed |
| Category change | Shows the months and amounts that move, needs Confirm, and is recorded in the edit history. Budget and carry are recomputed, nothing is rewritten |
| Notes | Shown on the loan and investment page, escaped, line breaks kept, "No notes added." when empty. Hidden from people who cannot manage the record |
| Edit history and stale edits | The owner sees who changed what and when. Saving from a page that is out of date is refused |

## Phases 2 to 5 (built locally, not yet released)

| Area | Behaviour |
|---|---|
| Loan interest | A repayment can be principal, interest, or both. Only principal reduces the loan. Interest paid is an expense ("Loan interest"); interest received on a loan given is income |
| Credit card / overdraft | A facility with limit, rate history, day-count basis and settlement period. Utilization is a liability. Draws and settlements are transfers. A purchase and any charged interest are expenses. A settlement of principal counts as a loan commitment in the budget (owner decision 17). Estimated interest posts nothing until the owner confirms the actual |
| Insurance | Owner-managed policies, premiums posted as one expense (or protection expense plus savings investment), claims and maturity as explicit choices, optional private reminder, documents up to 5 MB |
| Statement export | CSV, XLSX and PDF per account and range, owner only, formulas neutralised |
| Statement import | Template or mapped CSV/XLSX, preview with no writes, duplicates unticked, transfer pairing, one atomic confirm, full reversal |
| Family migration | Encrypted `.vpmig` package of families the user owns; import creates new families, never merges; other members are invited again; password asked at export and at import confirm |
