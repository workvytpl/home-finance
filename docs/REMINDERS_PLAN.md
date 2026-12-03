# VeeduPay: Recurring Reminders & Notification Centre. Proposal (planning only)

Status: **proposal for approval. Nothing is built, no migration written, nothing pushed.** Date: 03/12/2026.
Branch checked: `handover-doc` (it contains `inter-and-ci`, which is the full app; `main` only holds the first docs commit, so `main` is not current). This plan lives on branch `reminders-plan`, cut from `handover-doc`.
Written from: `docs/PROJECT_HANDOVER.md`, `docs/PRD.md`, `docs/DATA_MODEL.md`, and the real code (`src/db.ts`, `src/app.ts`, `src/views.ts`, `src/families.ts`, `src/loans.ts`, `migrations/009–013`, `test/scoping.test.ts`, `test/helpers.ts`, `Dockerfile`, `docker-compose.yml`). Where the older docs differ from the code, the code wins.

---

## 1. Summary in plain words

| Question | Answer |
|---|---|
| Can it be built on the current app without new tools? | Yes. Plain SQL, server-rendered pages, the same `registerX(app, ctx)` pattern, no new dependency, no worker, no PWA |
| Does it touch money? | **No.** Reminders never create entries, never touch `transactions` / `ledger_entries`, balances or reports. "Mark paid creates the expense" (an earlier verbal idea, and a line in `PRD.md`) is **not** in this spec and is **not** planned. See 6.3 |
| Is it a data model change needing your approval? | **Yes.** 5 new tables in one new migration `014_reminders.sql`. It adds tables only; no existing table or row is changed, so it needs no `requires-backup` gate |
| How do missed reminders come back after nobody opens the app for weeks? | Occurrences are saved as rows, and every time anyone opens a page the app tops them up from the schedule, from where it last stopped (not from "last visit") up to today + 15 days. No scheduler needed |
| Biggest conflict | Private reminders vs the owner. The owner's "see everything" power is app code, not a database lock, so for reminders I simply give the owner **no** special access. The one honest limit: the hosting/database administrator can always read the database. See 6.1 |
| Biggest layout risk | The header on a 320 to 360 px phone: logo, family pill, new bell and avatar must share one row. Solved by letting the family pill shrink; must be checked on real screenshots. See 5.5 |

---

## 2. Phase 1: What exists today (review result)

| Area | What the code does | Consequence for reminders |
|---|---|---|
| Stack | Node 24 runs `.ts` directly (no build), Express 5, Postgres 17, `pg`, 4 runtime dependencies | No new dependency needed |
| Module pattern | Each file exports `registerX(app, ctx)`; `app.ts` calls it with `{ pool, page, flash, bad, needLogin … }` (lines ~258-266) | New file `src/reminders.ts` with `registerReminders(app, { pool, page, flash, bad, needLogin })` |
| Family scope | `requestDb(pool)` hands screens a handle that runs every statement inside a transaction after `set_config('app.family_id', …)`. Family comes only from the session (`sessions.family_id`) | Reminders use that same handle; no new DB code |
| RLS | Each family table: `family_id uuid not null default current_family()`, `unique (family_id, id)`, composite foreign keys, `enable` + `force row level security`, policy `family_lock` | Copied exactly for all 5 tables |
| Roles | Owner = `members.is_admin`. Per-account roles (`view`, `add`, `add_own_edit`) live in `account_access` | Reminders do not use account roles at all. They get their own sharing and permission table |
| 404 rule | Another family's row id answers 404 because RLS shows no row | Same. For private reminders I also answer 404 (not 403) so the page does not even reveal that it exists |
| Dates | `date` columns come back as `'YYYY-MM-DD'` strings; `today()` in `src/people.ts` gives the India day; `formatDate()` in `src/money.ts` gives DD/MM/YYYY | Reuse both. Never use SQL `current_date` (the container runs UTC): `today` is always passed in from TypeScript |
| Money | integer paise, `bigint *_paise`, `parseRupees`, `formatPaise`, `MAX_PAISE` | Expected amount uses the same |
| Double submit | Entries carry a random `client_id`, unique per family | Same trick for creating a reminder |
| Header | `layout()` in `src/views.ts`: logo (flex 1), family-name pill (max 45vw), avatar menu | Bell goes between pill and avatar |
| Bottom bar | 5 tabs: Home, Entries, Wallets, Investments, Loans | Unchanged (a 6th tab would crowd phones) |
| Tests | `node --test --test-concurrency=1`, serial, throwaway `hms_test` DB. `test/scoping.test.ts` has a `TABLES` list, a two-family read/write test, a "guess the id" test and a **schema test that fails** if a new table lacks `family_id`, forced RLS or the policy | New tables must be added to `TABLES`; schema test then proves they are locked |

---

## 3. Phase 2: Functional and technical proposal

### 3.1 How reminders work (user view)

