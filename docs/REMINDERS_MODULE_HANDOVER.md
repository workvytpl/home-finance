# REMINDERS_MODULE_HANDOVER.md

VeeduPay: Recurring Reminders and Notification Centre. Self-contained report for an independent reviewer. Written 03/12/2026 on branch `reminders-4` (builds on `reminders-1`, `reminders-2`, `reminders-3`). The reviewer should compare this against the original specification (sections 1 to 22 of the owner's request). Test numbers below are from real runs on this machine; anything not run is said so.

---

## A. Executive Summary

**What was built.** A standalone Reminders module inside VeeduPay: Reminder Management (`/reminders`: list, create, edit, details, sharing, pause, resume, archive) and a Notification Centre (`/notifications`: Overdue, Upcoming, Completed) with a header bell and badge and a Home "Reminders" card. It is notification-only: it never creates an expense, income, transfer or ledger entry and never touches balances. Stack unchanged (TypeScript, Node 24, Express 5, PostgreSQL 17, plain SQL, server-rendered HTML, no new dependency, no scheduler).

**Implementation status.** All 33 acceptance criteria REM-01 to REM-33 are Implemented (matrix in B). Three behaviours differ from the literal wording of the spec and are listed as deviations in G (weekly, half-yearly and yearly ask for a first due date instead of weekday / month / year fields; the compact tab height; cleared history limited to 50).

**Test status.** `docker compose run --rm app npm test`: **156 tests, 156 passed, 0 failed, 0 skipped** (142 existing before this step, 14 added in step 4). `docker compose run --rm app npm run typecheck`: clean (no errors). Browser checks (real Chrome, headless) at 320, 360 and 1280 px: no horizontal scroll, header on one row, on 84 page captures. Live preview script, field switching, keyboard focus, no-JavaScript fallback and double tap checked in a real browser: all pass.

**This step (step 4) changed.**
1. Bugs found and fixed (4): reusing another member's `client_id` crashed with HTTP 500 (now a polite message); editing a reminder whose first date is over 12 months old showed a false "at most 12 months" preview error; out-of-order live-preview answers could show a stale summary; a Monthly form with day or month empty said "Enter the first due date" (now says what is missing).
2. UI/UX rework after the owner's feedback that it "does not look good", covering all screens: compact tabs, one-line rows, red "N days overdue" chip, small "Manage reminders ›" link, compact Edit / Sharing / Pause action row, separate red Archive button, key-value rows on Details, lighter chips, visible focus ring, 44 px fields and action buttons, permission pickers shown only for ticked members.
3. 14 new tests, documentation updates, this report, screenshots.

**Outstanding issues (honest list).** Not tested on a real phone, Safari or iOS keyboard (Chrome only). Some low-contrast text exists outside this module (wordmark "Pay", menu section labels, small hints). No favicon (browser request answered 404). Full list in G.

---

## B. Functional Implementation Matrix

Test files: `R` = `test/reminders.test.ts`, `S` = `test/reminder_screens.test.ts`, `N` = `test/notifications.test.ts`, `H` = `test/reminders_hardening.test.ts` (new in step 4), `C` = `test/recurrence.test.ts` (cases are numbered as in `docs/REMINDERS_PLAN.md` 8.1), `SC` = `test/scoping.test.ts`, `NAV` = `test/nav.test.ts`. "Browser" = the real Chrome scripts in `docs/screenshots-reminders/` (`shoot.mjs`, `interact.mjs`).

| ID | Requirement | Status | Implementation details | Test evidence |
|---|---|---|---|---|
| REM-01 | One-time reminder without amount | Implemented | `frequency = once`, `amount_paise` null, one occurrence | R "one-time reminder with no amount, and input checks"; C case 19; H "REM-02/03/…" |
| REM-02 | Weekly reminder for a weekday | Implemented | Weekly = every 1 week from the first due date; the form shows "Every Monday" from that date | C cases 12, 13, 14; H stored dates 07/12/2026 to 25/01/2027 (all Mondays); Browser preview "Every Monday, starting 07/12/2026" |
| REM-03 | Monthly on a selected day | Implemented | Form: day 1 to 31 and starting month | S "every frequency can be created, monthly by day and month"; H monthly on the 2nd, 7 dates; Browser |
| REM-04 | Monthly on the 31st | Implemented | Dates counted from the first date with `min(day, last day of month)` | C cases 1 to 5; H spec example 31/01, 28/02, 31/03, 30/04, 31/05/2027; H "opening the app every week for 18 months gives exactly the same dates as opening it once" |
| REM-05 | Quarterly and half-yearly | Implemented | Presets 3 and 6 months | C cases 6 to 9; H quarterly from 05/03, half-yearly 10 March and 10 September |
| REM-06 | Yearly by month and date | Implemented (see G1) | 12-month preset from a first due date | C cases 10, 11; H yearly 1 March (2026 to 2028) |
| REM-07 | Custom interval | Implemented | Every 1 to 365 days, weeks, months or years | C cases 15 to 18; H custom 10 days, 2 weeks, 2 months from the 31st, 3 years from 29/02; R rejects 0 and 366 |
| REM-08 | Stop after end date | Implemented | End date inclusive; generation stops | C cases 20, 21; R "end date: nothing is generated after it"; H end 30/04 and 29/04 stored dates |
| REM-09 | Private reminders inaccessible to others | Implemented | One visibility test in module SQL; owner has no special access; others get 404 | R "private: nobody else, the owner included…"; N "private reminders stay private in the Centre, the bell and Home, even from the owner"; S "permissions on every action"; H "a member who leaves…" |
| REM-10 | Share with selected members | Implemented | `reminder_members` rows, active members only | R "selected people: exactly those and the creator…"; H hostile member ids refused |
| REM-11 | Share with all | Implemented | Setting `share_scope = all` (new members get later items only) | R (same test, new member of "all" gets only later items) |
| REM-12 | View Only cannot edit | Implemented | Server check, 403 | R "permissions: View only cannot change…"; S "permissions on every action"; S "a direct service call and the screens agree" |
| REM-13 | View & Edit can edit permitted details | Implemented | Edit, pause, resume, archive; not sharing | R permissions test; S "edit: name and amount at once, a new schedule from tomorrow, sharing only by the creator"; H "when the creator leaves…" (Ben edits and pauses) |
| REM-14 | Independent notifications | Implemented | One `reminder_notifications` row per person per occurrence | R "each person has their own notification…"; H "two people act at the same moment on their own copies" |
| REM-15 | One member's completion does not affect another | Implemented | Guarded update on the caller's own row | N "each person is independent…"; R (same); H concurrent test |
| REM-16 | Clear is not Completed | Implemented | Status `cleared`, separate label and colour | N "each person is independent… never Cleared"; R |
| REM-17 | Undo restores the right status | Implemented | Back to pending; Overdue or Upcoming by today; hidden until it enters the window | N "undo lands by date: overdue, upcoming, or hidden until it enters the window"; R (2 undone log rows) |
| REM-18 | Several overdue items independently actionable | Implemented | One occurrence per date | N "Overdue: oldest first…"; R "missed occurrences come back…" |
| REM-19 | Weekly dates all in the upcoming window | Implemented | Window is today to today + 15 | C cases 13, 14, 24; N "Overdue: oldest first with days overdue; Upcoming: soonest first, Due today, every weekly date" |
| REM-20 | Dashboard counts match | Implemented | One shared count query | N "bell, Home card and Centre always show the same numbers, and the Home month filter does not change them" |
| REM-21 | Bell count matches Centre | Implemented | Same query; label "Notifications, N pending"; 99+ cap | N (same) and "the bell: 99+ cap…" |
| REM-22 | Pause prevents new occurrences | Implemented | Future dates hidden (`skipped_at`), nothing generated while paused | R "pause hides future dates and keeps overdue…"; H "12 parallel top-ups… plus a pause" |
| REM-23 | Resume keeps the original schedule | Implemented | Cursor moves to yesterday; paused days never back-filled | R (same test: next dates are the original Mondays) |
| REM-24 | Archive stops future, keeps history | Implemented | Final; overdue stays actionable; shown under Archived | R (same test); S "lifecycle: pause, resume, archive needs confirmation and is final" |
| REM-25 | Duplicate submissions create no duplicates | Implemented | `client_id` unique, `unique (reminder_id, due_date)`, `unique (occurrence_id, member_id)`, row lock, guarded updates | R "parallel top-ups and a double tap on Save…"; S "create: … double tap makes one"; N "double tap: two parallel Completes…" and "long inactivity… parallel first visits"; H 3 concurrency tests (12 parallel top-ups + pause; 10 parallel taps; sharing change during top-up) and "reusing someone else's client id"; Browser double click acts once |
| REM-26 | Cross-family access rejected | Implemented | Forced RLS on 5 tables, 404 | SC schema test (all 5 tables locked), "reminders of another family answer not found…", two-family read/write test, guess-the-id test; S permissions test (other family) |
| REM-27 | Unauthorized same-family access rejected | Implemented | 404 private / 403 not allowed / 404 other's notification | S "permissions on every action"; N "only your own notification can be changed…"; H "forms with foreign, inactive or malformed member ids…", "odd ids and actions on every reminder route…", member-leaves tests |
| REM-28 | Switching families updates reminders and counts | Implemented | Family comes from the session | N "same login in two families: switching changes the bell, Home and Centre" |
| REM-29 | No effect on financial balances or reports | Implemented | No ledger import; code scan; snapshots | R "reminders never change money…"; S "reminder screens never write money tables"; N "reminder pages and actions leave every money table untouched"; H "no table outside the reminder tables changes" (snapshots every public table except reminder tables, sessions, users, email_log, migrations) |
| REM-30 | Mobile and desktop | Implemented (Chrome only, see G) | Cards not tables, no horizontal scroll, 44 px fields and action buttons | Browser: 84 captures at 320, 360, 1280: overflow 0 px on all, header on one row on all, no element past the right edge; `docs/screenshots-reminders/after/measurements.json`. Not run on a real phone or Safari |
| REM-31 | Leap years and short months | Implemented | Real calendar arithmetic on y/m/d numbers | C cases 2, 4, 5, 9, 11, 18; H 29/02/2028 monthly, yearly 29/02 to 29/02/2032, 3-year 29/02 |
| REM-32 | Missed occurrences recovered after inactivity | Implemented | Cursor-based top-up on any page request | R "missed occurrences come back: weekly from 05/01/2026, nobody opens the app until 01/07/2026"; N "long inactivity: the next page, any page, brings back every missed date…"; H "opening the app every week for 18 months…" |
| REM-33 | Existing modules still work | Implemented | No change to ledger, wallets, loans, investments, summary | Full suite: 142 earlier tests plus 14, all 156 pass; NAV test (bottom bar unchanged); typecheck clean. Only existing test edits: wording/markup of the Centre in N (list below) |

Existing tests edited in step 4 (markup only, no rule changed): in `test/notifications.test.ts` the "Manage reminders ›" link pattern, "N days overdue" chip text, the Completed/Cleared chip class (`tag sm lt` / `tag sm g`).

### Other spec items outside REM-01 to 33 (checked in step 4)

| Spec item | Status | Evidence |
|---|---|---|
| 4.1 expected amount optional, integer paise, INR format | Implemented | S "create: saved with amount in rupees…"; limit 1e13 paise in the table |
| 4.3 Asia/Kolkata, DD/MM/YYYY | Implemented | C cases 22, 23; no SQL `current_date` |
| 4.4 only active members selectable | Implemented | H hostile member ids |
| 5.3 archive confirmation | Implemented | S lifecycle test; screenshot `archive-confirm-*` |
| 6 list, filters, details, empty states, Private/Shared indicator, next due | Implemented | S; screenshots `list-*`, `detail-*` |
| 7.3 Completed history shows other people's completion but not their Cleared | Implemented | N "each person is independent…" |
| 10 Home card above the month filter, clickable counts | Implemented | N bell/Home test; screenshots `home-card-*` |
| 11.5 accessible labels, keyboard, visible focus, protection from double submit | Implemented | Browser keyboard check (focus ring on every field; date fields show the browser's own ring on the picker button); `main` buttons lock after the first tap (N double tap) |
| 14 no raw `pg` outside allowed files | Implemented | SC "code check: only the database file and the server start-up file touch the raw database driver" |
| 16 decisions 1 to 10 | Implemented as approved in `docs/REMINDERS_PLAN.md` section 7 | R, S, N, H (leave/return, creator leaves, backdating 12 months, sharing changes, edit from tomorrow) |
| 19 out of scope | Respected | No email, push, SMS, WhatsApp, PWA, ledger link, or dependency added |

---

## C. Screens and UI/UX

Screenshots are real captures from headless Chrome against a seeded throw-away database (`hms_shots`, never the owner's `hms` data), taken at 320, 360 and 1280 px width. "After" = final state in `docs/screenshots-reminders/after/<name>-<width>.png`. "Before" = the step-3 state for the screens the owner complained about, in `docs/screenshots-reminders/before/`. Seeded data included an 80-character reminder name, a reminder shared with 11 people, paused, archived and ended reminders, 31 overdue items, and a login with no data for empty states.

### What the owner reported ("not looks good") and what changed

| Problem | Fix |
|---|---|
| Big Active/Paused/Archived and Overdue/Upcoming/Completed tab buttons | Compact tabs (`.seg.sm`, 40 px tall, smaller text) on both screens |
| "Overdue · 2 days overdue" repeats the word | Chip now says "2 days overdue" (red); upcoming says "Due today" or "In 5 days" (navy) |
| "Manage Reminders" floated alone like a heading | Small "Manage reminders ›" link on one line with a short hint ("Clear only hides it for you.") |
| Long explanation text | One short line |
| List cards heavy (Private + Active chips, long sentence) | Name and amount on one row, one muted line "Monthly · Next due 01/01/2027", one small chip (Private grey, Shared navy); "Active" is implied and not shown; Paused, Archived, Ended shown as grey chips |
| No obvious add button | Round green "+" button kept (same pattern as Wallets, Loans, Investments); empty state also has a "New reminder" button |
| Details: "Repeats" value dropped under its label | All rows are label left / value right (key-value rows, divided) |
| Details: "Private" box wasted a card | Merged into one row ("Private: Only you") |
| Details: overdue date in plain grey | Recent dates show red Overdue, navy Due today / Upcoming, green Completed, grey Cleared |
| Four stacked full-width buttons | One row of Edit, Sharing, Pause (Resume) with icons; Archive is a separate red-outlined button at the bottom |

Other fixes from the review: visible focus ring on links, buttons, fields and the menu; form fields and selects 44 px high; radios and checkboxes use the brand navy; the per-member permission picker appears only after ticking the member; Notification Centre buttons are 44 px with a wider "Mark as completed".

### Screens

| Screen | What it shows | Screenshots (after) |
|---|---|---|
| Reminder Management (`/reminders`) | Compact tabs; cards; empty state "Create your first reminder."; Paused/Archived filters; "+" button | `after/list-populated-360.png`, `-320`, `-1280`; `list-paused-*`; `list-archived-*`; `list-empty-*` (before: `before/list-populated-*`) |
| Create Reminder (`/reminders/new`) | Progressive fields by frequency; live sentence and next 5 dates; "This will create N overdue items"; Private / All / Selected with permissions; Save protected against double tap | `new-default-*`, `new-monthly-*`, `new-custom-*`, `new-selected-*`; validation error with typed values kept: `new-error-*` |
| Edit Reminder | Same form pre-filled; note that schedule changes apply from tomorrow | `edit-*` |
| Reminder Details | Key-value card; shared-with list with View only / View and edit; recent dates with status chips; action row; archive button | `detail-private-*`, `detail-viewonly-*` (no edit buttons), `detail-shared-many-*` (11 people), `detail-paused-*`, `detail-archived-*` (before: `before/detail-*`) |
| Sharing | Who can see it, per-member permission; note on what happens to old items | `sharing-*` |
| Archive confirmation | Explains it affects everyone and cannot be undone | `archive-confirm-*` |
| Not allowed / not found | Plain pages with a way back | `forbidden-*`, `notfound-*` |
| Notification Centre: Overdue | Oldest first, red "N days overdue", Mark as completed / Clear, "Asha marked this as completed on…" for shared items | `centre-overdue-*` (before: `before/centre-overdue-*`); empty: `centre-empty-overdue-*` |
| Notification Centre: Upcoming | Soonest first, "Due today" / "In N days", every weekly date | `centre-upcoming-*`; empty: `centre-empty-upcoming-*` |
| Completed and Cleared history | Green Completed, grey Cleared, date and time, Undo | `centre-done-*`; empty: `centre-empty-done-*` |
| Home summary | "Reminders" card with Overdue and Next 15 days, both link to the Centre; not affected by the month filter | `home-card-*`, `home-card-empty-*` |
| Header bell and menu | Bell before the avatar with badge; "Reminders" in the avatar menu | visible in every capture; `menu-open-*` |

### UI/UX test results (all run in real Chrome)

| Check | Result |
|---|---|
| Horizontal overflow at 320 / 360 / 1280 on 84 captures | 0 px on all |
| Header (logo, family pill, bell, avatar) on one row, inside the screen | Yes on all, including a 38-character family name |
| Any element extending past the right edge | None |
| Touch targets | Fields, selects, action buttons and bell 44 px or more. Tabs are 40 px (deliberately compact, see G). Checkboxes and radios are 22 px but sit in a 44 px tall row that is part of the label. Avatar button 38 px (existing) |
| Create form live preview | PASS: fields switch correctly for all 7 frequencies; label changes to "Date" for one-time; sentence and dates correct for monthly 31st, weekly, custom, yearly with end date; overdue warning; 12-month error; empty date prompt; stale responses are ignored |
| Sharing controls | PASS: All shows one permission select; Selected shows the member list; Private shows neither |
| Save from the browser | PASS: monthly 31st, amount 1,250.50, selected member with View and edit saved and shown on Details |
| Keyboard focus | PASS: every field shows a focus ring when tabbed (date fields show the browser's ring on the calendar button) |
| JavaScript disabled | PASS: all fields visible and the form saves |
| Double tap on Mark as completed | PASS: acts once |
| Long names and many members | 80-character name wraps (no overflow); 11 shared members listed neatly |
| Contrast (computed, WCAG AA 4.5:1 for text) | All reminder text passes. Fails found only in existing shared parts: wordmark "Pay" (2.28), avatar-menu section labels "FAMILY" / "ADMIN" (2.54), small grey hints on Home (2.54). Not changed (not part of this module) |
| Not checked | Real phone, Safari, iOS or Android keyboards, screen reader, browser zoom to 200 percent |

---

## D. User Workflows (as implemented)

1. **Create a private reminder.** Avatar menu → Reminders → "+" → name, optional amount, how often, dates, "Private (only me)" → check the summary and next dates → Save. The reminder opens on its Details page; its first dates (including any overdue ones) are created at once.
2. **Create a shared reminder.** Same form, choose "All family members" (one permission for everybody) or "Selected members" and tick people, each with View only or View and edit. Only active members are listed. The creator always keeps access.
3. **Assign or change permissions.** Details → Sharing (creator only). New people get dates due today or later; removed people lose unactioned dates due today or later but keep their overdue items and history.
4. **Complete a notification.** Bell or Home card → Overdue or Upcoming → "Mark as completed". Only that person's copy moves to Completed with the time. Others see "Asha marked this as completed on 03/12/2026 16:55". No money moves.
5. **Clear a notification.** "Clear" hides only the person's own copy; it appears under Completed labelled "Cleared" and is never shown to others.
6. **Undo.** Completed tab → Undo. The item returns to Overdue or Upcoming by today's date, or stays hidden until it enters the 15-day window. Every action is kept in an insert-only log.
7. **Pause and resume.** Details → Pause (creator or View and edit). Future dates are hidden for everybody; overdue items stay. Resume continues the original schedule; paused days are never back-filled.
8. **Archive.** Details → "Archive this reminder" → confirmation page ("stops this reminder for everyone… cannot be undone") → Archive. History and overdue items stay; it is listed under the Archived filter.
9. **Missed recurring occurrences.** Each date is its own item. If nobody opens the app for months, the first page opened afterwards creates every missed date as Overdue. Completing an old date never completes newer ones; nothing expires silently.
10. **Edit.** Name and amount change at once. A new schedule applies from tomorrow; today and earlier dates stay.

---

## E. Technical Implementation

### Architecture summary
Same pattern as other modules: `registerReminders(app, ctx)` in `src/reminder_screens.ts` (screens and routes) over `src/reminders.ts` (rules and SQL) and `src/recurrence.ts` (pure date maths). Family comes only from the session; the family-scoped database handle applies forced row-level security. Browser JavaScript is two small inline scripts (live preview and field switching; button lock after the first tap).

### New and modified files
| File | Change |
|---|---|
| `migrations/014_reminders.sql` | New: 5 tables |
| `src/recurrence.ts` | New: engine (due dates, window, parse, describe) |
| `src/reminders.ts` | New: permissions, generation, top-up, actions, counts. Step 4: polite error for a reused `client_id` |
| `src/reminder_screens.ts` | New: all screens. Step 4: UI rework, stale-preview fix, monthly message, edit-mode preview |
| `src/views.ts` | Bell, menu link, CSS, three icons (pause, play, archive). Step 4: compact tabs, rows, focus ring, field heights |
| `src/app.ts`, `src/people.ts` | Register module, bell counts on login check, Home card; `today()` export |
| `test/recurrence.test.ts`, `reminders.test.ts`, `reminder_screens.test.ts`, `notifications.test.ts` | New |
| `test/reminders_hardening.test.ts` | New in step 4 (14 tests) |
| `test/scoping.test.ts`, `test/nav.test.ts` | Extended: 5 tables in `TABLES`, two-family reminder tests, menu link |
| `docs/PRD.md`, `DATA_MODEL.md`, `PROJECT_HANDOVER.md`, `REMINDERS_PLAN.md`, this file, `docs/screenshots-reminders/` | Documentation and screenshots |

### Routes
`GET /reminders`, `GET /reminders/new`, `GET /reminders/preview`, `POST /reminders`, `GET /reminders/:id`, `GET|POST /reminders/:id/edit`, `GET|POST /reminders/:id/sharing`, `GET /reminders/:id/archive`, `POST /reminders/:id/status` (pause, resume, archive), `GET /notifications` (`?tab=` overdue, upcoming or done), `POST /notifications/:id/complete|clear|undo`. All require login. Unknown, other-family or invisible private ids answer 404; known but not permitted answers 403.

### Database
Migration `014_reminders.sql` (tables only; applies automatically at start-up). Tables `reminders`, `reminder_members`, `reminder_occurrences`, `reminder_notifications`, `reminder_actions`; all columns, constraints and indexes are in `docs/DATA_MODEL.md` section 9.17. Each table has `family_id` default `current_family()`, composite foreign keys, forced row-level security and the `family_lock` policy.

### Recurrence logic
`dueDate(rule, k)` returns the k-th date counted from the first date: days and weeks add `k × n × (1 or 7)` days; months and years add `k × n` months and use `min(day_of_month, last day of that month)`. So 31st → 28th → 31st, and 29 February returns in the next leap year. All maths uses year/month/day numbers, never clock times. End date inclusive. "Today" is `today()` (Asia/Kolkata).

### Occurrence generation
Each reminder has a cursor `generated_through`. On every authenticated page request one query checks if any active reminder is behind `today + 15` (almost always no, no write). If yes: lock the reminder row, insert missing dates and one notification per current recipient with `on conflict do nothing`, move the cursor. Capped at 1,000 dates per reminder per run. Inactivity is safe because the cursor only moves when dates are created.

### Status tracking
One `reminder_notifications` row per person per date: pending, completed, cleared, withdrawn. Actions are single guarded updates (`where status = <expected> and member_id = <caller>`) plus an insert into `reminder_actions` in the same transaction. Counts (bell, Home, Centre) use one shared query.

### Security and permission enforcement
Server-side on every request (no reliance on hidden buttons): active member check, visibility test in SQL, role table (creator, edit, view) in `can()`. Sharing is creator-only. Own-notification rule is separate from reminder roles. Private reminders are hidden from the owner too (decision 12). All user text is HTML-escaped. Other families are blocked by forced RLS.

### Duplicate prevention
`unique (family_id, client_id)` (double Save), `unique (reminder_id, due_date)`, `unique (occurrence_id, member_id)`, row lock during generation and status changes, guarded updates for actions, buttons disabled after the first tap in the browser.

---

## F. Testing Evidence

| Item | Result |
|---|---|
| Command | `docker compose run --rm app npm test` (runs `node --test --test-concurrency=1 "test/**/*.test.ts"` against a throw-away `hms_test` database) |
| Tests executed | **156** |
| Passed | **156** |
| Failed | **0** |
| Skipped | **0** |
| New test cases | 14 in step 4 (`test/reminders_hardening.test.ts`). Reminder test files: 25 recurrence, 11 service, 10 screens, 12 Centre, 14 hardening (72 in total), plus reminder tests inside the scoping suite |
| Existing regression | The 142 tests that existed before step 4 all pass (edits to 3 Centre assertions for new markup only) |
| Typecheck | `docker compose run --rm app npm run typecheck` (runs `tsc`): no errors |
| Security tests | Schema test (5 tables have `family_id`, forced RLS and the policy), two-family read/write, guess-the-id on every route, private from the owner, View only / non-creator refused, other member's notification id 404, hostile member ids, odd ids, escaping of HTML in names, raw database driver only in permitted files |
| Concurrency tests | 12 parallel top-ups across 3 reminders plus a pause; 10 parallel taps on one notification (one change, one log row); 10 parallel undos; 3 people acting at once; sharing change during top-ups; parallel first visits after inactivity; double Save |
| UI/UX tests | Real Chrome (Google Chrome, headless, via `playwright-core` kept outside the project; no dependency added): `docs/screenshots-reminders/shoot.mjs` (84 captures plus measurements) and `interact.mjs` (26 checks). Last run: all layout measurements clean; interaction checks 25 of 26 pass; the 1 remaining "failure" is the browser console reporting a 404 for `/favicon.ico`, which the app does not provide (pre-existing, not a script error) |
| Not run | Real phone or tablet, Safari, Firefox, screen reader, load test, production deployment |

Exact commands run:
```
docker compose run --rm app npm test
docker compose run --rm app npm run typecheck
docker compose run --rm app node --test --test-concurrency=1 test/reminders_hardening.test.ts
node docs/screenshots-reminders/shoot.mjs <output folder>        (needs a seeded server on port 3100 and playwright-core)
node docs/screenshots-reminders/interact.mjs
```
The two browser scripts need a seeded demo server (a copy of the seed script is not stored in the repo; it created a separate database `hms_shots` with 3 members, 8 extra members, 14 reminders and 3 logins). They are included as evidence of what was checked, not as part of the test suite.

---

## G. Deviations and Known Limitations

### Differences from the specification text
1. **Weekly, half-yearly, yearly use a first due date field.** Spec 4.2 lists "day of the week", "starting month and date", "month and date with starting year". The form asks for one "First due date" (and shows the weekday or the month and day in the live sentence). The stored schedule is identical. Chosen in the approved plan (section 5.2).
2. **Compact tab height 40 px** (spec asks about 44). Done on purpose after the owner asked for smaller tabs; every action button and field is 44 px.
3. **Reminder card wording** is "Monthly · Next due 03/12/2026" with a "Shared · 2 people" chip; the full sentence ("Every year on 10 December") is on the Details page. The spec example showed the sentence on the card.
4. **Completed history shows the latest 50** actions (approved default).
5. **No restore after archive** (spec says "permanently"; approved decision 14).

### Decisions made during development
- Private means private from the owner too (decision 12). The database lock is by family only; privacy between members of one family is enforced in the module's SQL and tests. Anyone with database access can read everything.
- Expected amount on old items shows the current amount, not a snapshot (informational only).
- A first due date may be at most 12 months in the past (decision 10).
- Step 4 changes: tabs, rows, chips, action row, focus ring, form heights, permission select shown only for ticked members, preview ignores stale answers.

### Known limitations and risks
| Item | Detail |
|---|---|
| Browser coverage | Tested in Chrome only. Real phones, Safari, iOS keyboards and screen readers were not tested |
| Contrast outside the module | Wordmark "Pay", menu section labels and small hints on Home are below 4.5:1; not changed |
| Favicon | App has none; browsers get a 404 |
| Undo after a hidden date | A completed or cleared item whose date was later hidden by a pause, archive or schedule change cannot be undone (the Undo button is not shown) |
| Creator leaves | Not transferred. Nobody can change sharing until the creator returns |
| Write on page view | The top-up can write while a page is being viewed (only when a reminder is behind; locked and capped). Earlier measurements in step 3 showed it was cheap; no load test was run |
| Time of day | Reminders have dates only, no time and no alerts outside the app (email, push, SMS, WhatsApp are out of scope) |
| Seeded demo script | Not stored in the repo |
| Pre-existing | Docs outside the reminder sections still contain older wording (see PROJECT_HANDOVER section 9) |

### Recommended future improvements (none started, each needs approval)
"Record as expense" button that opens the normal Add screen pre-filled (never automatic); email or push alerts; loan EMI link; restore of an archived reminder; reminder time of day; ownership hand-over; a favicon; darker text for the small grey labels in the shared menu.

### Bugs found and fixed in step 4
1. Reusing another member's `client_id` threw HTTP 500 → now "Please try again."
2. Editing a reminder with a first date over 12 months old showed a false error in the live summary → fixed (edit mode keeps the old date).
3. Live summary could show an older answer after a newer one (out-of-order responses) → stale answers ignored.
4. Monthly form with day or month empty gave an unhelpful message → "Enter the day of the month and a starting month."

---

## H. Documentation and Git Status

| Item | State |
|---|---|
| Docs updated | `docs/PRD.md` (new section 4C; future-modules row corrected so it no longer says completing creates the expense), `docs/DATA_MODEL.md` (new section 9.17; old "future" line replaced), `docs/PROJECT_HANDOVER.md` (routes, features, tables, 14 migrations, test note, known gaps, planned features), `docs/REMINDERS_MODULE_HANDOVER.md` (this file), `docs/screenshots-reminders/` |
| Current branch | `reminders-4` (cut from `reminders-3`, which was cut from `reminders-2`, `reminders-1`) |
| Migrations | `014_reminders.sql` only (added in reminders-1); no new migration in step 4. Applied automatically at start-up; the owner's local `hms` database was not wiped or reset by this work (tests use `hms_test`, screenshots used `hms_shots`) |
| Local commits | Step 4 work committed locally on `reminders-4` after the final test run (see `git log`) |
| Pushed to GitHub | **Nothing was pushed.** No pull request was opened |
