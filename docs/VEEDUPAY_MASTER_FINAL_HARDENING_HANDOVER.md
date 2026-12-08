# VeeduPay master final hardening: handover

Plan: `docs/MASTER_FINAL_HARDENING_PLAN.md` (owner approved decisions D1 to D13 "as recommended"). Source of requirements: `VEEDUPAY_MASTER_DEVELOPMENT_SPEC.md` (read in full; rows below use its own IDs).
Baseline: `8be51dd` (the Phase 1 to 5 build). Branch: local `main` (fast-forwarded from the thread branch, because local `main` was still at `368437a`). **Nothing was pushed, deployed, migrated on existing data, or deleted. No dependency and no schema change.** Synthetic data only. Written 08/12/2026.

## 1. Executive status

| Item | Result |
|---|---|
| Final code commit | see section 10 (SHA also given in the report message) |
| Automated tests | **349 pass, 0 fail** on Node 24.23.0 (baseline 332; 10 hardening tests, then 7 follow-up tests). Typecheck clean. Run twice on the final code, see section 5 |
| Corrections made | 6 (wallet statement, duplicate tiers, per-row category, budget wording, PDF cut-off amounts, focus hidden under the bottom bar) and 3 safety changes (one key derivation at a time, sandbox header on insurance documents, day-by-day facility page) |
| Production readiness | **Ready with conditions** (section 11). Not ready for real family data until a verified backup exists and the owner checks listed in section 12 are done |
| Needs owner decision | section 13 |

## 2. Original requirement compliance matrix

Status words: **Implemented**, **Partial**, **Tested** (named automated test, re-run on Node 24 in this pass), **Verified** (I saw it in the running app or a real file in this pass), **Untested**, **Deferred**, **Deviated** (with approval reference). "Tested" always means the test passed in the runs of section 5.

### 2.1 The 13 change requirements and their sub-requirements

