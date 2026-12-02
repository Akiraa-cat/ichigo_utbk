# ICHIGO | UTBK Study Journal

The application uses Nuxt 4, Vue 3 Single File Components, and Google Sheets
through the existing Google Apps Script Web App in `Code.gs`.

## Development

- Node.js 20.19 or newer
- Set `APPS_SCRIPT_URL` in the local server environment (do not commit it).
- `npm install`
- `npm run dev`
- `npm run typecheck`
- `npm run build`

`APPS_SCRIPT_URL` is used only by the Nuxt server runtime. It is not part of
`runtimeConfig.public` and is never sent to the browser. Production deployments
must provide the variable to the server process.

## Data flow

- `GET /api/app-data` reads settings, applications, tryouts, study sessions,
  activity types, and schedule entries using one aggregated `getAppData`
  `Code.gs` action. The existing individual read actions remain available.
- `POST /api/apps-script` proxies only the existing write actions from
  `Code.gs`.
- `server/utils/apps-script.js` centralizes Apps Script requests and validates
  the `{ success, data }` response contract. Requests time out after 25 seconds;
  the app-data client deadline is 35 seconds to leave time for server handling.
- `GET /api/notes` applies search, category/subtest filters, sorting, and
  numbered pagination in Apps Script; note detail and mutations use the same
  server-only Apps Script proxy.
- Note writes use the Apps Script contract `{ action: "saveNote", data: {...} }`.
  The rich-text `content` stays JSON and `subtests` stays an array.
- Write actions include a UUID `request_id`. Apps Script serializes writes with
  `LockService` and stores request fingerprints and completed IDs in the
  `_request_ledger` sheet, which is created automatically on the first write.
  Reusing an ID with a different action or payload is rejected; retries with
  the same payload reuse the original ID. Keep the ledger sheet and its row-4
  headers intact.
- `app/composables/useApp.js` maps database fields and relations for the UI.
- `app/plugins/state.client.js` loads database data; browser storage is not a
  source of application data.
- Initial application-data loads are deduplicated per Nuxt app while a request
  is in flight. They do not retry automatically; the existing retry control
  remains user-triggered.
- `[APP-DATA]`, `[APPS-SCRIPT]`, `[GAS-ACTION]`, `[GOOGLE-SHEETS]`, and
  `[GAS-SERIALIZATION]` logs report durations, response sizes, row counts, and
  action names only; they do not log application records or settings values.
  `getAppData` reads each required sheet once in a single `getValues()` range.

After updating `Code.gs`, deploy a new version of the Apps Script Web App so
the aggregated `getAppData` action and diagnostics are available.

## Bulk vocabulary CSV import

The add-vocabulary page supports the existing manual form and a CSV preview
before import. Download `public/templates/vocabulary-template.csv` for the
expected headers: `language`, `word`, `part_of_speech`, `definition`,
`synonyms`, and `example_sentence`. Synonyms in a cell are separated with
semicolons; values may be quoted using standard CSV quoting.

The application accepts UTF-8 CSV files up to 2 MB and 500 non-empty data
rows. It sends valid rows in sequential batches of 25 through
`POST /api/vocabularies/bulk-import`; the browser never receives the Apps Script
URL. Apps Script validates each row again, skips existing words by
case-insensitive NFC-normalized `(language, word)`, and reads each vocabulary
sheet once per batch before writing vocabulary and synonym rows in bulk with
`setValues()`. `LockService`, the existing `_request_ledger`, and the hidden
`_vocabulary_import_batches` recovery sheet make retries safe and preserve
confirmed per-batch results.

If a batch request loses its connection, the frontend checks
`GET /api/vocabularies/bulk-import-status` before resending that same batch with
its original request ID. Import diagnostics log stage durations and row counts,
not vocabulary content.

After changing `Code.gs`, deploy a new version of the Apps Script Web App so
the `bulkImportVocabularyBatch`, `getVocabularyImportBatchStatus` actions, and
recovery sheet logic are available.
The existing vocabulary sheet layouts and manual save action remain unchanged.

### Isolated CSV fixture results

| Fixture | Rows | Imported | Duplicate failures | Scenario duration | Batch durations |
| --- | ---: | ---: | ---: | ---: | --- |
| `tes1.csv` | 1 | 1 | 0 | 8.945 ms | 2.886 ms |
| `tes25.csv` | 25 | 25 | 0 | 24.857 ms | 1.853 ms |
| `tes50.csv` | 50 | 50 | 0 | 36.189 ms | 1.293 ms, 1.347 ms |
| `dup.csv` | 6 | 2 | 4 | 17.701 ms | 0.586 ms for the 4 submitted rows |

