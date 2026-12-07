# VeeduPay UI/UX redesign: module-wise implementation plan

Status: **Phase 1 built on branch `ui-phase-1` (see section I). Other phases not started.** Original status: PROPOSAL. Nothing has been built. No app code, styles, migrations or dependencies were changed. Waiting for the owner to approve (see section 8).
Written 03/12/2026 on branch `ui-redesign-plan` (docs only). Detailed design reference: `docs/VEEDUPAY_UI_UX_REDESIGN.md`. Standing rules: `CLAUDE.md` section 7.

---

## A. Baseline (real results)

| Check | Result |
|---|---|
| Branch | `ui-redesign-plan`, cut from `reminders-4` at commit `0755ec8`. `reminders-4` is the newest branch (reminders-1 to 4 are stacked; `main` is not up to date with it). |
| Tests (`docker compose run --rm app npm test`) | **156 tests, 156 pass, 0 fail, 0 skipped** (about 19 s) |
| Typecheck (`npm run typecheck`) | **Clean, no errors** |
| Stack in use | Node 24, Express 5.3, PostgreSQL 17, TypeScript 7, `pg`, `@fontsource/inter` (self-hosted). No UI framework. |
| Isolation | The run used a separate Docker project (`vp-uiplan`) with its own throw-away database. The owner's data was not touched. |
| Not done | No browser baseline screenshots were taken in this planning step (existing reminders captures are in `docs/screenshots-reminders/`). Baseline captures for every screen are the first task of each phase. |

This matches the reminders handover (156 tests, clean typecheck).

## B. Screen inventory (from the real routes)

Roles: **Owner** (admin), **Member**. Per-account roles: view only / add / add and edit own. Reminder roles: creator / edit / view.
"Spec" = section of `VEEDUPAY_UI_UX_REDESIGN.md`.

### B1. Signed-in screens

| Route | Who sees it | Variants to cover | Spec | Note |
|---|---|---|---|---|
| `/` Home | all | owner vs member (balances hidden when no view access), reminders card absent/zero/overdue, empty month | 4.1 | |
| `/entries` | all | filters, voided shown to owner, void button only with permission, empty | 4.2 | |
| `/add` (types expense, income, transfer, investment, loan) | all | per type; owner-only "Spent by"; error re-render | 4.3 | Spec calls the tabs "Invest", app uses investment subtype selector. See E. |
| `/wallets` | all | own wallet; owner sees all wallets and allowance actions; negative balance; allowance due | 4.4 | |
| `/wallets/:id/allowance` | owner | edit form | **not in spec** | Destination of the wallet pencil icon. |
| `/investments` | all | empty, populated, closed | 4.5 | |
| `/investments/new` | all | form | 4.6 (one line only) | |
| `/investments/:id` | all | open, closed, no valuation, history | 4.6 | |
| `/loans` | all | empty, both directions | 4.7 | |
| `/loans/new` | all | form | 4.7 | |
| `/loans/:id` | all | open, closed, overdue | 4.7 | |
| `/profile` | all | form | 4.8 | |
| `/families` | all | one family, several, owner vs member (leave) | 4.9 | |
| `/reminders` | all | Active / Paused / Archived tabs, empty | 4.10 | Pilot |
| `/reminders/new`, `/reminders/:id/edit` | all | seven frequencies, live preview, errors | 4.12 | Pilot. `/reminders/preview` is a small helper the screen calls; no screen of its own. |
| `/reminders/:id` | creator / edit / view | private, shared, paused, ended, archived | 4.11 | Pilot |
| `/reminders/:id/sharing`, `/reminders/:id/archive` | creator (archive: creator) | all/selected | 4.12 | Pilot |
| `/notifications` (`tab=overdue/upcoming/done`) | all | each tab, empty, 31+ items | 4.13 | Pilot |
| `/summary` | all | month filter, empty | 4.18 | |
| `/accounts` | owner | bank, cash, wallet, closed | 4.14 | |
| `/accounts/new`, `/accounts/:id` (edit, access, close/reopen) | owner | per kind | 4.14 ("edit, close, access screens") | `/accounts/:id` is one page holding edit, per-member access and close. |
| `/categories`, `/categories/new`, `/categories/:id` | owner | four types, hidden | 4.15 | |
| `/members` | owner | active, pending, invite form | 4.16 | Only **invite** and **resend** exist. See E. |
| Avatar menu and family switcher | all | owner vs member; several families | 4.17 | Part of the header on every page. |

### B2. Signed-out and system screens (spec 4.19, documented only)

