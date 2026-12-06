# Budget Module V1: release, migration, backup and rollback

Status: **Budget Module V1 and V1.1: development complete. Staging acceptance: Pending. Production approval: Pending.** Nothing from the hardening branch is pushed, merged or deployed (see the V1.1 hardening status at the end of this file for what is already on `ready-for-main`).

## 1. What to release

| Item | Value |
|---|---|
| Git branch | `budget-final` (local only) |
| Base | `ui-phase-11` (`18a3ecb`, the finished redesign). The branch contains the redesign commits up to that point plus the budget commits, so the redesign must reach `main` first or together with it. Whether `ui-phase-11` is on GitHub was not checked. |
| Final code commit | `d585a72144999cbb4b5a71d439dd4e6f04daeedd` (adds the last test). Application code and tests are frozen at this commit; every later commit on the branch is documentation only. |
| Final tip of the branch | Recorded in `docs/BUDGET_FINAL_COMMIT.txt` (the commit that adds that file is the tip) and verifiable with `git rev-parse budget-final`. |
| Budget commits in order | `4d76a0c` plan, `e918086` phase 1, `dc099a5` phase 2, `f2e675a` phase 3, `1dbe413` phase 4, `d36e3c9` phase 5 plan, `9585bf4` phase 5 build, `d585a72` loan-category history test (final code) |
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

## 3. Release gates (mandatory; none may be skipped)

| Gate | Requirement | Evidence to record |
|---|---|---|
| **G1. Verified backup** | A full database backup is taken immediately before the deploy that contains 015, is non-empty, and is downloaded to a second location | File name, size, time, who took it, where the copy is |
| **G2. Successful isolated restore** | That same backup is restored into a **separate, throw-away database** (never the live one) and the restore finishes with no error. Row counts of the key tables equal the source's. The app starts against the restored copy and `/healthz` returns `ok` | Restore command output (exit 0), the count query output for source and restored copy side by side |
| **G3. Rollback rehearsal** | On the restored copy: apply 015 and 016 (start the new code), then run `docs/BUDGET_ROLLBACK.sql`, then start the new code again | Output showing the tables gone after rollback and back after the restart |
| **G4. CSRF resolved before public production release** | `docs/SECURITY_TASK_CSRF.md` is completed, tested and approved (built on branch `csrf-protection`, tests green; met once merged and released). It is **not** a gate for owner acceptance on staging, but it **is** a gate for any public production release | Approved CSRF task result |
| **G5. Owner acceptance on staging** | `docs/BUDGET_STAGING_ACCEPTANCE_CHECKLIST.md` signed off | Signed checklist |
| **G6. Production approval** | Explicit written owner approval to merge and deploy | The approval message |

G1 to G3 must be passed **for staging and again for production** (a new backup for each deploy).

### Backup (G1)

1. **Coolify:** PostgreSQL resource, Backups, **Backup now**; download the file. **Local Docker database:** `scripts/backup-db.sh` (plain SQL dump with `--clean --if-exists`, refuses an empty file).
2. Check it is not empty and ends normally: `wc -c <file>` and `tail -3 <file>` (a plain dump ends with `PostgreSQL database dump complete`).
3. Copy it off the server (S3-compatible storage or another machine) and note the file name and time.
4. Receipts folder: copy the persistent volume as in `docs/DEPLOY_COOLIFY.md` (the budget module does not touch receipts, but the release must leave nothing unprotected).

### Isolated restore test (G2)

Never restore into the live database. Use a scratch PostgreSQL 17 (a local container is enough):

```
docker run -d --name restore-check -e POSTGRES_USER=hms -e POSTGRES_PASSWORD=hms -e POSTGRES_DB=hms postgres:17-alpine
docker exec restore-check createdb -U hms restore_test
docker exec -i restore-check psql -U hms -d restore_test -v ON_ERROR_STOP=1 -q < <backup-file>.sql
```

Then run this on **both** the source (read only) and `restore_test`, and compare the lines:

```
select (select count(*) from families) families, (select count(*) from members) members, (select count(*) from accounts) accounts,
       (select count(*) from categories) categories, (select count(*) from transactions) transactions, (select count(*) from ledger_entries) ledger_entries,
       (select count(*) from loans) loans, (select count(*) from investments) investments, (select count(*) from schema_migrations) migrations;
```

