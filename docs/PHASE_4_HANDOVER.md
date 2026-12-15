# Phase 4 handover: statement export (CR-06) and statement import (CR-10)

## 1. Status

Built and tested locally, commit `c1ebd2d`. **Not pushed, not deployed, no production migration.** Plan: `docs/PHASES_2_TO_5_PLAN.md` section 7, decisions 20 to 25, approved as recommended. No new dependency.

## 2. Acceptance matrix (`test/phase4_export_import.test.ts`, P4-15 in `test/phase4_migration.test.ts`)

| ID | Requirement | Status |
|---|---|---|
| P4-01 | CSV, XLSX and PDF open and totals match for every range | Tested |
| P4-02 | Members, even with view access, and forged account ids are denied | Tested |
| P4-03 | Opening, debits, credits, closing and running balance reconcile, including a CC account | Tested |
| P4-04 | Optional columns can be left out; voided entries never appear | Tested |
| P4-05 | Spreadsheet formulas neutralised, safe file names, no caching | Tested |
| P4-06 | Template, mapped CSV and XLSX are read exactly; bad rows are named | Tested |
| P4-07 | A preview writes nothing to the database | Tested |
| P4-08 | A retry or double confirm imports once; duplicates flagged; repeated lines kept | Tested |
| P4-09 | An opposite entry on another account is proposed as one transfer; a confirmed pair becomes one transfer; unmatched rows stay separate | Tested |
| P4-10 | Every chosen row is written together; a failure part way leaves nothing | Tested |
| P4-11 | A reversal voids every row of the batch with a reason; refused if a row was voided by hand | Tested |
| P4-12 | A backdated import changes the past month and balances correctly; budget checks stay at 0 | Tested |
| P4-13 | Oversize files, too many rows, zip bombs and malformed files refused | Tested |
| P4-14 | Another family cannot see or reverse a batch, mapping or upload; every new POST needs the form token | Tested |
| P4-15 | Migration 022 changes no row, adds nullable columns and four tables, rolls back | Tested |

## 3. What changed

**Migration 022:** `export_audit`, `import_batches`, `import_rows`, `import_mappings`; `transactions.import_batch_id` and `source_ref` (nullable). **Code:** `src/files.ts` (CSV, stored-zip XLSX writer and strict reader, text PDF that prints "INR"), `src/statement.ts`, `src/importer.ts`; routes `/accounts/:id/statement`, `/accounts/:id/statement/download`, `/accounts/:id/import`, `/accounts/:id/import/:token`, `/imports`, `/imports/:id`, `/imports/:id/reverse`, `/import/template.csv`. Limits: 5 MB file, 5,000 rows per batch, 100,000 rows per export. XLSX import (security fix VTT-11): at most 1 MB each of sheet XML and shared-strings XML after decompression (`MAX_XLSX_XML`) and at most 100 columns, with cell references of 3 letters or fewer (`MAX_XLSX_COLS`); the XML is read by a linear tokenizer. The urlencoded limit was raised (see Phase 5 handover).

Behaviour: the preview keeps its temp file in `receipts/import-tmp` and writes no rows. Confirm is one database transaction with the batch id as primary key. A matched transfer replaces an existing income or expense on the other account within three days; the replaced entry is voided with a reason and un-voided by a reversal.

## 4. Rollback

`docs/PHASE_4_ROLLBACK.sql`; it refuses while imported transactions exist (tested in P4-15).

## 5. Deviations from the plan

| Item | Detail |
|---|---|
| Duplicate matching | By account, date and signed amount (count based); the description is not compared because banks reword it |
| Category per row | Only from a Category column in the file, or one bulk default chosen at preview |
| Export size | Built in memory with a 100,000-row cap, not streamed (plan said streamed) |
| Wallets | No statement link on wallets, only bank, cash and credit accounts |
| XLSX | Reads only the template and plain sheets with inline or shared strings; no formulas, no merged cells |

## 6. Not run

Screenshots at 320 to 1280 px, keyboard and 200% zoom, contrast, a real device, Safari, a screen reader, a Node 24 run, a real bank statement of each Indian bank (only synthetic files), opening the XLSX and PDF in Excel, Numbers and a PDF reader on a real machine, a production migration.
