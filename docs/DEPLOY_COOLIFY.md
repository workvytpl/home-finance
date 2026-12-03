# Deploy VeeduPay on Coolify (hms.vteamtech.in)

The repo has a `Dockerfile`. Coolify builds it from GitHub. The app needs two things: a PostgreSQL database and a folder for receipt photos that survives redeploys.

## Before you start (have these ready)

| What | Notes |
|---|---|
| Coolify login and a server | Already yours |
| DNS | An **A record** `hms` (for `hms.vteamtech.in`) pointing to the Coolify server's IP. Do this first; HTTPS needs it |
| GitHub access | Coolify must be able to read the repo (GitHub App or deploy key) |
| Zoho Mail values | The 4 `ZOHO_*` values from `docs/ZOHO_SETUP.md` (without them, emails go nowhere in production) |
| Two passwords | A strong database password (Coolify makes one for you) and a different strong `APP_DB_PASSWORD` that you invent |

## Step 1. Create the database

1. In your Coolify project: **New Resource → Database → PostgreSQL** (version 17 or newer is fine).
2. Leave the default user (`postgres`). It is the superuser the app needs for set-up.
3. Start it. Open it and copy the **Postgres URL (internal)**. It looks like `postgres://postgres:PASSWORD@<container-name>:5432/postgres`. This is your `DATABASE_URL`. Keep it internal, do not make the database public.

## Step 2. Create the app

1. **New Resource → Public/Private Repository (GitHub)**, pick the repo and the branch to deploy (`main` once merged).
2. **Build Pack = Dockerfile**. Base directory `/`. Port `3000`.
3. **Domains**: `https://hms.vteamtech.in`. Coolify gets the HTTPS certificate itself.
4. **Persistent Storage**: add a volume. Mount path (destination): `/data/receipts`. This is where receipt photos live. Without it they vanish at every deploy.
5. **Health check**: the image has one built in (`/healthz`). Nothing to set. If you enable Coolify's own check, use path `/healthz`, port 3000.

## Step 3. Environment variables

Set these on the app (Configuration → Environment Variables). Mark the secrets as **secret** (the "locked" option).

| Name | Value | Secret? |
|---|---|---|
| `DATABASE_URL` | The internal Postgres URL from step 1 | **Yes** |
| `APP_URL` | `https://hms.vteamtech.in` (used in email links and to turn on secure cookies) | No |
| `APP_DB_PASSWORD` | A strong password you invent. The app sets it on its own limited database user `hms_app` at every start, so it is safe to change later | **Yes** |
| `RECEIPTS_DIR` | `/data/receipts` (already the default in the image) | No |
| `ZOHO_CLIENT_ID` | From Zoho setup | No |
| `ZOHO_CLIENT_SECRET` | From Zoho setup | **Yes** |
| `ZOHO_REFRESH_TOKEN` | From Zoho setup | **Yes** |
| `ZOHO_ACCOUNT_ID` | From Zoho setup | No |
| `ZOHO_FROM` | `info@vteamtech.in` | No |
| `HMS_MIGRATE_CONFIRMED` | Leave **unset**. See "Updates that change data" below | No |
| `MAX_EMAILS_PER_HOUR`, `MAX_EMAILS_PER_DAY`, `MAX_FAMILIES_PER_USER`, `MAX_SIGNUPS_PER_IP_HOUR`, `LINK_MINUTES`, `RESEND_SECONDS` | Optional. Defaults are 60, 500, 3, 10, 10, 60 | No |

`PORT` is already 3000 in the image; do not set it. Do not set `SMTP_HOST` or `SMTP_PORT` (local test inbox only).

## How the two database users work

* `DATABASE_URL` is the **owner** connection (the superuser). The app uses it only at start-up, to create/upgrade tables and to create the limited user.
* The app then creates (first start) or updates the user **`hms_app`** with the password `APP_DB_PASSWORD`, closes the owner connection, and reconnects as `hms_app` (same host and database as `DATABASE_URL`). All normal traffic uses `hms_app`, which can only see its own family's data.
* So you never create `hms_app` yourself. You only supply `APP_DB_PASSWORD`.

## First deploy on an empty database