| Route | Note |
|---|---|
| `/login` | |
| `/signup`, `/verify/:token`, `/welcome`, `/family` (create family) | sign-up chain |
| `/forgot`, `/reset/:token` | |
| `/invite/:token` | invalid-invite page too |
| 403 "Not allowed" (owner-only pages) | uses the layout |
| 404 pages | **Inconsistent today:** some use the layout (invalid invite, no such account, no such category); others are plain text `Not found` (receipts, entries). |
| Unknown URL | **No 404 handler exists.** Express shows its plain "Cannot GET /xyz". |
| 500 "Something went wrong" | uses the layout |
| `/healthz`, `/receipts/:id` (file) | not screens. Leave alone. |

### B3. Routes the spec does not mention

`/wallets/:id/allowance`, `/investments/new` (form), `/accounts/:id`, `/categories/:id`, `/reminders/preview`, the unknown-URL page, the plain-text 404s. Plan covers them inside the phase of their parent module; the unknown-URL page needs a decision (section E, item 14).

## C. Gap analysis: design tokens and shared components

Everything today is one CSS string (`const css`) inside `src/views.ts` plus a handful of inline `style=` attributes (about 20 across `src/`). Effort: S under half a day, M about a day, L several days.

### C1. Tokens (spec section 2)

| Token | Today | Change needed | Effort |
|---|---|---|---|
| Brand navy / green | `#0B2A55` / `#6BBF59` hard-coded in many rules | Move to CSS variables. Same values. | S |
| Canvas | `#F9FAFB` | `#F6F7F9` | S |
| Text / secondary | `#1F2937` / `#6B7280` | `#5B6473` secondary (contrast 5.6:1 vs today 4.6:1) | S |
| Light grey text | `#9CA3AF` on white is used for `.stat small` and `.hint` | **Fails AA (2.5:1).** Replace with secondary text. | S |
| Border | `#E5E7EB` also used for **input borders** (1.24:1) | Keep for cards. Inputs need a stronger border (3:1 needed for controls). | S |
| Semantic colours | positive `#2F7D1F` (5.2:1), danger `#B91C1C` (6.5:1), no warning colour | Adopt `#217A35`, `#B91C1C`, `#925400` plus pale backgrounds | S |
| Typography | Inter self-hosted, weights 400/500/600/700. h1 20.8 px, h2 16.8 px, amount 25.6 px. **No tabular numerals anywhere.** | h1 22 to 24, h2 17 to 18, amounts 26 to 30, `font-variant-numeric: tabular-nums` on money | S |
| Spacing | Ad hoc rem values (.2 to 1.5rem) | 4 px scale variables used by new components only | M |
| Shape | cards 10 px, inputs/buttons 8 px | cards 12 to 16, controls 10 to 12 | S |
| Controls | Inputs are 16 px text (no iOS zoom). **Many buttons are about 41 px high; icon buttons (`.ib`, `a.icon`) are about 36 px.** Only reminder forms force 44 px. Focus ring is 3 px navy, offset 2. | 44 px minimum for every control. Focus ring per spec (2 px, offset). | M |
| Icons | Inline SVG set (about 50 icons), 20 px, `aria-hidden` | Already correct. Keep. Nav icons 24 px. | none |
| Elevation | Shadow on bottom nav, floating plus button and menu | Remove from nav and plus button. Menu keeps it (it is an overlay). | S |
| Wordmark | Inline colours, green `#6BBF59` on white is **2.3:1**. A brand test asserts the exact string. Same constant is used in emails. | Darker green treatment if approved (needs a test update and a separate web-only wordmark so emails do not change). | S |

### C2. Shared components (spec section 3)

| Component | Today | Gap | Effort |
|---|---|---|---|
| Header | One row: wordmark, family name chip, bell, avatar. 3 px green underline. Family name truncates at 45 vw (30 vw below 380 px). | Close to spec. Thinner underline, full name for assistive tech, new tokens. Header is shared by every page (see D, pilot isolation). | M |
| Bell and badge | Done, 99+ cap, zero badge hidden | Re-token only | S |
| Bottom nav | `position: sticky`, **not fixed**. Five tabs, 60 px high. Active = green top bar plus pale green fill on the whole cell. **No safe-area handling** (no `env(safe-area-inset-bottom)`, no `viewport-fit=cover`). | Navy active, subtle indicator, safe-area padding, reserve height. Verify behaviour on real iOS (cannot be done here). | M |
| Page title with action | `layout()` prints `<h1>` itself. Pages have no slot for an action. Eight pages use a **floating plus button** (Home, Entries, Wallets, Investments, Loans, Accounts, Categories, Reminders). | New optional `action` option on `layout()`, rendered beside the title. Remove each plus button as its page migrates. | M |
| List rows | Each row is its own `.card`. | Grouped list surface with separators, one component | M |
| Segmented tabs | `.seg` and `.seg.sm` exist | Fold into one component, 44 px targets, wrap at narrow widths | S |
| Form fields | Global `label`/`input` CSS. No optional markers, no help text slot, raw file input, no field-level error. Money fields use `inputmode="decimal"` already. | `field()` helper: label, optional mark, help, error. Styled file control. | L |
| Banners | `.ok` / `.err` paragraphs, no icon, **no `role` or `aria-live`** | Icon plus text, `role="status"` / `role="alert"`, warning variant | S |
| Empty states | Ad hoc `<p class="muted">` | One `empty()` helper that only shows permitted actions | S |
| Avatar menu | `<details>`; absolute position; **no max height, no scrolling, no Escape, no focus return**; section labels low contrast | Bounded height with inner scroll, grouped sections, contrast. Keep `<details>` as the no-JS fallback. | M |
| Chips | `.tag` variants | Restrain to a small set | S |
| Charts | Hand-made SVG donut and bars on Home (`src/charts.ts`) | Re-token only, fix legend overlap. **Do not change the maths.** | S |

