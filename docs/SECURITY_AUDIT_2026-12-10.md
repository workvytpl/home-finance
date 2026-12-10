# VeeduPay security audit (10/12/2026)

Scope: code on `main` (8be51dd) plus a read-only look at the live site https://veedupay.vteamtech.in. Nothing was changed, pushed or deployed, and no production data was touched. No attack traffic was sent to the live site: only normal page loads to read its response headers.

## Summary

The core is in good shape. Database queries use placeholders throughout, pages escape what people type, CSRF protection works, every family table is locked by row-level security, reset and sign-up links are strong, single-use and short-lived, and uploads are checked by their real content. `npm audit` reports 0 known vulnerabilities, and no secrets are in the repository.

The gaps are mostly around the edges: nothing stops password guessing, the live site sends none of the standard browser-protection headers, a few limits can be used up by strangers to block emails for everyone, and the migration import can probably be used to crash the app. There are still no database backups.

## Findings (most serious first)

| # | Severity | What it is | Risk in plain words | Suggested fix |
|---|---|---|---|---|
| 1 | High | **Nothing limits password guessing** on `/login` (`src/app.ts:120`) | Anyone can try passwords for a known email address without limit. Each try also costs the server real CPU (0.5 CPU limit), so a guessing script also slows the site for everyone. | Allow 5 to 10 wrong tries per email and per visitor IP, then make them wait (the migration screen already does this for its password check). Needs finding #3's fix to see real IPs. |
| 2 | High (before real data) | **No database backup** (known open item) | One disk or server failure, or one bad migration, loses every family's records for good. | Finish the backup thread: daily automated backup off the server, plus one test restore. |
| 3 | Medium | **Browser-protection headers missing** (checked on the live site: no HSTS, X-Frame-Options/CSP, nosniff, Referrer-Policy, or Cache-Control) | (a) Another website can show VeeduPay invisibly inside its own page and trick a signed-in owner into clicking a button such as "Close account" (clickjacking). CSRF protection does not stop this. (b) Browsers are not told to always use HTTPS. (c) Money pages and receipt photos (cached 1 hour) can stay in the browser cache on a shared phone or computer. | One small piece of code that sets these headers on every reply: `Strict-Transport-Security`, `X-Frame-Options: DENY` (or CSP `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Cache-Control: no-store` on signed-in pages and receipts. A full Content-Security-Policy would mean moving the inline scripts, so it can come later. No new dependency needed. |
| 4 | Medium | **The app cannot see visitors' real IP addresses** (no `trust proxy` setting behind Coolify's proxy) | The "10 sign-ups per IP per hour" limit (`src/limits.ts`) then counts the whole world as one visitor: after 10 sign-ups in an hour, nobody else gets a sign-up email that hour. | Tell Express to trust exactly one proxy hop (`app.set('trust proxy', 1)`). One line. |
| 5 | Medium | **Strangers can use up the site-wide email allowance** (60/hour, 500/day for the whole site) | Someone can repeat sign-up or "Forgot password" requests for made-up addresses until the cap is reached. After that, nobody gets reset links, invites or sign-up emails until the cap clears. | Keep the overall cap, but add per-IP limits to "Forgot password" too (after #4), and a separate, smaller allowance for anonymous requests so invites and resets from signed-in owners still go out. |
| 6 | Medium (likely, not tested) | **Migration import can probably crash the app** (`src/migration.ts:148`, `src/migration_screens.ts`) | Anyone can sign up, create a family and then upload a package of up to 200 MB. The package itself sets how much memory the server uses to unlock it, up to about 512 MB. The app container has 512 MB in total, so one crafted file would likely get the app killed and restarted. Repeating it keeps the site down. | Only accept the unlock setting the app itself uses for exports (2^17, about 128 MB). Allow one import at a time, limit tries per user, and consider a smaller file limit. |
| 7 | Low | **People can be put into a family without agreeing** (`src/people.ts` addExistingUser, `link_pending` in migration 011) | Any family owner can add any existing VeeduPay user by email. They are added at once and only told by email. Invites to new addresses also join automatically on sign-up, and a crafted migration package can create such invites too. Mainly a nuisance or confusion risk: someone could enter entries in the wrong family. | Add an "Accept or decline" step before an added person becomes a member. |
| 8 | Low | **Database privileges are wider than needed** (defence in depth, no live hole found) | The app process holds the full database administrator password (`DATABASE_URL` as `postgres`), and the app role can read the login table for all families (emails and password hashes). Row-level security only covers family tables. If a code bug ever let someone run their own query, it would reach every user's login details. | Run migrations with a separate owner role that is not the database administrator. Give `hms_app` only the columns it needs on `users`, `sessions` and the reset tables. |
| 9 | Low | **Sessions and passwords** | Logins last 30 days. There is no "change password" screen while signed in and no "log out on all devices" (only a password reset does that). The only password rule is at least 8 characters. | Add "Change password" (which logs out other devices) and block the most common passwords. |
| 10 | Low | **Login timing gives away which emails are registered** (`src/app.ts:125`) | An unknown email is answered faster than a wrong password for a real one, so a patient attacker can tell which addresses have accounts. Other screens carefully avoid this. | Always run the password check, even for unknown emails. |
| 11 | To confirm | **Coolify settings** I cannot see | If `APP_DB_PASSWORD` is unset, the app's database password defaults to `hms_app`. `HMS_MIGRATE_CONFIRMED=yes` was meant to be removed after the last deploy. | In Coolify, check that `APP_DB_PASSWORD` is a long random value and that `HMS_MIGRATE_CONFIRMED` is gone. |

## What was checked and is fine

- **Database queries**: all use placeholders. The few table or column names built into SQL come from fixed lists, never from what people type.
- **Pages**: every value is HTML-escaped by default (`src/views.ts`). CSV and XLSX exports guard against spreadsheet formulas.
- **CSRF**: Origin/Referer check plus a form token on every POST, including file uploads (token checked after the upload is read).
- **Family isolation**: row-level security with FORCE is on every family table, including those added in migrations 014 to 023. The family id is checked as a UUID before use. The functions that cross families are small and checked.
- **Per-account roles**: adding, voiding and viewing entries and receipts are checked on the server against the member's role (`src/ledger.ts`). The database also refuses unknown role names.
- **Sign-up, reset and invite links**: 256-bit random, stored only as a hash, single use, expire after 10 minutes (invites after 7 days). A reset logs out every device. Answers never reveal whether an email exists.
- **Uploads**: the real file type is read from the content (JPEG/PNG/WebP), with size limits, random stored names, path-safe serving, and a permission check before a receipt is shown. Spreadsheet import refuses zip bombs and unsafe XML.
- **Secrets**: none in git. `.env` is ignored and kept out of the Docker image. Email links are never printed in production.
- **Dependencies**: only four runtime packages. `npm audit`: 0 vulnerabilities.
- **Container**: runs as a non-root user, and the database port is not published to the internet in the compose file.
- **Live site**: no `X-Powered-By` or server banner, and `/.env` and `/package.json` return 404.

## Not checked (could not, or out of scope)

- Coolify settings, environment values, the server itself, firewall, TLS settings and whether `http://` redirects to `https://`. The cloud workspace and your computer's sandbox are both blocked from the site, and the browser check could only read headers.
- No active attack testing against the live site (guessing, load, crafted uploads). Finding 6 is from reading the code.
- Budgets, loans, insurance, reminders and the statement screens got a lighter spot check than login, roles and uploads.
- No tests were run, because no code changed.
