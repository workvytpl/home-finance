# VeeduPay Budget Module V1: pre-build plan

Status: **Budget Module V1: Development complete. Staging acceptance: Pending. Production approval: Pending.** (03/12/2026) This is the pre-build plan, kept as written; what was actually built, tested and decided is in `docs/BUDGET_MODULE_HANDOVER.md`. Approved: plan and section 11 decisions, migration 015, phases 1 to 4. Built on `budget-final` (from `ui-phase-11`); Phase 5 (final hardening, migration 016) in `docs/BUDGET_PHASE5_PLAN.md`. The original plan note follows. It was written on throw-away branch `budget-plan` (docs only), in a separate git worktree so the redesign work in the main folder was not touched.
Source brief: `VEEDUPAY_BUDGET_MODULE_DEVELOPMENT_SPEC.md` (sections 1 and 16 of it define this document). Approvals were given as listed above.

---

## 1. Where the code stands (verified, not assumed)

| Item | Result |
|---|---|
| Repository | `github.com/workvytpl/home-finance` (remote `origin`). No local branch named `main`; work lives on stacked branches. |
| Branch / commit used for this plan | `budget-plan` cut from `ui-phase-9` at `26384de` ("UI phase 9: Summary on the shared primitives") |
| Main folder when planning started | Branch `ui-phase-10`, same commit `26384de`, **with uncommitted edits** to `src/app.ts`, `investments.ts`, `loans.ts`, `profile.ts`, `signup.ts`, `ui_css.ts`, `wallets.ts`, `test/brand.test.ts` and an untracked `test/auth_system_screens.test.ts`. Untracked: `.DS_Store`, `screenshots-step2/`, `screenshots-step3/`. |
| Main folder before this plan was finished | The redesign thread had already committed **UI phase 10** (`53bb87d`) and moved to branch `ui-phase-11`. The budget build must therefore start from the *latest* redesign branch, not from `ui-phase-9`. Re-check the tip before Phase 1. |
| Redesign state | Phases 1 to 10 exist as local branches in a chain from `ui-phase-1`. Every signed-in screen already uses the new look (`.ui2` styles, `Ui2` page options). Whether the redesign is merged to `main` or pushed is **not verifiable from here**. |
| Last migration | `014_reminders.sql`. Next free number: **015**. |
| Stack | Node 24, Express 5.3, PostgreSQL 17, TypeScript 7, `pg`, `multer`, self-hosted Inter. No new dependency is needed for this module. |

### Baseline run (isolated, owner's data not touched)

Run in a throw-away PostgreSQL 17 container on its own Docker network (removed afterwards), Node 24 image, files copied from the worktree, `npm ci` then the project commands.

| Command | Result |
|---|---|
| `npm run typecheck` | Exit 0, no errors |
| `npm test` | Exit 0. **176 tests, 176 pass, 0 fail, 0 skipped**, 32.7 s |
| Note | The reminders handover reports 156 tests; the redesign phases added 20 more. 176 is the real baseline for `26384de`. |
| Note | The Docker command in the brief (`docker compose run --rm app ...`) was not used because it shares the project's volume; an equivalent isolated run was used instead. |

---

## 2. Screen inventory (real routes today)

Home `/`, Entries `/entries`, Add `/add` (5 types), Wallets `/wallets`, Investments (`/investments`, `/new`, `/:id`), Loans (`/loans`, `/new`, `/:id`), Profile, Families, Reminders (6 routes), Notifications, Summary `/summary`, and owner-only Accounts, Members, Categories. Avatar menu and family switcher on every page. Bottom bar: Home, Entries, Wallets, Investments, Loans (stays as is, no sixth tab).

Menu today: **Personal** group (Profile, Reminders, Summary) and **Administration** group (Accounts, Members, Categories, owner only).

### Screens the budget adds or changes

| Screen | Route | Who | Change |
|---|---|---|---|
| Budget (monthly view) | `GET /budgets?month=YYYY-MM` | owner and members | New |
| Budget setup and settings | `GET/POST /budgets/settings` | owner only (403 for members, existing convention) | New |
| Manage amounts (one category) | `GET/POST /budgets/categories/:id` | owner only | New |
| Home | `/` | all | Add coverage card and compact three-area summary under the month selector |
| Add entry | `/add` | all | Show "left this month" beside each expense and investment category (see 8) |
| Loan form | `/loans/new` and loan detail | creator, owner | New optional "Budget category" field (see 4) |
| Menu | avatar menu | all / owner | "Budget" under Personal; "Budget settings" under Administration |