## D. Proposed shared primitives and how to introduce them safely

### D1. Where they live

| What | Where | Why |
|---|---|---|
| Design tokens (CSS variables) and new component CSS | New file `src/ui_css.ts`, imported by `src/views.ts` | Keeps `views.ts` readable. No new dependency. |
| Helper functions (`pageHeader`, `seg`, `rowGroup`, `row`, `field`, `banner`, `empty`, `menu`) | New file `src/ui.ts`, re-exported from `src/views.ts` | Spec asks for helpers in `views.ts`; re-export satisfies that and screens still import from one place. |
| Old CSS | Stays untouched in `views.ts` until the last phase | Unmigrated screens must look identical. |

Both new files are plain TypeScript strings and functions. No dependency, no schema change, no new route.

### D2. Pilot isolation (the spec requires this)

1. Add CSS variables on `:root` in addition to the old CSS. Nothing uses them yet, so no screen changes.
2. New component CSS is written under a wrapper class `.ui2` (for example `.ui2 .row-group`). It cannot affect old markup.
3. `layout()` gets one optional last argument, `{ ui2: true, action: {...} }`. Without it the page is rendered exactly as today (old header, old nav, old banners). With it, the page gets `<body class="ui2">` and the new header, bottom nav, menu and banners.
4. Each migrated page passes `ui2: true`. Pilot pages are Reminders and Notifications only. Everything else keeps the old look.
5. In the **final cleanup phase** the flag and the old CSS are deleted in one reviewed change.
6. Tests that look at markup (`nav.test.ts`, `notifications.test.ts`, `reminder_screens.test.ts`) get presentation-string updates only. Business assertions are not weakened. A test is added that an unmigrated page still renders the old shell.

**Consequence the owner should know:** the header, bottom nav and avatar menu are shared by every page. The only safe way to show them in the new style on the pilot pages is to keep two versions for a while. That is the flag above. It is a deliberate, temporary duplication.

## E. Conflicts, doubts and items needing a decision

Verified against the code. Items marked **FLAG** would need a new route, data or business change and are **not planned** without approval.

