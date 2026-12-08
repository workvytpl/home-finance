# Phase 5 handover: family migration (CR-11 to CR-13)

## 1. Executive status

Phase 5 is built and tested locally. **Nothing is pushed, deployed or migrated on production.** Migration 023 has run only on throw-away test databases.

| | |
|---|---|
| Starting SHA | `c1ebd2d` (Phase 4) |
| Branch | `claude/project-thread-ur6gfd`, one local commit; the final SHA is in the report message |
| Plan and approvals | `docs/PHASES_2_TO_5_PLAN.md`, section 8, decisions 26 to 30 and 32, approved as recommended |
| Push / deploy | Not pushed, not deployed, no production migration |

## 2. Acceptance matrix

| ID | Requirement | Status | Evidence (`test/phase5_migration.test.ts` unless noted) |
|---|---|---|---|
| P5-01 | One family exports and imports; every reconciliation figure equal (balances, ledger, loans, facilities, investments, insurance, budget with carry, the budget reconcile SQL) | Tested | P5-01 |
| P5-02 | Two families in one package; a subset can be chosen | Tested | P5-02 |
| P5-03 | Only families you own are listed; a forged or member-only id is refused, also through the screen | Tested | P5-03 |
| P5-04 | The importer becomes owner; source rows are unchanged | Tested | P5-04 |
| P5-05 | Every id and file name is new; every reference points inside the new family | Tested | P5-05 |
| P5-06 | Other members arrive without a login, with a pending invitation, no email sent | Tested | P5-06 |
| P5-07 | No password, hash, session, invite token or login table in the package; the file is unreadable without the passphrase | Tested | P5-07 |
| P5-08 | Wrong passphrase, flipped byte, truncation, unknown version: refused with one message, nothing written | Tested | P5-08 |
| P5-09 | Oversize counts and expansion, ratio, repeated sections, bad JSON, path-like names, unknown fields: refused | Tested | P5-09 |
| P5-10 | The same package cannot be imported twice | Tested | P5-10 |
| P5-11 | A failure part way leaves no rows and no files, and the package still imports afterwards | Tested | P5-11 |
| P5-12 | Loans, facility, investments, insurance and budgets reconcile after import | Tested | P5-12 |
| P5-13 | Voided, closed and audit rows come across as they were | Tested | P5-13 |
| P5-14 | Export is one consistent snapshot even with writes going on | Tested | P5-14 |
| P5-15 | An owner whose role was removed before the export runs is refused | Tested | P5-15 |
| P5-16 | A multi-chunk package (3 x 1.5 MB receipts, 2,500 extra rows) imports; temp files cleaned and expire after 1 hour; fresh password and passphrase needed to confirm | Tested | P5-16 |
| P5-17 | No merge, replace or delete route; every route guarded by login and CSRF | Tested | P5-17 |
| P5-18 | A version 1 reader refuses future versions; every family table is declared or excluded; this document has the compatibility rules | Tested | P5-18 |
| P5-19 | Migration 023 changes no row, adds only nullable columns and two tables, rollback refuses while a migrated family exists, then restores everything | Tested | `test/phase5_migration_sql.test.ts` |

## 3. What changed

**Schema (migration `023_family_migration.sql`, approved):** `families.source_package_id`, `families.source_family_id` (nullable); tables `migration_exports` and `migration_imports` (insert-only for the app role, `unique (package_id, source_family_id)` is the replay block); function `migration_create_family` (security definer: checks verified email, the per-user family limit, replay); function `in_migration(family)`; the two budget guard triggers (`trg_budget_alloc_frozen`, `trg_budget_period_cancel`) skip only inside the transaction that created a migrated family, so history can arrive as it was.

**Code:** `src/migration.ts` (format, registry, export, import, fingerprint), `src/migration_screens.ts` (routes `GET /migration`, `POST /migration/export`, `POST /migration/import`, `GET` and `POST /migration/import/:token`), menu item "Data export and migration" in `src/views.ts`, registration and a larger urlencoded limit (512 kb, 12,000 parameters, for the family tick boxes) in `src/app.ts`, `COPY scripts` in the `Dockerfile` so the budget check can run in the container.

## 4. Package format version 1

Layout: magic `VPMIG\x01\x00\x00`, u32 header length, JSON header (format, KDF name and cost, salt, nonce prefix, chunk size). Then AES-256-GCM chunks of up to 1 MiB: `[u32 length][ciphertext][16-byte tag]`. Key from the passphrase with scrypt (`node:crypto`, N 2^17 by default, r 8, p 1; N in 2^14 to 2^20 is accepted so a tester can lower it with `HMS_SCRYPT_N`). Nonce is a 4-byte prefix plus the chunk index. The additional data is the SHA-256 of the header, the chunk index and a final flag, so reordering, truncation and appended chunks fail. Every cryptographic failure gives the same message.