---

## 3. Reusable UI (from `src/ui.ts`, `src/views.ts`, `src/ui_css.ts`)

| Need | Reuse | Gap |
|---|---|---|
| Month picker | the `form.month` pattern used by Home and Summary | none |
| Grouped category rows | `group()`, `.lrow`, `.kv`, `catIcon()`, `icon()` | none |
| Big figures | `.metrics`, `.kv .num`, `formatPaise` (Indian grouping, full INR) | none |
| Area tabs or switches | `seg()` | not needed |
| Messages and empty states | `banner()`, `empty()`, `chip()` | none |
| Forms | `field()`, `.sect`, `.actions`, native `select`/`input`, `form:true` page option | none |
| Progress bar | `.hbar .tr > i` (thin track used on Home and Summary) | **Small gap:** needs a taller variant with an "over" state and text label. About 10 lines of CSS in `ui_css.ts`. |
| Coverage hero | `.sect` + `.metrics` | **Small gap:** one hero block (big figure, bar, sentence). Same file. |
| Confirm before saving | no modal exists; the app uses a plain `confirm()` on Void | Use a normal review step (second page) so it works with no JavaScript. No new component. |

Both gaps are CSS only, inside existing files, no dependency. They need your approval as "shared component additions".

---

## 4. How each transaction counts (checked against the real code)

All figures are read from the `transactions` table only, one row per business event (never the ledger legs). Month = `txn_date` from the first of the month up to, not including, the first of the next month. `txn_date` is a plain date saved in India time (`today()` uses Asia/Kolkata), so no time-zone conversion is needed. Voided rows (`voided_at` set) are skipped.