| # | Spec says / assumes | What the app really does | Action |
|---|---|---|---|
| 1 | Express 5 and PostgreSQL 17 | Express `^5.3`, Postgres 17 in local Docker. Production Postgres version was not checked here. | None. Mention only. |
| 2 | Floating plus: "inspect before naming" for Wallets and Accounts | Wallets plus goes to `/add` (Add entry). Accounts plus goes to `/accounts/new`. Home, Entries, Wallets all point to `/add`. Members and Notifications have none. | Label them "Add entry" and "New account". Nothing invented. On Wallets, spec says prefer not to invent an action, so recommend keeping it labelled "Add entry". |
| 3 | Fixed bottom nav hides content | Nav is `sticky`, not `fixed`. The obscuring is mostly the fixed floating plus button (about 5.6 rem from bottom) over the last rows. No safe-area support. | Removing the plus buttons fixes most of it. Safe-area padding added. Real iPhone check needed. |
| 4 | Entries "void control" | It is a form button with an icon, label "Void entry", shown only with permission, with a browser `confirm()` dialog. | Keep the confirm dialog (existing semantics). Add visible text or at least a 44 px target. |
| 5 | Wallets "icon buttons" | Two owner-only icons: transfer icon goes to `/add?type=transfer&to=...` ("Give money"), pencil goes to `/wallets/:id/allowance`. A "Pay allowance" button appears only when due. | Real destinations confirmed. Plan gives them text labels. |
| 6 | Wallets: "Cash in hand, last count, gap" | Matches. Count form only for the wallet's own member. | None. |
| 7 | Summary "responsive charts only if present" | Summary page has **no charts** (they are on Home). | Plan does not add charts. |
| 8 | Add entry: five types "Expense, Income, Transfer, Invest, Loan"; Transfer shows same wallet in both | Types match. Transfer "To" defaults to the second account when one exists; same-account selection is checked on the server. Not verified in a browser here. | Verify in phase 3. **Do not change defaults or validation.** |
| 9 | Wordmark contrast | Confirmed: `#6BBF59` on white is 2.3:1. Large bold text needs 3:1, so it fails even as a logo-size heading. White text on the green `.badge` also fails. | Needs your choice of a darker green (for example about `#4C9A3F` gives 3.5:1). A brand test and emails are affected. Decision D3. |
| 10 | Notifications "Completed" tab renamed History, keep `tab=done` | Tab is `done`; rows are completed or cleared. Copy elsewhere says "under Completed" (flash messages). | Rename label and the flash copy only. Route and status values unchanged. |
| 11 | "Preserve latest-50 limit, disclose it" | Real: `limit 50`, ordered by action time. No pagination. | Add the words "Showing the latest 50". No logic change. |
| 12 | Members: "resend/deactivate/reactivate" | Only **invite** and **resend** exist. No deactivate or reactivate route. | **FLAG.** Plan covers only existing controls. Deactivate/reactivate would be a new feature. |
| 13 | Families: "rename via existing edit control, show only in edit mode" | Rename is an inline form today. Making it edit-mode only is a presentation change using `<details>`. | OK, no new route. |
| 14 | 403/404/500 pages | No global 404 handler; some 404s are plain text. | A branded "Page not found" for unknown URLs needs a catch-all handler. That is a small new route-level behaviour: **ask first** (decision D6). |
| 15 | Banners "accessible announcement" | No `role`/`aria-live` today. | Add in shared banner. Presentation only. |
| 16 | Home "reminders strip, no nested borders", legends not overlapping | Home reminders card uses nested `.stats` cards. Donut legend wraps. Counts independent of month already. | As specced. |
| 17 | Desktop two columns, forms 640 px, content 1120 px | `main` is capped at **680 px**, one column. Bottom nav and header are full width. | Real layout change. See decision D5. |
| 18 | Investment "not updated vs real zero" | Depends on whether the app stores "no valuation yet" distinctly. | Check in phase 5. If it needs new data: **FLAG**, not planned. |
| 19 | Investment/Loan forms "behave as specced" | Forms exist and use the shared styles. Loan form fields (direction, counterparty, total, already repaid, dates, note) not individually re-checked here. | Confirm in phases 5 and 6 before restyling. |
| 20 | Safari/iOS/Android | This Mac session has Chrome only. | Cannot be tested locally. See G. |

## F. Module-wise rollout

One thread per phase. Each phase ends with a stop for owner review. Each phase: baseline screenshots, change, regression, after screenshots, short report (changed, tested, skipped, deviations). No phase touches migrations, money logic, permissions or routes.

### Recommended order and why

Spec order, with one change: **move the avatar menu from the end into Phase 1**, because the menu lives inside the header which the pilot pages must show in the new style. Everything else follows the spec.

