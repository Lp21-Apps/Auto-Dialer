# Auto-Next Dialer: Build Handoff for Claude Code

This document has everything needed to build the Auto-Next Dialer as a proper, installable Windows desktop app. It combines the original product spec, the decisions made so far, how the working prototype behaves, the lessons learned while building it, and a test plan.

**Reference prototype:** `auto-next-dialer.html` (put it in the same folder as this file). It is a working single-file version of the app (vanilla JS, about 1,000 lines). Treat it as the behavior reference: when this document and the prototype disagree, this document wins. When this document is silent, copy the prototype's behavior.

---

## 1. Goal

A calling tool for a sales team that uses **Yeastar Linkus** (Cloud Edition PBX). Reps work through a lead list. After each call they tap a status (No Answer, Pitched, Voicemail), the result and notes are saved, and **the next number dials automatically**. This is the "auto-next" behavior.

Problems it solves:
- Reps dial every number by hand in Linkus.
- Outcomes are tracked in a separate spreadsheet, or not at all.
- Time is lost between calls finding, copying and logging.
- Managers have no quick view of progress.

Why custom: Yeastar's own Outbound Call Center (Power, Progressive, Agentless dialers) is only an add-on for the **P-Series Software Edition** (self-hosted). The team is on **Cloud Edition**, so it is not available.

## 2. What to build

A **Windows desktop app** (installer, Start menu shortcut, auto-update) with the same features as the prototype, built to production quality:

- Reliable local database instead of browser storage.
- Dialing through the OS without browser "Open Linkus?" prompts.
- A dialer adapter layer so Option B (Yeastar API) can be added without touching the UI.
- Proper tests.

### Recommended stack

| Concern | Recommendation | Why |
|---|---|---|
| Shell | **Electron** (latest stable) with `electron-builder` (NSIS installer) and `electron-updater` | `shell.openExternal('tel:+...')` hands numbers straight to the Windows TEL handler (Linkus) with no browser permission prompt. Mature Windows packaging and auto-update. |
| UI | React + TypeScript + Vite | Component model for the two-panel UI, typed state. |
| State | Zustand (or Redux Toolkit) | Small, explicit session state machine. |
| Storage | SQLite via `better-sqlite3` in the main process, exposed over IPC | Durable, survives reinstalls, handles thousands of leads, easy backups. |
| Excel | SheetJS (`xlsx`) or ExcelJS for import and export | Lets reps import .xlsx directly (the prototype could only paste). |
| Tests | Vitest for logic, Playwright for Electron end-to-end | |

Tauri 2 is an acceptable lighter alternative (uses the `opener` plugin for `tel:`), but Electron is the default choice for faster, lower-risk delivery.

Security baseline for Electron: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, a typed `preload` bridge, strict CSP, and only allow `openExternal` for `tel:`, `callto:` and `sip:` URIs (validate before calling).

## 3. Decisions already made

| Decision | Value | Source |
|---|---|---|
| Integration approach for v1 | **Option A**: click-to-call into Linkus Desktop via `tel:` URI | Spec recommendation, no IT work needed |
| Statuses shown by default | No Answer, Pitched, Voicemail | Spec |
| Extra statuses | Callback, Not Interested, Wrong Number, off by default, one toggle in Settings | Built in prototype |
| No Answer retry | On by default. Lead moves to the end of the list. Max **2** calls per lead total (configurable 2 to 5) | Chosen as default, confirm with team |
| Export formats | Excel (.xlsx) and CSV | Spec |
| Multiple lists | Yes, one list per campaign or event | Spec "optional extras", built |
| Platform | Windows, Linkus Desktop Client | Spec |

Open questions still to confirm with the team are in section 14.

## 4. Screen layout

One main window, two panels.

**Header bar:** app name, Test mode badge (when on), list selector (with lead count), List options menu, Paste list, Import, Export menu, Settings, Help.

**Left panel: the current call**
1. Current call card
   - Idle, no leads: "No leads yet" with a hint to paste or import.
   - Idle, leads waiting: "Ready to call" (or "Paused"), "Next up: <name> at <company>", "<done> of <total> done".
   - Countdown (if a dial delay is set): "Dialing in 3".
   - In call: pulsing "Calling" label, "1st/2nd attempt", call timer (mm:ss since dialing), name (large), "<Job title> at <Company>", number (monospace) with a Copy button, any number warning, country, earlier notes for this lead.
   - List complete: "All N leads have a status" with Export Excel and Export CSV buttons.
