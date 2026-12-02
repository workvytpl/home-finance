# Home Management System (HMS): Product Requirements (DRAFT v0.3)

Developed by: VTeamTech
Production URL: hms.vteamtech.in
Status: draft for review. Nothing here is built yet.
Marks: **(DECIDED)** = you confirmed. **(GUESS)** = my assumption, please confirm or correct. **(OPEN)** = a question, listed again at the end.

## 1. What this is

A phone-first app for one Indian household to track income and expenses.

| Item | Decision |
|---|---|
| Households | One |
| Users | A few: owner (admin), wife, uncle, other family |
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
- Bank sync or statement import, budgets, multi-currency, multiple households.
- The store (Play Store / App Store) mobile app.
- Loan interest and EMI tracking (loans are kept simple for now, see section 6).
- Recurring expenses (see "Future modules" below), tax reports, data export to Excel.

## 3. Words used in this app

| Word | Meaning |
|---|---|
| Account | A place money sits: a bank account, a cash box, or a wallet |
| Wallet | A member's spending money (allowance). Technically an account that belongs to one member |
| Transfer | Money moved between accounts, or from an account to a wallet. Not spending |
| Expense | Money gone out of the household. Always has "who spent it" |
| Ledger | The list of all entries. Balances are always added up from it, never typed in or stored |

## 4. People and access

Login
- Email plus verification. Sign-up only by invite: the owner invites a person by email, they open the link, verify, and set a password. (GUESS: password login with emailed one-time code for reset; no Google login in MVP.)
- Outgoing email goes through your existing Zoho Mail account using the Zoho Mail API (DECIDED). Setup needs from you later: the sending address and a Zoho API client (we will guide you step by step in the Setup module).

Roles

| Who | Can do |
|---|---|
| Owner (admin) | Everything: all accounts, members, reports, categories, invites, assign access |
| Member | Only what the owner assigned |

The owner gives each member, per account, one of:

| Per-account role | Can do on that account |
|---|---|
| View only | See balance and entries |
| Add entries | Add entries; cannot change anything afterwards |
| Add and edit own | Add entries and edit/void the ones they added |

Rules for members
- A member always has their own wallet: they can add expenses against it and see its balance and entries, without needing account access.
- A member sees only their own wallet and own expenses, unless given View access to an account.
- Only the owner can: create/close accounts, manage categories, invite, change roles, record loans (DECIDED: owner only in MVP; to be confirmed before that module). Investments: anyone with add access to the paying account (DECIDED). One admin only (DECIDED). Every member has a login (DECIDED).
- (GUESS) Nothing is ever hard-deleted. "Delete" means void: the entry stays visible to the owner, greyed out, and stops counting.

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
| 1 | Login / accept invite | Email, verify, password |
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

Every module ends with a small test of the money logic and a report of what changed, what was tested, what was skipped.

## 9. Non-functional rules

- Money is whole paise (₹1 = 100 paise), never decimals. See DATA_MODEL.md.
- Balances are never stored; always added up from entries.
- Phone-first layout; works on slow mobile data. (GUESS) Online only in MVP, no offline entry; a double-tap on Save must not create two entries.
- Receipt photos shrunk on the phone before upload (GUESS: about 200 KB each), stored on the server disk.
- Daily database backup on Coolify (DECIDED).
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
| 8 | App name / URL | Home Management System, hms.vteamtech.in |

## 11. Still open

1. Zoho details: sending address, and which Zoho region (.in or .com) your account is on. Needed at the Setup module, not before.
2. Investment interest/dividends: recorded as money taken out (assumed) or as income? You were not sure; I keep the assumption until you decide.
3. Re-confirm owner-only loans/investments before those modules.

Also decided: one admin only; every member has a login.

## 12. Future modules (not in MVP)

| Module | Idea |
|---|---|
| Recurring expenses | Users add recurring expenses (rent, bills, subscriptions) as reminders only. Nothing is paid or recorded automatically. When they have paid, they mark the reminder as completed (GUESS: they can also add the real expense entry from it) |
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
| Logo | Bold wordmark: "vteam" in navy, "tech" in green, tight letter spacing |

Where used
- App header and login screen show the wordmark; the PWA icon and splash use navy with the green accent.
- Invite and verification emails use the same colours and wordmark, with "Developed by VTeamTech" in the footer.
- Footer on login/about screen: "Developed by VTeamTech".
- (GUESS) Money in/out use green and a separate red for negative/warnings; the red is not a brand colour. Text on green must be checked for readability (use navy text on green, not white).
- (GUESS) Light theme only in MVP.
