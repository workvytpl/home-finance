# Deploy VeeduPay on Coolify (hms.vteamtech.in)

**How it works:** you push code to GitHub, a GitHub Action (`.github/workflows/docker.yml`) builds the Docker image and publishes it to `ghcr.io/workvytpl/home-finance`, and Coolify only **pulls that ready image** and runs it. Coolify never builds on your server (that is slow). The app needs two things: a PostgreSQL database and a folder for receipt photos that survives redeploys.

## Before you start (have these ready)

| What | Notes |
|---|---|
| Coolify login and a server | Already yours |
| DNS | An **A record** `hms` (for `hms.vteamtech.in`) pointing to the Coolify server's IP. Do this first; HTTPS needs it |
| GitHub | The workflow must have run once on `main` so the image exists (see "Publishing the image" below). Coolify does **not** need repo access, only access to the image |
| Zoho Mail values | The 4 `ZOHO_*` values from `docs/ZOHO_SETUP.md` (without them, emails go nowhere in production) |
| Two passwords | A strong database password (Coolify makes one for you) and a different strong `APP_DB_PASSWORD` that you invent |

## Step 1. Create the database

1. In your Coolify project: **New Resource → Database → PostgreSQL** (version 17 or newer is fine).
2. Leave the default user (`postgres`). It is the superuser the app needs for set-up.
3. Start it. Open it and copy the **Postgres URL (internal)**. It looks like `postgres://postgres:PASSWORD@<container-name>:5432/postgres`. This is your `DATABASE_URL`. Keep it internal, do not make the database public.

## Step 2. Create the app (from the ready image)

1. **New Resource → Docker Image** (under "Docker Based"). Do **not** pick the GitHub repository options; those build on the server.
2. Image: `ghcr.io/workvytpl/home-finance`, Tag: `latest`. Pick your server and click **Continue**.
3. The package is **Public**, so Coolify needs no login (see "Public package" below).
4. Open the app → **Configuration → General**: Port Exposes `3000`. **Domains**: `https://hms.vteamtech.in` (Coolify gets the HTTPS certificate itself).
5. **Persistent Storage → Add**: volume, destination path `/data/receipts`. Without it receipt photos vanish at every deploy.
6. **Health check**: the image has one built in (`/healthz`). Nothing to set. If you enable Coolify's own check, use path `/healthz`, port 3000.
7. Set the limits in **Resource Limits** (see "Resource limits" below), then do Step 3.

### Public package (chosen: no login needed)

GitHub → your profile → **Packages → home-finance → Package settings → Danger Zone → Change visibility → Public**. Anyone can then pull the image, so no secret may be in it (none is: all secrets are Coolify variables). Coolify needs nothing more.

*Optional, only if you ever make it Private:* create a GitHub classic token with only `read:packages`, then in Coolify add a Docker registry login for `ghcr.io` (user `workvytpl`, password the token), or run `docker login ghcr.io -u workvytpl` once on the server.

## Step 3. Environment variables

Set these on the app (Configuration → Environment Variables). Mark the secrets as **secret** (the "locked" option).

| Name | Value | Secret? |
|---|---|---|
| `DATABASE_URL` | The internal Postgres URL from step 1 | **Yes** |
| `APP_URL` | `https://hms.vteamtech.in` (used in email links and to turn on secure cookies) | No |
| `OWNER_DB_PASSWORD` | A strong password you invent (letters and digits only). The app gives it to the owner login `hms_owner`. See "Leaving the master database login" | **Yes** |
| `APP_DB_PASSWORD` | A strong password you invent. The app sets it on its own limited database user `hms_app` at every start, so it is safe to change later | **Yes** |
| `RECEIPTS_DIR` | `/data/receipts` (already the default in the image) | No |
| `ZOHO_CLIENT_ID` | From Zoho setup | No |
| `ZOHO_CLIENT_SECRET` | From Zoho setup | **Yes** |
| `ZOHO_REFRESH_TOKEN` | From Zoho setup | **Yes** |
| `ZOHO_ACCOUNT_ID` | From Zoho setup | No |
| `ZOHO_FROM` | `info@vteamtech.in` | No |
| `HMS_MIGRATE_CONFIRMED` | Leave **unset**. See "Updates that change data" below | No |
| `MAX_EMAILS_PER_HOUR`, `MAX_EMAILS_PER_DAY`, `MAX_FAMILIES_PER_USER`, `MAX_SIGNUPS_PER_IP_HOUR`, `MAX_RESETS_PER_IP_HOUR`, `MAX_LOGIN_FAILS`, `LOGIN_WAIT_MINUTES`, `LINK_MINUTES`, `RESEND_SECONDS` | Optional. Defaults are 60, 500, 3, 10, 10, 10, 15, 10, 60 | No |

`PORT` is already 3000 in the image; do not set it.

## How the two database users work

* `DATABASE_URL` is the **owner** connection (`hms_owner`, or the superuser before the switch below). The app uses it only at start-up, to create/upgrade tables and to create the limited user.
* The app then creates (first start) or updates the user **`hms_app`** with the password `APP_DB_PASSWORD`, closes the owner connection, and reconnects as `hms_app` (same host and database as `DATABASE_URL`). All normal traffic uses `hms_app`, which can only see its own family's data.
* So you never create `hms_app` yourself. You only supply `APP_DB_PASSWORD`.
* Since migration 025 there is a third login, **`hms_owner`**. It owns the tables like the master login did, but it is not a superuser, so it cannot run programs on the database server or touch other databases. Production should start with `hms_owner`, not the master login.

## Leaving the master database login (once)

