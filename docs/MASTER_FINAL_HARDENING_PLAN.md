# VeeduPay master final hardening: implementation and verification plan

Status: **PLAN ONLY. Nothing has been changed, run, pushed, deployed or deleted.** Waiting for owner approval.
Baseline: `main` at `8be51dd`, 332 tests (as reported in `docs/VEEDUPAY_MASTER_HANDOVER.md`; I have not re-run them). Target after acceptance: `main`, no release branch. Synthetic data only. Written 08/12/2026.

Sources read in full: `VEEDUPAY_MASTER_DEVELOPMENT_SPEC.md`, `VEEDUPAY_MASTER_HANDOVER.md`, `PHASE_2` to `PHASE_5_HANDOVER.md`, CLAUDE.md UI/UX standard. Code was spot-checked (home, statement, importer, loans, facilities, insurance, migration, csrf, Dockerfile) to draft the matrix.

## 0. Summary and effort

| # | Work package | Code change | Schema / dependency / migration | Effort |
|---|---|---|---|---|
| 1 | Compliance matrix (all 13 CRs, 68 original criteria) | None (document) | None | 0.5 day |
| 2 | Functional verification and corrections (section 3) | 4 small fixes (wallet export, duplicate tiers, per-row category, budget wording) | None expected | 2 to 3 days |
| 3 | Visual verification, Phases 2 to 5 (about 30 screens x 7 widths) | CSS fixes only if a check fails | None | 2 days |
| 4 | Security and financial integrity (section 5) | Fixes only if a check fails | None | 1.5 days |
| 5 | Deployment safeguards (section 6) | None | None | 0.5 day + owner actions |
| 6 | Final handover | None | None | 0.5 day |

No schema change, no dependency and no migration is planned. If any check shows one is needed, I stop and ask first. Total about 7 to 8 working days of effort.

## 1. Compliance matrix: method

1. **Source of truth is the spec only.** Rows are the spec's own IDs: CR-01 to CR-13 and the 68 acceptance criteria (P1-01..12, P2-01..14, P3-01..10, P4-01..14, P5-01..18). I will not rewrite or replace them. Extra criteria the phase handovers added (P4-15, P5-19) go in a separate "additional" block.
2. **Two levels per criterion**, because the CR text has more detail than the one-line criteria. Every sentence in a CR section becomes a sub-requirement row (for example CR-05 "estimate does not post", "prevent duplicate charge confirmation"), mapped to the criterion it falls under.
3. **Status vocabulary:** Implemented, Partial, Tested (automated test name), Verified (I observed it in the running app or a real file), Untested, Deferred, Deviated (with approval reference).
4. **Evidence rule:** "Tested" means a named test file I re-ran on Node 24 in this hardening pass. A test result copied from a handover is shown as "per handover, not re-run" until re-run.
5. Gaps become rows in the gap resolution matrix (section 7), each with an owner decision if needed.

### First draft (from reading the spec, handovers and code)

Legend: **T** = automated test exists per handover (not yet re-run by me); **V?** = needs my own verification in this pass.

