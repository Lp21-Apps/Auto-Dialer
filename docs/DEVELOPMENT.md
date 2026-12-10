# Development notes

The product spec is [HANDOFF.md](HANDOFF.md). The original single-file prototype is kept in
[prototype/auto-next-dialer.html](prototype/auto-next-dialer.html) as a behavior reference.

## Stack

Electron + React + TypeScript (electron-vite), Zustand, SQLite (`better-sqlite3`), ExcelJS, Vitest, Playwright.

## Layout

| Path | What it holds |
|---|---|
| `src/shared/` | Pure logic with no Electron or DOM: statuses, countries, number cleaning, import, export, the session engine. Fully unit tested. |
| `src/main/` | Electron main process: window, security, SQLite store (`db.ts`), Excel read/write (`xlsx.ts`), file dialogs, backup, auto-update. |
| `src/preload/` | The typed `window.api` bridge (`src/shared/api.ts`). The page has no Node.js access. |
| `src/renderer/` | The React UI. `store.ts` wires the session engine to the UI, storage and the dialer. |
| `tests/unit/` | Vitest tests for `src/shared`. |
| `tests/e2e/` | Playwright tests that drive the real Electron app with a fake dialer. |

## Commands

```bash
npm install
npm run dev          # run the app with hot reload
npm test             # unit tests
npm run test:e2e     # build, then end-to-end tests (Linux without a display: xvfb-run -a npm run test:e2e)
npm run typecheck
npm run dist         # build the Windows installer into release/ (run on Windows)
```

The installer must be built on Windows (the last NSIS step needs it). The GitHub Actions workflow does this on every
push to `main` and attaches the installer to the run as an artifact.

## Releasing

1. Bump `version` in `package.json` and merge to `main`.
2. Tag it: `git tag v1.0.1 && git push origin v1.0.1`.
3. The workflow builds the installer and publishes a GitHub release with `latest.yml`. Installed apps pick it up through
   `electron-updater`.

Note: auto-update reads GitHub releases anonymously, so it only works if the releases are publicly readable. With a
private repository, either publish releases to a separate public repository (change `publish` in
`electron-builder.yml`) or host `latest.yml` and the installer on any static HTTPS location (`provider: generic`).

The installer is not code-signed. Windows SmartScreen will warn on first install until a code signing certificate is
added (`win.certificateFile` or Azure Trusted Signing in `electron-builder.yml`).

## How the pieces fit

- **Statuses are configuration** (`src/shared/statuses.ts`). Adding one is a new entry there plus a color token in
  `styles.css`.
- **Session engine** (`src/shared/session.ts`) is a plain class with an `EngineHost` interface for everything outside
  it (dialer, storage, toasts). Tests pass fakes.
- **Dialer adapter** (`src/shared/dialer.ts`). The URI dialer (Option A) and the Test dialer live in
  `src/renderer/src/store.ts`. Option B (Yeastar API) is a third `Dialer`; the UI reads `capabilities`.
- **Dialing security**: the main process only passes URIs matching `^(tel|callto|sip):\+?\d{4,15}$` to
  `shell.openExternal`. The window runs with `contextIsolation`, `sandbox`, no `nodeIntegration`, a strict CSP, and
  navigation and new windows blocked.
- **Storage**: one SQLite file (`auto-next-dialer.db`) in the data folder, WAL mode. Every status tap is written
  immediately. On start, a lead stuck in `Calling` is put back to its previous status.
- **Tests and the data folder**: set `AUTO_DIALER_USER_DATA` to run the app against a separate profile folder.

## Differences from the prototype

- Undo restores only the tagged lead (status, order, notes, timer), so leads added or edited after the tag are kept.
- When the only lead left is the one just tagged or skipped, the app says it is still waiting instead of "List complete".
- Switching lists, restoring or restarting for an update asks first when a call has no status yet.
- Imports read `.xlsx` directly, and also read `Dialed Number`, `Last Called` and `Time on Calls (min)` from an export.
- Digit shortcuts work by key position, so they also work on keyboard layouts where the top row needs Shift for digits.
- Not Interested is shown by default (key 4) and removes the lead from the dialer list (`removes` flag on the status).
  Callback and Wrong Number moved to keys 5 and 6.
- Notes can be saved without tagging (Save note) and added to any lead from its row.
- CRM columns: Timezone vs Skopje, Industry, Work Number and Email are imported, shown and exported. The export uses
  the CRM column order. The mobile is always dialed when present, otherwise the work number.
- After 5 calls without a pitch a lead is on hold for 14 days (`holdUntil`), then returns to Queued. Pitched is exempt.
  The default for "calls per lead" is now 5.