For `dup.csv`, the correct result is 2 imported and 4 duplicate failures:
`Abundant` and `Acquire` already exist, while the repeated `acquire` and
`UniqueTest` rows are duplicates within that CSV. The previously stated 3/3
expectation was incorrect.

These are in-memory staging results, not Google Apps Script production timing
or production-write tests.

### Additional CSV edge-case results

The additional-only run used four supplied fixtures in the isolated
`MemorySpreadsheet` harness. The requested `edge-cases.csv` was present as
`edge-case.csv` (singular); that exact existing file was used.

| Fixture | Physical data rows | Imported | Duplicate | Validation errors | Parsing errors | Processing errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `invalid.csv` | 5 | 0 | 0 | 0 | 1 | 0 |
| `edge-case.csv` | 5 | 5 | 0 | 0 | 0 | 0 |
| `unicode.csv` | 4 | 3 | 1 | 0 | 0 | 0 |
| `language.csv` | 4 | 4 | 0 | 0 | 0 | 0 |
| **Total** | **18** | **12** | **1** | **0** | **1** | **0** |

Per-row results (CSV line numbers include the header):

- `invalid.csv`: line 2 caused whole-file parsing failure; parser reported
  `Format CSV rusak di baris 3: karakter ditemukan setelah tanda kutip penutup.`
  Lines 3–6 were not evaluated, so their missing-field validation was not
  reached. No row was imported. The fixture has no explicit blank line.
- `edge-case.csv`: line 2 `Meticulous` imported as trimmed `Meticulous` (2
  synonyms); line 3 `WhitespaceTest` imported with 0 synonyms; lines 4–5
  `WordWithoutSynonyms` and `AnotherWithoutSynonyms` imported with 0 synonyms;
  line 6 `ValidEdgeCase` imported with 2 synonyms. All records and details were
  read back from staging; empty synonyms produced no synonym rows.
- `unicode.csv`: line 2 `Café` imported; line 3 `Café` rejected as an NFC
  duplicate in both frontend and backend checks; line 4 `Résumé` imported;
  line 5 `Resumé` imported as a distinct word. The fixture's latter pair is
  not NFC-equivalent: `Résumé` accents both `e` characters, while `Resumé`
  accents only the final `e`.
- `language.csv`: lines 2–5 (`EN Gift`, `ID Gift`, `EN Light`, `ID Light`) all
  imported and read back as separate entries.

The batch durations were 7.164 ms (`edge-case.csv`), 1.118 ms (`unicode.csv`),
and 1.309 ms (`language.csv`) in local in-memory staging. They are not Apps
Script production benchmarks. Empty-required-field validation and blank-line
handling remain unverified because the malformed `invalid.csv` is rejected
before row validation and none of these fixtures contains an explicit blank
line.

## Application structure

- `app/pages/`: dashboard, scores, agenda, schedule, data, settings, and forms
- `app/components/`: reusable Vue layout, modal, and empty/loading-state components
- `app/composables/useApp.js`: shared state, database loading, and mutations
- `server/api/`: Nuxt endpoints for database reads and writes
- `server/utils/apps-script.js`: server-only Apps Script client
- `app/utils/`: supported subtest codes and date helpers
- `app/assets/css/main.css`: Tailwind theme and global styles

## Memori Kesalahan

Create the `notes` and `note_subtests` sheets in the connected spreadsheet if
they are not already present. Keep the existing records; do not clear either
sheet. `setupCheck()` validates required sheets but does not create them.
Headers belong in row 4 and records start at row 5.

| Sheet | Row 4 headers, in order |
| --- | --- |
| `notes` | `note_id`, `note_date`, `category`, `content`, `tryout_id`, `created_at`, `updated_at` |
| `note_subtests` | `note_subtest_id`, `note_id`, `subtest_code`, `created_at` |

After updating `Code.gs`, deploy a new version of the Apps Script Web App so
the idempotency ledger and request-ID validation are active. Keep its URL in
the server-only `APPS_SCRIPT_URL` environment variable; no new Vercel variable
is required.

## Try Out score report

The Data page exports the currently filtered Try Out records as an A4 PDF.
The report is generated in the browser on demand with dynamically imported
jsPDF and AutoTable; it uses data already loaded through the Nuxt API and does
not expose the Apps Script URL. Empty and invalid scores are excluded from
statistics rather than counted as zero.

## Progressive Web App

- `/manifest.webmanifest` defines standalone installation and the generated
  app icons in `public/icons/`.
- The production-only client plugin registers `public/sw.js`. It precaches the
  manifest and logo/icons, then caches same-origin static assets. Navigation
  documents and `/api/` responses are never cached.
- Background music is loaded from
  `public/assets/music/japanese-music.mp3`. Add that asset to enable playback;
  playback is only started by an explicit user action.