| CR | Requirement (spec) | Draft status | Note / gap to close |
|---|---|---|---|
| CR-01 | Loan editing, admin only, restricted fields, audit, stale-edit, category preview | Implemented, T (P1-01..05, 10..12) | V?: start date checked against linked transactions; "including voided records" in the restricted-field rule; audit shows before/after, actor, time |
| CR-02 | Optional end date, shows "Not specified", no due date or reminder | Implemented, T (P1-04) | V?: older loans keep dates; no overdue/reminder for blank |
| CR-03 | Loan list filter, separate totals, empty states, closed loans | Implemented, T (P1-06) | V?: empty state per filter; paid/closed distinction in words |
| CR-04 | Home loan overview: You Owe, Owed to You, Paid this month, Received this month, principal/interest split both directions | Implemented, T (P2-01..04) | V?: seen in `app.ts` line 201. Verify month selector, voids, legacy repayments stay principal, account visibility for members |
| CR-05 | CC/OD facility: fields, utilization, estimate, actual confirmation, settlement monthly/quarterly/custom, rate history | Implemented, T (P2-05..13) | V?: due date field and "next due date" on screen; over-limit and credit-balance banners exist; reminders only by optional button (spec says integrate after approval: confirm acceptable) |
| CR-05 (Home) | Do not count a facility as both loan and account liability | Implemented, T (P2-14) | V?: Home shows facility on its own line plus a combined total |
| CR-06 | Export: admin only, CSV/XLSX/PDF, ranges, optional columns, voids excluded, formula safety, audit | Partial, T (P4-01..05) | **Deviation:** no statement link for wallets (spec: all account types). **Deviation:** built in memory with a 100,000-row cap, spec says bounded streaming or approved limits (cap was approved in plan; confirm). V?: column list, FY range, custom inclusive dates |
| CR-07 | Investment editing, restricted fields, category change recompute | Implemented, T (P1-07, 08, 11) | V?: incompatible type change refused; fields that did not exist (spec says missing fields need approval) |
| CR-08 | Notes shown, escaped, line breaks, not exposed | Implemented, T (P1-09) | V?: members without access cannot see notes |
| CR-09 | Insurance: types, fields, premium classification, split, claims, maturity, reminders, documents, budget, migration | Implemented, T (P3-01..10) | V?: every field in the spec list (multiple insured members, nominee, coverage, expected maturity exist in migration 021); lapse/cancel/renew lifecycle is in the status column but needs a screen check; no virus scan (open) |
| CR-10 | Import: template, mapped CSV/XLSX, preview, duplicates, transfer matching, batch, reversal | Partial, T (P4-06..14) | **Deviations:** duplicate rule is date + amount only; category per row not editable in preview (spec: "map categories", "never silently discard legitimate identical transactions"). Spec items not yet seen: "remember bank mapping per family" (table `import_mappings` exists, V?) |
| CR-11 | Multi-family package, admin families only | Implemented, T (P5-02, 03) | V?: two-email test (section 3 item 7) |
| CR-12 | New email becomes admin, new families only, members as pending invitations, no merge/replace | Implemented, T (P5-04, 06, 17) | V?: actor attribution preserved without access; existing-email conflict message |
| CR-13 | Package, encryption, limits, replay block, reconciliation, audit | Implemented with approved format change, T (P5-01, 05, 07..16, 18) | **Deviation:** spec proposed encrypted ZIP; built a custom `.vpmig` (AES-256-GCM chunks, scrypt) with no ZIP at all. Approved through plan decisions 26 to 30 per handover; I will cite the decision. Limits proven at 5 MB only, not 200 MB; no real second installation |

Acceptance criteria summary (draft, all 68 are listed one by one in the final matrix): every P1 to P5 criterion has a named passing automated test according to the handovers. Cross-cutting items from spec sections 9 and 10 are **not done** for Phases 2 to 5: seven-width screenshots, keyboard, zoom, contrast, real device, Safari, screen reader, Node 24 run, staging/HTTPS CSRF.

Handover correction: `VEEDUPAY_MASTER_HANDOVER.md` says Phase 2 CR numbers were unclear. From the spec they are **CR-04 and CR-05**. The handover table text "(CR-04, 05 in the spec numbering of the plan)" will be corrected.

## 2. Spec items that look unmet or loosely met (to be confirmed in the matrix)

| Item | Where in spec | Concern |
|---|---|---|
| Wallets in export | CR-06 "All account types" | Not offered; `buildStatement` itself accepts any account kind, so the fix is mostly the link and tests |
| Duplicates | CR-10 | Date + amount match can flag a real second purchase of the same amount |
| Category per transaction | CR-10 "map ... categories" | Only a file column or two bulk defaults |
| Budget combined figure | Section 6 last paragraph | "Spent or put in (all)" in `budget_screens.ts` and combined lines could be read as household spend |
| Streaming export | CR-06 | In-memory with 100,000-row cap (approved limit, but record it as such) |
| Virus scan | CR-09 / P3-10 | Type and size only |
| Real attachment/phone tests | spec section 9 | Not done |