1. Someone creates a reminder (name, optional amount, how often, first due date, optional end date, who sees it).
2. The app turns the schedule into **occurrences** (one per due date). Each recipient gets their **own notification** for each occurrence.
3. Each person can **Complete**, **Clear** or **Undo** only their own notification. Nothing else changes, no money moves.
4. Notification Centre shows **Overdue** (due before today, no limit), **Upcoming** (today up to today + 15 days) and **Completed** (history, labelled Completed or Cleared).

### 3.2 Recurrence rules (the engine)

One small pure TypeScript file, `src/recurrence.ts`, no database, fully unit-tested:

- `dueDate(rule, k)` returns the k-th due date (k = 0, 1, 2 …) **computed from the first due date each time**, never from the previous one. That is what makes "31st → 28th → back to 31st" work, and what makes late or early completion irrelevant.
- Rule = first due date, `day_of_month` (the originally chosen day), `interval_n`, `interval_unit` (day, week, month, year), optional `end_date`.
- Day and week units: first date + `k × n × (1 or 7)` days.
- Month and year units: move `k × n` months from the first date's month, then use `min(day_of_month, last day of that month)`. Leap years are handled by the real calendar (29/02 becomes 28/02 in non-leap years and returns on 29/02 in the next leap year).
- Presets are just fixed settings: weekly = 1 week, monthly = 1 month, quarterly = 3 months, half-yearly = 6 months, yearly = 12 months, one-time = no repeat. Custom = any number (1 to 365) of days, weeks, months or years.
- Date maths uses year, month, day numbers only (no clock times), so the server's time zone can never shift a date. "Today" comes from `today()` (Asia/Kolkata).
- `end_date` is inclusive: a date equal to it is generated, later ones never are. No end date = forever.
- Nothing waits for the previous occurrence to be completed.

### 3.3 Generation strategy: stored occurrences, topped up at request time

| Option | Verdict |
|---|---|
| **A. Compute everything on the fly, store only actions** | Rejected. "Overdue" would need re-computing years of dates on every page, pause history and schedule edits become guesswork, and a member added later would suddenly inherit old overdue items |
| **B. Stored occurrences, topped up when anyone opens the app (recommended)** | Chosen. Each due date becomes a real row once; later changes cannot rewrite it |
| C. Background worker or cron | Rejected. Not needed, and spec says avoid it |

How B works:

- Each reminder keeps a cursor `generated_through` (a date): "every due date up to here has been created or deliberately skipped".
- On every normal page request of a logged-in member (the same place that already loads the member, so the bell can show its count), one cheap check runs: *is any active reminder in this family behind `today + 15 days`?* Almost always the answer is no and nothing is written.
- If yes: lock that reminder row (`for update`), create every missing occurrence from the cursor to `today + 15` (or the end date), create one notification row for each current recipient, move the cursor, commit.
- **Inactivity is safe by design.** The cursor only moves when occurrences are created, so after 200 days of nobody opening the app, the next visit creates all 200 days of due dates; the past ones appear as Overdue, exactly as if the app had been open. Nothing is lost and nothing is "caught up from last visit".
- A hard cap of 1,000 occurrences per reminder per run prevents a runaway loop; the next request continues.

### 3.4 Pause, resume, archive, end

| Action | What happens | History |
|---|---|---|
| Pause (creator or View & Edit) | First top up to today, so earlier dates exist. Status = `paused`. Future occurrences (due after today) with no one's action are marked **skipped** (hidden everywhere, not deleted) | Overdue items and all actions stay |
| Resume | Status = `active`; cursor moved to yesterday, so the paused period is **never** back-filled, and the original schedule continues from the next due date on or after today. A date inside the paused period stays skipped | Nothing rewritten |
| Archive (confirmation first) | Status = `archived`, future unactioned occurrences skipped, generation stops forever | Reminder and history stay and show under the Archived filter. No restore (spec: "permanently") |
| End date passed | Generation stops by itself; the reminder shows "Ended" and its history stays | Nothing changes |

### 3.5 Editing

- **Name, amount, visibility details:** apply immediately. Names are shown live; the expected amount shown on old items is the **current** amount (not a snapshot). Known simplification, informational only.
- **Schedule (frequency, dates, end date):** applies **from tomorrow**. Past and today's occurrences are untouched; future unactioned ones are skipped and the cursor moves to today, so the new rule generates from tomorrow on. No flood of old dates.
- **Sharing changes (creator only):** new recipients get notifications for occurrences due **today or later**; past ones are never added. A removed person's unactioned items due today or later are withdrawn; their overdue items and all history stay (and they can still clear them).

### 3.6 Concurrency and duplicate prevention

