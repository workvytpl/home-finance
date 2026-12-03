# Home Management System (HMS)

Developed by VTeamTech. Specs: `docs/PRD.md`, `docs/DATA_MODEL.md`.

## Run locally (needs Docker Desktop)

```bash
docker compose up -d --build
```

| What | Where |
|---|---|
| The app | http://localhost:3000 |
| Test inbox (all emails land here) | http://localhost:8025 |

Real email through Zoho: see `docs/ZOHO_SETUP.md`. Without it, mail goes to the test inbox.

First start: the owner invite is emailed to `ADMIN_EMAIL` (default `owner@example.com`, see `.env.example`). Open Mailpit, click the link in the email, set a password, you are logged in as owner. Invite more members from **Members**.

```bash
docker compose run --rm app npm test        # automated tests
docker compose run --rm app npm run typecheck
docker compose down                          # stop (data kept); add -v to wipe the database
```

`node_modules` and the database live in Docker, not in this folder.