| Phase | Scope | Likely files | Acceptance checks | Tests |
|---|---|---|---|---|
| **1. Shared primitives and pilot: Reminders and Notifications** (largest phase; may be split into 1a primitives+header/nav/menu, 1b reminder screens) | Tokens, `ui.ts` helpers, `.ui2` CSS, new header/bell/bottom nav/avatar menu (flag-gated). Migrate `/reminders`, `/reminders/new`, edit, detail, sharing, archive, `/notifications` (History label, 50-limit wording). Remove the plus button on Reminders. | `src/views.ts`, new `src/ui.ts`, `src/ui_css.ts`, `src/reminder_screens.ts`, tests | Pilot pages in new style at 320 to 1280; **an unmigrated page is byte-identical to before**; bell/Home count parity; `tab=done` still works; reminders still never touch money tables | Existing 156 plus markup-string updates; new "old shell on unmigrated page" test; reminder hardening suite unchanged |
| **2. Home** | Greeting + Add entry, compact reminders strip, 2x2 metrics, chart legend fit, accounts list. Drop plus button. | `src/app.ts` (Home route), `src/charts.ts` (CSS only) | Same numbers as before (compare against baseline); month filter unchanged; reminders counts month-independent | `dashboard.test.ts`, money smoke test |
| **3. Entries and Add entry** | Grouped transaction rows, filters, named Void control, flash banner; Add entry type selector, amount-first layout, receipt control. | `src/entries.ts` | Void still confirms and restores balance; validation, remembered account, double-tap protection unchanged; Save/Cancel reachable with keyboard open (real device) | `ledger.test.ts`, money smoke test (expense then void restores balance; transfer nets zero) |
| **4. Wallets** | Wallet card sections, labelled actions, negative-balance banner. | `src/wallets.ts` | Balances, leakage, allowance idempotency unchanged; icon actions go to same destinations | `wallets.test.ts` |
| **5. Investments** | List, overview, detail, new form, danger-outline close. | `src/investments.ts` | Gain/loss maths unchanged; closed restrictions; no new data | `investments.test.ts` |
| **6. Loans** | List (You owe / Owed to you), new loan form helper text, detail. | `src/loans.ts` | Both directions shown, no netting, validation unchanged | `loans.test.ts` |
| **7. Profile** | Family profile vs personal profile grouping, read-only email. | `src/profile.ts` | Same fields, same validation | `profile.test.ts`, `profile_move.test.ts` |
| **8. Families, Members, Accounts, Categories** (may split into two threads) | Families list/rename; members list and invite; accounts list and per-account pages; categories grouped list and icon picker. Remove remaining plus buttons. | `src/families.ts`, `src/app.ts` | Owner-only visibility preserved; hide-not-delete preserved; limits and neutral messages unchanged | `families.test.ts`, `setup.test.ts`, `scoping.test.ts`, `invite_existing.test.ts` |
| **9. Summary** | Aligned amounts, grouped rows. No new charts. | `src/summary.ts` | Totals unchanged; transfers/investments/loans still separate | `summary.test.ts` |
| **10. Authentication and system states** | Login, signup, verify, forgot/reset, invite, welcome, 403/404/500. | `src/app.ts`, `src/signup.ts`, `src/profile.ts` | Neutral messages, token lifetimes, rate limits, redirects unchanged | `signup.test.ts`, `brand.test.ts` |
| **11. Cleanup** | Delete the flag and old CSS; update PRD/UI docs; final full-app screenshot sweep. | `src/views.ts` | Every screen on the new shell; no leftover old classes | Full suite, typecheck |

Phase order after 1 can change on your say-so. Phases 4 to 9 are independent of each other once phase 1 is merged.

## G. Test and evidence plan

| Item | Plan |
|---|---|
| Baseline | Before each phase: run `docker compose run --rm app npm test` and `npm run typecheck`; capture "before" screenshots of that module's screens in a throw-away database with synthetic data (never the owner's data). |
| Widths | 320, 360, 390, 414, 768, 1024, 1280 px, headless Chrome (reuse `docs/screenshots-reminders/shoot.mjs` approach). |
| Numeric overflow | Script measures `document.documentElement.scrollWidth - innerWidth` (must be 0) and every element's right edge, as in the reminders step. Also checks no text/amount is clipped and no two actions overlap. |
| Stress data | Long names (80 characters), amounts like ₹99,99,99,999.99, 11+ members, zero and negative balances, empty/populated/closed/voided/paused/archived states. |
| Last action reachable | Scroll to the bottom in a real viewport and check the last button's bounding box is above the bottom nav. |
| Accessibility | Keyboard-only walk-through, visible focus, 44 px target measurement, accessible names, heading order, contrast (computed, AA 4.5:1 text / 3:1 large and controls), 200% zoom reflow, reduced motion (there is no animation today). No-JS check by loading pages with scripting off. |
| Money smoke test | After money-touching phases: expense then void restores balance; transfer nets to zero; reports exclude transfers, investments, loans from spend. Existing tests already cover this and must stay green. |
| Regression | Full 156-test suite plus typecheck every phase; presentation assertions may be updated, business assertions may not be weakened. |
| Security | `scoping.test.ts` and reminder privacy tests stay green; no new route means no new surface. |
| Cannot be tested here | Real iPhone Safari (safe-area, keyboard overlap, `<details>` menu focus), real Android Chrome, Firefox, orientation changes. Headless Chrome emulation is reported as emulation, not proof. **You or a tester need to check the five main flows on a real iPhone and Android phone before the final phase is accepted.** |
| Deliverables per phase | Before/after captures at mobile and desktop, files changed, tests run with real results, skipped items, deviations. No push. |