| CR | Spec sentence | Status | Evidence / note |
|---|---|---|---|
| CR-01 | Admin only, Edit on loan | Implemented, Tested, Verified | P1-02; screens `p2-05`, Phase 1 shots |
| | Editable: name, lender/borrower, category, notes, start date, optional end date | Implemented, Tested | P1-01 |
| | Restrict principal, direction, funding account once transactions exist, including voided | Implemented, Tested | P1-03 |
| | Never rewrite financial history; validate dates vs linked transactions | Implemented, Tested | P1-05, P1-10 |
| | Audit before/after, actor, time | Implemented, Tested | P1-12 |
| | Category change: preview affected history, confirm, carry | Implemented, Tested | P1-11 |
| CR-02 | Blank end date, "Not specified", no due date/reminder, old dates kept | Implemented, Tested | P1-04, migration test 018 |
| CR-03 | All / You Owe / Owed to You, separate totals, no netting, empty states, closed loans | Implemented, Tested | P1-06 |
| CR-04 | Home: You Owe, Owed to You, Paid this month, Received this month | Implemented, Tested, **Verified** | P2-03, P2-14; screen `p2-01` shows principal and interest paid and received for both directions |
| | Month-end outstanding, voids excluded, legacy repayments stay principal | Implemented, Tested | P2-03, P2-04 |
| | Interest paid = expense, received = income; one cash movement; principal-only, interest-only, split; overpayment refused; reversal atomic | Implemented, Tested | P2-01, P2-02 |
| CR-05 | Facility fields (limit, opening use, rate, basis, monthly/quarterly/custom, due date, start, expiry, notes) | Implemented, Tested, Verified | P2-05, P2-13, `p2-17`..`p2-19` |
| | Limit, used, available, %, estimate, actual, next due | Implemented, Verified | `p2-12` |
| | **Daily utilised balance visible** | **Implemented in this pass** (was a total only) | new page `/facilities/:id/days`, test H-4, `p2-14`, `p2-16` |
| | Estimate = daily positive use x rate / basis, exact arithmetic, rounded once; no auto posting | Implemented, Tested | P2-06 (328,767 paise), P2-08, H-4 hand calculation (leap year, rate change, 45-day cycle, backdate, void) |
| | Rate history, custom cycle, backdate and void recompute, confirmed charges never rewritten | Implemented, Tested | P2-07, P2-12, H-4 |
| | Actual confirmation, variance, no duplicate or concurrent confirm | Implemented, Tested | P2-09, P2-10 |
| | Not both loan and account liability | Implemented, Tested | P2-14 |
| | Reminders only after approval | **Implemented after owner approval (follow-up 3)**: owner-only button "Remind me before the due date" on the facility page creates one private one-time reminder for the next interest due date (shows in Reminders about two weeks ahead); no ledger effect; one per facility and due date | H-14, screen `h-04` |
| CR-06 | Admin only, members denied even with View | Implemented, Tested | P4-02 |
| | **All account types** | **Fixed**: wallets now have the owner-only statement link on the wallet account page and the owner's Wallets card | test H-1, screens `p4-06`, `p4-08` |
| | CSV, XLSX, PDF; five ranges; optional columns; voids excluded | Implemented, Tested, Verified | P4-01, P4-04; real files opened, section 7.5 |
| | Opening, totals, closing, stable order, explicit CC signs | Implemented, Tested | P4-03 |
| | Formula injection, safe names, no cache, audit without payload | Implemented, Tested | P4-05 |
| | Bounded streaming or approved limits | **Deviated, approved (D12)**: in memory, 100,000 rows cap | section 9 |
| | PDF human readable | Verified; **cut-off figure fixed** (totals ended in `~` for amounts near 100 crore) | test H-10 |
| CR-07 | Investment editing, restricted fields, category recompute | Implemented, Tested | P1-07, P1-08, P1-11 |
| CR-08 | Notes shown, escaped, line breaks, not exposed | Implemented, Tested | P1-09 |
| CR-09 | Types, fields, multiple insured, nominee, notes, documents | Implemented, Tested, Verified | P3-05, P3-10, screens `p3-04`..`p3-12` |
| | Premium: expense, savings part = investment, split documented not guessed, no double posting | Implemented, Tested | P3-01..P3-03 |
| | Annualised commitment, single apart | Implemented, Tested | P3-06 |
| | Claim and maturity need explicit classification | Implemented, Tested | P3-07 |
| | Member visibility, sensitive data hidden | Implemented, Tested, Verified | P3-08, `p3-03`, `p3-09` |
| | Reminders on request, no ledger effect | Implemented, Tested | P3-04 |
| | Budget category and account totals | Implemented, Tested | P3-09 |
| | Documents safe | Implemented, Tested; **header added** (sandbox policy) | P3-10, H-8 |
| | Malware protection | **Deferred (D6)**: option A applied, scanner only when real documents are stored | section 8 |
| CR-10 | Template, mapped CSV/XLSX, remember mapping | Implemented, Tested | P4-06, P4-14 |
| | Preview valid / invalid / possible duplicate rows, totals | Implemented, Tested | P4-07 |
| | Preview opening/closing reconciliation | **Implemented (follow-up 2)**: before confirming, a "Balance check" shows the balance now, money in, money out and the balance after import for the ticked rows (live with JavaScript, the default ticks without). If the file has a running-balance column (detected, or chosen under "Columns in your file"), its opening and closing figures are compared with the books and any difference is said in words. A credit facility shows the amount used and is not compared. No writes in preview | H-11, H-12, H-13, screens `h-02`, `h-03` |
| | **Never silently discard legitimate identical transactions** | **Fixed**: three tiers, "Import anyway", nothing dropped unlisted | test H-2, screen `p4-12` |
| | **Map categories** | **Fixed**: a category select on every row that needs one (rows whose file category is unknown). Rows with a matching category keep it and cannot be changed in the preview | test H-3 (5,000 rows), `p4-12`. Limit reason in section 3 |
| | Transfer matching, batch history, reversal | Implemented, Tested | P4-09..P4-12 |
| | Atomic commit, limits, malformed input | Implemented, Tested | P4-10, P4-13 |
| CR-11 | Multi-family, admin families only | Implemented, Tested | P5-02, P5-03 |
| CR-12 | New email becomes admin, new families only, members pending, no merge | Implemented, Tested, **Verified through the screens with a second login** | P5-04, P5-06, P5-17, **H-5** |
| CR-13 | Versioned encrypted package, all business tables, no credentials | Implemented, Tested | P5-01, P5-07, P5-12, P5-18 |
| | **Encrypted ZIP** (spec "proposed") | **Deviated, approved**: custom `.vpmig` (AES-256-GCM, scrypt), no archive code | section 9 |
| | Authenticated encryption, tamper, truncation, swapped chunks, header edits, limits | Implemented, Tested | P5-08, P5-09, **H-7** |
| | Fresh admin authentication, throttle, roles re-checked | Implemented, Tested | P5-15, H-5 (wrong password refused) |
| | Replay prevention, rollback, reconciliation incl. four budget counts | Implemented, Tested | P5-10..P5-12 |
| | Attachments, voided history, audit, budget history | Implemented, Tested | P5-12, P5-13, P5-16 |

