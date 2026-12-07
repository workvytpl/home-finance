# Application-wide security task: CSRF protection

**Status:** built on branch `csrf-protection`, tests green, **awaiting owner review and approval to merge** (gate G4 is met only once it is merged and released).

**As built (no dependency, no schema change):**
- `src/csrf.ts`, one gate (`csrfGuard`, used in `src/app.ts` right after the form parser) for every POST: the `Origin` (or, if absent, `Referer`) must be our own site, and the form must carry `_csrf`. Either failing gives 403 "Page expired" and nothing is saved.
- Token = HMAC of the `sid` cookie (signed in) or of a plain `csrf` cookie (signed out: login, sign-up, forgot, reset, invite, verify). Nothing is stored; tokens are never in URLs and differ per session.
- The hidden field is added to every `<form method="post">` in HTML replies by the gate, so no form can be missed. No-JS works unchanged. The only two script calls are GET reads and need no token.
- Add entry (multipart): the token is checked right after the upload is read (`checkToken` in `src/entries.ts`); the Origin check still runs first.
- Page opened before an update or after the cookie is cleared shows the "Page expired" message; reload and retry.
- Tests: `test/csrf.test.ts` (missing, wrong, other-session, foreign Origin/Referer, every module's routes, multipart, sign-in, logout, family switch). Older tests get the token through a small wrapper in `test/helpers.ts`.

**Original description below (kept for reference).**

| Item | Detail |
|---|---|
| Gap | Every state-changing route is a plain form POST authenticated by the `sid` session cookie. There is no per-form CSRF token and no `Origin` or `Referer` check. The only defence is the cookie's `SameSite=Lax` flag. |
| Why it matters | `Lax` blocks most cross-site form posts from other sites, but not all browsers or situations (older browsers, same-site subdomain attacks, top-level navigations that become POSTs through redirects). Money-moving and owner-only actions (add entry, void, budget save, cancel, family switch) would be exposed to a forged request. |
| Affected | All POST routes in `src/app.ts`, `src/entries.ts`, `src/loans.ts`, `src/wallets*.ts`, `src/investments.ts`, `src/reminders*.ts`, `src/budget_screens.ts`. |
| Suggested fix (needs approval) | A per-session token stored with the session row, a hidden field added by the shared form helper, and one middleware that rejects POSTs without a matching token (and an `Origin` header check as a second layer). No new dependency needed. Touches every form, so it should be one module with its own tests: valid token passes, missing or wrong token gets 403, no-JS forms still work. |
| Out of scope here | Not started. Needs the owner's approval and its own thread. |

## Scope, acceptance criteria and test plan (for the future thread)

| Item | Detail |
|---|---|
| In scope | All state-changing routes (every POST), including sign-in, sign-up and invite forms, plus logout and family switch |
| Out of scope | Unrelated modules, new features, dependencies (none needed) |
| Acceptance | A POST without a valid token, or with a wrong `Origin`, gets 403 and changes nothing; every existing form still works with and without JavaScript; the multipart Add entry form works; tokens are per session and not placed in URLs; receipts, reminders and budget screens unaffected |
| Tests | Missing, wrong and cross-session token each refused on a sample of every module's routes; valid token accepted; double submit and idempotent saves still behave; full regression suite green |
| Risks | Touches every form; the shared form helper makes it one change. Rolling it out needs a short transition so open pages are not broken |
| Priority | **Must be resolved before any public production release** (release gate G4 in `docs/BUDGET_RELEASE_AND_ROLLBACK.md`). It does not block owner acceptance testing on staging. It stays a separate application-wide task, not part of the Budget module |