| Risk | Protection |
|---|---|
| Two requests generate the same dates | Row lock on the reminder + `unique (reminder_id, due_date)` + `on conflict do nothing` |
| Same notification created twice | `unique (occurrence_id, member_id)` |
| Double tap on Save | Hidden `client_id`, `unique (family_id, client_id)` on reminders |
| Double tap on Complete / Clear / Undo | One guarded `update … where status = <expected> returning` statement. The second tap changes 0 rows and is shown as "already done"; only the first writes an action-log row (same transaction) |
| Pause during generation | Both lock the same reminder row, so they run one after the other |

### 3.7 Permissions (server-checked on every request, not just hidden buttons)

| Capability | Creator | View only | View & Edit |
|---|---|---|---|
| See reminder, get notifications | Yes | Yes | Yes |
| Complete / Clear / Undo **own** notification | Yes | Yes | Yes |
| Edit details and schedule | Yes | No | Yes |
| Pause / Resume / Archive | Yes | No | Yes |
| Change who it is shared with and their permission | Yes | No | No |
| Touch another member's notification | No | No | No |

Everyone must be an **active** member of the active family on every request (already true: the login check reads `members.active`). The owner role gives **no** extra rights on someone else's reminder. A reminder is seen by: its creator, plus (if shared "all") every active member, or (if shared "selected") the chosen active members.

Private is enforced in the SQL of the module through one shared visibility test (same style as `LOAN_SEE` in `ledger.ts`) and by tests, not by the database lock, because the existing `family_lock` knows the family only. I recommend **not** changing `db.ts` to also carry the member (see 6.1).

### 3.8 Routes (all `needLogin`, family from the session)

| Method and path | What |
|---|---|
| `GET /reminders` | Reminder Management (`?status=active|paused|archived`) |
| `GET /reminders/new`, `POST /reminders` | Create |
| `GET /reminders/preview` | Read-only: returns the human sentence and next 5 dates for the form (same TypeScript engine, so no duplicated logic) |
| `GET /reminders/:id` | Details (who is shared, recent history) |
| `GET /reminders/:id/edit`, `POST /reminders/:id/edit` | Edit (View & Edit or creator) |
| `POST /reminders/:id/sharing` | Change sharing (creator only) |
| `POST /reminders/:id/status` | `pause`, `resume`, `archive` |
| `GET /notifications` | Notification Centre (`?tab=overdue|upcoming|done`) |
| `POST /notifications/:id/complete`, `/clear`, `/undo` | Own notification only |

Unknown id, another family's id, or a private reminder you cannot see: **404**. Known id but not allowed (View only trying to edit): **403** with the standard "not allowed" page. Wrong member's notification id: 404.

### 3.9 Files and size of change

| New | Changed |
|---|---|
| `src/recurrence.ts` (rules, preview text) | `src/app.ts`: register, bell counts in the existing login check, Home reminder card (a few lines) |
| `src/reminders.ts` (queries, generation, pages) | `src/views.ts`: bell icon, badge CSS, profile-menu link, `Me` gets optional counts |
| `migrations/014_reminders.sql` | `test/scoping.test.ts`: `TABLES` + seed + route guess tests |
| `test/recurrence.test.ts`, `test/reminders.test.ts` | `docs/PRD.md`, `docs/DATA_MODEL.md` (at the end) |

No change to `db.ts`, `ledger.ts`, wallets, loans, investments, summary.

---

## 4. Phase 3a: Database design (needs your approval)

Proposed `migrations/014_reminders.sql`. **Tables only; nothing existing is altered.** Illustrative, not final SQL.

### 4.1 Do the four logical tables need to be separate? Yes, plus one tiny log

| Spec entity | Separate table? | Why |
|---|---|---|
| Reminders | Yes | The definition and schedule |
| Reminder Members | Yes | One row per shared person with their permission; can't be a column |
| Reminder Occurrences | Yes | One row per due date; keeps history safe from later edits |
| Reminder Member Status | Yes, named `reminder_notifications` | One row per person per occurrence: the independent status that the spec calls critical |
| *(extra)* Action log | Yes, tiny, `reminder_actions` | Spec asks for "sufficient history for traceability" on Undo; one insert-only table is simpler and safer than overwriting a status |

Simplification I used: "shared with everyone" is a **setting** on the reminder (no rows per member), so new family members get future reminders without any extra work. Rows in `reminder_members` exist only for "selected people".

### 4.2 `reminders`

| Column | Type | Rules |
|---|---|---|
| `id` | uuid | PK, `gen_random_uuid()` |
| `family_id` | uuid | not null, default `current_family()`, FK `families(id)` |
| `created_by` | uuid | not null, composite FK `(family_id, created_by)` → `members (family_id, id)` |
| `name` | text | not null, 1 to 80 characters after trimming |
| `amount_paise` | bigint | null = no amount; if set `> 0` and `<= 1e13` |
| `frequency` | text | `once, weekly, monthly, quarterly, half_yearly, yearly, custom` |
| `interval_n` | smallint | 1 to 365 |
| `interval_unit` | text | `day, week, month, year`; null only for `once` |
| `start_date` | date | not null: the first due date |
| `day_of_month` | smallint | 1 to 31: the day originally chosen (needed when the first date is already shortened, e.g. 31st chosen but first month has 28 days) |
| `end_date` | date | null or `>= start_date` |
| `status` | text | `active, paused, archived`, default `active` |
| `share_scope` | text | `private, all, selected`, default `private` |
| `all_permission` | text | `view, edit`; used only when scope = `all` |
| `generated_through` | date | not null; the generation cursor (3.3) |
| `client_id` | uuid | not null, double-tap guard |
| `created_at`, `updated_at` | timestamptz | default `now()` |

