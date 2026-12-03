# Budget Module V1: release, migration, backup and rollback

Status: **development complete. Owner acceptance and production approval pending.** Nothing has been pushed, merged or deployed.

## 1. What to release

| Item | Value |
|---|---|
| Git branch | `budget-final` (local only) |
| Base | `ui-phase-11` (`18a3ecb`, the finished redesign). The branch contains the redesign commits up to that point plus the budget commits, so the redesign must reach `main` first or together with it. Whether `ui-phase-11` is on GitHub was not checked. |
| Last code commit | `9585bf4` (Phase 5 build). Later commits on the branch are documentation only. Exact tip commit ID: reported in the closure message and shown by `git log -1 budget-final`. |
| Budget commits in order | `4d76a0c` plan, `e918086` phase 1, `dc099a5` phase 2, `f2e675a` phase 3, `1dbe413` phase 4, `d36e3c9` phase 5 plan, `9585bf4` phase 5 build |
| Dependencies | None added (`package.json` unchanged) |
| Env variables | None added |

## 2. Migration sequence

Migrations run automatically at app start, in file order, each once (recorded in `schema_migrations`).

| Order | File | What it does | Data changed? |
|---|---|---|---|
| ... | `001` to `014` | Existing (reminders is 014) | already applied |
| 1 | `015_budgets.sql` | Adds `budget_periods`, `budget_allocations`, `budget_audit`, the nullable column `loans.category_id`, a unique key on `categories`, triggers and row-level security | No existing row changes |
| 2 | `016_budget_cancel.sql` | Adds `budget_periods.cancelled_at`, replaces two unique rules, one trigger, the audit action list | No existing row changes |

Neither file is marked `requires-backup`, so `HMS_MIGRATE_CONFIRMED` is **not** needed. A backup is still required by this procedure (section 3). 016 must run after 015; the runner guarantees that.

## 3. Backup procedure (before the first deploy that contains 015)

1. **Staging or production on Coolify:** PostgreSQL resource, Backups, **Backup now**; download the file and check it is not empty. (Daily schedule: `docs/DEPLOY_COOLIFY.md`, "Backups".)
2. **Local Docker database:** `scripts/backup-db.sh` (writes a full dump to `~/hms-backups/`, refuses an empty file).
3. **Receipts folder:** copy the persistent volume as described in `docs/DEPLOY_COOLIFY.md` (the budget module does not touch receipts, but the release should leave nothing unprotected).
4. Record the backup file name and time in the release notes.
5. Test the restore once on a throw-away database before the production deploy.

## 4. Deploy (only after the owner approves; not done)

1. Owner approves merge and deploy in writing.
2. Take the backup (section 3).
3. Deploy the branch to **staging** first. At start the log shows 015 and 016 applying; `/healthz` returns `ok`.
4. Run `docs/BUDGET_STAGING_ACCEPTANCE_CHECKLIST.md`.
5. Production only after the owner's acceptance and production approval.

## 5. Rollback

| Situation | Action | Effect on data |
|---|---|---|
| Code is wrong, data fine (most cases) | Redeploy the previous commit or image tag (`docs/DEPLOY_COOLIFY.md`, "Rolling back"). The old code ignores the extra tables and the nullable column. | None. Budget data stays in the database for a later redeploy |
| Budget database objects must be removed | Take a fresh backup, then as the database **owner** run `docs/BUDGET_ROLLBACK.sql` (one transaction): drops the three budget tables, three functions, the `loans.category_id` column, the categories key, and removes the 015 and 016 rows from `schema_migrations`. A later deploy of the budget code re-applies the migrations cleanly. | **Loses budget settings, history and audit.** Transactions, ledger, loans (apart from the new category column), balances, reports and reminders are untouched |
| Data itself damaged (rare) | Restore the pre-deploy backup into the database, then redeploy the matching code. | Everything entered after the backup is lost |

`docs/BUDGET_ROLLBACK.sql` was tested on a throw-away PostgreSQL 17: migrate, add budget rows, run the script (tables and column gone), migrate again (tables and column back). It was not run on staging or production.