Start the application against `restore_test` (set `DATABASE_URL` to it) and open `/healthz`. Remove the scratch database afterwards (`docker rm -f restore-check`). This procedure was run on a seeded throw-away database on 03/12/2026: dump 101,500 bytes, restore exit 0, row counts identical. It has **not** yet been run on a real staging or production backup.

### Rollback rehearsal (G3)

On the restored copy: start the new code (015 and 016 apply), run `docs/BUDGET_ROLLBACK.sql` as the database owner, confirm `select count(*) from information_schema.tables where table_name like 'budget_%'` returns 0 and `loans.category_id` is gone, then start the new code again and confirm the tables return.

## 4. Deploy (only after the owner approves; not done)

1. Owner approves merge and deploy in writing.
2. Pass gates G1 to G3 (section 3).
3. Deploy the branch to **staging** first. At start the log shows 015 and 016 applying; `/healthz` returns `ok`.
4. Run `docs/BUDGET_STAGING_ACCEPTANCE_CHECKLIST.md`.
5. Production only after G4 (CSRF resolved before public release), G5 (owner acceptance) and G6 (production approval), with G1 to G3 repeated for production.

## 5. Rollback

| Situation | Action | Effect on data |
|---|---|---|
| Code is wrong, data fine (most cases) | Redeploy the previous commit or image tag (`docs/DEPLOY_COOLIFY.md`, "Rolling back"). The old code ignores the extra tables and the nullable column. | None. Budget data stays in the database for a later redeploy |
| Budget database objects must be removed | Take a fresh backup, then as the database **owner** run `docs/BUDGET_ROLLBACK.sql` (one transaction): drops the three budget tables, three functions, the `loans.category_id` column, the categories key, and removes the 015 and 016 rows from `schema_migrations`. A later deploy of the budget code re-applies the migrations cleanly. | **Loses budget settings, history and audit.** Transactions, ledger, loans (apart from the new category column), balances, reports and reminders are untouched |
| Production deploy failed a gate or the restore test failed | Stop. Do not deploy. Fix the backup or restore process first | None |
| Data itself damaged (rare) | Restore the pre-deploy backup into the database, then redeploy the matching code. | Everything entered after the backup is lost |

`docs/BUDGET_ROLLBACK.sql` was tested on a throw-away PostgreSQL 17: migrate, add budget rows, run the script (tables and column gone), migrate again (tables and column back). It was not run on staging or production.

## V1.1 addendum: migration 017 (account selection)

V1.1 is a separate incremental release (`docs/BUDGET_V1_1_HANDOVER.md`). It adds migration `017_budget_view.sql` (one nullable column on `members`; no existing row changes). Same gates as above: backup (G1), restore test (G2) and rollback rehearsal (G3) before any deploy; production only with explicit owner approval. Rollback of the column: `alter table members drop column budget_view;` (the V1.1 code must be rolled back first or the Budget page will fail to read it).

## V1.1 hardening status (06/12/2026)

- **Branches and pushes.** Earlier text in this file saying nothing was pushed predates the Coolify and V1.1 merges. GitHub `ready-for-main` is at `2c98faa` (V1, CSRF, header fix, Coolify, V1.1 with migration 017); `main` is behind it. Final hardening is on local branch `budget-v1-1-hardening` (from `2c98faa`), **not pushed**; its tip is given in `docs/BUDGET_V1_1_HANDOVER.md`.
- **G4 (CSRF).** Now merged into `ready-for-main` and unit-tested (`test/csrf.test.ts`); verified in a real browser on a local build for the account-preference save (valid, missing, invalid, other-session token and foreign Origin). **Still to do:** the same check once on staging over HTTPS by the owner, and release.
- **Reconciliation.** `scripts/budget_reconcile.sql` (read-only) returned 0, 0, 0, 0 on throwaway test data. It has **not** been run on staging or production; that needs the owner's explicit approval of access and execution first. Any non-zero count is reported, never repaired by the script.
- **Tests.** 253 of 253, typecheck clean. Defects H1 (Entries filters) and H2 (keyboard focus under the bottom bar, one shared-CSS rule) fixed with owner approval, each in its own commit.