Constraints: `unique (family_id, id)`; `unique (family_id, client_id)`; a check that the preset and its interval agree (weekly ⇒ 1 week, monthly ⇒ 1 month, quarterly ⇒ 3 months, half-yearly ⇒ 6 months, yearly ⇒ 12 months, once ⇒ no unit; custom free). Index: `(family_id, status, generated_through)` for the cheap top-up check.

### 4.3 `reminder_members` (only for "selected people")

| Column | Type | Rules |
|---|---|---|
| `family_id` | uuid | not null, default `current_family()` |
| `reminder_id` | uuid | composite FK `(family_id, reminder_id)` → `reminders (family_id, id)` |
| `member_id` | uuid | composite FK `(family_id, member_id)` → `members (family_id, id)` |
| `permission` | text | `view` or `edit` |

PK `(reminder_id, member_id)`. The creator never needs a row (cannot be added to their own list; enforced in code).

### 4.4 `reminder_occurrences`

| Column | Type | Rules |
|---|---|---|
| `id` | uuid | PK; `unique (family_id, id)` |
| `family_id` | uuid | as above |
| `reminder_id` | uuid | composite FK |
| `due_date` | date | not null |
| `skipped_at` | timestamptz | null normally; set when pause / archive / schedule edit suppresses it. Never deleted |
| `created_at` | timestamptz | |

**`unique (reminder_id, due_date)`** is the duplicate rule. Index `(family_id, due_date)`.

### 4.5 `reminder_notifications` (independent status per person per occurrence)

| Column | Type | Rules |
|---|---|---|
| `id` | uuid | PK; `unique (family_id, id)` |
| `family_id` | uuid | as above |
| `occurrence_id` | uuid | composite FK to occurrences |
| `member_id` | uuid | composite FK to members |
| `status` | text | `pending, completed, cleared, withdrawn` (`withdrawn` = person was removed before the date; hidden) |
| `acted_at` | timestamptz | null while pending; set on complete / clear. Check: `(status = 'pending') = (acted_at is null)` for the first three |

**`unique (occurrence_id, member_id)`.** Index `(family_id, member_id, status)` where `status = 'pending'`.

### 4.6 `reminder_actions` (insert-only history)

| Column | Type | Rules |
|---|---|---|
| `id` | uuid | PK |
| `family_id` | uuid | as above |
| `notification_id` | uuid | composite FK |
| `action` | text | `completed, cleared, undone` |
| `acted_at` | timestamptz | default `now()` |

The code never updates or deletes these rows.

### 4.7 Security on every table

Exactly the existing recipe (migrations 010/011): `family_id uuid not null default current_family()`, `unique (family_id, id)`, composite foreign keys for every link, then

```sql
alter table <t> enable row level security;
alter table <t> force row level security;
create policy family_lock on <t> using (family_id = current_family()) with check (family_id = current_family());
```

No grant needed (default privileges from 010). Add all 5 names to `TABLES` in `scoping.test.ts`; the schema test then proves RLS is forced and the policy exists. No table is added to `NOT_FAMILY_DATA`.

### 4.8 Migration needs

| Item | Plan |
|---|---|
| File | One new `migrations/014_reminders.sql`; runs automatically at start-up, once |
| Existing data | Untouched, so **no** `-- requires-backup` gate. A backup before deploy is still wise: `scripts/backup-db.sh` |
| Rollback | Drop the 5 tables (nothing else depends on them) |
| Production | The same image applies it on start (same as every earlier migration) |

---

## 5. Phase 3b: Screens and UI/UX

Design stays inside what exists: `.card`, `.row`, `.seg` tabs, `.stat` tiles, `.tag`, `.chip`, `.fab`, `.menu`, flash messages, navy `#0B2A55` / green `#6BBF59`, Inter, 44 px touch targets. No new framework; only a few lines of inline script (progressive form fields and the live preview).

### 5.1 Reminder Management (`/reminders`) · phone

