# Separate security task: no CSRF tokens (description only; no code written)

**Status:** open, pre-existing in the whole app, found and documented during the budget module. Not changed by it.

| Item | Detail |
|---|---|
| Gap | Every state-changing route is a plain form POST authenticated by the `sid` session cookie. There is no per-form CSRF token and no `Origin` or `Referer` check. The only defence is the cookie's `SameSite=Lax` flag. |
| Why it matters | `Lax` blocks most cross-site form posts from other sites, but not all browsers or situations (older browsers, same-site subdomain attacks, top-level navigations that become POSTs through redirects). Money-moving and owner-only actions (add entry, void, budget save, cancel, family switch) would be exposed to a forged request. |
| Affected | All POST routes in `src/app.ts`, `src/entries.ts`, `src/loans.ts`, `src/wallets*.ts`, `src/investments.ts`, `src/reminders*.ts`, `src/budget_screens.ts`. |
| Suggested fix (needs approval) | A per-session token stored with the session row, a hidden field added by the shared form helper, and one middleware that rejects POSTs without a matching token (and an `Origin` header check as a second layer). No new dependency needed. Touches every form, so it should be one module with its own tests: valid token passes, missing or wrong token gets 403, no-JS forms still work. |
| Out of scope here | Not started. Needs the owner's approval and its own thread. |