## 3. Functional verification and corrections (brief section 2)

Each item: method, evidence, whether it changes anything.

| # | Item | How verified | Change? | Open question and recommendation |
|---|---|---|---|---|
| 1 | Home dashboard monthly loan principal and interest, paid and received | Local app with synthetic data: loans of both directions, principal-only, interest-only, split, void, previous month, legacy repayment. Screenshot Home at 390 and 1280; compare numbers with independent SQL sums | No | None |
| 2 | Loan and investment editing restrictions, audit history, notes | Re-run `phase1_edit`; crafted POSTs for restricted fields; history list on screen; notes escaped; stale form refused; non-owner and cross-family forged ids | No | None |
| 3 | Cash Credit: daily utilised balance, effective-dated rates, monthly/quarterly/custom settlement | Re-run `phase2b_facility`; add a new hand-calculated scenario (rate change mid-cycle, custom 45-day cycle, leap year, backdated entry); view the facility screen to confirm a day-by-day schedule is visible, not only a total | Possible: a daily utilisation table on the facility page if absent | Recommend a small read-only daily table (no schema) if the page only shows a total |
| 4 | **Wallets excluded from account export (fix)** | Add "Download statement" on wallet pages (owner only); statement shows the wallet owner's name; reconcile wallet balance; members denied | Yes, small. No schema | Recommend yes. Spec says all account types |
| 5 | **Duplicate detection false positives (propose)** | Fixture: two genuine Rs 100 entries on one date, with and without reference | Yes, importer and preview wording. No schema (fingerprint and status already in `import_rows`) | **Proposal, three tiers:** (a) same reference, account, date and amount = "Already imported", unticked; (b) same date and amount and similar description = "Likely duplicate", unticked; (c) same date and amount only = ticked, amber note "Matches an existing entry, check", with a side-by-side view of the existing entry. Every flagged row has an "Import anyway" tick. Nothing is ever dropped without being listed. Recommend approve |
| 6 | **Per-transaction category edit in import preview (propose)** | Fixture: file with mixed and unknown categories | Yes, preview screen and confirm handler. No schema (choice is posted with the confirm form; preview file is temporary) | **Proposal:** a native select per row (no JavaScript needed), preselected from the file column or the bulk default; "apply to all rows with the same description" is an optional later step. The form has 12,000 parameters allowed and 5,000 rows, so one tick plus one category per row is 10,000: fits but is tight. To be safe, show selects only for rows that need a category or are changed through a "Change category" link per row, and keep a test at 5,000 rows. Recommend approve |
| 7 | Family migration between two email IDs in one installation | Real run in the app: user A (email 1) owns two families, user B (email 2) is a different login; A exports, B imports, B becomes owner, A's source unchanged, members pending, no mail. Also a failed import (wrong passphrase) and a replay | No | Check whether existing `phase5_migration` tests use two distinct users; add if not |
| 8 | Multi-family: invitations, attachments, financial history, budget history, duplicate package | Package with two families including receipts, policy documents, voided rows, budget versions and carry; compare the id-free fingerprint and `budget_reconcile.sql` (0,0,0,0) before and after; second import refused | No | None |
| 9 | Insurance: classification, linked investments, claims, reminders, budget | Walk every P3 scenario in the browser; health/term = expense; savings policy needs the split; claim and maturity classification; reminder only on request; budget category and account breakdown after voids | No | None. Note decision 19: claims are excluded from budget income coverage |
| 10 | **Combined budget utilisation must not read as actual household spend** | Review every screen that adds Expenses + Investments + Loan repayments: budget total card (`Spent or put in (all)`), Home budget card. Add test that expense dashboard totals do not include the loan area | Yes, wording only | **Proposal:** rename to "Total commitments used" with the one-line note "Adds expenses, money put into investments and loan repayments. It is not household spending", and show the three areas separately. A CC purchase appears under Expenses and its later repayment under Loan: say so in the note (spec section 6). Recommend approve |