```
┌──────────────────────────────┐
│ Reminders                     │
│ [Active] [Paused] [Archived]  │  ← .seg tabs
│ ┌──────────────────────────┐ │
│ │ Car Insurance Renewal     │ │
│ │ ₹18,500                   │ │
│ │ Yearly · 10 December      │ │
│ │ Next due 10/12/2026       │ │
│ │ [Shared · 2 members] [Active]│ │
│ └──────────────────────────┘ │
│ ┌ Mobile bill  🔒 Private … ┐ │
│                          (+) │  ← .fab to create
└──────────────────────────────┘
```
- Card tap opens Details. Long names wrap to 2 lines then end with "…".
- Status and visibility are **words** (Active / Paused / Archived, Private / Shared) not colour only.
- Empty state: "Create your first reminder." + button.
- Desktop: same single column (`main` is max 680 px, as today).

### 5.2 Create / Edit (`/reminders/new`): fields appear step by step

Order: Name → Expected amount (optional) → How often → schedule fields → End date (optional, recurring only) → Who can see it → members and permissions → **summary** → Save.

| How often | Fields shown |
|---|---|
| One-time | Date |
| Weekly | First due date (the weekday is shown: "Every Monday") |
| Monthly | Day of month (1 to 31) and starting month |
| Quarterly | First due date |
| Half-yearly | First due date (shows both months, e.g. March 10 and September 10) |
| Yearly | Month and day, starting year |
| Custom | Every [number] [days / weeks / months / years], first due date |

```
Summary (updates as you type, computed by the server):
  "On the 31st of every month, starting 31/01/2027."
  Next dates: 31/01/2027 · 28/02/2027 · 31/03/2027 · 30/04/2027 · 31/05/2027
  (If the first date is in the past: "This will create 4 overdue items.")
```
Visibility is a 3-way choice (Private / All family members / Selected members). Selected shows a checkbox list of active members, each with a small "View only | View & edit" select (big rows, no tiny dropdowns). "All" shows one permission select. Money field uses the existing rupee text input (`parseRupees`), mobile numeric keypad. Labels are real `<label>`s, visible focus, errors in the existing red box. Without JavaScript the form still works (all fields visible, summary appears after saving).

### 5.3 Reminder Details (`/reminders/:id`)

Name, amount, recurrence sentence, next due, end date, status, Private/Shared, who it is shared with and their permission (shown to everyone it is shared with), last 10 dates with their own status. Buttons by permission: **Edit**, **Pause / Resume**, **Archive** (confirmation: "Archiving stops this reminder for everyone it is shared with. History is kept."), **Sharing** (creator only).

### 5.4 Notification Centre (`/notifications`)

```
┌──────────────────────────────┐
│ Notifications  Manage reminders›│
│ [Overdue 3] [Upcoming 5] [Done] │  ← .seg, counts in text
│ ┌ Mobile bill ───────────────┐ │
│ │ Due 10/12/2026 · 3 days overdue│ │
│ │ ₹799                       │ │
│ │ Asha completed 11/12 18:42 │ │  ← other people's completion only
│ │ [Mark completed] [Clear]   │ │
│ └────────────────────────────┘ │
└──────────────────────────────┘
```
| Tab | Content | Sort |
|---|---|---|
| Overdue | All pending with due date before today, no 15-day limit, "N days overdue" | Oldest first |
| Upcoming | Pending due today up to today + 15; each occurrence its own card; "Due today" tag | Soonest first |
| Done | This person's history, labelled **Completed** (green) or **Cleared** (grey), action date and time, **Undo** | Newest first, latest 50 |

Status always carries a text label (Overdue / Due today / Completed / Cleared / Paused / Archived), never colour alone. Empty states: "No overdue reminders.", "No upcoming reminders in the next 15 days.", "No completed or cleared reminders yet." Undo returns the item to Overdue or Upcoming by today's date. A flash message confirms each action with the Undo link in the Done tab.

### 5.5 Header bell, Home card, menu link

| Item | Design |
|---|---|
| Bell | New `<a href="/notifications">` between the family pill and the avatar, 44 px tap area, count badge (`99+` cap), `aria-label="Notifications, 8 pending"`. Badge counts overdue + upcoming **for this person in this family** (same query as the page, so REM-21 holds) |
| Narrow phone | Row = logo, family pill, bell, avatar. The pill already shrinks with "…" (`max-width:45vw`); I will lower it to about 30vw under 380 px and tighten gaps. Must be screenshot-checked at 320, 360, 390 px, with a long family name |
| Home | A compact "Reminders" card **above** the month filter (so it is clearly not month-filtered): two tappable tiles, **Overdue N** (red edge only when > 0, plus the word) and **Next 15 days N**. Each links to its tab. Reuses `.stats` / `.stat`. Existing financial figures are untouched |
| Menu | "Reminders" link in the profile menu (after My profile) for every member. Bottom bar unchanged |

---

## 6. Conflicts, risks and technical checks

### 6.1 Private reminders vs the owner's powers