### 2.2 The 68 acceptance criteria (the spec's own IDs)

All 68 have a named automated test that passed in this pass (section 5). The test name starts with the ID, so `grep "P4-09" test/*.ts` finds it. Extra checks I added are marked H-n.

| Group | IDs | Status | Test file (Node 24) | Also verified in the running app |
|---|---|---|---|---|
| Phase 1 | P1-01..P1-12 | Implemented, Tested | `phase1_edit`, `phase1_migration` | Phase 1 screens (its own handover); notes and edit pages re-measured only where they share components |
| Phase 2 | P2-01..P2-14 | Implemented, Tested | `phase2a_loans`, `phase2b_facility`, `phase2_migration` | Home, loan, facility screens `p2-*`; H-4 adds a hand-calculated scenario |
| Phase 3 | P3-01..P3-10 | Implemented, Tested | `phase3_insurance` | screens `p3-*` |
| Phase 4 | P4-01..P4-14 | Implemented, Tested | `phase4_export_import`, `hardening` | screens `p4-*`; files opened (section 7.5) |
| Phase 5 | P5-01..P5-18 | Implemented, Tested | `phase5_migration`, `phase5_migration_sql` | H-5 through the real screens; screens `p5-*` |
| Additional (phase handovers) | P4-15, P5-19 | Tested | migration SQL tests | n/a |

Cross-cutting spec items: section 9 (UI) is **done in this pass for Phases 2 to 5** except real devices, Safari and a screen reader (section 10 of this document). Section 10 (testing): Node 24 run done, HTTPS CSRF done for the unauthenticated part (section 8), staging not done (owner chose to skip).

## 3. Gap resolution matrix

| # | Gap | Decision | Fix | Test / evidence |
|---|---|---|---|---|
| 1 | Wallets had no statement | D2 | link on wallet account page (`src/app.ts`) and Wallets card for the owner (`src/wallets.ts`); the page itself already accepted any account kind | H-1: owner downloads, file names the wallet, closing balance equals the wallet balance (1,650.00), member refused (403) even for their own wallet |
| 2 | Duplicates matched on date and amount only | D3 | `src/importer.ts`: tier 1 same reference (Already imported), tier 2 same date and amount and a similar description (Likely duplicate), tier 3 date and amount only (ticked, amber "Check", the existing entry shown beside it). Tiers 1 and 2 start unticked; ticking is "Import anyway". Every existing entry matches at most one row. Left-out rows are stored as `skipped_duplicate`, so none vanish | H-2; P4-08 updated for the new values |
| 3 | No category per row | D4 | native select per row only where the file gives no known category (and no transfer proposal). Precedence: row choice, then file category, then the default. Wrong type of category ignored | H-3 incl. 5,000 rows through the real form handler: 10,000 fields, limit 12,000, body about 300 KB, limit 512 KB. **Matched rows cannot be re-categorised in the preview**: one more field per row would exceed 12,000 fields at 5,000 rows, and raising the limit needs a decision |
| 4 | Combined budget total read as spending | D5 | `src/budget_screens.ts`: "Total commitments used" plus the note "Adds expenses, money put into investments and loan repayments. It is not household spending. A card purchase counts under Expenses and its later repayment under Loans, so both appear." Home already showed the three areas separately | tests updated (`budget_screens`, `budget_v1_1_hardening`) |
| 5 | CR-13 format | approved earlier | documented, section 9 | n/a |
| 6 | Image revision label | D11 | **already present**: the published image `ghcr.io/workvytpl/home-finance:8be51dd` carries `org.opencontainers.image.revision=8be51dde2b70...` (added by the metadata action). The plan said it was missing; it was not. I made no change | read from the registry, section 11 |
| 7 | Master handover said Phase 2 CR numbers unclear | | corrected to CR-04, CR-05 in `docs/VEEDUPAY_MASTER_HANDOVER.md` | |
| 8 | No daily utilised balance on screen | | read-only page per period (links on every period row) | H-4, `p2-14` |
| 9 | PDF totals cut with `~` for very large amounts | found by looking at the real PDF | amount columns widened (`src/statement.ts`) | H-10 |
| 10 | Focus could land under the bottom bar (1280 px, last field of New policy) | found by the keyboard check | `:focus{scroll-margin-bottom}` next to the existing `scroll-padding-bottom` (`src/views.ts`) | keyboard check 0 of 32 combinations affected, was 1 |
| 11 | Two key derivations at once could exceed 512 MB | found by measurement (section 8) | one at a time (`src/migration.ts`) | full suite; memory table |
| 12 | Insurance documents opened without a sandbox policy | D6 option A | `Content-Security-Policy: sandbox; default-src 'none'` on download | H-8 |

