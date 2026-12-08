# Budget V1.1: fresh production install plan (revised 07/12/2026)

Status: **PLAN ONLY, awaiting your written approval.** Nothing has been pushed, merged or deployed.

**What changed from the last version:** production at `veedupay.vteamtech.in` is a **first-ever install on a new, empty database**. There is no existing data to back up, no older image to roll back to, and nothing to lose. So the real-data backup and restore steps fall away; what stays is a rehearsal on throwaway data, the first-start migration check, reconciliation, and the HTTPS and CSRF check.

## 1. Closure record (unchanged)

| Item | Value |
|---|---|
| Frozen code | `d0a2886da8c8c51fded5b02ae25734c035ca18fe` (branch `budget-v1-1-hardening` = `origin/ready-for-main`), 253 of 253 tests, tsc clean |
| Extra commit (you approved) | `165019b` on the local branch: `docs/BUDGET_ROLLBACK.sql` also undoes migration 017. Documentation only, **local, not pushed** |
| `main` on GitHub | `4d0cea8`; `ready-for-main` is 93 commits ahead |
| Migrations | 015, 016, 017 (plus 001 to 014 from earlier modules; all run from scratch on an empty database) |
| Evidence | `BUDGET_V1_1_HANDOVER.md` (root), `docs/BUDGET_V1_1_HANDOVER.md`, `docs/BUDGET_V1_1_ACCEPTANCE.md`, `docs/screenshots-budget-v1-1-hardening/final/` (172 PNGs; brief says 154, to be checked) |
| Follow-ups | F1 480px-high focus residual, F2 extreme-width overflow (shared UI tasks); F3 flaky `signup.test.ts` (tech debt); F4 one-month override (deferred) |
| Design standards | CLAUDE.md section 7 unchanged |

## 2. Which gates still make sense on an empty database

| Gate | On a fresh install | Decision |
|---|---|---|
| G1 Backup | An empty database has nothing to protect. **But** set up the daily Coolify backup schedule now, before real data arrives | Replace with: schedule daily backups (step 4); take the first backup after the first real entry |
| G2 Isolated restore | Meaningless on empty data | Do it later, once, after the first week of real data (a restore test of a real backup). Until then, no real data is at risk |
| G3 Rollback rehearsal | Still useful: proves the 017-inclusive script works | Run on a **throwaway local database with synthetic data** (no real data involved), before the merge |
| Reconciliation (4 counts = 0) | On an empty production database it is trivially 0 and proves little | Run it (a) on the throwaway database with synthetic data before the merge, and (b) on production after the first test entries (step 12). All four must be 0. A non-zero count stops everything; never repaired by script or by me |
| G4 CSRF over HTTPS | Fully applies | Step 11 |
| Rolling back code | There is no older image. If the new image fails, you stop the app or fix forward; there is nothing to restore | Noted; the database is disposable until real data exists, so the safest "rollback" is: delete the empty database and redeploy |

## 3. Plan (ordered; each gate is a stop)

Key: **P** = you, **C** = Claude. I have no access to GitHub or Coolify from here; you do the actions and paste results.

| # | Step | Who | Stop gate |
|---|---|---|---|
| 0 | Approve this plan in writing | P | **Approval 0** |
| 1 | **Rehearsal on throwaway data (local):** scratch Postgres container, run the app so 001 to 017 apply from empty (this is also the first-run migration check), load synthetic data (`docs/screenshots-budget-v1-1-hardening/seed-and-serve.ts`), run `docs/BUDGET_ROLLBACK.sql` (with the 017 line), confirm budget tables, `loans.category_id`, `members.budget_view` and the 015 to 017 rows are gone, start the app again and confirm they return, then run `scripts/budget_reconcile.sql` (four counts 0). Remove the container afterwards | C | Stop on any failure |
| 2 | **Push the extra commit.** `165019b` must be on `ready-for-main` to be in the PR. Pushing needs your yes: say "push 165019b to ready-for-main". I push to `ready-for-main` only (a fast-forward from `d0a2886`), nothing to `main`. (If you prefer exactly `d0a2886`, skip this; the rollback script is then run from the local file.) | C, after P's yes | **Approval 1: push** |
| 3 | **Merge the PR** (click-by-click in section 4) | P | **Approval 2: merge**, after steps 1 and 2 pass |
| 4 | **Check the image is built:** GitHub, Actions, the `docker` run for `main` is green; Packages, `home-finance` shows `:latest` and a short-sha tag. Make the package **Public** if it is not | P | Stop if red |
| 5 | **Create the Coolify resources** (section 5): PostgreSQL, then the Docker-image app, variables, domain, limits. Schedule the daily database backup now | P (I can check screenshots or pasted values) | |
| 6 | **Deploy:** click Deploy. Log must show migrations applying to the empty database, then `VeeduPay running at https://veedupay.vteamtech.in` | P | **Approval 3: deploy**. If it fails, send me the log; empty database means fix forward |
| 7 | **Smoke checks:** `/healthz` shows `ok`; `/login` loads; padlock/HTTPS valid | P | |
| 8 | **Create the owner:** Sign up with your email, open the email link (it must arrive from Zoho), set a password, create the family. Do **not** use a real family name if you only want to test; the first family is the real one, so decide now: real family or a test family you will remove later | P | Decide before this step |
| 9 | **Add an account, members and categories; add a test income and expense**; add a receipt photo, redeploy once, confirm it persists (receipts volume) | P | |
| 10 | **Budget acceptance** (use a dedicated test family, or your real family if you chose real in step 8): `docs/BUDGET_STAGING_ACCEPTANCE_CHECKLIST.md` sections A, B, C and the V1.1 account-view cases in `docs/BUDGET_V1_1_ACCEPTANCE.md`. Invite the second tester as a family member (email invite) for section C | P and the second tester | Defects: log, no fix without approval |
| 11 | **HTTPS and CSRF check:** cookie `Secure`; save the Budget account selection (works); missing token, wrong token, token from another session and a foreign `Origin` are each refused. I give the exact steps | P | Gate G4 |
| 12 | **Reconciliation on production (read-only):** run `scripts/budget_reconcile.sql` (Coolify database terminal or any `psql`; no writes). Paste the four numbers | P runs, C reads | **Approval 4: execution**. Non-zero: stop, report, never repair |
| 13 | **Existing-module regression:** login and logout, entries (income, expense, transfer), wallets and leakage, loans, investments, reminders, summary, receipt photo after redeploy | P | |
| 14 | **Real devices:** iPhone Safari (checklist section D) and Android Chrome (E): no sideways scroll, keyboard does not hide Save, bottom bar clear of notch, rotation, VoiceOver | P and tester | |
| 15 | **First real backup and one restore test** after the first real data (see G2), then sign-off (checklist G) and **Approval 5: V1.1 accepted** | P | |