## H. Decisions needed from the owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Adopt the compact premium direction and the 11-phase order (menu moved into phase 1) | Yes |
| D2 | Token sizes (22 to 24 px titles, 44 px targets, 12 to 16 px radius, canvas `#F6F7F9`, secondary `#5B6473`) | Yes |
| D3 | Wordmark: darken the green for web (about `#4C9A3F`, 3.5:1), keep email wordmark as is | Yes. Needs a brand test update. |
| D4 | Replace all eight floating plus buttons with labelled page-level actions | Yes |
| D5 | Desktop: widen content from 680 px to 1120 px with two-column dashboard, forms max 640 px | Yes, but only Home and Summary use two columns |
| D6 | Branded "Page not found" for unknown URLs (needs a catch-all handler) | Yes, small, but your call |
| D7 | Rename Completed tab to History, add "latest 50" wording, collapsible sharing list | Yes |
| D8 | Keep the temporary duplicate old/new shell (flag) until the cleanup phase | Yes |
| D9 | Items flagged and **not** planned: Members deactivate/reactivate, investment "not updated" state if it needs new data, any new route or business change | Leave out unless you ask |
| D10 | Who tests on real iPhone and Android, and when | You or a tester, before phase 11 |
| D11 | `CLAUDE.md` section 7 (already added on this branch) and merging this docs branch | Approve text, then merge when ready |

Nothing in this plan changes functionality, business logic, financial calculations, the database, security or permissions.

## I. Phase 1 result (branch `ui-phase-1`, not pushed)

- New files `src/ui_css.ts` (tokens + `.ui2` styles) and `src/ui.ts` (`seg`, `banner`, `empty`, `field`, `group`, `chip`), re-exported from `src/views.ts`. `layout()` takes an optional last argument `{ action, back, form }`; without it a page is byte-identical to before (checked on 16 screens). The new CSS is only sent on pages that opt in.
- Migrated: Reminders list, new, edit, detail, sharing, archive confirm, 403/404 pages, Notifications (tab label is now History, `tab=done` unchanged, "latest 50" wording). Floating plus removed on Reminders only.
- Decisions applied as recommended: D1 to D5, D7, D8. D6 (404 page) belongs to a later phase. D3: darker green wordmark on new-look pages only; emails and old pages unchanged.
- Evidence: `docs/screenshots-ui-phase-1/` (before/after, measurements in `after-report.json`).

## J. Phase 2 result (branch `ui-phase-2`, not pushed)

- Home `/` rebuilt on the phase 1 primitives: greeting plus labelled Add entry, compact reminders strip (above the month), month selector (with a Show button when scripts are off), 2x2 metrics (stacked when an amount is very long), existing charts, category bars and accounts in the same order. Floating plus removed from Home. Two columns from 900 px, content width 1120 px.
- Figures unchanged: compared on the same synthetic data, every amount on Home is identical for owner, member, view-only, empty family and an old month. Only difference: in a month with no entries the donut and its three "₹0.00 0%" legend rows are replaced by "No entries in this month."
- Fixed on the way: the old Home overflowed sideways at 320 to 414 px with very large amounts (31 to 36 px); now 0.
- New test `test/home.test.ts` (3 tests). Evidence in `docs/screenshots-ui-phase-2/`.

## K. Phase 3 result (branch `ui-phase-3`, not pushed)

- Entries `/entries`: title with Add entry, compact month and account filters (Show button without JS), one grouped list with category icon, signed amount, wrapping details, a named "Void entry" button (44 px, same confirm dialog, same permission rule), Receipt link, "Voided" label. Two empty states: "No entries this month." and "No entries match this filter".
- Add entry `/add`: five-type selector, amount first with a rupee sign, shared form fields with optional marks and help, styled receipt control with the 2 MB hint, Save and Cancel in the page flow. Floating plus removed from Entries.
- Not changed: validation, amount parsing, remembered account, double-tap protection, receipt checks, void and balance rules, transfer defaults, redirect-with-message on errors (typed values are still not kept after an error, as before).
- New test `test/entries_screens.test.ts` (3 tests): expense, void restores balance, double tap saves once, transfer nets zero, who sees Void, empty states. Evidence in `docs/screenshots-ui-phase-3/`.

## L. Phase 4 result (branch `ui-phase-4`, not pushed)

- Wallets `/wallets`: one card per wallet with name, "(you)" marker and balance first, Given/Logged/Returned beneath, the overspent warning directly under, then a Cash in hand section (last count, leakage or match, count form on your own wallet with "A count does not change your balance") and, for the owner, a Monthly allowance section with labelled buttons: Pay (only when due), Give money, Edit or Set allowance. Same destinations as the old icons. Floating plus replaced by an Add entry button.
- Allowance edit page uses the shared form fields with a back link.
- Unchanged: all figures (compared on the same synthetic data for owner, member, overspent and empty wallets), count, leakage, allowance rules and one-tap-pays-once, member visibility.
- New test `test/wallets_screens.test.ts` (3 tests). Evidence in `docs/screenshots-ui-phase-4/`.

## M. Phase 5 result (branch `ui-phase-5`, not pushed)