- A list holds up to 9,999 leads, and the table only draws the rows on screen.
- Callback scheduling: `callbackAt` on the lead, asked for when Callback is tagged. A due callback is picked before
  Queued leads. Database schema version 7 (v4 linkedin/prior calls, v5 lead_pitch, v6 dnc, v7 leads.dial_work).
- Calling hours by lead timezone (`src/shared/hours.ts`), off by default.
- Sorting and country / industry selection (`src/shared/view.ts`). The engine asks the host for the calling order.
- Google Sheets sync through an Apps Script web app (`src/shared/sheetsScript.ts`, `src/shared/sheetsync.ts`,
  `src/main/sheets.ts`). The tests run the real script against `tests/helpers/fakeSheet.ts`. Not yet run against Google.
- Pitch tailoring with Claude (`src/shared/tailor.ts` builds the prompt, `src/main/claude.ts` calls the API through the
  official SDK with the key kept in the main process). A clipboard route works without a key. Tested against a stand-in
  server, not yet against the real API.
- A call log export (one row per call) and the rep name on each call record.

## Extras (1.8.0)

Pure logic lives in `src/shared/extras.ts` (email template filling, pickup statistics and smart order, lead history,
colleagues). The do-not-call list is a `dnc` table keyed by cleaned number; the engine asks the host `isBlocked` in
`pickNext` and calls `block` / `unblock` when a removing status is set or undone. Snooze sets `holdUntil` without a
call record. Bulk undo keeps one in-memory snapshot (leads plus call records) of the last reset, clear or delete.
The automatic sheet pull runs on a timer in the renderer store and skips while a call or a dialog is open.
E2E coverage is in `tests/e2e/extras.spec.ts` and the end of `tests/e2e/sheets.spec.ts`.

## Daily tools (1.9.0)

Pure logic is in `src/shared/daily.ts`: `timeAdvice`, `dayRecap` / `recapText`, `groupAgenda`, objections, and calendar
entries (`calendarEvent`, `googleCalendarUrl`, `icsText`). The main process builds the Google address or writes the
`.ics` file itself from validated plain fields (`openCalendar`), so the page can never have an arbitrary address or
file opened. `Meeting Booked` is one more entry in `STATUSES` with `noAutoCall`, which keeps it out of
`isCallbackDue`. The work number choice is `Lead.dialWork`; every place that recomputes `number` passes it to
`cleanDial`. Today's numbers and the agenda come from every list (`Store.recordsSince`, `Store.agenda`,
`Store.searchLeads`); the renderer overlays the open list from memory (`agendaNow`) so they move at once.
Automatic backups are refreshed every 3 hours and restored by exact file name only (`restoreAuto`).
E2E coverage is in `tests/e2e/daily.spec.ts`, unit tests in `tests/unit/daily.test.ts`.

## Onboarding, insights and assistance (1.10.0)

- **Pure logic** is in `src/shared/insights.ts` (results, warm leads, old leads, note tags, the problem report text)
  and `src/shared/assist.ts` (prompts and answer parsing for tidy notes and email drafts). Tests: `tests/unit/insights.test.ts`,
  end to end in `tests/e2e/polish.spec.ts`.
- **Look.** `simpleMode` and `highContrast` become the classes `simple` and `hc` on `<html>` (`applyLook` in the store).
  Anything marked `className="adv"` is hidden in simple view by one CSS rule; it is only hidden, never disabled.
  `textSize` is applied by the main process with `webContents.setZoomFactor` on save and on every page load.
- **Tour.** `TOUR` in `components/Extras.tsx` is a list of steps that point at elements by `data-testid`. It is offered by
  a banner (never a blocking dialog, so a fresh profile is usable at once) until `tourDone` is set.
- **Settings search** hides label/field pairs in the `.form` grid by text. A new setting only has to be a `label` followed
  by one element, under an `h4`.
- **Warm first.** `EngineHost.priority(lead)` lets a lead jump ahead of fresh leads even when it waits for a retry. The
  store answers it for warm leads not yet called today, so a session cannot circle around the same few people.
  `ListView` gained `tag` (narrows, like country) and `warmFirst` (orders).
- **Archive.** `Store.archiveLeads` moves leads and their call records into the list named "Archive" in one transaction.
  `unarchiveLeads` moves exactly those leads back to their places. Re-queue and archive undo only the leads they touched,
  and every bulk Undo is dropped at the next logged call or list switch and refused while a session runs. The agenda
  skips the Archive list.
- **Claude.** `src/main/claude.ts` has one `ask()` used by `tailorPitch`, `tidyNotes` and `draftEmail`. The number and
  email fields are never part of a request; the notes are sent as written.