## 4. Merge the PR: click by click (GitHub web)

Do this only at step 3, after steps 1 and 2 are done and you have approved.

1. Open `https://github.com/workvytpl/home-finance` and sign in as `workvytpl`.
2. Click the **Pull requests** tab, then the green **New pull request** button.
3. Set **base: `main`** (left) and **compare: `ready-for-main`** (right). GitHub shows the commits (about 94) and the changed files. Scroll through to confirm it is the work you expect.
4. Click **Create pull request**. Title for example: `Budget V1.1: release to main`. In the description add one line: 253 tests pass, migrations 015 to 017, no new dependency. Click **Create pull request** again.
5. Wait on the PR page for **Checks**: the `docker` build must show a green tick (it only builds, it does not publish, on a PR). If red, do not merge; send me the log link.
6. Click the green **Merge pull request** arrow. Choose **Create a merge commit** (keeps the history; do not choose Squash, it would flatten 94 commits into one). Click **Confirm merge**.
7. Do **not** tick "Delete branch" for `ready-for-main`; keep it.
8. Open the **Actions** tab. A new `docker` run for `main` starts; wait for the green tick (about a few minutes the first time). This run publishes the image.
9. Open **Packages** (right side of the repo page), `home-finance`: confirm `:latest` is new. Package settings, Danger Zone, **Change visibility**: set **Public** if it is not (Coolify then needs no login).
10. If the Action could not publish: repository **Settings, Actions, General, Workflow permissions**: choose **Read and write permissions**, Save, then re-run the failed job.

(If you would rather I open the PR for you, say so and I will do it with the GitHub CLI, still without merging; the merge stays your click.)

## 5. Coolify set-up for a fresh install (from `docs/DEPLOY_COOLIFY.md`)

| Step | What |
|---|---|
| DNS | Already done: `veedupay.vteamtech.in` points to the Coolify server. (The deploy doc says `hms.vteamtech.in`; use `veedupay.vteamtech.in` everywhere) |
| Database | New Resource, Database, PostgreSQL 17 or newer, default user `postgres`. Start it. Copy the **internal** Postgres URL; keep it not public |
| App | New Resource, **Docker Image** (not a GitHub option). Image `ghcr.io/workvytpl/home-finance`, tag `latest`. Domain `https://veedupay.vteamtech.in`; Coolify issues the HTTPS certificate |
| Variables | `DATABASE_URL` (internal URL, secret), `APP_URL=https://veedupay.vteamtech.in`, `APP_DB_PASSWORD` (a new strong password you invent, secret), `RECEIPTS_DIR=/data/receipts`, `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` (secret), `ZOHO_REFRESH_TOKEN` (secret), `ZOHO_ACCOUNT_ID`, `ZOHO_FROM=info@vteamtech.in`. Leave `HMS_MIGRATE_CONFIRMED` **unset** (empty database does not need it). Do not set `PORT`, `SMTP_HOST`, `SMTP_PORT`. Without the four Zoho values, sign-up emails go nowhere |
| Storage | Persistent storage for `/data/receipts` so photos survive redeploys |
| Limits | Memory 512m, swap 512m, reservation 256m, CPU 0.5, shares 512 (app); same for PostgreSQL with shares 1024; PostgreSQL settings from the deploy doc |
| Backups | PostgreSQL resource, Backups, schedule `0 2 * * *`, keep 14; add S3-compatible storage if available. Receipts volume: server snapshot or a daily copy job |
| Updates later | Manual **Redeploy** pulls the newest `latest`. Webhook auto-deploy later if you want, like GoBeez (needs a Coolify API token stored as a GitHub secret; decide separately) |

## 6. Risks

* No staging: the first full run of V1.1 on a server is the deploy itself. Step 1 (local rehearsal from empty) is the substitute, so it is not optional.
* Decide in step 8 whether your first family is real or a test family; anything entered is permanent unless you delete it.
* Without the Zoho values nobody can sign up. Have them ready before step 6.
* From the first real entry, a backup and a restore test (step 15) become mandatory.
* Pushing `165019b` changes `ready-for-main` (the branch you reviewed). That is why it needs your separate yes (step 2).

**Do you approve this plan in writing (Approval 0)? No push, merge or deploy happens until you do, and steps 2, 3 and 6 each stop for your yes.**