The owner's wide access today is code (`is_admin` checks in `ledger.ts` etc.), not a database rule. So for reminders the conflict is a **product** decision, not a technical one: I implement "private means private from everyone, owner included". Existing owner features are not changed. Two honest limits to accept:
1. Someone with database access (the hosting administrator, or the owner of the Coolify/Postgres server) can read all rows. "Private" means private from other people using the app.
2. The database lock `family_lock` is by family only. A second database lock by member would mean changing `db.ts` for the whole app. I recommend not doing that now; the module's SQL plus tests (REM-09, REM-27) are the guard.

### 6.2 Other risks

| Risk | Mitigation |
|---|---|
| Header crowding on narrow phones | 5.5; verified by screenshots at three widths |
| Writes during a page view (top-up) | Only when a reminder is behind; row-locked; capped per run; covered by concurrency tests |
| A flood of overdue items from an old first date | First due date may be at most 12 months in the past; the form says how many overdue items it will create (decision 10) |
| Time zones | All date maths on y/m/d numbers; "today" always from `today()`; no `current_date` in SQL; tests inject "today" |
| Node runs `.ts` directly (type stripping) | Code must use erasable TypeScript only (no `enum`, no parameter properties); existing code already follows this |
| Creator leaves or is deactivated | See decision 9 |
| Expected amount on old items shows the latest amount | Accepted simplification (3.5); informational only |

### 6.3 Financial independence

No import of `addEntry` or any ledger function in `reminders.ts`; no write to `transactions`, `ledger_entries`, `accounts`, loans, investments, wallets. The regression test (REM-29) snapshots all balances and ledger rows, creates, completes, clears, pauses, resumes and archives, then asserts they are identical. A test also scans `reminders.ts` for the words `addEntry`, `transactions`, `ledger_entries`. Future idea only (not planned, needs your word): a button "Record as expense" that opens the normal Add screen pre-filled, never automatic. `PRD.md` line 280 and `DATA_MODEL.md` line 190 currently say reminders might also create the expense; they will be corrected at documentation time.

### 6.4 Spec assumptions checked against the repo

| Spec says | Repo reality | Verdict |
|---|---|---|
| Node 24 | `node:24-alpine`, `@types/node ^24` | Match |
| Express 5 | `express ^5.3.0` | Match |
| PostgreSQL 17 | `postgres:17-alpine` in compose | Match |
| Plain SQL, server-rendered, no framework | Yes | Match |
| Run `docker compose run –rm app npm test` | Spec has a typographic dash. The real command is `docker compose run --rm app npm test` (script: `node --test --test-concurrency=1 "test/**/*.test.ts"`) | **Typo only** |
| `docker compose run --rm app npm run typecheck` | Script is `tsc` | Match |
| Existing module registration | `registerX(app, ctx)` in `app.ts` | Match |
| "Return 404 for another family's ids" | Done by RLS (no row visible) | Match |
| "Apply family_lock RLS; use composite FKs; family_id mandatory" | Recipe in handover section 3 / migrations 010-011 | Match |
| Private reminders protected by "existing family-scoped handle" | That handle locks by **family only**, not member | **Gap**: private-vs-same-family is enforced in module SQL and tests (6.1) |
| "Existing app-wide owner privileges" | Owner checks are in code; no DB-level owner bypass on new tables | Match; decision 12 |
| Use Asia/Kolkata for dates | `today()` does; SQL `current_date` would be UTC | Match if I never use `current_date` |
| "Update docs/PRD.md and DATA_MODEL.md" | Both partly pre-family; handover says it wins | Update the reminder parts; mention staleness |
| Test count | Handover says about 106 test cases; counting top-level `test(` calls gives 83 (some may be generated or differently written) | Minor; the real number will be reported from the actual run |
| Push to GitHub | Nothing on this machine is pushed except early branches; `main` is stale | No push without your OK |

---

## 7. Decisions for you (answer "yes" or give a change)

Spec section 16, in the spec's order, each with my recommendation:

| # | Topic | Recommended behaviour | Why |
|---|---|---|---|
| 1 | All family members: do newly added members get future reminders? | **Yes.** "All" is a setting, so a new member receives items due today or later, not old ones | Matches "all family members"; nobody has to re-share |
| 2 | Sharing changes | New recipients get occurrences due **today or later**. Removed recipients lose unactioned items due today or later; their overdue items and history stay | Never rewrites history |
| 3 | Who changes sharing and permissions | **Creator only** | Stops View & Edit people from widening access |
| 4 | Schedule editing | Past and today's items untouched; new schedule applies **from tomorrow**; unactioned future items of the old schedule are hidden (marked skipped, kept) | History stays, no duplicates |
| 5 | Paused: future notifications | Hide future unactioned items (due after today) while paused; **keep** overdue; resuming never back-fills the paused days | Matches spec's proposal |
| 6 | Archived reminder's overdue items | **Stay actionable** in Overdue until the person completes or clears them; archive only stops new ones | "No silent expiry" |
| 7 | Ended reminders (past end date) | Stay in the list as "Ended", history kept, nothing generated | Simple and traceable |
| 8 | Inactive family members | Access ends at once (already how every request works); their past actions stay; they get no new notifications; if they rejoin they get only new items | Matches existing leave behaviour |
| 9 | Creator leaves the family | Reminder is **not** transferred or deleted. Private: hidden from everyone while they are away, returns if they rejoin. Shared: continues for the other recipients; View & Edit people can still edit/pause/archive; nobody can change sharing until the creator returns | No ownership-transfer feature exists in the app; avoids exposing private items |
| 10 | Backdated first due date | Allowed up to **12 months** in the past; every missed date from then is created as Overdue; the form shows "This will create N overdue items" before saving. Older than 12 months: error asking for a later first date | Prevents a flood (e.g. daily from 5 years ago) |