- **Dictation** presses Win+H through PowerShell and `keybd_event` (SendKeys cannot press the Windows key). Faked under
  `AUTO_DIALER_FAKE_HOTKEYS`. Not exercised on real Windows by the tests.
- **Problem report.** The main process keeps the last 60 errors (its own `console.error` plus window errors sent over
  `logError`). `reportText` writes counts and settings only, and `scrub` removes numbers, addresses and keys from error lines.
- **Updates.** The repository is meant to be public so `electron-updater` can read GitHub releases without a token.
  A release is made by pushing a tag `vX.Y.Z` that matches `package.json`. The installer is not code signed, so Windows
  SmartScreen shows a warning on a first manual install; updates installed by the app itself normally do not show it (not verified on a real PC).

## Small helpers (1.11.0)

- **Theme**: `Settings.theme` (`system`, `light`, `dark`) is put on `nativeTheme.themeSource` in the main process, at start
  and on every save. The style sheet keeps using `prefers-color-scheme`. Under xvfb the page does not follow it, so the
  e2e test asks `nativeTheme` itself.
- **Voicemail script**: `PitchData.voicemail`, shown in the third tab of the Pitch panel. The open tab lives in the
  store (`pitchTab`) so key `V` can open it.
- **Double dial**: `SessionEngine.willDoubleDial()` and the first lines of `tag()`. Nothing is recorded for the first
  No Answer; the store skips the follow-up question for it.
- **End of a session**: `EngineHost.finished(calls)` fires when the session stops by itself; the store opens the recap
  from `RECAP_MIN_CALLS` calls.
- **Start-up**: `openAgendaIfOverdue()` in the store.
- **Reading view (1.11.1)**: `pitchBlocks`, `pitchParts` and `pitchHighlights` in `src/shared/pitch.ts` turn the plain text
  into headings, points and marked words. The text content of `pitch-read` stays the same as the plain text, which the
  tests rely on. `Settings.pitchWide` is the big view.

## Learning from calls (1.12.0)

- **Lead time**: `src/shared/zones.ts` maps a country (or dialing code) to its main time zone and works out the difference
  to this computer's clock with `Intl`. `zoneOf()` in `hours.ts` prefers the CRM's cell. The time functions take a whole
  lead (`ZoneSource`) as well as a plain cell. Unit tests run with `TZ=Europe/Skopje` (see `vitest.config.ts`).
- **Pitch per call**: `CallRecord.script` (database column `script`, schema version 8) is the name of the pitch showing when
  the result was tapped (`EngineHost.scriptName`). `scriptResults`, `bestScript` and `funnel` in `insights.ts` feed My results.
- **Claude**: `writePitch`, `improvePitch` and `briefLead` in `src/main/claude.ts`, prompts in `src/shared/assist.ts`.
  The numbers and notes for an improvement are read from the database in the main process, not taken from the page.
- **Keeps improving**: `PitchScript.reviewedCalls` and `IMPROVE_EVERY_CALLS` decide when the Pitch panel offers it.

## One-screen layout (1.13.0)

- From 901px wide the window is an app shell: `#root` is a flex column, `body` does not scroll, and `.grid` takes the
  height left under the header and banners. `.callPanel`, `.tableWrap` and `.pitch` scroll on their own. Below 901px
  the old single-column page scroll is kept.
- In the call column `.callScroll` (lead, numbers) scrolls and `.actBar` (notes box, result buttons, call controls) sits
  under it and never moves. Below 901px `.callScroll` is `display: contents` and `order` puts the numbers last.
- The add-lead form is folded behind `btn-add-lead` (local state in `ListPanel`).
- CSS only for the toasts: `.toast:nth-last-child(n+3)` hides all but the two newest. Their text is still in the DOM.

## Retry timing and compact rows (1.14.0)

- `src/shared/retry.ts`: `retryTime(lead, hours)` is the first moment, 3 hours or more after `lastCalledAt`, inside
  calling hours and in the other half (split at noon) of the lead's own day. It depends only on the last call, so the
  engine caches it per lead (`retryAt`). `pickNext` leaves out pending retries whose time has not come when
  `settings.retrySpread` is on; `waitingForRetry()` feeds the toast and the `retry-wait` call card.
- `settings.compactRows` switches the list's row height (52 to 34) for the virtual scroll and adds `table.leads.compact`.

## Objections, voicemails and a source document (1.15.0)

- Prompts and parsers are in `src/shared/assist.ts` (`objectionsSystem/User`, `parseObjections`, `voicemailSystem/User`,
  `writePitchUser(brief, doc)`); the calls are in `src/main/claude.ts`.