## 4. Changed files and commits

Changed source: `src/app.ts`, `src/wallets.ts`, `src/importer.ts`, `src/budget_screens.ts`, `src/facilities.ts`, `src/insurance.ts`, `src/migration.ts`, `src/statement.ts`, `src/views.ts`.
Tests: new `test/hardening.test.ts` (H-1..H-4, H-8..H-10), appended H-5..H-7 to `test/phase5_migration.test.ts`; updated `test/phase4_export_import.test.ts`, `test/budget_screens.test.ts`, `test/budget_v1_1_hardening.test.ts`.
Docs and evidence: this file, `docs/MASTER_FINAL_HARDENING_PLAN.md`, `docs/VEEDUPAY_MASTER_HANDOVER.md` (corrected), `docs/screenshots-master-hardening/` (scripts, 378 screenshots, `measurements.json`, `checks.json`, zoom shots).
Commits: section 10.

## 5. Automated test results

| Run | Environment | Code | Result |
|---|---|---|---|
| Baseline 1 | `node:24-alpine` (Node 24.23.0) + disposable Postgres 17, `npm run typecheck`, `npm test` | `8be51dd` | **332 pass, 0 fail**, typecheck clean, 154 s |
| Baseline 2 | same, separate database | `8be51dd` | **332 pass, 0 fail**, 160 s. The flaky sign-up test did not fail in either run |
| Final 1 | same | final code before the PDF width and H-10 | 341 pass, 0 fail |
| Final 2 | same | final code | **342 pass, 0 fail**, typecheck clean |
| Final 3 | same, repeat on identical code | final code | **342 pass, 0 fail**, typecheck clean |
| Follow-ups, run 1 | same | code with follow-ups 1 to 3 | **349 pass, 0 fail**, typecheck clean |
| Follow-ups, run 2 | same, repeat | identical code | **349 pass, 0 fail**, typecheck clean |

New tests: H-1 wallet statement; H-2 three duplicate tiers; H-3 row categories and 5,000 rows; H-4 Cash Credit hand calculation; H-5 two-login migration through the screens; H-6 raw pool; H-7 package tampering; H-8 insurance documents; H-9 reconciliation; H-10 PDF amounts.
The Mac itself runs Node 26.7; production is Node 24 (Dockerfile `node:24-alpine`), so only the Node 24 runs count.

## 6. Financial reconciliation evidence (test H-9)

After every step, each account balance (`balances()`) equals opening plus the independent SQL sum of non-voided ledger lines; every counted entry has a ledger line; every transfer nets to zero; `scripts/budget_reconcile.sql` returns 0, 0, 0, 0. Amounts in paise.

| Step | HDFC | SBI | budget_reconcile |
|---|---|---|---|
| start | 100,000,000 | 5,000,000 | 0,0,0,0 |
| import of 3 rows | 99,819,525 | 5,000,000 | 0,0,0,0 |
| partial import (one row unticked) | 99,634,525 | 5,000,000 | 0,0,0,0 |
| transfer matched to an existing SBI income | 99,134,525 | 5,500,000 (unchanged by the match) | 0,0,0,0 |
| reversal of that batch (the SBI income returns) | 99,634,525 | 5,500,000 | 0,0,0,0 |
| backdated import (last month and earlier in the budgeted month) | 99,543,525 | 5,500,000 | 0,0,0,0 |
| void of one imported entry | 99,607,550 | 5,500,000 | 0,0,0,0 |
| unsafe reversal refused ("already voided by hand"), nothing changed | 99,607,550 | 5,500,000 | 0,0,0,0 |

