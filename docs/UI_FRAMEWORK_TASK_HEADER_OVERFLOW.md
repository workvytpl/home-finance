# Separate UI framework improvement: shared header overflows at very narrow widths

Status: **fixed on branch `header-overflow-fix` (CSS only, awaiting review). Not part of the Budget module.** Recorded for the shared shell (`src/views.ts`, `src/ui_css.ts`).

| Item | Detail |
|---|---|
| Found | Budget Phase 5 browser checks, `docs/screenshots-budget/final-phase5/browser-checks.json` |
| What happens | At 195 px wide (a 390 px phone at 200% zoom) the page is **20 px** wider than the screen; at 160 px (a 320 px phone at 200% zoom) **55 px** wider. Every page is affected, including Home, so it is the shared shell, not budget content. |
| Cause (measured) | The avatar and menu block in the header bar (`details.me`, `.av`, `.menu`) end past the right edge (right edge 215 px against a 195 px screen). |
| At normal widths | No horizontal overflow at 320 to 1280 px (all 210 Phase 5 captures) and at 640 px (desktop at 200%). |
| Why it matters | WCAG 1.4.10 (reflow) and users who enlarge text on phones. |
| Suggested approach | Let the header bar wrap or shrink (hide the family chip text, allow the wordmark to shrink, size the menu to `min(100vw - 16px, 22rem)`), then re-run `docs/screenshots-budget/checks5.mjs` zoom checks. Pure CSS; no dependency; no schema. |
| Acceptance | Zero horizontal overflow at 160, 195, 320 to 1280 px on every page; 44 px targets kept; five-tab navigation, family context and bell unchanged; existing screen tests pass. |
| Release impact | Not a release gate for the Budget module. It stays a separate shared-shell task. |
| Approval | Needs the owner's approval and its own thread. |