| Event | How it is stored (file) | Budget actual | Coverage income |
|---|---|---|---|
| Expense (bank, cash, or a member's wallet) | `type='expense'`, always has an expense category (`002_entries.sql`, `ledger.ts addEntry`). A wallet spend is still one expense row. | Counts in its expense category | No |
| Income | `type='income'`, income category | No | **Yes** |
| Transfer, wallet allowance | `type='transfer'`, no category. Allowance is a transfer (`wallets.ts`, test "one tap makes a transfer, not an expense") | No | No |
| Investment put in | `type='investment'`, `subtype='put_in'`, has an investment category | Counts (gross) | No |
| Investment take out | `subtype='take_out'`, has an investment category | Not counted | No |
| Loan taken, repayment | `type='loan'`, `subtype='repayment'`, money leaves the account | Counts, **but see the finding below** | No |
| Loan taken, money received | `subtype='disburse'` | No | No (borrowed money is not income) |
| Loan given, money lent or repaid back | either subtype | No | No |
| Opening balances | `accounts.opening_balance_paise`, not a transaction | No | No |
| "Already repaid before this app" | `loans.paid_before_paise`, not a transaction | No | No |
| Cash counts, investment valuations, reminders | their own tables, never `transactions` | No | No |

### Important finding: loans have no category today

The spec says to verify the loan mapping and stop if it is absent. **It is absent.**

* The database refuses a category on a loan entry (`check_transaction` in `007_loans.sql`: "a loan has no category").
* The Add form shows no category field for loans.
* The Categories page does allow a `loan` type category, and one called "Loan" is seeded, but nothing uses it.

So the budget cannot tell which category a loan repayment belongs to without a change. Options:

| Option | What changes | Risk |
|---|---|---|
| **A (recommended): the category lives on the loan record** | One new optional column `loans.category_id`. The owner or the person adding the loan picks a loan-type category once. Every repayment of that loan counts under it. The Add Entry flow and the money-check function are untouched. | Existing loans have no category until set. Setting one later also re-labels that loan's past repayments (they were never labelled). |
| B: category on every repayment | Change the core money-check function and the Add form | Touches the most sensitive code; slower for the person entering. Not recommended. |

Until a loan has a category its repayments show in "Not in the budget" as "Loan repayments (no category)". Nothing is guessed from text.

One more difference to know: Home's "Investment" tile and the Summary show **put in minus take out**. The budget uses **put in only** (gross). The screens will say "put in" so the two are not confused. Existing reports are not changed.

---

## 5. Calculation rules (as the spec, with the decisions in section 11)

For every category and month: **B** base, **C** carry in, **E = B + C** effective, **A** actual, **R = E − A** remaining. Percent used = A ÷ E when E is above zero, otherwise no percentage. Next month's carry: reset = 0, unused only = max(R, 0), unused plus overspending = R.

* Integer paise throughout. Sums are read from the database as text and added as `BigInt`, then converted for display only after a safe-integer check. Percentages are display only, rounded half away from zero (same rule as the investment returns code).
* Nothing is stored for actuals or carry. They are worked out on demand from the amounts and the transactions, so a backdated entry or a void changes the answer the next time the page opens. No cache, nothing to invalidate.
* One grouped query returns actuals per category per month from the period start to the viewed month; the carry chain is then walked in code. A family with years of history is still a few hundred rows. Long inactivity just means more months in that one query; nothing is truncated.
* Spec examples (10,000 base, 7,000 or 12,000 used, three carry modes, base 1,000 with −2,000 carry) become pure-function tests.

---

## 6. Proposed schema and migration (needs separate approval)

**Smallest design that meets the brief: 3 new tables and 1 empty column. No snapshot table** (see decision 11). Migration file `migrations/015_budgets.sql`. Not marked `-- requires-backup` because it changes no existing row, but a backup with `scripts/backup-db.sh` is still recommended before first deploy.

| Table | Purpose |
|---|---|
| `budget_periods` | The months in which a family's budget is on. An open period means "on". Turning off closes it; turning on again opens a new one. |
| `budget_allocations` | Versions of the monthly amount per category: category, area, effective month, base amount, carry setting, active flag. The version with the latest month on or before a given month applies to it. |
| `budget_audit` | Who changed what and when (settings only, no transaction details). Insert-only. |
| `loans.category_id` | Optional loan-type category for repayments (option A). |
| `categories` unique `(family_id, id, type)` | Additive index so the database itself refuses a wrong-type or other-family category. |

### Full DDL (tested on a throw-away database)

```sql
-- Budgets, build step 1 (docs/BUDGET_MODULE_PLAN.md section 6). PROPOSAL: not applied anywhere.
-- Adds 3 tables and one empty column. No existing row is changed, no transaction or ledger rule is touched.

-- A category can be pointed at together with its type, so the database itself refuses an allocation or a loan
-- tagged with a category of the wrong type (or of another family).
alter table categories add unique (family_id, id, type);

-- Loans: the category their repayments count under (type 'loan'). Empty for every existing loan.
alter table loans add column category_id uuid;
alter table loans add column category_type text generated always as ('loan') stored;
alter table loans add constraint loans_category_fkey
  foreign key (family_id, category_id, category_type) references categories (family_id, id, type);

-- Months in which the family's budget is switched on. Open period (end_month null) = budgeting is on.
create table budget_periods (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  start_month date not null check (start_month = date_trunc('month', start_month)::date),
  end_month date check (end_month >= start_month and end_month = date_trunc('month', end_month)::date), -- last month included
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (family_id, id),
  unique (family_id, start_month),
  foreign key (family_id, created_by) references members (family_id, id)
);
create unique index budget_one_open_period on budget_periods (family_id) where end_month is null;

-- The monthly amount per category, as versions: the one with the latest effective_month on or before a month applies to it.
create table budget_allocations (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  category_id uuid not null,
  area text not null check (area in ('expense', 'investment', 'loan')),
  effective_month date not null check (effective_month = date_trunc('month', effective_month)::date),
  base_paise bigint not null check (base_paise >= 0 and base_paise <= 10000000000000), -- 0 = deliberately zero; no row = not budgeted
  carry_mode text not null default 'reset' check (carry_mode in ('reset', 'unused', 'unused_overspend')),
  active boolean not null default true, -- false = stopped from this month on
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (family_id, id),
  unique (family_id, category_id, effective_month),
  foreign key (family_id, category_id, area) references categories (family_id, id, type),
  foreign key (family_id, created_by) references members (family_id, id)
);
create index budget_allocations_lookup on budget_allocations (family_id, category_id, effective_month desc);

-- Who changed what. Holds budget settings only, never transaction details. Insert-only.
create table budget_audit (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null default current_family() references families(id),
  actor_id uuid not null,
  action text not null check (action in ('enable', 'disable', 'set_allocation', 'deactivate', 'set_loan_category')),
  category_id uuid,
  effective_month date,
  old_value jsonb,
  new_value jsonb,
  at timestamptz not null default now(),
  foreign key (family_id, actor_id) references members (family_id, id)
);
create index budget_audit_family on budget_audit (family_id, at desc);

-- Past stays past: an amount for a month before this one (India time) cannot be added, edited or deleted.
-- (The app additionally allows editing the current month only in a family's first budget month.)
create function trg_budget_alloc_frozen() returns trigger language plpgsql as $$
declare this_month date := date_trunc('month', now() at time zone 'Asia/Kolkata')::date;
begin
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.effective_month < this_month) or (tg_op <> 'DELETE' and new.effective_month < this_month) then
    raise exception 'budget amounts are never deleted, and a past month cannot be added or changed; use this month or a later one';
  end if;
  return coalesce(new, old);
end $$;
create trigger budget_alloc_frozen before insert or update or delete on budget_allocations for each row execute function trg_budget_alloc_frozen();

-- Two open or overlapping budget periods in one family are refused.
create function trg_budget_period_overlap() returns trigger language plpgsql as $$
begin
  if exists (select 1 from budget_periods p where p.family_id = new.family_id and p.id <> new.id
      and p.start_month <= coalesce(new.end_month, 'infinity') and new.start_month <= coalesce(p.end_month, 'infinity')) then
    raise exception 'budget periods may not overlap';
  end if;
  return new;
end $$;
create trigger budget_period_overlap before insert or update on budget_periods for each row execute function trg_budget_period_overlap();

revoke delete on budget_periods, budget_allocations, budget_audit from hms_app;
revoke update on budget_audit from hms_app;

do $$ declare t text; begin
  foreach t in array array['budget_periods', 'budget_allocations', 'budget_audit'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy family_lock on %I using (family_id = current_family()) with check (family_id = current_family())', t);
  end loop;
end $$;
```

### What was tested on the throw-away database

Applied after migrations 001 to 014, then probed with real inserts. Results: wrong-area category refused, negative amount refused, day other than the 1st refused, duplicate month refused, past-month insert refused, deleting an allocation refused, loan with an expense category refused, loan with no category allowed, second open period refused, overlapping period refused, the app role cannot delete budget rows or edit audit rows, and with no family set it sees zero rows. The rollback script ran clean and left the two test loans intact. A date-only caveat: the "edit a past month" refusal is written the same way as the insert refusal but could not be exercised on an empty database (nothing old to edit); it gets a proper test in Phase 1.

### Rollback and backup plan

1. Before deploying: `scripts/backup-db.sh` (full dump outside the repo).
2. Deploy only after the owner approves the schema.
3. To undo: run the rollback script below. It drops the three tables and the column and removes the migration record. Existing transactions, loans, balances and reports are not affected, because nothing in the old tables depends on the new ones. Rolling back loses only budget settings entered since.

```sql
-- Undo of 015_budgets (only while no budget data matters; loans.category_id is dropped too).
drop table if exists budget_audit, budget_allocations, budget_periods;
drop function if exists trg_budget_alloc_frozen(), trg_budget_period_overlap();
alter table loans drop constraint if exists loans_category_fkey;
alter table loans drop column if exists category_id, drop column if exists category_type;
alter table categories drop constraint if exists categories_family_id_id_type_key;
delete from schema_migrations where name = '015_budgets.sql';
```

### Row-level security, scoping and tests

All three tables carry `family_id uuid not null default current_family()`, composite foreign keys, `unique (family_id, id)`, forced row-level security and the standard `family_lock` policy, exactly like migration 014. The existing "schema check" test in `test/scoping.test.ts` already fails for any family table that is not locked, so it will cover them; the `TABLES` list there will be extended and a two-family test added.

### Concurrency and double saves

Every admin save runs inside the existing `locked()` helper (`src/limits.ts`, a per-family advisory lock) in one database transaction: amounts, audit row and period change succeed or fail together. A save is an upsert on `(family, category, effective month)`, so a repeated submit produces identical rows. The form carries the time of the last budget change it was based on; a stale form is refused with "The budget was changed by someone else. Reload and try again." There is no month initialisation step at all (nothing to race).

### Historical correction

Amounts are versions that cannot be edited once their month has passed (database trigger plus app rule). Actuals and carry are derived, so backdated entries and voids correct the affected month and every later carry automatically.

---

## 7. Security plan

| Rule | How |
|---|---|
| Only the owner changes budgets | `needAdmin` on every settings route (403 page for members) **and** a check inside the service functions, so a direct call is also refused. |
| Members see totals only | The budget service returns sums per category/area/family and nothing else: no transaction id, account, member or receipt. It deliberately ignores the member's account permissions (as the brief requires) and nothing else. Entry lists and `/entries` rules are unchanged. |
| No per-account or per-member breakdown | Not built; there is no query that could return one. |
| Family isolation | The budget uses the request-scoped database handle (`requestDb`), so row-level security applies; a family id is never read from the form. A category or loan id from another family is "not found" (404) and cannot be saved. |
| Hostile ids | Category ids are checked against the family's active categories of the right type before saving. |
| Inactive members | The existing login check already blocks them on every route. |
| HTML safety | The existing `html` template escapes all values. Names are escaped; tests use names full of HTML. |
| Budget code never moves money | The module calls no `addEntry`, `voidEntry` or ledger writer; a test compares every money table before and after each budget action (same pattern as the reminders test). |
| **Pre-existing gap to know about** | The app has **no CSRF token**; it relies on `SameSite=Lax` cookies. Budget forms will behave like every other form. It is not fixed here (out of scope); worth a separate hardening item. |

---

## 8. Entry screen hint (no JavaScript needed)

The brief asks for a hint after category and date are chosen. Plan: render the category list on `/add` with the remaining amount in each label, for example "Groceries (₹3,000 left)" or "Fuel (over by ₹400)", for the current month, plus a one-line note under the list. After saving, the "Saved." message adds "Groceries: ₹2,200 left of ₹10,000 for December". This is native, accessible and works with JavaScript off. A live preview of "left after this amount" could be added later with a tiny script; not in V1 unless you want it. Loans: no hint on the Add screen in V1 (the loan is chosen, not a category); the loan's budget line shows on the Budget page. Transfers and income show no hint; a month outside the budget period shows no hint.

---

## 9. Test plan

* Pure maths tests: all spec examples, zero allocation, deficit, exact limit, over 100 percent, large paise, February and leap year, year rollover, gaps.
* Database tests (throw-away DB): each AT row below; two families; guessed ids; hostile category ids; concurrent saves; backdated entry and void; loan category; migration up and down.
* Route tests: owner vs member vs inactive member; direct POSTs; the four-account example (response HTML searched for any other account's names or details).
* Screen tests: every state in spec section 8 (disabled, enabled but empty, future start, over budget, unbudgeted, hidden category, bad month, failed save keeps values).
* Money safety: all money tables identical before and after every budget action.
* Regression: full `npm test` and `npm run typecheck`, no assertion weakened, final counts compared with the 176 baseline.
* Browser: screenshots at 320, 360, 390, 414, 768, 1024, 1280 px for owner and member, enabled and disabled, empty and populated, overspent, negative carry, long names, large INR, errors. Checks for overflow, keyboard, focus, contrast, 200 percent zoom, no-JS. Real iPhone, Android and screen-reader tests cannot be run from here and will be reported as not run.
* Synthetic data only; seed and browser scripts saved under `docs/screenshots-budget/`.

Acceptance matrix AT-01 to AT-26 is carried over unchanged; each row gets a test name in the handover.

---

## 10. Phases (stop and review after each)

| Phase | Content | Approval needed first |
|---|---|---|
| 0 (this document) | Plan and decisions | Your OK to start |
| 1 | Migration 015, pure calculation code, database and security tests | **Schema approval** |
| 2 | Owner setup and lifecycle, Budget page, loan category field | Phase 1 review |
| 3 | Home coverage and summary, Add-entry hints, menu links, shared CSS additions | Phase 2 review |
| 4 | Regression, hardening, screenshots, docs, handover, `CLAUDE.md` merge | Phase 3 review, owner sign-off |

Timing risk: the redesign thread edits `src/app.ts`, `src/views.ts` and `src/ui_css.ts`, which Phases 2 and 3 also touch. Build on top of the final redesign branch, after it is settled, to avoid conflicts. No merge, push or deploy happens without your word.

---

## 11. Decisions for the owner (spec section 14, plus new ones)

Plain-language recommendations. "Yes" means "approve my recommendation".

| # | Question | Recommendation | Why |
|---|---|---|---|
| 1 | **Loan categories.** The app stores no category on loan entries. How should repayments get a category? | Store the category **on the loan itself** (set once when adding the loan, changeable by the owner). Count only repayments of loans **you took**. Loans you gave are not counted. | Keeps Add Entry and the money rules untouched. Money lent out is not a family spending plan item. |
| 2 | Existing loans have no category. | Leave them blank; their repayments show under "Not in the budget" until the owner picks a category. No automatic change to your data. | Avoids guessing. |
| 3 | **Investments:** count money put in, or put in minus taken out? | Money **put in** only. | Matches "how much do we plan to invest". Note Home's Investment tile uses net, so labels will say "put in". |
| 4 | **Changing a monthly amount** | Takes effect **from next month**. Changing the current month is allowed only in the very first month of budgeting (to fix a typo). One-off change for a single month: **not in V1**, but the design leaves room (one small table later, nothing rebuilt). | Past months never change silently. |
| 5 | **Carry-forward** | Available for all three areas, set per category, default "reset". The ending month's setting decides. A category that is switched off stops; nothing carries on from it, and turning it back on starts fresh. A negative total is shown as "Over by ₹…", never hidden. | Simple to explain; no hidden debt. |
| 6 | **Coverage target** (money needed from income) | Use the full amounts for the month **including carry**. If a category's total is negative (an overspend carried in), count it as **₹0** for the target only. The budget page still shows the true negative. | Needed income cannot be negative; base and carry are shown separately on the budget page. |
| 7 | **Zero vs not budgeted; headline remaining** | A typed ₹0 is allowed and means "deliberately zero". No row means "not budgeted". Headline "left" = all budgeted amounts minus **all** spending, including not-budgeted spending. Each category's own left uses only its own spending. | Reconciles to the rupee. |
| 8 | **Turning budgeting off and on** | History stays. Off stops future months. On again starts a new period from the month you choose: no back-filling and no carry across the gap. | Clear and predictable. |
| 9 | **Alerts** | **None in V1** beyond on-screen text ("Over by ₹…"). No threshold settings, no bell changes, no emails. | Brief says no proactive alerts; avoids touching reminders. |
| 10 | **Design** | Use the finished redesign components as they are, plus two small shared additions: a taller progress bar with an "over" state, and a coverage block. No new library. Start from the latest redesign branch. | Keeps one visual language. |
| 11 | **No month-snapshot table** (deviation from the brief's list of entities) | Do **not** create a table of monthly copies. Versions that cannot be edited after their month are enough to keep history safe, and there is nothing to initialise, so no race or "after long inactivity" problem. A one-month override table can be added later. | Smallest schema; fewer ways to go wrong. If you prefer monthly copies anyway, say so before Phase 1. |
| 12 | **Entry hint** | Text beside each category plus a line in the "Saved" message (section 8). Live preview later, if wanted. | Works without JavaScript, fastest to enter. |
| 13 | **Where the budget lives in the menu** | "Budget" under Personal (everyone); "Budget settings" under Administration (owner). Home card links to it. No sixth tab. | Matches current menu. |

---

## 12. What could not be verified

* Whether the redesign branches are merged to `main` or pushed to GitHub (no local `main`; no network check made).
* Real-device, Safari/iOS, Android and screen-reader behaviour; only desktop Chromium is available here, at build time.
* Behaviour against the owner's real data (never touched). Performance with years of real history is reasoned, not measured; Phase 4 includes a synthetic long-history timing.
* The "edit a past month" database refusal (see section 6) is untested until Phase 1.
* No browser screenshots were taken in this planning step; no UI exists yet.

## 13. Approvals requested

1. Start of build (Phase 1). 2. Schema in section 6 (including the loans column). 3. Decisions in section 11 (or your changes). 4. Two shared CSS additions. 5. Later, after Phase 4: merging the design instruction into `CLAUDE.md`.