2. Notes box for this call, with a hint about shortcuts.
3. Status buttons: large, color coded, each showing its key (1, 2, 3, and 4, 5, 6 for extras). Disabled unless a call is in progress.
4. Controls: Start / Pause / Resume (one button, primary), Stop (only while a session runs), Skip, Redial, Undo.
5. Stats card: counters (Calls made, Pitched, Voicemail, No Answer, plus extras when on), a segmented progress bar colored by final status, "X of Y leads done (Z%), N to retry", and "This session: N calls, about M per hour".

**Right panel: the call list**
- Header: list name, search (name, company, title, country, number, notes), status filter (All, To call, Done, Queued, Retry queued, each status).
- "Add lead" row: Name, Company, Job title, Country (autocomplete from the country list), Mobile, Add button. Enter submits.
- Table: #, Lead (name bold, title and company below), Country, Mobile (cleaned number, warning below in amber), Status pill, Calls, Notes (2-line clamp, full text on hover), actions (Call, Edit). Double-click a row to edit.
- The current lead's row is highlighted with a left accent bar and scrolled into view.

Layout must work at 1280x720 and up, and collapse to one column under about 900px wide. Support light and dark themes (follow Windows setting).

### Status colors

| Status | Meaning | Color family |
|---|---|---|
| Queued | Not called yet | Gray |
| Calling | Current call | Blue (solid pill) |
| No Answer | Nobody picked up | Amber |
| Pitched | Spoke and pitched | Green |
| Voicemail | Reached voicemail | Purple |
| Callback | Asked to call back | Teal |
| Not Interested | Declined | Red |
| Wrong Number | Bad number | Brown |

A No Answer lead waiting for a retry shows "No Answer, retry queued".

## 5. Data model

```ts
type StatusKey = 'Queued' | 'Calling' | 'No Answer' | 'Pitched' | 'Voicemail'
               | 'Callback' | 'Not Interested' | 'Wrong Number';

interface StatusDef { key: StatusKey; hotkey: '1'|'2'|'3'|'4'|'5'|'6'; colorToken: string; core: boolean;
                      retryable?: boolean /* only No Answer today */ }

interface Lead {
  id: string;
  listId: string;
  position: number;        // order in the list; "move to end" = max+1
  name: string;
  company: string;
  title: string;           // Job Title
  country: string;         // as entered
  mobileRaw: string;       // as entered
  number: string;          // cleaned E.164-style, e.g. +359884127730
  numberWarning: string;   // '', 'No country code', 'Number looks too short', ...
  status: StatusKey;
  pendingRetry: boolean;   // No Answer, queued for another attempt
  attempts: number;        // calls made to this lead
  notes: string;           // accumulated notes, joined with ' | '
  lastCalledAt: number|null;
  totalCallSeconds: number;
  createdAt: number;
}

interface CallRecord {     // one row per tagged call (the prototype kept this as lead.history)
  id: string; leadId: string; listId: string;
  startedAt: number; endedAt: number; durationSec: number;
  status: StatusKey; note: string;
  source: 'uri' | 'api';   // Option A vs Option B
  userName?: string;       // rep, for later multi-user reporting
}

interface CallList { id: string; name: string; createdAt: number; archived: boolean }

interface Settings {
  dialMethod: 'tel' | 'callto' | 'sip' | 'yeastar-api';
  testMode: boolean;           // do not dial, show "would dial X"
  retryNoAnswer: boolean;      // default true
  maxAttempts: number;         // 2..5, default 2
  extraStatuses: boolean;      // default false
  dialDelaySec: number;        // 0..5, default 0
  defaultCountry: string;      // used when a lead has no country and no +code
  skipDuplicates: boolean;     // default true
  repName?: string;
}
```

Statuses must be **configuration, not code paths**. Adding a status later means adding one entry to the status table. Nothing else changes (the prototype does this with `CORE_STATUSES` and `EXTRA_STATUSES`).

## 6. Calling session: exact behavior

### State