1. In Coolify, add `OWNER_DB_PASSWORD` (a new random password, letters and digits only) and deploy a version that has migration 025. While the app still starts with the master login it creates `hms_owner` and gives it this password. The log shows a warning that the master login is still in use; that is expected for this step.
2. Change the app's `DATABASE_URL` in `docker-compose.coolify.yml` to `postgres://hms_owner:${OWNER_DB_PASSWORD}@db:5432/postgres` (this is a change in git: merge it on GitHub) and redeploy. The warning is gone.
3. To undo step 2, revert that change and redeploy: the master login still works. `docs/OWNER_ROLE_ROLLBACK.sql` removes `hms_owner` completely, but it is never required.

To change `OWNER_DB_PASSWORD` later, do step 1 again: put the master login back, deploy with the new password, then switch back.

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

## Publishing the image (GitHub Action)

| Event | Result |
|---|---|
| Pull request | Builds only, as a check. Nothing published |
| Push to `main` | Publishes `:latest` and `:<short commit id>` (for example `:563b0b1`) |
| Push a tag like `v1.2.0` (`git tag v1.2.0 && git push origin v1.2.0`) | Also publishes `:1.2.0` (a friendly name for a release) |

Layers are cached between runs, so after the first build (a few minutes) a build takes about a minute. Only GitHub's built-in token is used, no stored secrets.

What you must set up once:
1. **Pushing the workflow file.** GitHub refuses a push that adds or changes a file under `.github/workflows/` unless the token has the **Workflow** permission (classic token: tick `workflow`; fine-grained: Workflows → Read and write). Or add the file in the GitHub web page.
2. Repository **Settings → Actions → General → Workflow permissions**: choose **Read and write permissions** (needed to publish the image).
3. After the first push to `main`, open the **Actions** tab and check the run is green, then **Packages → home-finance** shows the image. Set it **Public** (see Step 2).

## Updating (how Coolify picks up a new image)

| Way | How | Recommended |
|---|---|---|
| **Manual** | After the Action is green, open the app in Coolify and click **Redeploy**. With tag `latest`, Coolify pulls the newest image | **Yes, start with this.** Nothing to set up, and you choose when |
| Automatic | Coolify app → **Webhooks** shows a Deploy Webhook URL; it needs a Coolify API token and must be called by a final workflow step. This means adding a stored secret to GitHub, so it is not set up in the workflow. Ask if you want it | Later, if manual becomes a chore |

## Rolling back

* **Back to an older version (app code went wrong)**: app → **Configuration → General** → change the image **Tag** from `latest` to an older commit id (find it in GitHub → Packages → home-finance → versions, or the Actions run for that commit) → **Deploy**. To go forward again, set the tag back to `latest` and redeploy. Data is not touched.
* **Data went wrong** (rare): restore the latest database backup into the PostgreSQL resource (Backups → Restore, or `psql` on a fresh database), then deploy the version that matches. A restored database already has `hms_app`; the app resets its password at start.
* Updates that add database tables are not undone by an older image. The old code simply ignores extra tables. Use the backup only if data itself is damaged.

## Resource limits (CPU, memory, disk I/O)

These are enforced by Docker when the container runs, so they are set in Coolify (or in the compose file), **not** in the Dockerfile. The Dockerfile only does what it can: Node is told to stay under 384 MB (`NODE_OPTIONS`), runs as a non-root user, stops cleanly (tini + SIGTERM) and has a health check.

**Shared server: why the limits matter.** Other apps run on the same Coolify server. Without limits, one busy or buggy container can eat all memory or CPU and slow or kill the others. The limits below keep VeeduPay inside a fixed box, and the PostgreSQL `max_connections = 40` cap stops it from hogging database slots and its memory. VeeduPay can use at most **1 CPU and 1 GB RAM** in total (app + database). Make sure the server still has that much free after your other apps, and keep the other apps' own limits too.

**Chosen values (512 MB and 0.5 CPU each).**

| Setting (Coolify → resource → **Resource Limits**) | App | PostgreSQL |
|---|---|---|
| Maximum memory limit | `512m` | `512m` |
| Maximum memory swap limit | `512m` (same = no swap) | `512m` |
| Memory reservation (soft) | `256m` | `256m` |
| Number of CPUs | `0.5` | `0.5` |
| CPU weight / shares | `512` | `1024` |

If the app goes above its memory limit it is killed and restarted by Docker. If you raise the memory limit, raise `NODE_OPTIONS=--max-old-space-size` (in the Dockerfile, or as an environment variable in Coolify) to about 75% of it.

**PostgreSQL settings** (sized for 512 MB): in Coolify open the PostgreSQL resource → **Configuration** → the custom PostgreSQL configuration field (name varies by version) and add:
```
shared_buffers = 128MB
effective_cache_size = 256MB
work_mem = 4MB
maintenance_work_mem = 64MB
max_connections = 40
```
The app uses at most about 10 connections. For a 1 GB limit use `shared_buffers = 256MB`, `effective_cache_size = 512MB`.

**Disk I/O, process count, open files.** Coolify's Resource Limits tab has no fields for these. They are available in the optional compose file `docker-compose.coolify.yml` (pids_limit 200, nofile 4096, block I/O weight). Use that file only if you choose **New Resource → Docker Compose** instead of the steps above; it also contains the database, and you would then not create a separate PostgreSQL resource (and lose Coolify's Backups screen for it). For a family app the memory and CPU limits above are enough; I/O limits are optional.

## Not covered here

Real Coolify and real GitHub runs were not available to test; the image was tested locally against a throwaway PostgreSQL with the 512 MB / 0.5 CPU limits (starts, migrates, `/healthz` ok, stops in under a second). Coolify's screen names may differ slightly by version.