Needed beyond section 16:

| # | Decision | Recommendation |
|---|---|---|
| 11 | **Approve the data model:** 5 new tables (`reminders`, `reminder_members`, `reminder_occurrences`, `reminder_notifications`, `reminder_actions`), migration `014_reminders.sql`, tables only | Yes |
| 12 | Private means private from the **owner too** (overrides the usual owner access, for reminders only) | Yes |
| 13 | Other members see each other's **Completed** with date and time (as in the husband/wife example). Their **Cleared** actions stay private to them | Yes |
| 14 | Archive is final (no restore), per "permanently stops" | Yes |
| 15 | Navigation: "Reminders" in the profile menu, Home card above the month filter, bottom bar unchanged | Yes |
| 16 | Build in 4 separate threads (section 9), each stopping for your review | Yes |

Small defaults I will use unless you object: Completed tab shows the latest 50 actions; weekly reminders ask for the first due date and show the weekday (instead of asking weekday and date separately); expected amount capped at the app's ₹100 billion limit; name up to 80 characters.

---

## 8. Tests

### 8.1 Recurrence rules (all pure unit tests; "today" is injected)

| # | Case | Expected dates (DD/MM/YYYY) |
|---|---|---|
| 1 | Monthly on the 31st from 31/01/2027 | 31/01/2027, 28/02/2027, 31/03/2027, 30/04/2027, 31/05/2027 (spec example) |
| 2 | Monthly 31st, leap year, from 31/01/2028 | 31/01, **29/02/2028**, 31/03, 30/04 |
| 3 | Monthly 30th from 30/01/2027 | 30/01, 28/02, 30/03 |
| 4 | Monthly 29th from 29/01/2027, then 2028 | 29/01, 28/02, 29/03 … 29/01/2028, **29/02/2028** |
| 5 | Monthly 31st, first month is February (31 chosen, Feb 2027) | first **28/02/2027**, then 31/03/2027 (returns to the 31st) |
| 6 | Quarterly from 05/03/2026 | 05/03, 05/06, 05/09, 05/12/2026, 05/03/2027 |
| 7 | Quarterly from 31/01/2027 | 31/01, 30/04, 31/07, 31/10, 31/01/2028 |
| 8 | Half-yearly March 10 / September 10 | 10/03/2026, 10/09/2026, 10/03/2027 |
| 9 | Half-yearly from 31/08/2026 | 31/08/2026, 28/02/2027, 31/08/2027 |
| 10 | Yearly 01/03 from 2026 | 01/03/2026, 01/03/2027, 01/03/2028 |
| 11 | Yearly 29/02/2028 | 29/02/2028, 28/02/2029, 28/02/2030, 28/02/2031, **29/02/2032** |
| 12 | Weekly (Monday) from 07/12/2026 | 07/12, 14/12, 21/12, 28/12/2026, 04/01/2027 |
| 13 | Weekly window, today 07/12/2026 (window to 22/12) | Upcoming shows 07/12 (Due today), 14/12, 21/12 = **3** |
| 14 | Weekly window, today 08/12/2026 (to 23/12) | 14/12, 21/12 = **2** |
| 15 | Custom every 10 days from 25/12/2026 | 25/12/2026, 04/01/2027, 14/01, 24/01 |
| 16 | Custom every 2 weeks from 07/12/2026 | 07/12, 21/12, 04/01/2027 |
| 17 | Custom every 2 months from 31/12/2026 | 31/12/2026, 28/02/2027, 30/04, 30/06 |
| 18 | Custom every 3 years from 29/02/2028 | 29/02/2028, 28/02/2031, 28/02/2034, 28/02/2037, 29/02/2040 |
| 19 | One-time 15/12/2026 | only 15/12/2026 |
| 20 | End date inclusive: monthly 31st from 31/01/2027, end 30/04/2027 | …, 30/04/2027, nothing after |
| 21 | End date just before: same rule, end 29/04/2027 | 31/01, 28/02, 31/03 only |
| 22 | Asia/Kolkata: clock at 2026-12-31 20:00 UTC | India day is **01/01/2027**; item due 01/01/2027 = "Due today", item due 31/12/2026 = Overdue |
| 23 | Asia/Kolkata: clock at 2026-12-31 18:29 UTC | India day still 31/12/2026 |
| 24 | Window edges | due today + 15 is Upcoming; today + 16 is not; yesterday is Overdue; today is Upcoming not Overdue |
| 25 | Late or early completion | completing the 10th occurrence on the 20th, or the 5th on the 1st, leaves every other date unchanged |