`running` (session active), `paused`, `currentLeadId`, `dialed` (number has been sent), `callStartedAt`, `countdown`, `sessionStartedAt`, `sessionCalls`, `undoStack` (max 20).

### Picking the next lead

1. First lead in list order with status `Queued`.
2. Otherwise first lead with `pendingRetry`.
3. Exclude the lead just tagged or skipped.
4. None left: session ends, show "List complete".

Queued leads always come before retries, even if a Queued lead was added after a retry moved to the end.

### Start

- No leads: message "Add or paste some leads first."
- If a manual call is already in progress, just mark the session running (do not dial again).
- If nothing is left to call: message pointing to List options to re-queue.
- Otherwise pick the next lead and dial it (with countdown if `dialDelaySec > 0`).

### Dial

1. Set current lead. Clear the notes box.
2. If a delay is set, show the countdown. The status buttons stay disabled. Pause cancels it.
3. Send the number to the dialer adapter.
4. Set `status = 'Calling'` (remember the previous status so it can be restored), `dialed = true`, `callStartedAt = now`, start the timer, scroll the row into view.

### Tag a status (button, hotkey)

Only allowed while `dialed`.

1. Push an undo snapshot (list leads, current lead, call start, notes text, session count).
2. `attempts += 1`. Add a CallRecord with duration (now minus callStartedAt) and the note.
3. Set the status and `lastCalledAt`, add the duration to `totalCallSeconds`. Append the note to `notes` with " | ".
4. If status is No Answer, retry is on and `attempts < maxAttempts`: set `pendingRetry = true` and move the lead to the end of the list. Otherwise `pendingRetry = false`.
5. Clear the notes box and **remove focus from it**, so the next 1/2/3 press tags the next call instead of typing a digit (a bug found in the prototype).
6. Clear the current lead. Show a toast: "<name>: Pitched" (plus "will retry at the end").
7. If running and not paused, dial the next lead immediately.

### Pause / Resume

- Pause: stops auto-dial. A call in progress can still be tagged, but tagging will not dial the next one. A pending countdown is cancelled and the lead goes back to its previous status.
- Resume: if there is no current call, dial the next lead. If there is one, wait for its tag.

### Stop

Ends the session. If a number was not dialed yet, release the lead. If a call was dialed, keep it current so it can still be tagged.

### Skip

Release the current lead (restore its previous status), move it to the end, and dial the next one (excluding it) if running.

### Redial

Send the current number again. During a countdown, dial right away.

### Call a specific lead (row "Call" button)

If another call was dialed and not tagged, confirm first ("Leave it untagged?"). Then make the chosen lead current and dial it at once. This works with or without a running session. Already-done leads can be called again, and that counts as another attempt.

### Undo

Restore the last snapshot (statuses, order, current lead, timer, notes). The previous lead becomes the current call again. If a session is running, **pause it**, and show "Undone. Auto-dial is paused: tag this call again, then Resume." (The next number may already have been sent to Linkus, so the rep hangs that up.)

### On app close or crash

Warn before closing if a call is dialed but not tagged. On restart, any lead stuck in `Calling` goes back to its previous status.

## 7. Keyboard shortcuts

| Key | Action |
|---|---|
| 1, 2, 3 | No Answer, Pitched, Voicemail |
| 4, 5, 6 | Callback, Not Interested, Wrong Number (when extras are on) |
| Alt + number | Same, works while typing in the notes box |
| Esc | Leave the notes box (or close a dialog) |
| P | Start, Pause, Resume |
| S | Skip |
| R | Redial |
| U | Undo |

Plain keys are ignored while focus is in an input. Numpad digits count too. Hotkeys must only work when the app window is focused (no global hotkeys in v1).

## 8. Phone number cleaning

Every number is stored both as entered (`mobileRaw`) and cleaned (`number`). Cleaning:

1. Trim. Drop a trailing extension (`ext 12`, `ext. 12`, `extension 12`, `x12`, `#12`).
2. Remove `(0)` (as in `+44 (0)20 ...`).
3. If it starts with `+`: keep digits only, prefix `+`. Done.
4. Keep digits only. If it starts with `00`: replace with `+`. Done.
5. Find the dialing code from the lead's country, or else from Settings > Default country. None: return digits with warning "No country code".
6. Remove the trunk prefix:
   - Hungary (36): leading `06`.
   - Russia, Kazakhstan (7): leading `8` when there are 11 digits.
   - Italy (39) and San Marino (378): **keep** the leading 0.
   - All others: strip leading `0`s.
   - If it does not start with 0 but already starts with the country code and has at least 8 more digits, it is an international number missing its `+`: just prefix `+`.
