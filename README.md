# VeeduPay (earlier name: Home Management System, HMS)

Developed by VTeamTech. Specs: `docs/PRD.md`, `docs/DATA_MODEL.md`.

## Run locally (needs Docker Desktop)

```bash
docker compose up -d --build
```

| What | Where |
|---|---|
| The app | http://localhost:3000 |

Real email through Zoho: see `docs/ZOHO_SETUP.md`. Without it, emails are printed to the app console (`docker compose logs -f app`).

First start: open the app and choose **Sign up**. Enter your email, copy the link from the app console, choose a password, then **Create family**: you become its owner. Invite more members from **Members**.

```bash
docker compose run --rm app npm test        # automated tests
docker compose run --rm app npm run typecheck
docker compose down                          # stop (data kept); add -v to wipe the database
```

`node_modules` and the database live in Docker, not in this folder.

## Settings (for the Coolify deploy)

Step-by-step deploy guide: `docs/DEPLOY_COOLIFY.md`.

Set these as environment variables. The full list with comments is in `.env.example`; the defaults suit local testing.

| Setting | Default | What it does |
|---|---|---|
| `DATABASE_URL` | none (required) | PostgreSQL address, owner role (must be a superuser): migrations and start-up only |
| `APP_URL` | `http://localhost:3000` | Address used in email links |
| `APP_DB_PASSWORD` | `hms_app` | Password of the app's own database role. **Set a real one in production** |
| `RECEIPTS_DIR` | `./receipts` | Where receipt photos are kept. Use a persistent volume |
| `MAX_EMAILS_PER_HOUR` / `MAX_EMAILS_PER_DAY` | 60 / 500 | Caps on all emails the app sends |
| `MAX_FAMILIES_PER_USER` | 3 | Families one person can create |
| `MAX_SIGNUPS_PER_IP_HOUR` | 10 | Sign-up attempts per network address per hour |
| `MAX_RESETS_PER_IP_HOUR` | 10 | "Forgot password" requests per network address per hour |
| `MAX_LOGIN_FAILS` / `LOGIN_WAIT_MINUTES` | 10 / 15 | Wrong passwords allowed per email and per network address before a wait |
| `LINK_MINUTES` / `RESEND_SECONDS` | 10 / 60 | How long verification and reset links last; wait before another link |
| `HMS_MIGRATE_CONFIRMED` | empty | `yes` only for the first start after a backup on a database that already has data |
| `ZOHO_*` | empty | Real email, see `docs/ZOHO_SETUP.md` |
