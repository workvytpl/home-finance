# VeeduPay: Current-State Handover and Gap Analysis (VTT-26)

Prepared 15/12/2026 by the CEO agent. **Requirements review only. No feature code written, nothing merged to `main`, nothing deployed, no production data touched.**

**Evidence words.** *Read* = I read the code or migration. *Ran* = I ran it. *Not run* = could not be run here. This environment has no PostgreSQL, so **the test suite was not run** and every "tests pass" claim below is a historical claim from repo documents, not a result from today.

## 1. Repository, branch, environment

| Item | Finding |
|---|---|
| Repo | `github.com/workvytpl/home-finance`, TypeScript, Express 5, server-rendered HTML, PostgreSQL (`pg`), multer; no front-end framework |
| Branch `dev` | Created from `origin/main` (`bbc5aa2`, includes PR #8 VTT-12 M1 upload fix). Per your answer it also contains the unmerged fixes: `fix/VTT-12-m2-users-sessions` (migration 026) and local-only `fix/VTT-11-xlsx-dos` (XLSX DoS fix). Pushed: `dev` tip `2c1da81` |
| Typecheck | **Ran: `tsc` exit 0 on `dev`** |
| Tests | **Not run** (no database here). 56 test files exist. Last documented: 253/253 on Budget V1.1 hardening (06/12/2026) |
| Migrations | 001 to 026. Budget V1 baseline said 015/016; the repo has moved far past it (017 to 026) |
| Deployment | Coolify deploy guide, Dockerfile and `/healthz` exist. **Actual deployment/staging state is unknown**; I have no access. Owner must confirm |
| Budget V1 baseline | Document says branch `budget-final`, commit `d585a72`, 221 tests. That branch is not in this repo's remotes; the code has since moved on. Treat the baseline as historical only |

Modules (`src/`): ledger, entries, wallets/accounts, loans, investments, facilities (CC/OD), insurance, budgets + budget_accounts + budget_screens, reminders + reminder_screens, importer/statement/migration (export, import), families/people/auth/signup/csrf, ui/views.

## 2. Requirement matrix

Legend: **I** implemented, **P** partial, **M** missing, **C** conflicting with the requirement, **U** unverified.

### Phase 1: master records
| Requirement | Status | Evidence |
|---|---|---|
| Only family administrators edit loan/investment masters | **I** (read) | `onlyOwner` in `src/record_edit.ts:14`, used in `loans.ts:84`, `investments.ts:118`. "Administrator" = owner flag `isAdmin`; confirm there is no second admin role |
| Loan end date optional, add/change/remove | **I** | migration 018 drops NOT NULL; `updateLoan` accepts blank end |
| Custom loan categories via category framework | **P/U** | `loans.category_id`, `setLoanCategory`; creating a new category from the loan screen not verified |
| Revise original loan amount, never below principal repaid | **M** | `updateLoan` comment: "Total ... never touched here". No edit path for `total_paise` |
| Correct/void erroneous loan-received and repayments before changing master | **P** | `voidEntry` exists (`ledger.ts:179`, keeps the record, stores reason). No "correct/edit" of a posted transaction found |
| Master edits never rewrite ledger | **I** (by construction) | Balances and loan remaining are derived from non-voided entries |
| Void repayment reverses effect, recalculates outstanding, budget, carry-forward, keeps record | **I** (by construction, **U** tested) | Loan paid and budget are computed on demand from non-voided rows (`budgets.ts` header, `ledger.ts:26`). A void test for exactly the 10,000/2,000 scenario is not confirmed |
| Investment fields: name, category, provider, reference, start, maturity, notes | **I** | migration 018 (`institution`, `reference`, `start_date`, `maturity_date`, `category_id`) |
| Investment optional target amount | **M** | not present. Instead there are `maturity_paise` and `expected_return_bp` (see C-1) |
| Reason required for master changes; audit: actor, time, old/new, reason, read-only history | **P** | `record_audit` has actor, old/new JSON, time, family-locked, no update/delete for app role, history shown. **No reason column** |

### Phase 2: loans and credit
| Requirement | Status | Evidence |
|---|---|---|
| Term loans / friend loans with lender, amount, dates, category, repaid, outstanding | **I** | `loans` table, `loans.ts` |
| Principal and interest as separate linked components | **P/C** | One repayment transaction with `interest_paise` (migration 019). One bank entry for the total; budget splits principal to Loan Repayment and interest to Expense. Meets the 100,000 / 10,000 / 2,000 scenario numerically, but is one record, not two linked records (C-2) |
| Loan proceeds are not income | **I** | loan type is its own transaction type, not counted by budget |
| Partial repayments, no EMI/amortization | **I** | |
| Decision A: optional EMI, due date, reminders | **M, now approved** | nothing in `loans`. Reminder module exists to reuse |
| Money lent: receivable, partial returns, not expense/income, no budget | **I** | `direction = 'given'`; `COUNTED` only counts `taken`. Optional interest on given loans is allowed as income (fine, but "interest-free by default" holds) |
| Credit card: optional limit, outstanding, available | **C** | No credit-card concept. `accounts.kind = 'credit'` is the CC/OD facility, and **limit is required** (`limit_paise > 0`) |
| Card purchase = expense, repayment = transfer not counted again | **C (defect risk)** | Repayment into any `credit` account is counted as a Loan Repayment (`CC_REPAY` in `budgets.ts:65`). For a card this counts 3,000 twice (expense plus loan repayment). Fails the "Card purchase 3,000, repay 3,000" scenario |
| Card interest/fees as expense; reminders for due date; no statement mgmt | **P/C** | Facilities have interest estimate, rate history, settlement cycles and charge confirmation: more than "no billing cycle" asks (C-3) |
| OD/CC: limit, utilised, available; draws, repayments, interest manual | **I** | `facilities.ts`, migration 020; balance derived; admin-only pages (`needAdmin`) |
| OD: interest = expense; principal repayment counts in Loan Repayment | **I** | as agreed (decision 17) |
| Decision B: OD purchases vs draws vs repayments | **Open** | current rule counts every repayment, so a direct OD purchase is counted twice. Proposal in section 5 |

### Phase 3: insurance
| Requirement | Status | Evidence |
|---|---|---|
| Policy master with provider, sum assured, expected maturity, dates, premium, frequency incl. monthly | **P** | `insurance_policies` (migration 021). Has coverage, expected maturity, frequency monthly/quarterly/half-yearly/yearly/single. Kinds include health, term, endowment, ULIP. Whether `coverage_paise` is "sum assured" is a label question |
| Manual premiums reduce account, consume Investment budget (LIC) | **P** | `insurance_payments` splits each premium into protection (expense, "Insurance premium") and savings (investment put-in). Fits LIC with savings part; the requirement says the whole LIC premium is Investment budget. Needs your rule (section 5) |
| Maturity receipt: income linked to policy, credit once, close investment, no duplicates | **P/U** | `insurance_receipts` kind `maturity`, unique `transaction_id`. Requires a linked investment. Closing the investment and blocking a second maturity receipt not confirmed |
| Health policy: number, insured members, coverage, premium, annual, dates | **I** | `insurance_policy_members` |
| Health premium to Insurance Expense budget; renewal reminders | **P** | expense category "Insurance premium"; `reminder_id` on the policy |
| Multiple claims with reference, submission date, member, claimed/approved/settled, settlement date, status, notes, documents | **M** (documents **I**) | no claims table. `insurance_receipts` only records money received |
| Cashless vs reimbursement; cashless leaves bank untouched | **M** | |
| Reimbursement is a separate classification, not regular income coverage | **C** | A claim is recorded as **income** in "Insurance claim" (`insurance.ts:271`), so it counts toward income coverage |
| Reports: gross family-paid, reimbursements, net out-of-pocket; later-month receipts | **M** | |

### Budget and security
| Requirement | Status | Evidence |
|---|---|---|
| Consolidated budget and carry-forward preserved | **I** | derived on demand from the ledger |
| Budget V1.1 account analysis (analysis-only, persisted per user) | **I** (read) | `budget_accounts.ts`, `budget_screens.ts`, `docs/BUDGET_V1_1_HANDOVER.md` (AB-01..14 reported tested). **Not re-run** |
| Transfers excluded, put-in counted, loan received not counted, loan given no budget | **I** | `COUNTED` in `budgets.ts:66` |
| Loan category change recalculates history | **I** | derived on demand; `setLoanCategory` |
| Unauthorized member denied | **I/U** | family RLS, `needAdmin`, account access roles; leakage tests for new screens will be required |
| CSRF | **I** | `src/csrf.ts` exists and is documented. The old "CSRF before public production" gate needs your re-confirmation |

## 3. Current model (summary)

- **Transaction types:** income, expense, transfer, investment (put_in / take_out), loan (disburse / repayment). Every transaction has ledger entries that must balance per type, enforced by `check_transaction` (migration 019).
- **Balances:** opening balance plus non-voided ledger entries; never stored. Amounts are integer paise.
- **Voiding:** keeps the row with who/when/reason; voiding one half of an insurance premium voids the other half and a confirmed facility charge frees its period.
- **Budget:** counted = non-voided expense, investment put-in, repayments of loans taken, and transfers into credit accounts. A repayment's principal and interest are split into two lines.
- **Permissions:** family RLS on every table; owner-only edits for loans, investments, facilities, insurance masters, budgets; account access roles view/add.
- **Audit:** `record_audit` for loan, investment, facility, insurance masters (no reason).
- **Reminders:** module exists with sharing, pause/archive; facilities and insurance can create linked reminders.

## 4. Budget V1 / V1.1 status

V1.1 is present in code and documented as 253/253 on 06/12/2026 with typecheck 0. Today: typecheck 0 (ran), tests not run. Since then migrations 017 to 026 and several security fixes landed. **Dependency:** the card/OD fix and any insurance reclassification change what `COUNTED` and income coverage include, so each needs a Budget regression pass before release. Staging acceptance for V1.1 status is unknown.

## 5. Decisions

### Decision A (approved by you): EMI
Add optional monthly EMI amount, due day and a reminder on term loans (direction `taken`) only. Reuse the Reminder module. The reminder is a prompt only; the owner records the repayment manually. No amortization, no auto-posting.

### Decision B (you asked for proposals): overdraft budget treatment
Problem: today every repayment into an OD is counted as Loan Repayment. A direct OD purchase is already an expense, so repaying it counts the same money twice.

Proposal: split OD utilisation into two buckets. **Purchase bucket** = spending paid directly from the OD (already counted as category expense). **Draw bucket** = cash moved from the OD to a bank account (never counted when drawn). A repayment counts as Loan Repayment only for the part that reduces the draw bucket.

Examples (limit 500,000, all synthetic):
1. Purchase 30,000 groceries on OD. Expense budget 30,000. Repay 30,000. Loan budget **0**. No double count.
2. Draw 50,000 to bank. Budget 0. Repay 50,000. Loan budget **50,000**. Matches the agreed treatment.
3. Purchase 30,000, draw 50,000, repay 40,000. Result depends on the allocation order, which is **your decision**:
   - **Option 1, draw first (recommended):** Loan budget 40,000; remaining purchase 30,000, draw 10,000.
   - **Option 2, purchases first:** Loan budget 10,000; remaining purchase 0, draw 50,000.
   - **Option 3, proportional:** Loan budget 25,000; remaining 15,000 and 25,000. Hardest to explain.
4. Interest 1,200 charged: Expense 1,200, always.

Alternative (not recommended): count all repayments and treat OD purchases as non-expenses. It breaks category budgets.
Credit cards: use the same bucket logic with **no draw bucket**, so card repayments never count. This needs a card account kind separate from CC/OD, or a per-facility type. Test cases to be written before coding.

### Other ambiguities needing an answer
1. **LIC premium:** requirement says the full premium consumes Investment budget; current build splits protection (expense) and savings (investment). Which rule? Does term/pure protection LIC stay split?
2. **Insurance claims vs "Insurance claim" income category:** reimbursements must stop counting as income coverage. Existing claim entries need a migration plan (reclassify or leave).
3. **Original loan amount revision:** while repayments exist, the new amount must be at least principal repaid. Does `paid_before_paise` (repaid before the app) count as principal repaid? I assume yes.
4. **Reason required:** required for every master edit, including note-only changes? I assume yes.
5. **Investment "target amount" vs the existing `maturity_paise` and `expected_return_bp`:** keep, hide or remove the latter? They look like forecasts, which this scope excludes.
6. **Credit card:** reuse the CC/OD account kind with optional limit, or add a separate card kind? I recommend separate kind (see B).
7. **Facility interest estimates/settlement cycles:** keep for OD; do not extend to cards.
8. **"Family administrators":** only the owner today. Is there or will there be more than one admin?
9. **Loan "interest-free by default" for money lent:** current build allows interest income on lent money; keep as optional?
10. **Existing data:** is there production data to migrate? Rollback scripts exist per migration and must be kept.

## 6. Proposed phases (order approved by you: 1, 2, 3)

| Phase | Work | Reuse | Owner agent |
|---|---|---|---|
| 0 | Run the full suite on a real database; confirm staging, backup, restore, rollback state | existing tests, DEPLOY docs | DevOps + Tester |
| 1 | Loan amount revision with floor check; `reason` column on `record_audit` and required in the edit forms; investment target amount; category creation on loan form; void/repayment test for 10,000/2,000 scenario | `record_edit.ts`, `updateLoan`, `voidEntry` | Developer, Tester |
| 2a | EMI fields + reminder (Decision A) | Reminder module | Developer |
| 2b | Card/OD fix after Decision B: bucket tracking, change `CC_REPAY` counting; test cases first | `facilities.ts`, `budgets.ts` | CTO design, Developer, Tester |
| 3a | Premium treatment per ambiguity 1; maturity closes investment, one receipt only | `insurance.ts` | Developer |
| 3b | Claims (table, statuses, cashless vs reimbursement, documents reuse), reimbursement classification excluded from income coverage, gross/reimbursed/net report | `insurance_documents`, existing upload checks | Developer, CISO review |

Migration approach: new migrations 027+, each with a rollback SQL like the existing ones, `-- requires-backup` flag for anything touching existing rows. Every change goes to `dev` first; `main` only on your word.
UI: follow the CLAUDE.md UI/UX standard; each module needs its proposal and your start approval, plus screenshots at the seven widths.

Acceptance: the 12 scenarios in the requirement table become named automated tests. Scenario 12 (OD) waits for Decision B.

## 7. Security and risks

- Read, not audited: the 10/12/2026 security audit (`docs/SECURITY_AUDIT_2026-12-10.md`) exists; its open items were not re-checked.
- Risk: card repayments double counted today (section 2).
- Risk: claims counted as income inflate income coverage.
- New claim documents must reuse the existing upload type sniffing and owner/CSRF checks (VTT-12 M1 pattern).
- Privacy: claim and health data is sensitive; show only to the owner and the insured members or the claim creator, enforced on the server like V1.1 account rules. Needs your confirmation.
- Unmerged fixes are now on `dev` only; `main` does not have them.
- No production deployment is authorised by this work.

## 8. Recommendation

1. Review and answer the questions in section 5 (ambiguities 1 to 10 and the Decision B allocation option).
2. Approve Phase 0 (run all tests on a real database) so the baseline is evidenced.
3. Then start Phase 1, which is mostly small additions to existing code.
Already built: loan/investment edit with owner-only and audit, void, receivables, interest split, CC/OD facilities, insurance policies/premiums/documents, V1.1 budget analysis, CSRF. To build: amount revision, audit reason, EMI, card/OD double-count fix, insurance claims workflow and reimbursement classification and reports.

## 9. Owner decisions recorded 15/12/2026 (VTT-26 comment)

| # | Decision | Effect on the plan |
|---|---|---|
| B | **Purchases first.** A repayment into an overdraft reduces the purchase bucket first (already counted as expense, so not counted again); only the part beyond the purchase bucket reduces the draw bucket and counts as Loan Repayment | Example: purchase 30,000, draw 50,000, repay 40,000 gives Loan Repayment budget 10,000; remaining purchase 0, draw 50,000 |
| 2 | **Existing claims:** the admin may convert existing income entries into insurance reimbursements **without changing the bank balance** | Needs an admin-only, audited "reclassify" action that changes the classification only; the ledger entry and account balance stay as they are. Income coverage then drops by that amount; the budget effect must be shown to the admin before confirming |
| 3 | **Credit cards:** a separate Credit Card account type (expenses, outstanding, optional limit, repayments), no double counting | Card repayments are transfers that are never counted again; CC/OD facilities keep their own behaviour. Existing accounts are not auto-converted |
| A | EMI fields and reminders approved earlier | unchanged |

Still open (section 5): LIC premium rule (1), reason required on every master edit (4), what to do with investment forecast fields (5), more than one admin (8), interest on money lent (9), existing production data (10). Phase 0 test run is not yet approved. **No development has started.**