7. Otherwise prefix `+<code>`.
8. Warn if the result has fewer than 8 digits ("Number looks too short") or more than 15 ("Number looks too long").

Country lookup accepts English names, common aliases and ISO-2 codes, ignoring case and accents: e.g. `UK`, `England`, `Great Britain`, `USA`, `America`, `UAE`, `Macedonia`, `North Macedonia`, `MK`, `Czech Republic`, `Türkiye`, `Holland`, `BiH`. A country cell that is just a code like `+359` also works. Do **not** map `NA` (it usually means "not available"). The prototype has about 180 countries in `COUNTRIES`.

Recommended: use `libphonenumber-js` for validation and formatting in the real app, but keep the rules above as the fallback and make sure all of these test cases pass:

| Input | Country | Expected |
|---|---|---|
| `+359 88 412 7730` | Bulgaria | `+359884127730` |
| `0884127730` | BG | `+359884127730` |
| `359884127730` | Bulgaria | `+359884127730` |
| `(415) 555-2671` | USA | `+14155552671` |
| `06 30 123 4567` | Hungary | `+36301234567` |
| `8 916 123 45 67` | Russia | `+79161234567` |
| `06 6982 1234` | Italy | `+390669821234` |
| `070 123 456` | (none, no default) | `070123456` + warning "No country code" |
| `070 123 456` | Macedonia | `+38970123456` |
| `+44 (0) 7700 900123` | (none) | `+447700900123` |
| `07700 900123 ext 12` | United Kingdom | `+447700900123` |
| `0049 30 1234567` | Germany | `+49301234567` |
| `12345` | Germany | `+4912345` + warning "Number looks too short" |

Changing the default country re-cleans every stored number.

## 9. Importing leads

Three ways in: **Paste** (from Excel or Google Sheets), **Import file** (CSV, TSV, and in the real app .xlsx too), **Add lead** row.

### Parsing

- Strip a UTF-8 BOM, normalize line endings.
- Detect the delimiter from the first non-empty line: tab if present, else `;` if there are more `;` than `,`, else `,`.
- Support quoted fields with `""` escapes and newlines inside quotes. Trim cells, drop empty rows.

### Column mapping

Fields: Ignore, Name, First name, Last name, Company, Job Title, Country, Mobile, Status, Notes, Calls, Retry Pending.

**Header detection:** the first row is a header if at least one cell matches a known alias and no cell looks like a phone number. Aliases (case and punctuation ignored):
- Name: name, full name, contact, contact name, lead, lead name, person, ime, ime i prezime
- First name: first name, firstname, first, given name, forename
- Last name: last name, lastname, surname, family name, last, prezime
- Company: company, company name, organisation, organization, account, account name, business, firm, employer
- Job Title: job title, title, position, role, designation, job, job position
- Country: country, country name, nation, country region, country code
- Mobile: mobile, mobile number, mobile phone, phone, phone number, cell, cell phone, cellphone, telephone, tel, number, contact number, whatsapp, mob, gsm, direct phone, mobile no, phone no
- Status: status, outcome, result, call status, call result
- Notes: notes, note, comments, comment, remarks
- Calls: calls, attempts, attempt, call attempts
- Retry Pending: retry pending, retry

**No header:** guess from values (first 30 rows). A column where over 60% of values look like phone numbers is Mobile, over 60% recognized countries is Country, over 60% known statuses is Status. Remaining columns fill Name, Company, Job Title, Notes in order.

A phone-like value: only digits, spaces, `+ - ( ) . /`, and at least 6 digits.

### Preview dialog

Show row count, the first 6 rows, a dropdown per column to fix the mapping, a "First row is a header" checkbox (pre-set by detection) and a "Skip numbers already in this list" checkbox (default on). Import is blocked until a Mobile column is chosen.

### Import rules