## 4. UI/UX visual verification (brief section 3)

Mandatory for Phases 2 to 5, not done so far. Final code only.

**Screen list (draft, about 30):** Home loan block; loan edit and list (re-check only, Phase 1 done); facilities list, detail, new, edit, rate, charge confirm; repayment form with interest; insurance list, detail, new, edit, premium payment, split, claim, maturity, documents; statement page and downloads; import upload, mapping, preview, result, batch list, batch detail, reverse; migration home, export, import preview, import confirm; menu item; wallet page with statement link; budget wording change.

**Matrix per screen:** widths 320, 360, 390, 414, 768, 1024, 1280 x states (default, empty, validation error, restricted/member view, long names, large INR e.g. Rs 99,99,99,999.99, disabled, no data).

| Check | Method | Pass rule |
|---|---|---|
| Overflow | Playwright: `scrollWidth <= innerWidth` at every width | No horizontal scroll at 320 |
| Touch targets | Playwright: bounding boxes of every link, button, input, select, checkbox | At least 44 px (CLAUDE.md) |
| Contrast | Computed colours of every text and graphic against its background | Text 4.5:1, graphics 3:1; list of failures |
| Focus | Tab through each form; screenshot of focused element; check not hidden under fixed bottom nav (scroll-padding) | Visible focus; never obscured |
| Zoom | 200% and 400% (320 CSS px equivalent); header, bottom nav, tables, forms | Reflow, no loss, no overlap |
| Short viewport | 320x480 and 568 landscape with keyboard-height inset | Actions and focused field visible. Known issue: investment notes under bottom bar; I will test whether it is fixed |
| Bottom-nav overlap | Last action on every page scrolled to bottom | Not covered |
| No-JS | Disable JavaScript; run each workflow that is documented as no-JS | All forms submit; import, export, migration, insurance, facility work |
| Formatting | Indian grouping, DD/MM/YYYY, Asia/Kolkata month boundaries | As spec |
| Meaning in words | Status and direction not by colour alone | Chips carry text |
| Screen reader | Owner VoiceOver check if available; otherwise "not run" | Never claim compliance from automated checks |

Output: `docs/screenshots-master-hardening/<screen>-<width>.png` (about 210+ images), `measurements.json`, index table in the handover. Browser: Chromium (Playwright) on the Mac; Safari/WebKit via Playwright WebKit is a partial substitute but is not the same as a real iPhone, and will be labelled so. Real iPhone and Android: owner action, checklist supplied.

## 5. Security and financial integrity (brief section 4)