- Investments list `/investments`: summary card (Current value, Invested, Gain or loss), one grouped list with name, current value, kind, invested, gain or loss in green/red, and "Closed" / "Value not updated" labels. Labelled New investment button replaces the floating plus; empty state with the same action.
- Detail `/investments/:id`: kind and status labels, current value with its date, Invested / Taken out / Gain or loss rows, labelled Put in (only while active) and Take out buttons (only for people who may add entries), Update current value form, Value history, Money in and out, and a separated Mark as closed / Reopen area. New investment form uses the shared form fields with a back link.
- Unchanged: all figures (compared on the same synthetic data for 8 investment pages: list, member list, empty list, LIC, FD, loss SIP, closed gold, member detail), valuation and gain rules, permissions. 404 plain-text pages left for phase 10.
- New test `test/investments_screens.test.ts`. Evidence in `docs/screenshots-ui-phase-5/`. All other old-look pages are identical to before (only a live account balance differed, from synthetic test data, not markup).

## N. Phase 6 result (branch `ui-phase-6`, not pushed)

- Loans list `/loans`: summary card (You still owe, Still owed to you), one grouped list with name, remaining, direction and end date, loan total, and Overdue / Fully repaid / Closed labels. Labelled New loan button replaces the floating plus; empty state with the same action.
- Detail `/loans/:id`: direction and status labels, dates and note, Remaining as the main figure (red when overdue), Total and Paid so far rows (long labels now wrap instead of hiding the amount), overdue warning banner, labelled Loan received / Given out and Repayment buttons (only while active and only for people who may add entries), Money in and out list, and a separated Mark as closed / Reopen area. New loan form uses the shared form fields with optional marks and a back link.
- Shared CSS: the key-value rows (`.kv`) now let a long label wrap and keep the amount visible (also applies to Investments detail).
- Unchanged: all figures (compared on the same synthetic data for 8 loan pages: list, member list, empty list, taken, given, overdue with a very long lender name and a 25 crore total, closed, new), repayment and remaining maths, permissions. 404 plain-text page left for phase 10.
- New test `test/loans_screens.test.ts` (2 tests). Evidence in `docs/screenshots-ui-phase-6/`. Other old-look pages (accounts, categories, families, members, profile and their new-forms) are identical to before; the Summary page differs only by amounts because the synthetic data now has extra loans.

## O. Phase 7 result (branch `ui-phase-7`, not pushed)

- Profile `/profile`: two grouped sections. The family name heading holds First name ("Shown to this family only"); Personal details holds Phone number and Date of birth (both marked optional, "the same in all your families" said once under each) and Email. Email is shown as a read-only grey field with "Your sign-in email. It cannot be changed here." (it was a disabled-looking input before). Save is a normal labelled button.
- Unchanged: fields, names, validation messages, what is saved where (name per family, phone and date of birth per person), no email change. Forgot and reset password pages left for phase 10.
- Shared CSS: read-only inputs get a grey look under `.ui2`.
- New test `test/profile_screen.test.ts`: values shown, email read-only and not submitted, save, bad date saves nothing. Evidence in `docs/screenshots-ui-phase-7/`. Other old-look pages identical to before (Summary differs only by amounts from the extra synthetic loans).

## P. Phase 8 result (branch `ui-phase-8`, not pushed)

- **Families** `/families`: Create a family (opens in place, works without scripts), then one grouped list: name, Owner/Member, a Current label, a text "Rename family" (owner) or "Leave this family" (member) section on the current family, and a named Switch button on the others. Same forms and rules (owner rename, owner cannot leave).
- **Members** `/members`: one grouped list with name, Owner and Active / Invite pending labels, email wrapping safely, "Resend invite" button on pending members. Invite form on shared fields (name, email, one labelled access choice per bank or cash account), then the existing explanation of existing-login versus new-login and the automatic wallet. No deactivate or reactivate was added, because the app has none.
- **Accounts** `/accounts`: grouped as Bank accounts, Cash and Member wallets with balance and a Closed label, New account button. New account and account detail use shared fields (name, opening balance with "Can be negative"), per-member access, and a separated Close or Reopen. Wallets still open a read-only page.
- **Categories** `/categories`: Income, Expense, Investment, Loan sections, compact rows with icon, name, a Hidden label and named Edit and Hide/Show buttons (44 px) instead of the pencil and eye icons. New and edit forms on shared fields. Hide-not-delete and uniqueness unchanged.
- **Icon picker** (new look only): the radio buttons were hidden with display:none, so keyboard users could not reach them. They are now visually hidden but focusable, with a visible focus ring, 44 px targets, a stronger selected border and accessible names.
- Floating plus removed on Accounts and Categories. 403 and 404 pages are left for phase 10.
- Unchanged: all amounts, form fields and destinations (compared page by page: amounts, form actions and field names identical on all 14 captured pages), owner-only access, limits and messages.
- New test `test/admin_screens.test.ts` (3 tests). Evidence in `docs/screenshots-ui-phase-8/`.