- A source document is picked in the main process (`pickPitchSource`) and kept there in `pitchSource`: the window only
  gets its name and size. Word and PowerPoint are read to text with JSZip; a PDF is sent to Claude as a `document`
  block (base64, up to 10 MB). It is dropped after the request, or when the dialog closes.
- The stand-in Claude server in `tests/e2e/polish.spec.ts` records the PDF of a request in `seen[].pdf`.


## 1.22.0

- Review fixes: `planPush` adds the cached Status / comment and Notes text to `expect` when it writes those cells,
  so a teammate's edit since the last read makes the script skip the row (read again on the next attempt).
  `main/sheets.ts` remembers the script version of the last read and sends at most 30 updates per request below
  version 3 (`batchSize`), so old scripts never take their whole-column write path.
- `isDamagedData`: `DIALER_UPGRADE_FAILED` counts as damage only when its cause is `SQLITE_CORRUPT` or `SQLITE_NOTADB`;
  otherwise the rolled-back file is good and start-up shows the error with Try again / Quit.
- `restoreFrom` prunes the safety copies only after the swap worked, and never the file restored from
  (`pruneSafetyCopies(dir, keep, spare)`).
- `AskDialog` focuses Cancel for a danger confirm (Discard, Delete) and OK otherwise; Enter only means OK for a
  non-danger confirm.
- Numbers are compared cleaned, not as raw digits: `sameNumber(a, b)` in `phone.ts` (equal, or one is the other with
  a 1 to 3 digit country code in front, at least 7 digits). A reformatted number is never a new number.
- `dialAfterEdit(lead, edit, defaultCountry, blocked?)` in `phone.ts` is the one rule for the number after an edit,
  used by `updateLead`, `mergeDetails` and the Edit dialog preview (`previewNumber(lead, edit)`): a changed mobile
  turns `dialWork` off and is dialed; a Wrong Number lead with the same mobile and a changed work number moves to the
  work number (`mergeDetails` passes the do-not-call set and skips a blocked work number).
- A never-called mobile (added to a work-only lead, or replacing the mobile of a `dialWork` lead) puts a retryable or
  Queued lead back to Queued with retry and hold cleared.
- `tag()`: the work number is used only when `!sameNumber(work, l.number)`, for both the Wrong Number switch and the
  two-unanswered fallback. On the Wrong Number switch the mobile is blocked (`block({ ...lead, number: mobile })`) and
  stored as `UndoEntry.blockedMobile`; undo unblocks it.
- `makeLead`: with a mobile and a work number, a `dialed` value that cleans to the work number (and not the mobile)
  builds the lead with `dialWork: true`, so an exported file imports back on the work number.
- `Lead.roundStart` (column `round_start`, schema 12, default 0): the call count when the lead got a new number.
  `tag()` counts the round of `HOLD_AFTER_CALLS` from it (`Math.max(1, attempts - roundStart)`). Set by the mobile
  re-queue (`updateLead`, `mergeDetails`), the Wrong Number re-queue on a new number, and the Wrong-Number-to-work
  switch (`attempts`). Reset to 0 with `attempts` (`resetStatuses`, `requeued`); undo restores it. `attempts` itself
  is never changed, so stats, exports and the sheet are unaffected. The import's hold guess (`attempts % 5`) ignores it.
- Tests: `tests/unit/mobilefirst.test.ts` (1.22 blocks), `phone.test.ts`, `db.test.ts`; e2e in `session.spec.ts`.
- `pickNext` step 0 and `dueCallbacks()` share `dueNow(l, now)`: `isCallbackDue` and not `host.isBlocked`. A due
  callback on the do-not-call list is never auto-dialed or announced. `ListPanel` leaves it out of the due count, the
  `cbdue` filter and the row's due mark (`isOnDnc`).
- `SessionEngine.skippedDue`: `skip()` on a due callback adds its id. `pickNext` takes due callbacks not in the set
  first, then priority, Queued and retries (`pickRest`), then the most overdue skipped one, so the session never ends
  with a skipped callback still due. Cleared by a fresh `start()`, `load()` and `unload()`; an id is removed by `tag()`,
  `callLead()`, `snooze()` and an `updateLead()` that changes `callbackAt` or the status.
- `tag()` toast is 5000 ms also when the lead moves to its work number (`tryWork`, or a retry that turned `dialWork` on).
- `REASON_MAX = 80` in `types.ts`, used by `ReasonModal`, `tag()` and `Store.addRecord`. The note lower-cases only the
  fixed `NO_REASONS`; a custom reason keeps its case. `results()` groups reasons by a lower-case, space-collapsed key and
  shows the first spelling.