Also: P5-01/P5-12 compare an id-free fingerprint (balances, loan, facility, insurance, budget figures) before and after a migration; H-5 compares a source snapshot byte for byte after a second login imports it.

## 7. UI/UX verification (Phases 2 to 5, final code)

Tooling: `docs/screenshots-master-hardening/` (`seed-and-serve.ts` synthetic data, `shots.mjs`, `checks.mjs`, `measure.mjs`). Chrome 156 on the Mac driven by Playwright; app in `node:24-alpine`. Screenshots are JPEG, device scale 1.

### 7.1 Screens and widths
54 screens x 7 widths (320, 360, 390, 414, 768, 1024, 1280) = **378 screenshots in the first pass; 399 after the follow-ups** (3 added screens x 7 widths: `h-02`, `h-03`, `h-04`; the rest re-shot on the final code), named `<id>-<screen>-<width>.jpg`. Screens: Home loan overview (current month, previous month, member, empty family); loan detail with interest, given loan, long name with large INR; repayment form and its error; facilities list, empty, detail, confirm form open, day by day (two), over-limit long name, new, new with validation errors, edit; insurance list, empty, member list, six policy states (due, savings split, term with claim, long name and large INR, lapsed, member restricted), new, new with errors, edit; statement pages (bank, wallet, credit, error, member refused); account pages (wallet link, long-name bank); Wallets owner and member; import upload, upload error, preview with all three duplicate tiers and row categories, column matching, list, empty, batch detail, credit account; migration home, member refused, single family, export error, import wrong passphrase; budget total wording.

### 7.2 Measured results (all 399, final code)

| Check | Method | Result |
|---|---|---|
| Horizontal overflow | `scrollWidth > clientWidth` | **0** of 399 |
| Touch targets under 44 px | boxes of buttons, links, inputs, selects, summaries, list rows | **0** of 399 |
| Text contrast (4.5:1, 3:1 for large text) | computed colours against the real composited background, every text node | **0** failures; lowest ratio 3.5 (large text only) |
| Graphic contrast 3:1 | progress bars, field borders | **0** failures; lowest 3.53 |
| Content under the bottom bar at the page end | last element vs bar | **0** |
| One `h1` per page | | all |
| Keyboard | Tab through 8 form pages at 320x800, 320x480, 390x800, 1280x800 (32 combinations, up to 90 stops) | every stop has a visible focus (outline 2 px or more, or a ring); **0** stops under the bottom bar after the fix (1 before) |
| 200% and 400% zoom | layout width = screen / zoom, device scale = zoom, 7 pages x 5 combinations | **0** of 35 overflow; shots `zoom-*` |
| Short viewport | last field of each form focused at 320x480, 568x320, 320x260 (keyboard open) | all clear of the bar (24 of 24) |
| JavaScript off | real browser, JS disabled: statement download (CSV, XLSX for a wallet), import upload to preview to confirm with per-row category, facility charge confirmation, premium recording, migration export download and import check | **all work** (`checks.json`) |
| Meaning in words | statuses and flags carry text ("Already imported", "Likely duplicate", "Check: same date and amount", "over the limit") | yes, by reading the screens |
| Indian grouping, DD/MM/YYYY | seen on every screen | yes |

### 7.3 States covered
Default, empty (no facilities, policies, imports, loans), validation error (facility, policy, repayment, statement dates, import without a file, export passphrases, wrong passphrase), restricted member views (insurance summary only, statement and migration refused), long names, large INR (up to Rs 99,99,99,999.99), closed or lapsed. A "loading" state does not exist (server rendered).

### 7.4 Not run (named)
Real iPhone and Android phones; Safari or WebKit; a screen reader (VoiceOver, TalkBack); high-contrast or forced-colours mode; right-to-left. Automated checks alone do not show accessibility compliance.

### 7.5 Exported files
Statement files for four accounts (bank, credit facility, wallet, 100-crore long-name account) in CSV, XLSX and PDF were downloaded from the running app. **XLSX:** valid zip, every part well-formed XML, totals read back by the P4-01 test; **not opened in Excel, Numbers or LibreOffice** (none is installed on this Mac). **PDF:** rendered with macOS's own PDF engine and read by eye: layout correct, one defect found (totals cut with `~`) and fixed (H-10). **Not opened:** Adobe Reader, Chrome's viewer.