### 8.2 How each acceptance criterion will be tested

| ID | Test |
|---|---|
| REM-01 | Create one-time, no amount: 1 occurrence, amount null, accepted |
| REM-02 | Weekly: weekday and dates correct over 6 weeks |
| REM-03 | Monthly on 2nd: dates for 6 months |
| REM-04 | Cases 1, 2, 3, 4, 5 above |
| REM-05 | Cases 6 to 9 |
| REM-06 | Cases 10, 11 |
| REM-07 | Cases 15 to 18; invalid interval (0, 1000) rejected |
| REM-08 | Cases 20, 21 plus generation stops after end date in the database |
| REM-09 | Private by A: member B and the **owner** get 404 on details, edit, status, and see no card, no count, no notification |
| REM-10 | Share with 2 chosen members: exactly those two plus creator get notifications; a third member does not |
| REM-11 | Share with all: everyone active gets one; a member added later gets future items only |
| REM-12 | View-only member: POST edit and status answer 403; DB row unchanged |
| REM-13 | View & Edit member: can edit name/amount/schedule, pause, archive; cannot change sharing (403) |
| REM-14 | Two recipients each have their own notification row per occurrence |
| REM-15 | A completes; B's row still pending; B's counts unchanged |
| REM-16 | Clear gives status `cleared`, shown as Cleared, not in Completed counts |
| REM-17 | Undo after complete and after clear returns to pending, lands in Overdue or Upcoming by date, log has 2 rows |
| REM-18 | 3 missed Mondays are 3 separate overdue items; completing one leaves 2 |
| REM-19 | Cases 13, 14 through the real page |
| REM-20 | Counts on Home equal row counts of pending items for that member only |
| REM-21 | Bell badge number equals Overdue plus Upcoming counts in the Centre page for the same user |
| REM-22 | Pause: future unactioned items skipped; no new items generated while paused; overdue kept |
| REM-23 | Resume: next date is on the original schedule; paused days not back-filled; no duplicates |
| REM-24 | Archive: no new items ever; history and overdue still visible; Archived filter lists it |
| REM-25 | Same `client_id` posted twice creates one reminder; double Complete writes one action; two parallel top-ups create no duplicate occurrence or notification (run concurrently) |
| REM-26 | Two-family test: every new table and route; family B ids give 404 for A; extended schema test proves forced RLS and policy |
| REM-27 | Same family, no access: private, wrong member's notification id, View-only editing, non-creator sharing: all rejected, DB unchanged |
| REM-28 | Same login in families A and B: switching changes reminders, bell and Home counts |
| REM-29 | Snapshot all balances and ledger rows; create, complete, clear, pause, resume, archive; identical afterwards; code scan for ledger words |
| REM-30 | Mobile and desktop browser pass with screenshots at 320, 360, 390 and 1280 px (Playwright; run by hand, results listed in the report) |
| REM-31 | Cases 2, 4, 5, 9, 11, 18 |
| REM-32 | Weekly from 05/01/2026 created on 05/01/2026; **no page opened for 6 months**; first page open on 01/07/2026 creates every missed Monday as Overdue |
| REM-33 | Full existing suite and `tsc` pass unchanged; nav test updated only for the new menu link |

Run at build time, and the real results reported (not assumed): `docker compose run --rm app npm test` and `docker compose run --rm app npm run typecheck`.

---

## 9. Build order (separate threads, each ends with your review)

| Phase | Thread | Delivers | Needs from you |
|---|---|---|---|
| 0 | This plan | Decisions 1 to 16 answered | Your "yes" or changes |
| 1 | Foundation | Migration 014 (5 tables, forced RLS), `recurrence.ts`, top-up generator, scoping test extended, recurrence tests 1 to 25. No screens yet | Go-ahead |
| 2 | Reminder Management | List, create/edit with progressive fields and preview, details, sharing, pause/resume/archive, "Reminders" in the profile menu, permission and privacy tests (REM-01 to 13, 22 to 27 partly) | Review of screens |
| 3 | Notification Centre | Bell with badge, `/notifications` with the three tabs, complete/clear/undo, Home reminder card, count tests (REM-14 to 21, 28) | Review of screens |
| 4 | Hardening and handover | Concurrency and money-independence tests, mobile/desktop screenshots and UI review fixes, docs updated (`PRD.md`, `DATA_MODEL.md`), `REMINDERS_MODULE_HANDOVER.md` (REM-29 to 33) | Final review; nothing pushed without your OK |

Each phase reports: what changed, what was tested (actual numbers), what was skipped.
