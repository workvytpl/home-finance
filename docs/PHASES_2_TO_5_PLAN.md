# VeeduPay Phases 2 to 5: combined plan (planning only, no code written)

Status: PROPOSAL for owner approval. Nothing here is built, migrated or pushed.

## 1. Baseline (verified, not assumed)

| Check | Result |
|---|---|
| Starting commit | `267e860` (Phase 1, migration 018) on branch `claude/project-thread-ur6gfd`. Local `main` and `origin/main` are `368437a` (PR #3), so Phase 1 is ahead of main by one commit |
| Budget V1.1 hardening integrated | Yes. `165019b` and `d0a2886` are ancestors of HEAD |
| Typecheck (`npm run typecheck`) | Clean |
| Tests (`npm test`, throw-away Postgres 17 container, Node 26.7 on this Mac) | **268 of 268 pass**, 0 fail, 177 s. Earlier reported 253 plus Phase 1 additions |
| Production Node | `node:24-alpine` (Dockerfile). This Mac runs 26.7, so the final run before acceptance must use a Node 24 container. Phase 1 did the same |
| Discrepancies | Untracked and not part of any phase: `BUDGET_V1_1_HANDOVER.md` (root), `docs/BUDGET_V1_1_PRODUCTION_PLAN.md`, `.DS_Store`. Your project note says Budget is frozen pending production approval. Phase 2 to 5 touch budget counting (spec section 6 approves this); I treat that as your approval to edit `src/budgets.ts` and will say so in each handover |

Schema facts that shape the plan (from migrations 001 to 018):

- `transactions` has types `income, expense, transfer, investment, loan`. A database trigger `check_transaction` forces the shape of the ledger entries: one entry for income, expense, investment and loan, two for a transfer.
- `accounts.kind` is only `bank, cash, wallet`. There is no credit kind, so CC/OD needs a schema change.
- Loan repayments today are one transaction with no category. The budget counts them as the loan's category for loans taken only (`COUNTED` and `CAT_EXPR` in `src/budgets.ts`, reused by the per-account analysis and the Entries drill-down).
- `investments.kind` already has `insurance`, and an investment category "Insurance policy (maturity)" exists.
- Receipts are files on disk (`RECEIPTS_DIR`). There is no attachment table.
- `reminders` has no link to money or to other modules.
- Admin is `members.is_admin`, one per family. A user can belong to several families. Invites already support existing users (`invite_existing`).
- Audit tables today: `budget_audit`, `record_audit` (loans and investments), `reminder_actions`. No general audit log.

## 2. Build order and gates

One branch, four blocks, built in this order. Each block ends with its own gate before the next starts: typecheck, full test run, money-logic and security tests, screenshots, handover `docs/PHASE_<N>_HANDOVER.md`, rollback file. Local commits only; you push.

| Block | Scope | Migration | Why this order |
|---|---|---|---|
| 2a | CR-04 principal and interest on loans, loan dashboard | 019 | Smallest, and fixes how loan money is split before anything reads it |
| 2b | CR-05 CC/OD facility | 020 | Needs 2a's interest category and budget rules. Defines the credit sign convention Phase 4 exports use |
| 3 | CR-09 insurance | 021 | Reuses 2a split pattern, investments and reminders |
| 4 | CR-06 export, CR-10 import | 022 | Needs the final shape of every account type (CC) and transaction (split rows) |
| 5 | CR-11 to 13 family migration | 023 | Must include every earlier table, so it goes last |

Each migration is marked `-- requires-backup` like 018. Since production holds only an empty test family, the backup gate is relaxed as you said, but every block still ships `docs/PHASE_<N>_ROLLBACK.sql` and a rollback test on a throw-away database. I need your word again before any run against a database that holds real data.

New dependencies: none proposed in the recommended path (see D22 and D27). Every other choice below keeps the SSR Express stack, integer paise, family RLS and CSRF.

## 3. Phase 2a: loan principal and interest (migration 019)

Recommended ledger design (D1): **one transaction per payment, one ledger entry for the full amount**, plus one new column.

| Item | Design |
|---|---|
| Column | `transactions.interest_paise bigint not null default 0 check (interest_paise >= 0 and interest_paise <= amount_paise)`. Principal is derived: `amount_paise - interest_paise`. Existing rows get 0 interest, so legacy repayments stay principal and nothing is inferred |
| Payment kinds | Principal only (interest 0), interest only (interest = amount), split (both). Cash moves once, by the full amount |
| Trigger | `check_transaction` extended: loan repayment may carry a category only when `interest_paise > 0`, and that category must be expense (loan taken) or income (loan given). Disburse rows must have 0 interest. Ledger entry rule unchanged |
| Loan remaining | `total - paid_before - sum(principal of non-voided repayments)`. Interest never reduces it |
| Overpayment | Principal part cannot exceed remaining principal (error in words). Interest has no cap other than the usual maximum amount |
| Void | Voiding the one transaction reverses principal and interest together. No second row to forget |
| Categories | Migration adds a "Loan interest" expense category to starter categories and to every existing family. Loan given interest uses the existing income category "Interest" |
| Budget | Principal of loans taken counts under the loan category as today. Interest paid counts as expense under its category. Interest received is income. All three counting places change together (`COUNTED`, `CAT_EXPR`, per-account analysis, Entries drill-down) |

Home loan overview (screen change on Home, no new route): four figures, You Owe, Owed to You, Paid this month, Received this month, each with principal and interest shown in words, for the selected month.

| Figure | Formula |
|---|---|
| Outstanding at month end | for loans with `start_date <= month end`: `total - paid_before - principal repaid with txn_date <= month end`, non-voided, status ignored for past months. Current month uses all recorded data |
| Paid this month (taken) / Received this month (given) | sum of principal and of interest of non-voided repayments dated inside the month (Asia/Kolkata), by direction |
| Visibility | Same rule as the loans list: owner sees all loans, a member only loans on accounts they can see. Family aggregate rules unchanged |

Screens: Add loan payment gets "Principal" and "Interest" amount fields with a live total and a plain-words summary ("₹10,000 total: ₹8,500 principal, ₹1,500 interest"). Loan detail history shows the split. Home gets the four-figure overview. No new nav item.

## 4. Phase 2b: CC/OD facility (migration 020)

Recommended design (D2 to D9): the facility is an **account**, not a loan, so it can never be counted twice.

| Item | Design |
|---|---|
| Account kind | `accounts.kind` gains `credit`. Opening balance is stored as a negative number (opening utilized ₹X = `-X`). Balance stays derived: opening plus ledger entries, as for every account |
| Sign | Utilized = `-balance` when balance is negative. Positive balance = credit balance, shown as "Credit balance" and accrues no interest |
| New table `credit_facilities` | `account_id` unique, bank, sanctioned limit, day-count basis (365 / 360 / actual), settlement mode (monthly, quarterly, custom N days), cycle anchor date, due day, start date, optional expiry, notes, `updated_at` |
| New table `credit_facility_rates` | effective-dated annual rate in basis points. Latest `effective_from <= day` applies. Past rows never edited, only appended |
| New table `credit_facility_charges` | one row per confirmed bank charge: facility, period start and end, estimate paise (frozen at confirmation), actual paise, variance paise, reference, charge date, ledger transaction id, confirmed by. `unique (facility_id, period_start, period_end)` blocks duplicates, and a row lock on the facility blocks two people confirming at once |
| Draw into another account | Transfer, credit account to bank. Not income |
| Purchase on CC | Expense on the credit account. Counts under its real category |
| Repayment | Transfer, bank to credit account. Reduces utilization and cash once. Not an expense |
| Interest charged by bank to the facility | Confirmed charge creates an expense on the credit account (raises utilization), category "Loan interest". Later repaying it is a plain transfer, so it is never counted twice (P2-11) |
| Interest paid from a bank account directly | Plain expense on that bank account, linked as the charge's transaction instead. No transfer needed |
| Over limit | Recorded and allowed, with a visible "Over limit by ₹X" notice. A bank allows it, and blocking would make the books wrong |
| Estimate | `sum over days of max(0, utilized at end of day) x rate_bp` divided by `10000 x basis`, computed with integers and rounded half up once at period end. Checked against your example: 10 days at ₹2L, ₹5L, ₹3L, 12%, 365 gives ₹3,287.67. The estimate is labeled "Estimated, not posted" and writes nothing |
| Backdating and voids | The estimate is recomputed on every view, so a backdated entry or a void changes it. A confirmed charge is never rewritten. The screen shows "Estimate now ₹X, confirmed ₹Y, difference ₹Z" |
| Loan dashboard link | A separate line "Credit facilities used" under You Owe, not added into the loan figures, plus a combined "Total owed" line that adds both and says so |
| Reminders | Due date shows on the facility screen. Creating a reminder is a separate optional button using the existing reminders feature. No posting, no new link column |

Screens: Accounts list shows credit accounts with limit, utilized, available, utilization % and a word status ("Within limit", "Near limit", "Over limit"). New Facility create/edit form (limit, rate, basis, settlement, due day, dates). Facility detail: figures, rate history, period estimates, "Confirm bank charge" form (period, actual amount, date, reference, shows variance before saving), charge history.

## 5. Phase 3: insurance (migration 021)

| Table | Purpose |
|---|---|
| `insurance_policies` | name, provider, type (health, term, endowment, money_back, ulip, pension, vehicle, other with a free label), optional policy number, coverage, premium, frequency (monthly, quarterly, half_yearly, yearly, single), start, optional expiry and maturity, next due, expected maturity, nominee, notes, status (active, lapsed, cancelled, matured), allocation mode and amounts, optional `investment_id`, optional `reminder_id`, `updated_at`, `category_id` |
| `insurance_policy_members` | insured members (many to many) |
| `insurance_payments` | one row per premium paid: policy, due date, paid date, account, total, protection part, savings part, ids of the one or two ledger transactions, status. `unique (policy_id, due_date)` stops a premium being paid twice |
| `insurance_documents` | attachments: policy, stored file path, original name, size, content type. Stored like receipts (private folder, safe names, size and type limits) |

Premium payment (D12, D13): protection part is an **expense** (category "Insurance premium"), savings part is an **investment put-in** on the policy's linked investment. They are two normal ledger transactions tied together by the `insurance_payments` row, so a void reverses both at once. Health, term and vehicle: all expense, one transaction. Endowment, money-back, ULIP, pension: the policy must carry a documented split (protection amount and savings amount per premium, entered by the admin from the policy document) before a premium can be paid. If it is blank, the Pay button says "Set how this premium splits first", and nothing is guessed. The two parts must add up to the payment.

| Topic | Design |
|---|---|
| Permissions | Admin creates, edits, pays and records claims. An insured member sees a summary only (name, provider, type, next due, premium) and never policy number, nominee, coverage or documents. Other members see nothing. Account access is checked for the paying account |
| Commitment display | Annualized recurring premium (monthly x12, quarterly x4, half-yearly x2, yearly x1). Single premiums listed separately, never annualized |
| Claim received | Explicit choice at entry: "Reimbursement of a paid expense" (income in category "Insurance claim", never counted as income coverage or budget utilization) or "Maturity or surrender" (investment take-out on the linked investment). No default choice. Needs a confirmation step |
| Lifecycle | Lapse or cancel: policy stops showing in commitments and its next-due reminder is paused, history kept, linked investment stays until a maturity or surrender receipt is recorded. Maturity: policy status matured, investment closed after the take-out. Renewal: next due advances only when a payment is recorded. Partial payments: not supported, a premium is paid in full |
| Reminders | Policy create asks "Remind me before each premium and at maturity", which creates ordinary reminders. Reminders never post money |
| Placement | New "Insurance" screen under More, reached from Home and Accounts, no sixth tab |

## 6. Cross-phase budget attribution (needs approval, D17 to D19)

| Event | Treatment | Counts as |
|---|---|---|
| Loan principal repaid, loan taken | Loan category | Loan area |
| Loan interest paid | "Loan interest" expense category | Expense area |
| Loan interest received | Income category "Interest" | Income, excluded from budget utilization |
| CC draw into own account | Transfer | Excluded |
| CC purchase | Real expense category, on the credit account | Expense area |
| CC principal repayment | Transfer from bank to credit account | **Not counted**, because the purchase was already counted as an expense |
| CC bank charge | "Loan interest" expense on the credit account | Expense area |
| Health, term, vehicle premium | "Insurance premium" expense | Expense area |
| Savings-type premium | Protection part expense, savings part investment put-in | Expense and Investment areas |
| Claim received | Income "Insurance claim" or investment take-out | Not utilization |
| Estimated interest, upcoming premium | Display only | Excluded |

Your section 6 says CC repayment is a loan-area commitment. That makes a CC purchase and its later repayment two separate commitments. Treating the repayment as an excluded transfer and the purchase as the expense gives the same cash total with no double counting; counting the repayment as a loan commitment instead means the same spending appears twice in "Total spent". Decision D17 asks which you want; the documented note "combined coverage shows planned commitments, not unique consumption" applies only to the second option.

## 7. Phase 4: export and import (migration 022)

Export (CR-06), admin only. New routes under Accounts: statement screen per account with range (current month, last month, Indian financial year April to March, all history, custom inclusive dates), format (CSV, XLSX, PDF), options (running balance, notes).

| Item | Design |
|---|---|
| Columns | date, transaction id, type, category, description, debit, credit, running balance, recorded by, notes. Opening balance row before the range, totals row, closing row. Voids excluded. Ordered by date, then created time, then id |
| Credit account sign | Stated in the file header. Debit = utilization increases, credit = repayment, balance column = utilized amount shown as positive "Dr" (D23) |
| Safety | Admin check and family scope on the server. Cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading apostrophe. Filenames are generated (`account-name-range-date`), ASCII only. `Cache-Control: no-store`. Row limit per export (D24). Streamed in chunks |
| Audit | New insert-only `export_audit` (who, account, range, format, row count, time). No amounts, no rows |
| Formats without new dependencies | CSV: plain text writer. XLSX: small hand-written writer (zip container stored uncompressed plus the sheet XML). PDF: small hand-written text-table writer using the built-in Helvetica font, so the rupee sign prints as "INR" (D22) |

Import (CR-10), admin only. Screens: Import (upload, template download, column mapping, preview), batch list, batch detail with error report and Reverse.

| Item | Design |
|---|---|
| Tables | `import_batches` (id, account, file name, file hash, row counts, totals, status, actor, time, reversed info), `import_rows` (batch, row number, status, fingerprint, source reference, error text, transaction id), `import_mappings` (family, bank label, column mapping) |
| Column on transactions | `import_batch_id` (nullable) and `source_ref` (nullable). Needed so duplicates are found and a batch can be reversed |
| Flow | Upload, map columns, preview (no writes at all), choose rows, confirm, one database transaction writes every chosen row, then the batch is marked done. A retry with the same batch id does nothing |
| Row checks | File type and size, date format DD/MM/YYYY (plus ISO), amounts to two decimals, required fields, debit and credit not both set, account type, category exists. Numbers parsed as text-to-paise, never floating point |
| Duplicates | Row fingerprint is date, amount, account and a cleaned description. Matching an existing transaction or an earlier batch row is shown as "Possible duplicate" and unticked. Two identical rows inside one file are not duplicates of each other, both stay ticked, shown as "Repeated in this file" |
| Transfers | Opposite rows of the same amount within 3 days on two of your accounts are proposed as one transfer. Each pair is confirmed by you. Unconfirmed rows import as normal income or expense. Loan and investment links are never guessed |
| Category | Every imported income or expense row needs a category: chosen per row or by bulk assign before confirm |
| Reversal | Reverse batch voids every row of the batch in one step with a reason. Refused, with the list of rows named, if any row was already voided or is used elsewhere (matched to an allowance, loan or investment later). Subsequent entries are untouched |

## 8. Phase 5: family migration (migration 023)

| Item | Design (recommended) |
|---|---|
| Package | One file `.vpmig`: magic bytes, JSON header (format version, KDF settings, salt, nonce), then the payload encrypted with AES-256-GCM in 1 MiB chunks, each chunk authenticated. Inside, a stream of records: manifest, then one NDJSON section per table, then attachments with their SHA-256. No ZIP, so there is no archive extraction, no path traversal and no zip bomb by construction. All limits are counters on the stream (D27) |
| Key | Passphrase chosen by the admin at export (minimum 12 characters), run through scrypt (`node:crypto`, no library). Never stored or logged, shown nowhere after download. Wrong passphrase and tampering both fail with the same message |
| Fresh authentication | Export asks for the admin's password again (D26). Roles are re-checked at the moment the package is built |
| Snapshot | One repeatable-read database transaction per export covering all chosen families, so the package is internally consistent |
| Contents | Family and settings, members and roles, account access, accounts and CC facilities, categories, transactions and ledger entries (including voids), loans, investments and values, insurance and payments and documents, budget periods, allocations and audit, reminders, record audit, receipts, notes. Excluded: users, passwords, hashes, sessions, tokens, verification and email logs, password resets, other families, `starter_categories` |
| New tables | `migration_exports` (package id, actor, family ids, time, outcome) and `migration_imports` (package id, source family id, destination user, new family id, time, outcome). `unique (package_id, source_family_id)` blocks replay. Plus `families.source_package_id` and `families.source_family_id` so a migrated family says where it came from |
| Import | Upload to a private temp folder (expires and is cleaned), validate in isolation, preview per-family counts and totals, then confirm. Every source id is mapped to a new id. Every family, member, account and reference is created new. One database transaction, plus file copy with cleanup on failure. Opening and closing balances, ledger totals, loan principal and interest, CC utilization, investment values, insurance, budgets with carry, and the four budget exception counts are recomputed and compared with the package. Any difference rolls back and blocks |
| Members | Destination user becomes admin of each new family. Other members are created without a login and with a pending invitation to their email, role and account access preserved. Credentials and sessions are never copied. Historical entries keep the member names |
| Screen | "Data Export and Migration" under More, only for admins. Lists only families where the user is admin. Member-only families are not listed and a forged id is refused |
| Compatibility | Package format version 1. A reader refuses higher or unknown versions and unknown mandatory sections. A section registry in code names every table group, so a new module must declare its section before it can ship. Documented in `docs/PHASE_5_HANDOVER.md` |

## 9. Test matrix

All run in the repo's existing `node --test` setup with synthetic data. "I" is integration against real Postgres, "U" is unit, "S" is screen (HTML) test, "B" is browser screenshot check.

### Phase 2

| ID | What it proves | Type |
|---|---|---|
| P2-01 | Principal-only, interest-only and split payments each debit cash once, remaining and ledger sum reconcile | I |
| P2-02 | Both loan directions: taken interest is expense, given interest is income, remaining correct | I |
| P2-03 | Month-end outstanding for a past month, voids excluded, loan starting after month end excluded | I |
| P2-04 | Existing loans and repayments give identical balances and totals before and after migration 019 | I |
| P2-05 | CC opening utilization, draw, purchase, repayment: balances, utilized, available, not income | I |
| P2-06 | Your worked example gives 328,767 paise, and a variable-day case matches an independent rational calculation | U |
| P2-07 | Monthly, quarterly and custom boundaries, leap day, rate change inside a period | U, I |
| P2-08 | Showing an estimate changes no ledger or table row count | I |
| P2-09 | Confirming a charge posts the actual, stores estimate and variance, charge does not equal settlement | I |
| P2-10 | Same period confirmed twice and two concurrent confirmations: one succeeds, one is refused | I |
| P2-11 | Interest charged to CC then settled by transfer is counted as expense once | I |
| P2-12 | Backdated entry and void change the estimate but not a confirmed charge | I |
| P2-13 | Cross-family ids and unauthorized accounts refused on every new route | I, S |
| P2-14 | Home and Budget unchanged, four budget exception counts zero, plus the full existing suite | I |

### Phase 3

| ID | What it proves | Type |
|---|---|---|
| P3-01 | Health and term premium is one expense, budget counts it once | I |
| P3-02 | Savings-linked premium splits into expense plus investment put-in, parts equal total, blocked when split unset | I |
| P3-03 | Paying the same due date twice, and double submit, post once | I |
| P3-04 | Due reminders create no ledger or investment rows | I |
| P3-05 | Edit keeps history, stale edit refused, audit written | I |
| P3-06 | Recurring premium annualization and single premiums shown separately | U, S |
| P3-07 | Claim and maturity need explicit classification, each lands in the right place, never counted as utilization | I |
| P3-08 | Non-admin cannot see policy number, nominee, coverage, documents. Account permission checked on payment | I, S |
| P3-09 | Budget category totals and account breakdown with premiums, voids, backdates | I |
| P3-10 | Notes escaped, attachment type and size limits, safe stored names, no path in output | I, S |

### Phase 4

| ID | What it proves | Type |
|---|---|---|
| P4-01 | Admin exports CSV, XLSX and PDF for each range, files open and totals match | I |
| P4-02 | Members (even with view access) and forged account ids denied | I |
| P4-03 | Opening, debits, credits, closing and running balance reconcile, including a CC account | I |
| P4-04 | Optional columns and void exclusion | I |
| P4-05 | Formula injection cells neutralised, filename safe, no-store header | U, I |
| P4-06 | Template and mapped CSV and XLSX validate, bad rows named | I |
| P4-07 | Preview writes nothing (row counts before and after) | I |
| P4-08 | Retry and double confirm import once, duplicates flagged, repeated lines kept | I |
| P4-09 | Transfer pairs proposed, matched pair becomes one transfer, unmatched stay separate | I |
| P4-10 | Confirmed import writes all chosen rows, injected failure rolls back everything | I |
| P4-11 | Batch reversal voids all rows with audit, refused when a row is used elsewhere | I |
| P4-12 | Backdated import changes past budget months and balances correctly | I |
| P4-13 | Oversize file, too many rows, zip bomb, malformed XML and CSV refused | I |
| P4-14 | Another family cannot see or reverse a batch, mapping or file | I |

### Phase 5

| ID | What it proves | Type |
|---|---|---|
| P5-01 | One family exported and imported, all reconciliation figures equal | I |
| P5-02 | Two admin families in one package, both come across | I |
| P5-03 | Member-only family not listed, forged id refused | I |
| P5-04 | New user becomes admin of the new family, source rows unchanged byte for byte in key tables | I |
| P5-05 | Every id new, every reference valid, no source id reused | I |
| P5-06 | Imported members have no login and no access until an invitation is accepted | I |
| P5-07 | Package contains no password, hash, session, token or secret | I |
| P5-08 | Wrong passphrase, a flipped byte, truncation and unknown version rejected with no writes | I |
| P5-09 | Oversize counts, oversize expansion, duplicate sections, bad JSON, path-like names rejected | I |
| P5-10 | Importing the same package twice refused | I |
| P5-11 | Forced failure leaves no rows and no files | I |
| P5-12 | Balances and history of loans, CC, investments, insurance, budgets reconcile | I |
| P5-13 | Archived, voided and audit rows preserved | I |
| P5-14 | Export during concurrent writes is one consistent snapshot | I |
| P5-15 | Admin role removed before execution: export refused | I |
| P5-16 | Large package within limits succeeds, temp files cleaned and expire | I |
| P5-17 | No merge, replace or delete route exists (route listing test) | I |
| P5-18 | Version 1 reader rejects future versions, compatibility rules written down | I, doc |

Every block also repeats: full existing suite, typecheck on Node 24 container, CSRF test for every new POST, RLS test for every new table, forged-id test for every new route, rollback script run on a throw-away database.

UI evidence per block follows CLAUDE.md: screenshots at 320, 360, 390, 414, 768, 1024, 1280, keyboard and 200% zoom, bottom-navigation overlap, measured contrast. Real device, Safari and screen reader checks cannot run here and will be named as skipped.

## 10. Decisions, with a recommendation each

Answer by number, for example "all as recommended except 4 and 18".

| # | Decision | Recommendation |
|---|---|---|
| **Phase 2 loans** | | |
| 1 | Ledger form for a split payment | One transaction, one ledger entry for the total, new `interest_paise` column (section 3). Alternative: two linked transactions |
| 2 | Interest on loan taken and given | Taken: expense "Loan interest". Given: income "Interest" |
| 3 | Overpayment of principal | Refuse with a clear message |
| 4 | Interest received and budget income coverage | Interest received is income, excluded from budget utilization, counted in income coverage. Claims are not (D19) |
| **Phase 2 CC/OD** | | |
| 5 | Facility representation | A credit account kind plus facility tables. Not a loan |
| 6 | Sign convention | Negative balance = utilized. Positive = credit balance, no interest |
| 7 | Over-limit | Allow and warn |
| 8 | Interest charged to facility vs paid from bank | Both allowed. Charge to facility raises utilization via an expense. Paid from bank is an expense on that bank account. Never both for one period |
| 9 | Day-count, value date, rounding, rate history | Per-facility basis 365 (default), 360 or actual. End-of-day balance on the transaction date. Round half up once per period. Effective-dated rate history. Settlement: calendar month or quarter, or custom N days from the anchor date |
| 10 | Facility and loan dashboard | Separate "Credit facilities used" line plus an explicit combined total |
| 11 | Reminders for CC due dates | Optional button that creates an ordinary reminder. No automatic creation, no new link column |
| **Phase 3 insurance** | | |
| 12 | Who manages and pays | Admin only. Insured members see a summary without sensitive fields. Others see nothing |
| 13 | Premium allocation | Policy carries a documented protection and savings amount. Blank on savings-type policies blocks payment |
| 14 | Claims and maturity | Two explicit choices, no default (section 5) |
| 15 | Lapse, cancel, renewal, partials | Lapse and cancel keep history, pause reminders. Renewal moves with payment. No partial payments |
| 16 | Attachments | Allow PDF, JPEG and PNG up to 5 MB each, stored like receipts, admin only |
| **Budget attribution** | | |
| 17 | CC repayment | Excluded transfer, purchase counts as expense (section 6). Alternative: repayment counts in the Loan area per your table |
| 18 | CC bank charge and loan interest category | One "Loan interest" expense category for both |
| 19 | Insurance claims in income coverage | Excluded |
| **Phase 4** | | |
| 20 | Atomic or partial import | Atomic commit of the rows you confirmed. Invalid rows are excluded and listed, never half-written |
| 21 | Limits | 5 MB file, 5,000 rows per batch |
| 22 | XLSX and PDF without new dependencies | Hand-written minimal XLSX writer, strict XLSX reader (template and plain sheets), text PDF with "INR". Alternative: approve libraries such as a PDF and a spreadsheet package |
| 23 | CC statement sign | Debit = utilization up, credit = repayment, balance shown as utilized "Dr" |
| 24 | Export size cap | 100,000 rows per file, streamed |
| 25 | Duplicate override and bank mapping memory | Duplicates unticked by default, can be ticked per row. Mapping saved per family |
| **Phase 5** | | |
| 26 | Fresh authentication | Password re-entry at export and at import confirm |
| 27 | Package format and cryptography | Custom `.vpmig` stream, AES-256-GCM, scrypt (N 2^17), `node:crypto` only. Limits: 200 MB package, 1 GB expanded, 20:1 ratio, 500,000 records. Alternative: ZIP with a library |
| 28 | Original admin mapping | The exporting admin's member row becomes the importing user's member. Importer must be signed in and verified |
| 29 | Email conflicts | Member emails matching an existing account become pending invitations to that account, no auto-link. If a member email equals the importer's own email the import stops and says which row |
| 30 | Replay and re-import | A package family can be imported once per destination installation. Re-import refused |
| 31 | New tables and columns overall | 019: `transactions.interest_paise`. 020: `credit_facilities`, `credit_facility_rates`, `credit_facility_charges`, account kind `credit`. 021: four insurance tables. 022: `export_audit`, `import_batches`, `import_rows`, `import_mappings`, two columns on `transactions`. 023: `migration_exports`, `migration_imports`, two columns on `families` |
| 32 | Execution style | Build all four blocks in one run, local commits per block, handover per block, you review all together. Alternative: stop after each block |