- `wrongMobileIds(leads, records)` in `extras.ts`: leads on their work number (`dialsWorkNumber`, both numbers) with a
  Wrong Number record. `ListPanel` shows such a mobile with `.unused.struck`, any spare mobile of a `dialWork` lead with
  `.unused`; `CallPanel` shows "(marked wrong)" (`mobile-wrong`); `useWorkNumber(id, false)` asks first
  (`mobileMarkedWrong`), in place of the do-not-call question.
- Tests: `tests/unit/engine122.test.ts`, `db.test.ts`, `batch117.test.ts`; e2e in `session.spec.ts` and `polish.spec.ts`.
- Google Sheets, `planPush`: `expect` holds every identity column of the map (`name`, `first`, `last`, `mobile`,
  `work`, `email`; `company` only when there is no name, first or last column), not just name, mobile and email. A
  matched row whose identity cells are all blank gets no update and its lead counts as unmatched (cannot happen with
  the current skip rule, kept as a guard). The script still writes when `expect` is empty, so the check lives in the app.
- `planPush(rows, leads, records, country, only, bg, columns?)`: `columns` is the map to read the sheet with.
  `sheetMapping(importMaps, rows)` in `importer.ts` gives the remembered import map (`recallMapping`, `hasHeader:
  true`) when it has a mobile, work or dialed column, else `guessMapping`. Used by `autoPull`, `sheetPush` and
  `flushSheetSend` (`sheetColumns` in `store.ts`). `FIELD_ALIASES` is exported; `resultColumns` takes the leftmost
  column with one of the old names first, then any `FIELD_ALIASES.status` / `nextCall` / `notes` name.
- `mergeDetails` notes: `inc` is taken as is when it contains `cur` (or `cur` is empty); appended with ` | ` only when
  neither contains the other. Stops the push, teammate edit, auto read loop from doubling the cell.
- Sheet script `SCRIPT_VERSION = 3`: per column, touched rows are de-duplicated, sorted as numbers and written as runs
  of consecutive rows with one `setValues` each (the old block write from first to last row rewrote untouched rows
  from their display text). Paints are collected per row and applied with one `getRangeList(a1s).setBackground` per
  color after the value writes ('none' clears row by row with `getRange(a1).setBackground(null)`). `doPost` wraps `handle` in try/catch and answers `{ ok: false, error: 'The sheet
  script stopped: ...' }`. Version 1 and 2 answers are read as before (`bg` optional). `noteOldScript` and
  `testSheet` give a reason that fits the version (`oldScriptWhy`).
- `src/main/sheets.ts`: a non-2xx status goes through `explainHttpError(status, body, url)`, a non-JSON body through
  `explainNonJson(body, url)` (both in `sheetsync.ts`). Only a sign-in page (final URL on accounts.google.com, or
  ServiceLogin / a sign-in title in the body, or 401/403) gives the "Who has access: Anyone" message; anything else
  shows the page text (`pageText`, 200 characters). `writeSheet` sends 500 updates per request (was 2000).
- `tests/helpers/fakeSheet.ts`: `writes` (every cell written), `backgroundCalls`, `getRangeList`, `getA1Notation`,
  `failWith` (the sheet throws) and `htmlAnswer` (the HTTP server answers with that page). `setValues` checks the
  data size against the range.
- Tests: `tests/unit/sheets122.test.ts`, `sheets.test.ts`; e2e in `sheets.spec.ts` (the second test waits for the
  one-minute retry of a failed send).
- Sheet sync state: `SheetSync` in `sheetsync.ts` (`lastReadAt`, `lastSentAt`, `pending`, `retryAt`, `error`,
  `errorKind`, `errorSince`) lives in the store's `sheet` slice, updated with `syncOk` / `syncError` by `testSheet`,
  `sheetPull`, `sheetPush`, `autoPull`, `pullNow` and `flushSheetSend`. `syncChip` drives the `sheet-chip` button in
  the header (only with a sheet connected and after a read or send in this session; the quiet `ok` chip is `adv`, the
  red `err` chip shows in Simple view too). `syncLines` is the `sheets-status` block in the Sheets setup.
- `pullBlock(PullState)` decides whether the sheet may be read: not set up, busy (`sheet.busy` or the background
  `sheetWork` flag), practice list, another list than the one the sheet feeds, then (timer only) Never, a dialog, a
  call (`engine.callInProgress`) and the interval. `autoPull` and `pullNow` share `readSheetOnce(manual)`, which
  checks again after the read and returns a sentence. `pullNow` ignores the interval, Never, dialogs and calls, sets
  `busy`, imports with `importRows(..., 'silent')` (no toast) and returns `{ ok, text }` for `sheets-checked`.
  `importRows` now returns the counts (`ImportOutcome`) or `false`.