- First name + Last name combine into Name when Name is empty.
- Rows with no mobile are skipped. Duplicates (same cleaned number already in the list or earlier in the import) are skipped when the option is on.
- Status, Calls and Retry Pending are read when present, so an **exported file can be imported back** with its progress.
- Result toast: "Added 4 leads, skipped 1 duplicate, 1 without a number."
- Adding a single lead with a duplicate number asks for confirmation.

## 10. Exporting

Excel (.xlsx) and CSV. File name: `<list name> results YYYY-MM-DD.xlsx`.

Columns, in order:

| Column | Content |
|---|---|
| Name | |
| Company | |
| Job Title | |
| Country | |
| Mobile | as entered |
| Dialed Number | cleaned |
| Status | final status (a lead mid-call exports its previous status) |
| Retry Pending | Yes / No |
| Calls | number of attempts |
| Notes | accumulated notes |
| Last Called | `YYYY-MM-DD HH:mm` local time |
| Time on Calls (min) | total, one decimal |
| Call Log | `2026-12-02 10:14 No Answer; 2026-12-02 11:02 Pitched (Wants agenda by email)` |

Excel: bold header, frozen header row, autofilter, sensible column widths, text cells for numbers so `+359...` is not turned into a number. CSV: UTF-8 with BOM, comma separated, cells starting with `=` or `@` prefixed with `'` to stop formula injection.

Nice to have in the app: a "Call log" export with one row per CallRecord, for reporting.

## 11. Lists, settings and help

**List options menu:** New list, Rename, Duplicate (copies leads with statuses reset), Re-queue all No Answer leads, Reset all statuses to Queued (keeps notes, clears calls and history, confirm first), Remove all leads (confirm), Delete list (confirm). Switching lists stops the session.

**Settings:**
- Dial using: tel: (default), callto:, sip:, and later Yeastar API.
- Test mode: don't dial, show "Test mode: would dial +359...". Show a badge in the header while on.
- No Answer retry on/off, and max calls per lead (2 to 5).
- Extra statuses on/off.
- Pause before next dial: none, 1 to 5 seconds.
- Default country.
- (App) Rep name, data folder location, backup and restore.

**Help screen:** setup steps, session steps, shortcuts, and the limits of Option A. A dismissible first-run setup banner explains the Windows TEL setting.

**Sample data:** "Try with sample leads" adds 6 fictional Balkan leads and turns on Test mode, so nobody gets called by accident.

## 12. Dialing integration

### Dialer adapter

```ts
interface Dialer {
  id: 'uri' | 'yeastar-api' | 'test';
  dial(number: string, lead: Lead): Promise<void>;
  hangup?(): Promise<void>;                       // API only
  onCallEvent?(cb: (e: CallEvent) => void): () => void;  // API only: ringing, answered, ended
  capabilities: { detectsHangup: boolean; accurateDuration: boolean };
}
```

The session logic talks only to this interface. The UI reads `capabilities` to decide whether to show auto-advance on hang-up, accurate durations, and so on.

### Option A: URI dialer (build now)

- Windows setup, once per PC: Settings > Apps > Default apps, search **TEL**, choose **Linkus Desktop Client**.
- Main process calls `shell.openExternal('tel:+359884127730')` after validating it matches `^(tel|callto|sip):\+?\d{4,15}$`.
- In the prototype (a web page), the browser asked "Open Linkus?" before each dial, and "Always allow" may not stick for pages opened from disk. That is why the prototype needed a localhost launcher. **The desktop app avoids this entirely** by using `openExternal`.
- In a browser, the dial must happen within about 5 seconds of a user action, so the delay was capped at 5 seconds. Keep the same cap in the app for consistency.
- Limitation: the app cannot see when a call ends. The rep's status tap moves the list forward, and the timer is "time since dialing", not exact talk time. Label it that way.
- Setup check in the app: on first run, offer a "Test dial" that opens a harmless number, and link to the Windows Default apps page (`ms-settings:defaultapps`).

### Option B: Yeastar API dialer (later, needs PBX admin)

Needs: the admin enables API access on the P-Series Cloud Edition PBX and provides API credentials, plus each rep's extension number.