Inside, records `[type u8][length u32][payload]`: 1 manifest, 2 rows (one table, up to 500 rows), 3 attachment start, 4 attachment data, 9 end. The manifest lists the families, the tables and row counts, the attachment names with SHA-256, and an id-free fingerprint per family.

Limits (counters, enforced while reading): 200 MB file, 1 GB expanded, ratio 20 to 1, 500,000 records, 16 MB per record, 6 MB per attachment, 50 families. There is no ZIP, so no extraction, no path traversal and no zip bomb.

### Section registry (the rule for every future module)

The section registry, `REGISTRY` in `src/migration.ts`, maps every table that carries `family_id` to a section. `EXCLUDED` lists the three tables carried by no package (`sessions`, `invites`, `export_audit`); users, verification and reset tokens and the email log have no `family_id` and are never read. `undeclaredTables()` compares the registry with the live database. **P5-18 fails when a table with `family_id` is in neither list**, so a new module cannot ship without declaring its section. Import order is a topological sort over the foreign keys (`tableOrder`), so no hand-kept order can drift.

### Compatibility

1. A package says `format: 1`. A reader that does not know a format refuses it; this build refuses 2 and above.
2. A reader refuses a table it does not know (an unknown mandatory section) and a column it does not know, with a message, and writes nothing. It never skips data silently.
3. A package from an older module set (a table missing) imports; the new tables stay empty. A package with a column the destination lacks is refused.
4. Adding a table or column is allowed inside format 1 only if the registry is updated in the same change; a change to the encryption, the framing or an existing column's meaning needs `format: 2`.
5. The fingerprint compares figures, not ids, so the same check runs at export and again after import.

## 5. Import behaviour

- All uuids are remapped through one map, so no source id is reused; the database's composite foreign keys then prove every reference stays inside the new family.
- `members.user_id` is cleared. The exporting admin's member becomes the importing user's member. Other members get an unemailed pending invitation row (valid 30 days); nothing is sent. A member email equal to the importer's own stops the import and names the row.
- Receipt and policy-document file names are remapped; files are written before commit and removed if anything fails.
- Everything is one database transaction. After the move, the fingerprint is recomputed; any difference rolls everything back.
- Password is asked again at export and at import confirm (5 failures, 10-minute lock). The preview lives in `migrate-tmp/<token>.vpmig` with a sidecar, expires after 1 hour and is swept on each upload.

## 6. Rollback

`docs/PHASE_5_ROLLBACK.sql` (owner role, one transaction). It refuses while a migrated family exists (it would orphan the replay marker). It restores the two triggers exactly as before, drops both functions and tables and the two columns, and removes the migration row. Tested in P5-19. Imported families are ordinary families and stay in place if the code is rolled back without the SQL.

## 7. Deviations and limitations

| Item | Detail |
|---|---|
| `Dockerfile` | Added `COPY scripts ./scripts`; without it the container lacks `budget_reconcile.sql` and an import would refuse |
| urlencoded limit | Raised to 512 kb / 12,000 parameters for the whole app, not only this route |
| Invitations | Created without email; the admin sends them from Members, so no mail goes out during an import |
| Passphrase | Not recoverable; losing it loses the package. Minimum 12 characters |
| Attachments | 6 MB each, in memory one at a time |
| Cross-installation use | Tested on one database with a second family; a real second installation was not available |
| Large data | Largest tested package is about 5 MB and 2,500 extra rows, not 200 MB |

## 8. Open item: three existing guard tests fail and need your decision

The full suite is 330 of 333 (typecheck clean) with these three older tests red, because Phase 5 breaks their rules on purpose. I did not edit them: they are security guards, and changing them is your call.

| Test | Why it fails | Proposed change |
|---|---|---|
| `test/scoping.test.ts` "code check: only the database file ... raw database driver" | `registerMigration` is handed `raw` (the app-role pool with no family set). Migration works across several families, sets the family itself for each read, and re-checks ownership of every id, so it cannot use the single-family pool | Allow `registerMigration` as the one named exception to the "no `raw` in a register call" rule |
| `test/scoping.test.ts` "schema check ..." and `test/families.test.ts` "every data table has a family column ..." | `migration_exports` and `migration_imports` are installation-level audit tables with no `family_id` (they exist before and outside any family, like `email_log`) | Add both names to the short approved no-family list in each test |

Alternative to avoid touching the guards: give `registerMigration` a narrower handle (only `myFamilies` and the export/import functions), so it never sees the pool. That is more code; say if you want it.

## 9. Not run

Screenshots at 320, 360, 390, 414, 768, 1024, 1280 px; keyboard and 200% zoom; measured contrast; a real phone; Safari; a screen reader; a Node 24 run; a 200 MB package; a real second installation; a production migration. The screens reuse shared components (`.card`, `.btn`, `.opt`, native form controls) and work without JavaScript, but that is not a substitute for the visual checks above.