- The list a sheet feeds: `listId` in `google-sheets.json` (`SheetsConfig.listId`, `sheetListAfterSave`: kept while
  the Web app URL stays the same, cleared for a new URL). Set by a manual Get leads import (`fromSheet` on the import
  modal, `bindSheetList`), by the first automatic read when none is set or the list is gone (1.21 connections keep
  working), and by "Use this list" in the setup. Never the practice list.
- Sending: `pendingSend` is a `Map<leadId, listId>`, also kept in `localStorage` (`sheetPendingSend`, lead ids only)
  and resumed 5 s after start. `flushSheetSend` sends per list (a closed list's leads come from `loadList`), never
  while `sheet.busy` or `sheetWork`. On failure the ids go back and the next try is planned after
  `sendRetryDelay(failures)` (1, 2, 5, then 10 minutes); only the first failure of a streak toasts, a later success
  toasts once. A window `online` event tries at once. Rows still skipped after the second try get one toast; leads
  not in the sheet are not retried. Turning auto send off drops the queue; a successful `sheetPush` clears the
  open list's entries.
- With a sheet connected, Export > Send results to Google Sheets is no longer `adv`. Messages name real places:
  Add leads > Get leads, Export > Send results, and Settings > Connections > Google Sheet > Set up.
- Tests: `tests/unit/sheetsyncStatus.test.ts`; e2e in `sheets.spec.ts` (Check now with the dialog open, the practice
  list, the failed send and its retry, Simple view).
- Backups: the file work lives in `src/main/backups.ts` (no Electron, unit tested in `tests/unit/data122.test.ts`).
  `writeAutoBackup` returns the file it wrote (`auto-<day>.db` the first time in a day, else `auto-latest.db`) and
  `autoBackup` copies that file to the rep's folder (`copyToFolder`), so the off-PC copy is the newest one. With
  `AUTO_DIALER_FAKE_HOTKEYS` set, `globalThis.__autoBackup` runs one for e2e tests.
- `CallRecord.number` (column `call_records.number`, schema 13): the number dialed, set in `tag()` from the lead before
  the Wrong Number or fallback switch. `addRecord` stores `null` when it is missing. `callLogRows` uses
  `r.number || lead.number`, so records from before 1.22 show the lead's current number.
- Restore: `swapDatabase` copies the backup to `<db>.new` before closing the store, removes `-wal`/`-shm` and renames
  it over the file. On any failure it reopens the current file, or when that is gone or will not open, the
  `before-restore-*` safety copy; never a new empty database. `moveDatabase` (Change data folder) opens the new file
  before `config.json` is written (through a `.tmp` and rename); a failure reopens the old file. `Store.isOpen`.
- Safety copies: `BEFORE_RESTORE` in `src/shared/backupNames.ts` (exact names, 13-digit ms). `autoBackups` and
  `restoreAuto` accept `isListedBackup` names; `pruneSafetyCopies` keeps 3. `backupLabel` gives the list text, and the
  button reads "Undo going back..." for a safety copy.
- `Store.migrate` runs all steps and `user_version` in one transaction; a failure throws with
  `code: 'DIALER_UPGRADE_FAILED'` (a newer database: `DIALER_NEWER`). Before an upgrade from v >= 1 it writes
  `backups/before-upgrade-v<v>.db` with `VACUUM INTO` (not listed in the app). The constructor closes the handle when
  it throws.
- Start-up (`openStoreAtStart`): for a damaged file (`isDamagedData`: `SQLITE_CORRUPT*`, `SQLITE_NOTADB`,
  `DIALER_UPGRADE_FAILED`) it offers the newest automatic backup that passes `assertDialerDatabase`
  (`latestGoodBackup`); `replaceWithBackup` renames the file and its `-wal`/`-shm` to `broken-<day>-<ms>.db` and
  copies the backup in. Other errors offer Try again / Quit; a newer database only explains and quits. E2e tests
  answer these boxes with `AUTO_DIALER_TEST_STARTUP_ANSWER`. E2e in `daily.spec.ts`.
- Unsaved dialogs: `Modal` takes `dirty`. While it is set the backdrop does nothing and the cross asks
  (`askDiscard`). `Modal` copies it to the store (`modalDirty`, `setModalDirty`) so App's Esc calls `requestClose()`,
  which asks only when dirty. Dialogs that never pass `dirty` (AskDialog) leave the flag alone. Save, Cancel and
  `openModal` from a dialog still close at once. A backdrop press on its own scroll bar never closes
  (`backdropCloses` in `src/shared/dialogs.ts`). App ignores an Esc whose `defaultPrevented` is set: the Settings
  search box and the own-reason box use that to clear themselves first (`reasonEscape`). Dirty sources: Edit lead
  (form vs. its start), Settings (`st` and quick notes vs. start), Import (pasted text, or the column choices vs. the
  guess), Email templates and Objections (list vs. stored).
- `guessMapping` without a header no longer fills name, company, title or notes from a column that is mostly phones,
  emails or LinkedIn links; it stays `ignore`. `makeLead` uses `cleanTitle`, which drops a title that is only a phone
  number or an email, so it never reaches Claude or `{job title}`.
- `scrub` allows `/` in numbers (070/123-456, 02/3111-222). Dates and times are set aside first (`SCRUB_DATE`,
  `SCRUB_TIME`, private-use placeholders) and put back after, so a number right after a date is still removed.
- `isEmail` refuses `? & # % = , ; : / \` and allows any letters; `mailtoLink` encodes the address. Both email
  handlers in `src/main/index.ts` use it. The call card shows a failing address as text, with no email buttons.
- Tests: `tests/unit/ux122.test.ts`; e2e in `tests/e2e/dialogs.spec.ts`.

## Mobiles first (1.21.0)

- `Settings.mobileFirst` (default on). `SessionEngine.pickNext` order: due callbacks, the host's `priority` leads,
  Queued with a mobile (`mobileRaw` has digits and `dialWork` is off), other Queued, retries with a mobile, other
  retries. Each group keeps the `callOrder` the rep sees.
- `tag('Wrong Number')` on the mobile of a lead with both numbers (work number not blocked): the lead becomes Queued
  with `dialWork` on, a note is added, and undo restores the mobile (`toWork`). Since 1.22 the mobile goes on the
  do-not-call list (see 1.22.0).
- A mobile added to a work-only lead (`mergeDetails`, `updateLead`): an unanswered (`retryable`) status goes back to
  Queued, retry and hold cleared.
- `sheetAutoPullMin` defaults to 5. `Store.getSettings` moves saved settings with 0 to 5 once (value `autoPull5`);
  saving settings sets the flag, so a later "Never" sticks.
- Sheet link: `sheetAutoSend` is on by default too (same one-time move). Script version 2 returns `bg` (the
  background of column A per row) on read and takes `color` (`#rrggbb` or `none`) per row update on write.
  `planPush(..., bg)` paints only rows whose color differs from `SHEET_COLORS[status]`; without `bg` (script 1) the
  color rides along with value changes and is ignored by the old script.
- `NO_REASONS`: No budget, No need, Bad timing, Not the right person, Unknown Reason. Key 6 in `ReasonModal` is a free
  text reason (max 80 characters); it is scrubbed before it goes to the coach.
- The e2e harness starts with `mobileFirst:false` so older tests keep plain list order; `tests/unit/mobilefirst.test.ts`
  and one test in `session.spec.ts` cover the rule.

## Layout and Settings pages (1.20.0)

- `CallPanel`: `callScroll` holds only the lead card; `actBar` (notes, result buttons, controls) follows; `Stats` is
  last. On windows wider than 900px the stats card shrinks first (`flex:0 100 auto`, min-height keeps its button row),
  then the lead card scrolls. A `max-height:740px` rule tightens paddings.
- `Stats` order: `.todayBtns` (a grid of four buttons), today row, progress bar, counters.
- Settings: `SETTINGS_TABS` and the `tab` state in `SettingsModal`. The rows are still one flat list of label and field
  pairs under `h4` headings; the effect that used to filter by search text now also hides the rows of the other pages.
  With text in the search box every page is searched and the headings show. Tests click `nav-set_<page>` first.

## Pipeline and weekly goal (1.19.0)

- `src/shared/pipeline.ts`: `pipeline()` / `pipelineStage()` (stages pitched, booked, held, won) and `weekProgress()` /
  `weekStart()` (Monday based). `db.pipelineRows()` joins `meeting_outcomes` on the meeting time that is set now, so a
  re-booked meeting starts again as booked. Practice and archive lists are left out.
- `PipelineModal` in `Extras.tsx` (`btn-pipeline`, `pipe-<stage>`, `pipe-count-<stage>`, `pipe-value`); "Deal won" (`pipe-deal`) on a
  held card reuses `setMeetingOutcome`.
- Settings `goalWeekCalls`, `goalWeekPitches` (0 to 9999); the chip `week-goal` (with `week-calls`, `week-pitches`) in the today row and
  `recap-week` in the recap. No schema change.

## Filter menu, practice list, meeting outcomes, talk time, streaks (1.18.0)

- **Schema 11**: `lists.practice` and the table `meeting_outcomes (lead_id, meeting_at, outcome, amount, at)`, keyed by
  lead and meeting time so a second meeting with the same person is asked about again.
- **Practice list**: `startPractice` / `restartPractice` in the store, `inPractice()` picks `practiceDialer` before
  Test mode is looked at. Every statistics query in `db.ts` leaves practice lists out (`NOT_PRACTICE`, `s.practice = 0`);
  in the renderer `addRecord` returns early, the do-not-call list is not fed and auto-send to Sheets is skipped.
- **Meeting outcomes**: `db.meetingsToClose` (last 30 days, status Meeting Booked, no outcome for that time),
  `setMeetingOutcome`, `meetingOutcomes`; `meetingStats` in `src/shared/streaks.ts`. The Agenda section is `agenda-past`.
  Leads are not changed by an outcome, so the engine in the renderer stays the only writer of leads.
- **Talk time**: `results().convSec / avgConvSec / longestSec`, `DayPoint.talkSec`, `ScriptResult.avgConvSec`.
- **Streaks**: `db.dayTotals` (grouped by local day in SQL), `streak()` and `streakText()` in `src/shared/streaks.ts`.
  The store keeps `history`, read again with today's calls; today's own count comes live from `today`.
- **Filter menu**: the old selects moved into one `Dropdown` (`btn-filter`, `filter-menu`, `filter-clear`) with the
  same test ids as before. Tests use `filterBy(page, id, value)` from the harness, which opens and closes the menu.
- Tests: `tests/unit/batch118.test.ts`, and the e2e test "one Filter button, talk time, streaks and how the meetings went".

## Reasons, day plan, bulk actions, coach (1.17.0)

- `CallRecord.reason` (database schema 10: `call_records.reason`). `store.tag` opens `ReasonModal` for Not Interested
  when `settings.askReason`; `engine.tag(status, { reason })` also appends "Reason: ..." to the note. `results().reasons`.
  The e2e harness starts with `askReason: false`; a test that wants the question passes its own `AUTO_DIALER_TEST_SETTINGS`.
- `src/shared/plan.ts`: `dayPlan` (countries, their window today in the rep's time, best pickup hour) and `pickupGrid`
  (the chart in My results), both from the pickup stats that smart order already uses.
- Bulk actions: `selected` in the store, `engine.setStars` / `engine.deleteLeads`, `db.moveLeads` (undo goes through
  `unarchiveLeads`). `db.starredIdle(before)` feeds the Agenda section; `settings.starDays`.
- Columns: `settings.columnOrder` and `settings.columnWidths`; `shownColumns()` in `ListPanel.tsx` gives the order on
  screen. Headers are HTML5-draggable, the `colGrip` span resizes.
- Coach: `coachSystem/User`, `cleanCoach` in `assist.ts`; the main process builds the request from the database
  (`results`, `notesSince`, notes passed through `scrub`). The brief has a fourth line, "Next step:".
- Top bar: `btn-add` (Paste, Import, Sheets pull, add by hand), `btn-export` (exports, Sheets push and setup) and
  `btn-help-menu` (help, shortcuts, tour, Simple view) are `Dropdown` menus. The old test ids live on the menu items,
  so a test opens the menu first. `addLeadOpen` is in the store.
- `settings.backupFolder`: `copyToBackupFolder` runs after each automatic backup; `pickBackupFolder` writes a first
  copy at once to prove the folder works.

## Stars, columns, one document for everything (1.16.0)

- `Lead.starred` (database schema 9: `leads.starred`). `engine.setStar`; a star is a warm reason in `warmLeads`
  (also past the cold-words check) and the store's `priority` hook puts a starred lead first without "Warm first".
- `settings.hiddenColumns` (names from `LIST_COLUMNS` in `types.ts`) only removes cells from the list table. The
  column widths come from `colWidths(hidden)`; Status, Calls and the buttons cannot be hidden.
- `splitVoicemails` / `voicemailFor` in `src/shared/pitch.ts` pick the voicemail by `lead.attempts`.
- `ClaudeWriteModal` (`Extras.tsx`) serves the pitch, the objection answers and the voicemails. The attached document
  stays in the main process until the box closes (`clearPitchSource`), so "write everything" can use it three times.
  `objectionsUser` / `voicemailUser` take the document and work without a pitch.
- `results().industries`; `resultRows` selects the lead's industry.
- `retryTime(lead, hours, chance)`: with the host's `pickupChance` (`provenPickup` in `extras.ts`, only hours with
  `MIN_SAMPLE` calls) the retry moves to the best whole hour in the other half of the day when it beats the first
  possible moment by `RETRY_BETTER_BY`.
- `settings.importMaps`: `rememberMapping` / `recallMapping` in `importer.ts`, keyed by `headerKey(firstRow)`, 20 layouts.
- The `?` key opens `KeysModal`.