Expected shape (**verify every endpoint and event name against the current Yeastar P-Series Cloud Edition API docs before coding**):
- Get an access token with the API credentials and refresh it before expiry.
- "Make a call" from the rep's extension to the lead's number (the PBX rings the rep's Linkus first, then dials out).
- Subscribe to call status events (WebSocket or webhook) to detect answered and ended.

What Option B unlocks:
- Auto-advance on hang-up with a short visible countdown ("Next call in 3s", with Cancel), as well as on status tap.
- Accurate call duration in records and exports.
- Optionally auto-tag No Answer when the call ends unanswered (rep can override).

Store credentials in the OS credential store (Windows Credential Manager via `keytar` or Electron `safeStorage`), never in plain settings or logs.

## 13. Testing and acceptance

### What the prototype already proved (headless browser, 2026-12-02)

- Paste of 6 rows with a header: 4 imported, 1 duplicate skipped, 1 without a number skipped, mapping detected correctly.
- Number cleaning: all test cases in section 8 pass.
- Header-less paste, `;`-separated paste with First/Last name, and quoted CSV with commas in names: columns guessed correctly.
- Session: Start dialed lead 1. Tags moved through the list in order. No Answer moved the lead to the end and it came back as "2nd attempt" after the Queued leads. Its second No Answer finished it. Undo restored the previous call and paused. List complete shown at the end. Exactly the expected `tel:` URIs fired, in order.
- Counters and progress bar matched (5 calls: 2 Pitched, 1 Voicemail, 2 No Answer; 4 of 4 done).
- .xlsx opened cleanly in openpyxl (frozen header, autofilter). CSV had BOM and correct columns.
- Data survived a reload. No console errors. Layout checked at 1400px and 390px.

**Not yet tested:** the real handoff to Linkus on Windows, and the localhost launcher. Test both on a real PC first.

### Required automated tests for the app

- Unit: number cleaning table (section 8), country lookup aliases, delimiter detection, CSV quoting, header detection and value guessing, next-lead selection, retry rules, undo, export row building, xlsx round-trip (export then import gives the same statuses, calls and notes).
- End-to-end (Playwright for Electron, with a fake Dialer that records numbers): the full session scenario above, Pause during countdown, Skip with a single lead left, calling a specific row mid-session, switching lists mid-call, crash recovery of a `Calling` lead.

### Acceptance on a real PC

1. Fresh install via the installer. App opens, setup banner shows.
2. Test dial reaches Linkus with no extra prompt.
3. Paste a real list of 20+ leads from Excel. Numbers look right.
4. One rep runs a full session with keys only. Every tag dials the next lead within about 1 second.
5. Export to Excel and open it in Excel without a repair warning.
6. Close and reopen: all data is still there.

## 14. Open questions for the team

1. Is Option A good to start, and will the PBX admin enable the API for Option B later?
2. Are three statuses enough on day one, or should Callback and Not Interested be on by default?
3. Where should results go: CRM (which one? a direct integration could replace CSV), a shared sheet, or the manager?
4. No Answer retries: is 2 calls per lead right? Should retries wait a minimum time (e.g. 2 hours) before coming back?
5. One app per rep with local data, or a shared list across reps (needs a small backend and locking so two reps don't call the same lead)?
6. Callback status: should it ask for a date and time and bring the lead back then?
7. Any calling-hours or do-not-call rules per country that the app should enforce?

## 15. Roadmap after v1

- Option B (Yeastar API) as a second Dialer.
- Callback scheduling with reminders.
- Call log export and a simple manager dashboard (calls per rep per day, pitch rate).
- Shared lists across reps (backend, user accounts, lead locking).
- CRM integration (push results instead of exporting).
- Respect lead time zones and calling hours.

## 16. Migration from the prototype

The prototype stores data in browser localStorage, which the app cannot read. To move data: Export to Excel in the prototype, then Import in the app. Statuses, calls and notes carry over (per-call timestamps do not, only the Call Log text).

## 17. Definition of done for v1

- Windows installer, Start menu entry, auto-update wired.
- Every behavior in sections 4 to 11 implemented, Option A dialer working through `openExternal`.
- Dialer adapter in place with URI and Test implementations.
- SQLite storage with a backup and restore option.
- All automated tests in section 13 passing.
- Acceptance steps on a real PC passing.
- A short README for reps (setup and daily use).