## 8. Security verification

| Item | Result | Evidence |
|---|---|---|
| Admin-only export, import, migration | Pass | P4-02, P5-03, P5-15, P5-17 (every route guarded, no merge/replace route), H-1 (member refused on own wallet), H-5 |
| Cross-family isolation, forged ids | Pass | `scoping`, `families`, P4-14, P2-13, P3-08, P3-10, H-6 (a forged family id in an export is refused) |
| **`registerMigration` raw pool** | **Accept, with test.** Review: the "raw" pool is the ordinary **app-role** pool (not the owner, not a superuser); row-level security hides every family table until `app.family_id` is set. Direct statements in `migration_screens.ts` touch only `users`, `migration_exports`, `migration_imports`, `families`. Export reads a family only after `set_config` for an id found in the caller's own `my_families(...) where is_admin` list inside one read-only repeatable-read transaction. Import creates each family through one narrow `security definer` function, then writes with the new id set, all in one transaction. No new database role needed | H-6 (every registry table reads 0 rows without a family; role is not superuser; the SQL scan; forged ids refused), P5-14, P5-15 |
| HTTPS CSRF | **Partly verified on production** (unauthenticated only; no credentials of any family were used): cross-origin POST without token 403; same-origin without token 403; forged token 403; evil Referer 403; csrf cookie `HttpOnly; Secure; SameSite=Lax`; HTTP redirects to HTTPS (308); `/healthz` ok. **Not done:** the signed-in happy path and a signed-in forged post (need the test family's login, which I was not given) | curl outputs 08/12/2026; `csrf` tests locally |
| `csrf.ts` constant key | Reviewed. The token is `HMAC-SHA256(constant, session id)`. Safe because the session id is a secret 256-bit random value in an HttpOnly cookie, so the token cannot be derived without it. The constant adds nothing, but costs nothing. Recommend (not a blocker) mixing in an environment secret | review |
| Package encryption, integrity, tamper | Pass | P5-07..P5-09, H-7: last chunk dropped, chunks swapped, chunk repeated, chunk removed, header n below 2^14, above 2^20, a valid but different n, package id edited: all refused with the same message as a wrong passphrase; a sparse file of 200 MB + 1 byte refused before reading; exactly 200 MB passes the size gate and fails as a non-package. Expansion limits P5-09 |
| **Key derivation memory (new finding)** | scrypt N = 2^17 needs about 130 MB of native memory per derivation. Measured in a 512 MB container, Node ceiling 384: baseline app 110 MB: one derivation peaks 239 MB, two together 367 MB, three 495 MB. With a 300 MB baseline: one derivation 436 MB, two together **killed (exit 137)**. Fix: derivations run one at a time. Re-measure on the real Coolify container after deploy is advised | `scrypt.mjs` run, full suite |
| Insurance document upload | Pass with option A (D6). Type by first bytes only (a PDF header is required at byte 0; markup first, markup before `%PDF-`, leading space, SVG, GIF, zip, empty all refused); stored under random name and a fixed extension; nothing refused is stored; served as attachment with its real type, `nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, no-store; bytes served unchanged; owner only; path in name harmless. **Known limit:** a file that begins with `%PDF-` but holds scripts is accepted (as any PDF may); a browser cannot run it from this download. **No malware scanning** | H-8, P3-10 |
| Malware protection proposal | A (now): the controls above. B (when real policy documents are stored): ClamAV as a separate container reached over its socket with Node's `net` (no npm package), about 1 GB RAM, so a larger server or a second host. C, an outside scanning service: not recommended, it would send private documents to a third party | D6 |
| Financial reconciliation | Pass | section 6 |
| Budget V1.1 | Pass | all `budget_*` tests in both Node 24 runs; wording change only |
| Production HTTP headers | **Fixed (follow-up 1)**: every response now carries `Content-Security-Policy` (default-src self; inline script and style allowed because the pages use them; fonts, images and connections own origin only; no objects; frame-ancestors none; form-action self), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, and `Strict-Transport-Security` (one year) only when `APP_URL` is https. The insurance document download still sends its stricter sandbox policy. **Known limit:** `unsafe-inline` for scripts remains until the inline scripts and handlers move to nonces | `test/security_headers.test.ts`; 399 pages, 0 console or CSP errors |
| `lastacc` cookie `Secure` | **Fixed**: Secure when `APP_URL` is https | `test/security_headers.test.ts` |

## 9. Approved deviations

| Deviation | Approval |
|---|---|
| Wallet statements missing | fixed, D2 |
| Duplicate rule date and amount only | fixed, D3 |
| No category per row | fixed (partly, section 3 row 3), D4 |
| Export built in memory, 100,000 rows | D12 |
| `.vpmig` instead of an encrypted ZIP | plan decisions 26 to 30 in `PHASES_2_TO_5_PLAN.md` (per the Phase 5 handover) |
| `registerMigration` uses the app-role pool without a family (guard test narrowed) | owner, "your choice", Phase 5; reviewed and tested here, D7 |
| Form size limit 512 kb and 12,000 fields for the whole app | Phase 5 handover; sized in H-3 |
| Invitations created without sending email | Phase 5 handover; owner sends them from Members |
| CC/OD principal repayment counts in the Loan area | decision 17 |

## 10. Commits, SHA and limitations

Commits on local `main` (not pushed), in order:
1. `d3995f6` code and tests (H-1 to H-10)
2. `ccd34ec` visual verification evidence (399 screenshots, measurements, checks)
3. `b8b8b32` plan, corrected master handover, budget V1.1 handover
4. follow-up commit: security headers, import balance check, facility reminder, tests H-11 to H-14, `test/security_headers.test.ts`, 399 screenshots
5. this handover update (final commit; its SHA is in the report message)

**Exact SHAs: see the report message** (a file cannot hold the SHA of the commit that contains it). `git log --oneline 8be51dd..main` lists them.

Remaining limitations:
- Real devices, Safari, screen reader: not run. Excel and Numbers (and LibreOffice) not opened. Adobe Reader and Chrome PDF viewer not opened.
- Production: the signed-in CSRF path and the running container's digest were not checked (needs Coolify and the test family login).
- Packages: tested at 5 MB with real content and at the 200 MB size gate with a sparse file; a real 200 MB package and a real second installation were not run.
- Real bank statements of each bank not tested; synthetic CSV and XLSX only. XLSX import reads plain sheets only.
- Import preview: no opening/closing reconciliation (Partial, section 13); rows whose file category matched cannot be re-categorised in the preview.
- No malware scan. CSP keeps `unsafe-inline` for scripts. Facility reminder is one-time per due date (press again after the next period closes).
- Day-by-day page shows one period at a time and lists every day (a 45-day or quarterly period is up to 92 rows).

## 11. Production readiness assessment: READY WITH CONDITIONS

**Why it is sound:** both Node 24 runs pass; money logic reconciles after every import scenario; all 68 original criteria have passing tests; 399 screenshots show no overflow, no small target, no contrast failure; forged requests are refused on production over HTTPS.
**Why not "ready":** (1) no verified backup, restore or rollback rehearsal exists (section 12; the spec forbids migrations on existing data without one, and production is still test data only); (2) the owner checks that only a person can do (real phones, Safari, Excel/Numbers, screen reader) are open; (3) the deployed container's identity is unconfirmed from here.
**Deployed version, evidence:** `ghcr.io/workvytpl/home-finance` tags `latest` and `8be51dd` have the **same digest** `sha256:20ae06c6c65c3172bd447dd273c00c80ca3e8ed57e4bdd8be153594609f03dc3`; its image label `org.opencontainers.image.revision` is `8be51dde2b70109c7cc7194902fcbc7d997d3fd4`, created 08/12/2026 09:56 UTC. Which tag Coolify runs is in `APP_TAG`, which I cannot read. **None of this pass's changes is deployed.** Deploying them needs a new image build from `main` after you accept, and your explicit approval.

## 12. Deployment safeguards and owner steps

**D8: remove `HMS_MIGRATE_CONFIRMED` (you click, after approval).**
1. Coolify, the app, Environment Variables, delete `HMS_MIGRATE_CONFIRMED`. Leave `docker-compose.coolify.yml` unchanged: its `${HMS_MIGRATE_CONFIRMED:-}` becomes empty, which is the safe default.
2. Redeploy the **same** `APP_TAG`. Do not change the tag in the same step.
3. Check: Deployments log shows the app started; `https://veedupay.vteamtech.in/healthz` says `ok`; the log has no "changes existing data" error (the flag is needed only when a pending migration changes data; migrations 018 to 023 are applied).
4. Future data-changing migrations are blocked again until you set it deliberately after a verified backup.

**Backup, restore and rollback verification plan (plan only; implementation is another thread)**
1. Backup: `pg_dump -Fc` daily and before every migration, plus a copy of the receipts and `policy` documents folder (`/data/receipts`), stored off the server, encrypted, with a retention rule.
2. Restore rehearsal: into an isolated, empty Postgres 17; restore the receipts copy beside it; start the app image against it on a private port.
3. Checks on the restore: `schema_migrations` count is 23 (018 to 023 present); row counts per table equal the source; `scripts/budget_reconcile.sql` returns 0,0,0,0; per-family fingerprint (as `fingerprint()` in `src/migration.ts`) equals the source; `/healthz` ok; sign in with the synthetic family; open one receipt and one policy document.
4. Rollback rehearsal on the restored copy: set `APP_TAG=368437a`; run `docs/PHASE_5_ROLLBACK.sql`, `PHASE_4`, `PHASE_3`, `PHASE_2`, `PHASE_1` in that order and confirm each refuses when data would be lost (its refusal message); migrate again and compare fingerprints.
5. Record: time to restore (RTO) and age of the newest backup (RPO).
6. Rule: no migration on existing data without steps 1 to 5 done and written down. This pass adds **no** migration.
7. Memory: after the next deploy, watch the container memory while one export runs (key derivation about 130 MB); the Coolify limit is 512 MB.

Synthetic data only until you approve real data.

## 13. Decisions and checks for the owner

| # | Item | Recommendation |
|---|---|---|
| 1 | Accept this pass and push `main` (fast-forward from `8be51dd`, no force) | After you read this |
| 2 | Deploy: new image from `main`, then step 12 D8 | Separate approval, after a verified backup |
| 3 | Import preview opening/closing balance check (spec CR-10) | **Closed: built** (follow-up 2) |
| 4 | Re-categorise rows whose file category matched | Not needed for now; the limit is the 12,000-field form size |
| 5 | Facility reminders | **Closed: built** (follow-up 3) |
| 6 | Global security headers and `Secure` on `lastacc` | **Closed: built** (follow-up 1) |
| 7 | An environment secret for the CSRF key | Later, not a blocker |
| 8 | Checklist for you: iPhone, Android, Safari, VoiceOver, Excel, Numbers, Adobe Reader; the signed-in CSRF check on production with the test family | Use `docs/screenshots-master-hardening/checks.json` flows as the script |

## 14. Documentation updates
`docs/VEEDUPAY_MASTER_HANDOVER.md` (Phase 2 CR numbers). `docs/PRD.md`, `docs/DATA_MODEL.md` need no change: no schema change, and the behaviours above are in this file. The master handover's "wallets excluded" and "category per row" deviations are superseded by section 3.

## 15. Follow-ups approved by the owner ("all as recommended")

| # | Item | Result |
|---|---|---|
| 1 | Security headers and Secure `lastacc` | Built, see section 8. Tests: 3 in `test/security_headers.test.ts` (all headers on pages, 404 and health; HSTS only on https; cookie Secure on https and not on http; insurance sandbox policy kept) |
| 2 | Import balance check | Built, section 2.1 CR-10. Tests H-11 (cells, newest-first files, rows without a balance, ticked and unticked rows, credit facility), H-12 (preview numbers, file difference in words, nothing written, already-imported row, no balance column), H-13 (credit facility) |
| 3 | Facility reminder | Built, section 2.1 CR-05. Test H-14 (owner only, member refused, private, once, no duplicate after repeated presses, ledger and balances unchanged) |
| 4 | Visual and live checks | 399 screenshots on 7 widths: 0 overflow, 0 targets under 44 px, 0 contrast failures, **0 console or CSP errors on any page**. JavaScript on and off give the same default numbers; unticking a row updates the totals live (checked in the browser). The facility reminder button works with JavaScript off |
| 5 | Items 3 (leave matched rows as is) and 6 (malware scan deferred) and 7 (keep screenshots in the repo, now about 33 MB) | As recommended; no change |

Not done: the signed-in HTTPS check that the new CSP does not block anything on production (needs the test login and a deploy); Safari, which enforces CSP slightly differently. Not changed: no migration, dependency or schema, no push.