| # | Item | Verification | Change? | Open question / recommendation |
|---|---|---|---|---|
| 1 | Admin-only export, import, migration | Re-run tests; matrix of every new route x (owner, member with view, member with add, outsider, logged out) | No | None |
| 2 | Cross-family isolation, forged ids | Re-run `scoping` tests; new probe: for every new route, a UUID from another family in every id parameter; row-level security checked with the app role | No | None |
| 3 | **`registerMigration` raw pool exception** | Review `migration.ts` and `migration_screens.ts` line by line: every raw read is by an explicit family id taken from the caller's own admin list; every write goes through one transaction that sets the family. Add a test that scans these files for any `raw.query` without a family or user restriction. Try an attack: owner of family X exports with family Y id; export when role revoked mid-way | Possibly a test only | **Recommend:** keep the exception, accept it only after this review and test. A separate narrow database role would be safer but is a database change: ask only if the review finds a real weakness |
| 4 | HTTPS CSRF | On production URL with a synthetic test family: real browser; forged cross-origin POST from a second origin page; missing token; stale token; each new POST route; Secure and SameSite cookie flags | No | Needs your permission to use the production test family (question D10) |
| 5 | Package encryption, integrity, tamper, limits | Re-run `phase5_migration` P5-07..11; add: file with last chunk removed, chunks swapped, header edited, scrypt N set low in header (refused outside 2^14 to 2^20), 200 MB boundary file, 1 GB expansion and ratio, 5 MB attachment boundary; time and memory of scrypt N 2^17 on the 512 MB container limit | Only if memory fails on 512 MB | Check scrypt memory (about 128 MB at N 2^17, r 8) against the app's 512 MB limit while serving requests; recommend lowering to 2^16 only if measured memory is a problem |
| 6 | Insurance document upload security, malware protection | Tests: renamed file, polyglot, PDF with script, oversize, double extension, path in name, download headers (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`), owner-only, other family | Maybe headers | **Options (no new dependency without approval):** **A** (recommend now) keep type, size and magic-byte checks, serve only as download with `nosniff` and a sandboxing CSP, store outside the web root under random names. **B** ClamAV as a separate container in Coolify scanned over its socket with Node's built-in `net` (no npm package); needs about 1 GB RAM, over the current 512 MB limits, so a bigger server or separate host. **C** an outside scanning service: not recommended, it would send private documents to a third party. Recommend A now and B only when real documents are stored |
| 7 | Financial reconciliation after imports and reversals | Script: after each of import, partial untick, transfer match, reversal, backdated import, voids: compare account balances to opening + ledger sum, loan figures, facility use, budget `budget_reconcile.sql` 4 x 0, summary totals; save outputs as evidence | No | None |
| 8 | Budget V1.1 regression | Re-run all `budget_*` tests; manual check of account filter, carry, unbudgeted categories, family aggregate rule, owner-only changes with the new Phase 2 to 5 data | No | None |
| 9 | Full suite on Node 24 | Run `npm run typecheck` and `npm test` inside `node:24` container with Postgres on the Mac (Docker). This sandbox has Node 22 and no Docker, so I cannot do it here; the Mac has Node 26.7 and Docker. Plan: run through a build thread on the Mac or give you one command. Run the suite twice to detect the known flaky signup test and record reruns | No | Needs the Mac (Docker) |
| 10 | XLSX and PDF in real applications | Export fixtures (all 3 ranges, long names, large amounts, Hindi/Unicode name, formula-like text). Open XLSX in Excel, Numbers and LibreOffice; PDF in Preview, Adobe Reader and Chrome; compare totals with the screen. LibreOffice and a PDF reader are available on the Mac side tools here, Excel and Numbers are yours | Possibly if the file does not open | Owner opens in Excel and Numbers |
| 11 | Hardcoded CSRF key | `csrf.ts` derives the token with a constant key `veedupay-csrf-v1` from the session id. This is acceptable only because the session id itself is secret; I will review and report rather than assume | Maybe | Recommend an environment secret later; not a blocker |

## 6. Deployment safeguards (brief section 5)

| Item | Plan | Owner approval |
|---|---|---|
| Exact deployed commit and image tag | Compare Coolify `APP_TAG` with the GitHub Actions run for `8be51dd` on the `ghcr.io/workvytpl/home-finance` package; read the digest of the running image; confirm migrations 018 to 023 appear in the schema table. The Dockerfile has no revision label and `/healthz` does not state the commit. Optional improvement: add an `org.opencontainers.image.revision` label in the workflow | Reading: none. Label change: yes (small code change) |
| Remove `HMS_MIGRATE_CONFIRMED` | After your OK: delete the variable in Coolify, redeploy, confirm the app starts (it only needs the flag when a migration is pending). The line in `docker-compose.coolify.yml` stays as an empty default, so future data-changing migrations are blocked again | **Yes** |
| No new migrations on existing data without verified backup | This plan adds none. Rule restated in the handover | n/a |
| Backup, restore, rollback verification plan (plan only) | Written as a checklist the backup thread can implement: (1) `pg_dump` custom format daily and before every migration, off-server copy; (2) restore into an isolated, empty Postgres 17 container; (3) check migration count 23, row counts per table vs source, `budget_reconcile.sql` 4 x 0, fingerprint compare, app boots against the restore; (4) rollback rehearsal: set `APP_TAG=368437a`, run `docs/PHASE_*_ROLLBACK.sql` in reverse order on the restored copy and confirm each refusal rule; (5) record time taken (RTO) and age of backup (RPO). I do not implement the backup | No (document); implementation is a separate thread |
| Synthetic data until approval | Stated in handover. Production currently holds a test family only | Owner decides when real data starts |

## 7. Final handover outline: `VEEDUPAY_MASTER_FINAL_HARDENING_HANDOVER.md`

1. Executive status, exact final SHA (in the report message if it cannot be written in the file), production readiness assessment (ready / ready with conditions / not ready, with reasons).
2. Original requirement compliance matrix: 13 CRs, sub-requirements, 68 criteria, status vocabulary above.
3. Gap resolution matrix: each gap, decision, fix commit, test, evidence.
4. Changed files and commits.
5. Automated test results: commands, Node version, counts, reruns, failures named.
6. Financial reconciliation evidence: tables and `budget_reconcile` output after each scenario.
7. UI/UX screenshots index and measurements (widths, overflow, touch, contrast, focus, zoom, no-JS); every check not run is named.
8. Security verification table.
9. Approved deviations (wallets, duplicates, category per row, in-memory export cap, `.vpmig` instead of ZIP, `registerMigration` raw pool, urlencoded limit, invitations without email), each with approval reference.
10. Remaining limitations (real devices, Safari, screen reader, large packages, real second installation, real bank statements, virus scan).
11. Deployment facts: deployed tag, flag removal, backup status.
12. Documentation updates: PRD, DATA_MODEL, PROJECT_HANDOVER, master handover correction.

## 8. Order of work after approval

1. Re-run baseline on Node 24 (test and typecheck) and fix nothing yet.
2. Complete the matrix; get your answer to anything marked deviation.
3. Corrections (items 3.4 to 3.6, 3.10) with tests.
4. Verification passes: functional, security, reconciliation.
5. Visual pass on final code.
6. Handover; you accept; I push to `main` (no force push, divergence checked); deployment only on your separate approval.

## 9. Decisions you need to make

| ID | Decision | Recommendation |
|---|---|---|
| D1 | Approve this plan and its order | Approve |
| D2 | Add wallet statements (owner only) | Yes |
| D3 | Duplicate rule: three tiers with "Import anyway" | Yes |
| D4 | Per-row category choice in import preview (selects only where needed) | Yes |
| D5 | Rename combined budget total to "Total commitments used" with a not-household-spending note | Yes |
| D6 | Insurance document protection: option A now, ClamAV later | A now |
| D7 | `registerMigration` raw pool: keep after review and test, no new database role | Keep |
| D8 | Remove `HMS_MIGRATE_CONFIRMED` in Coolify, then redeploy | Yes, I will give exact steps; you click |
| D9 | Where to run the Node 24 suite and screenshots: your Mac (Docker + Playwright) through a build thread on the Home Finance folder | Yes |
| D10 | May I run HTTPS CSRF and smoke checks on production using the synthetic test family only (no real data) | Yes |
| D11 | Add an image revision label to the build so the deployed commit can be read | Yes, small |
| D12 | Keep the 100,000-row in-memory export cap as an approved deviation | Yes |
| D13 | Who opens XLSX in Excel/Numbers and tests on a real iPhone/Android/Safari/screen reader | You, using a checklist I provide |