Press **Deploy**. At start the app creates all tables (13 steps), creates `hms_app`, and starts. This is safe on an empty database: the "back up first" safety stop only applies when there is already data, so you do **not** need `HMS_MIGRATE_CONFIRMED`.

Check:
1. The deployment log ends with `VeeduPay running at https://hms.vteamtech.in`.
2. Open `https://hms.vteamtech.in/healthz`: it shows `ok`.
3. Open `https://hms.vteamtech.in/login`: the VeeduPay login page.
4. Choose **Sign up**, use your email, open the email link (it must arrive from Zoho), set a password, create the family.
5. Add a test expense with a receipt photo, then redeploy and confirm the photo is still there.

If the log says `Missing env ...` or cannot connect, re-check `DATABASE_URL`.

## Updates that change data

If a future update says in its notes it "changes existing data" (migrations marked `requires-backup`), the app refuses to start on a database with data and the log says "Back up first". Then:
1. Run a backup now (step below).
2. Add `HMS_MIGRATE_CONFIRMED=yes`, deploy, wait until it is running.
3. **Remove** `HMS_MIGRATE_CONFIRMED` again.

## Backups (daily)

* **Database**: open the PostgreSQL resource → **Backups** → add a schedule, frequency `0 2 * * *` (every day 2 AM), keep e.g. 14. Add an S3-compatible storage under Coolify **Storages** if you want the backups copied off the server (strongly recommended). Do a **Backup now** once and download it to confirm it works.
* **Receipts folder**: Coolify does not back up app volumes by itself. Use the server's own backup/snapshot, or a daily job on the server that copies the volume (find it on the app's Persistent Storage page; the volume name is shown there) to the same off-server storage. Until this is set, receipts have no backup.

## Rolling back

* **App code went wrong**: app → **Deployments** → pick the last good deployment → **Redeploy** (or redeploy the previous Git commit). Data is not touched.
* **Data went wrong** (rare): restore the latest database backup into the PostgreSQL resource (Backups → Restore, or `psql` on a fresh database), then redeploy the code version that matches. A restored database already has `hms_app`; the app resets its password at start, so nothing else to do.
* Note: updates that add database tables are not undone by redeploying old code. The old code simply ignores extra tables. Use the backup only if data itself is damaged.

## Option B: deploy the ready-made image instead of building on Coolify

Every push to `main` runs the GitHub Action in `.github/workflows/docker.yml`. It builds the same Dockerfile and publishes the image to GitHub Container Registry as `ghcr.io/workvytpl/home-finance`, tagged `latest` and the short commit id (for example `:563b0b1`). A pull request only builds it (a check that it still builds), nothing is published. No stored secrets are used, only GitHub's built-in token.

| Way | Coolify setup | Good for |
|---|---|---|
| **A. Dockerfile from Git** (steps above) | New Resource → GitHub repository → Build Pack = Dockerfile | Simplest. Coolify builds on your server at each deploy |
| **B. Published image** | New Resource → **Docker Image** → image `ghcr.io/workvytpl/home-finance`, tag `latest` (or a commit id to pin a version). Port `3000`, same domain, volume and environment variables as above | Faster deploys, and you can roll back by choosing an older tag |

Pick one, not both. Everything else (database, variables, volume, backups) is identical.

What you must set:
1. **Package visibility.** After the first push to `main`, open GitHub → your profile → **Packages** → `home-finance` → **Package settings**. Either make it **Public** (Coolify then needs nothing), or keep it Private and add a registry login in Coolify (Servers → your server → Docker registry, user `workvytpl`, password a GitHub token with only the `read:packages` permission).
2. **Pushing the workflow file.** GitHub refuses a push that adds or changes a file under `.github/workflows/` unless the token used has the **Workflow** permission (classic token: tick `workflow`; fine-grained token: Workflows → Read and write). Use such a token for the push that first adds this file, or add the file in the GitHub web page.
3. In the repository's **Settings → Actions → General → Workflow permissions**, if packages fail to publish, choose "Read and write permissions".

Not tested: the workflow has not run on GitHub yet (it was only checked as valid YAML locally).

## Not covered here

Real Coolify was not available to test; the image was tested locally against a throwaway PostgreSQL (see the hand-off note). Coolify's screen names may differ slightly by version.