## Q. Phase 9 result (branch `ui-phase-9`, not pushed)

- Summary `/summary`: month selector in the same form as Home (Show button without scripts), a grouped overview (Income, Expenses, Savings) with right-aligned amounts, a separate "Not expenses" group (Investment net, Loan money in, Loan money out) with the open-loan sentence under it, and By category / By member / By account sections using the existing bars. Section names, order and wording are unchanged. No new charts.
- Unchanged: all totals and splits (every amount and every bar width compared for owner, member without access, view-only, empty family and an empty month: identical), transfers/investments/loans kept out of spend, month fallback for a bad month.
- No new CSS: only phase 1 to 8 primitives. New test `test/summary_screen.test.ts` (2 tests). Evidence in `docs/screenshots-ui-phase-9/`.

## R. Phase 10 result (branch `ui-phase-10`, not pushed)

- Migrated to the new look, with no app navigation shown when logged out (as before): Log in, Sign up, Forgot password, Choose a password (sign-up link), Set your password (invite), Choose a new password (reset link), Welcome / create family. Shared fields with visible labels and help ("At least 8 characters"), one full-width primary button, 44 px text links (Forgot password, Sign up, Back to log in). Error and success messages use the shared banner (alert role for errors).
- System pages: Not allowed (403), invalid invite, no such account / category / loan / investment / wallet (404) and the 500 page now show a short sentence and a button back (Go to Home, All loans, and so on) instead of bare text.
- **Decision D6 applied:** a branded "Page not found" page for unknown URLs (a small catch-all handler after all routes, before the error handler) replaces Express's plain "Cannot GET". Status stays 404.
- Unchanged: field names, autocomplete attributes, wording of the neutral messages, token lifetimes, rate limits, redirects and status codes (compared on 16 pages). I did not add autofocus to these forms, so a phone keyboard does not open over the page.
- Left as is: the receipt image 404 (a file endpoint, plain text) and the sign-in and invite emails.
- Presentation-only test change: `brand.test.ts` now checks the web wordmark markup (darker green, D3). New test `test/auth_system_screens.test.ts` (2 tests: sign-in fields and error banner, unknown URL / 403 / 404 / 500 pages with their statuses). Evidence in `docs/screenshots-ui-phase-10/`.

## S. Phase 11 result (branch `ui-phase-11`, not pushed)

- **Flag removed:** `layout()` has one shell now. The old header, old menu and old bottom bar branch is gone; every page, including logged-out and error pages, gets the new shell (skip link, labelled nav, banner roles). The optional `ui2` argument is only the per-page options (`action`, `back`, `form`, `wide`) and defaults to none. All 109 captured screens, including every sign-in and error page, render as the new shell.
- **Old CSS removed:** 42 rules whose classes no screen uses any more (old stat tiles, `.card`, floating plus, icon buttons, `.tool` row and similar) were deleted from the base stylesheet, plus the old `a.cancel` / `{}` workaround between the two sheets. The rest of the base stylesheet is still needed (page frame, forms, header, menu, reminder and chart pieces the new rules build on).
- **Kept on purpose:** the `.ui2` prefix on the new rules and the body class `ui2`. Removing the prefix means re-checking every rule's priority against the remaining base rules for no visible gain; it is a safe later tidy-up. One base button rule (`main form button:not(.link):not(.ib)`) looked unused but still applies, so it stays (the comparison below caught this).
- **Proof the cleanup changed nothing visible:** the same live pages were shown with the stylesheet before cleanup and after cleanup (same data, same session, 109 screens at 390 px): 100 are pixel-identical; 9 differ by 1 to 80 pixels out of about 300,000 (anti-aliasing, no size or layout change). Final sweep of all 109 screens at 320, 768 and 1280 px (327 captures): no sideways overflow, no low-contrast text, no touch target under 44 px, last action always above the bottom bar, no clipped tab labels.
- Tests: 178 pass, typecheck clean. `nav.test.ts` presentation checks updated (the old/new switch test became a one-shell test).
- Not covered (needs a person): real iPhone Safari and Android Chrome (keyboard, safe areas, menu focus), the five main flows on a real phone, keyboard and screen-reader walk-through with real tools, 200% browser zoom. Headless Chrome emulation is not proof of these.
- Evidence: `docs/screenshots-ui-phase-11/` (all screens at 390 px, measurement report for 320/768/1280).
