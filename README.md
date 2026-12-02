# Auto-Next Dialer

A Windows calling tool for sales teams on **Yeastar Linkus**. You work through a lead list, tap a status after each call
(No Answer, Pitched, Voicemail), and **the next number dials automatically**. Results and notes are saved as you go and
export to Excel or CSV.

This page is for reps. Developers: see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Set up (once per computer)

1. Install and sign in to **Linkus Desktop Client**.
2. Install **Auto-Next Dialer** with `Auto-Next-Dialer-Setup-x.y.z.exe`. It adds a Start menu and desktop shortcut.
3. Tell Windows to send phone numbers to Linkus: **Settings > Apps > Default apps**, search for **TEL**, choose
   **Linkus Desktop Client**. (The blue banner in the app has an **Open Default apps** button.)
4. In the app, press **Test dial** and type your own mobile number. Linkus should open and start calling it. Hang up.
5. Open **Settings** and fill in:
   - **Default country**: used when a lead has no country and the number has no `+` code.
   - **Your name**: saved with each call for the call log.

Want to practice first? Press **Try with sample leads**. It turns on **Test mode**, so nothing is really dialed.

## Daily use

1. **Get your leads in.** Copy the rows in Excel or Google Sheets and press **Paste list**, or press **Import** and pick
   an `.xlsx` or `.csv` file. Check that the columns are matched correctly (a Mobile column is required), then **Import**.
2. Press **Start** (or `P`). The first number opens in Linkus and dials.
3. Have the call. Type notes if you need to.
4. Tap the result (see the table below). It is saved and the next lead dials.
5. When you are done, press **Export** to save the results as Excel or CSV.

### What each result does

| Result | What happens to the lead |
|---|---|
| **No Answer**, **Voicemail** | Goes to the end of the list and is called again |
| **Pitched** | The pitch was made. Asks when to follow up, and calls again at that time |
| **Callback** | For a lead who is not fully pitched and asks to be called later ("call me back in 2 hours"). Asks when, and calls again at that time |
| **Not Interested**, **Wrong Number** | Removed from the list, never called again |

### Keyboard shortcuts

| Key | Action |
|---|---|
| `1` `2` `3` | No Answer, Pitched, Voicemail |
| `4` `5` `6` | Not Interested, Callback, Wrong Number |
| `Alt` + number | The same, while you are typing in the notes box |
| `Esc` | Leave the notes box, or close a dialog |
| `P` | Start, Pause, Resume |
| `S` | Skip this lead for now (it moves to the end) |
| `R` | Redial the current number |
| `U` | Undo the last status |
| `H` | End the call in Linkus |
| `Z` | Snooze this lead until a day you pick |

Shortcuts only work while the app window is in front.

### Good to know

- **No Answer and Voicemail leads come back.** They move to the end of the list and are called again, up to 5 calls per lead
  (change this in Settings).
- **Not Interested and Wrong Number remove the lead from the list.** It is not called again and no longer shows in the list, but it
  stays in your exports. To see removed leads, pick **Not Interested (removed)** or **Wrong Number (removed)** in the status filter. To bring one
  back, press **Edit** there and set its status to Queued.
- **Notes**: type in the notes box during the call. They are saved with the status you tap, or right away with
  **Save note**. The **Note** button on any row adds a note to that lead at any time.
- **5 calls, then a 2-week rest.** After 5 calls without a pitch, a lead goes on hold for 2 weeks from the last call. It
  leaves the list and is not dialed, then comes back as Queued by itself. See these leads with the status filter
  **On hold**. A lead marked **Pitched** or **Callback** is never put on hold or removed, however many calls it took.
- **Mobile first.** A lead with a mobile is always called on the mobile. If it only has a work number, that is called.
- **End call** hangs up in Linkus by pressing its hang-up hotkey for you (Ctrl+Shift+F, change it in Settings if your
  Linkus uses another). You still tap the result afterwards. In Settings you can also turn on hanging up automatically
  whenever you tap a result.
- **Callbacks and follow-ups.** Tapping Callback asks when to call back, and tapping Pitched asks when to follow up: pick a quick option or a date and time (in your own time).
  When the time comes the lead moves to the front of the queue, its status shows "Callback due now", and you get a
  reminder in the app and as a Windows notification. "No set time" (or "No follow-up") just marks the lead. A pitched lead that does not answer a later call (No Answer or
  Voicemail) stays Pitched, and the app asks for a new follow-up time. The export has the time in a
  **Next Call** column.
- **Calling hours.** Turn this on in Settings to only dial a lead during calling hours in the lead's own time (for
  example 09:00 to 17:00, weekdays). The lead's time comes from the "Timezone vs Skopje" column: `+1` is one hour ahead
  of you, `-6` six hours behind, empty means the same time as you. Leads outside their hours are skipped and picked up
  when their hours open. Scheduled callbacks and follow-ups are always called at the agreed time, and Call on a row
  still works after a warning.
- **Sort and narrow the list.** Click a column header to sort (Timezone, Industry, Country, Company, Job Title, Name,
  Status, Calls), and choose a country or industry above the list to work on that group only. The dialer calls the
  leads you see, in the order you see them. Callbacks and follow-ups that are due are still called first. "Back to the
  full list" clears it.
- **Pause** stops auto-dial. You can still tag the call you are on.
- **Undo** brings back the previous call and pauses auto-dial. The next number may already be ringing in Linkus: hang
  that up, tag the call again, then press Resume.
- **Call** on any row dials that lead right away, even one that already has a status.
- The app cannot see when a call ends in Linkus. Your status tap is what moves the list forward, and the timer shows
  the time since dialing, not exact talk time.
- Numbers are cleaned automatically: spaces and brackets are removed, `00` becomes `+`, and the country code is added.
  A number the app is unsure about shows an amber warning.
- **Lists**: use the list selector and **List options** to keep one list per campaign or event.
- **Importing again updates.** When a person is already in the list, a new import refreshes their details instead of
  adding them twice. The same person is recognised by name with company and country, then by email, then mobile, then
  work number, so a new phone number from the CRM replaces the old one. The import refreshes the
  details (timezone, industry, country, company, job title, name, numbers, email) and adds any new note. Its status,
  call count and history are not touched. Empty cells in the import never erase what is already there.
- An exported file can be imported again later. Statuses, call counts and notes come back with it.

## A pitch tailored to each lead

In the **Pitch** panel, Claude can rewrite your pitch for the person you are about to call, using their industry,
company, job title, country and your notes. Your own script is never changed, and a tailored pitch is kept with the lead.

- **Without an API key:** press **Copy prompt**, paste it into a Claude chat (claude.ai), copy the answer, then press
  **Paste result**. Nothing to set up.
- **With an API key:** open **Claude setup**, paste a key from the Claude Console (platform.claude.com, billed by use,
  separate from a Claude chat plan), and press **Tailor with Claude**. Tick **Automatic** to have it done for every lead
  as it comes up, with the next lead's pitch prepared in advance.

In **Claude setup** you can also write standing instructions (tone, what never to change, the language) and choose the
model. What is sent: your pitch, your instructions, and the lead's name, job title, company, industry, country and
notes. Phone numbers and email addresses are not sent.

## Extra tools

- **Snooze** (button on the call card, or `Z`): puts a lead aside until a day you pick, without logging a call. Use
  it for "he is on holiday until the 15th". The lead shows as on hold and comes back by itself.
- **Earlier calls**: the call card shows every earlier call to this person with the date, result and your note.
- **Also at this company**: the call card lists the other people in the list from the same company and how their
  calls went, so you know who you already spoke to there.
- **Email templates** (List options > Email templates): write follow-up emails once, with `{first name}`, `{name}`,
  `{company}`, `{title}` and `{my name}` filled in for you. On the call card press the template's button to open the
  email in your mail program, ready to send. When you tap Pitched you can also pick a template to open right after.
  Very long emails are cut short by Windows, so keep templates brief.
- **Do-not-call list** (List options > Do-not-call list): a number marked Not Interested or Wrong Number goes on this
  list by itself. Numbers on it are never dialed, in any list, and are left out of imports. You can add a number by
  hand (with the country code) or take one off.
- **Already in another list**: when you import someone who is already in one of your other lists, the dialer tells you
  who and their status there, and asks whether to leave them out.
- **Smart order** (Settings): calls first the leads whose country and industry picked up most often at this hour in
  your own call history. It needs some history before it changes anything, and callbacks that are due still go first.
- **Undo for big changes**: after Reset all statuses, Remove all leads or Delete this list, an Undo bar appears. Press
  it to bring everything back, including the call history. It is there until your next big change or until you close
  the app.

## Google Sheets

The dialer can read leads from your Google Sheet and write results back into the same rows. Set it up once with
**Sheet > Set up the connection**:

1. Press **Copy the script**. It contains a private key made for you.
2. In your Google Sheet choose **Extensions > Apps Script**, delete what is there, paste the script and press **Save**.
3. Press **Deploy > New deployment**, choose type **Web app**, set **Execute as: Me** and **Who has access: Anyone**, press
   **Deploy** and allow it when Google asks. Copy the **Web app URL**.
4. Paste the Web app URL into the dialer and press **Save and test**. It should say "Connected to ...".

Then:

- **Sheet > Get leads from Google Sheets** reads the tab. New people are added, and people already in the list are
  updated (the same matching as a repeat import).
- **Sheet > Send results to Google Sheets** writes Status / comment, Next Call, Call 1 to Call 5 and Notes into each
  called lead's row. A comment already typed in Status / comment is kept, for example "Pitched - Warm lead".
- Tick **Send each result to the sheet by itself** to have this happen after every result you tap.
- Set **Check the sheet for new and changed leads by itself** to every 5, 15, 30 or 60 minutes to have new people
  arrive without pressing anything. It waits while you are in a call or in a dialog.

Good to know: the dialer never writes names, numbers or emails into the sheet, only the result columns. It does not add
or delete rows. A lead that is not in the sheet is reported, not added. Keep the Web app URL and the key to yourself:
together they give access to that tab. To cut the connection, delete the deployment in Apps Script.

## Your data

Everything is saved on your computer the moment you tap a status. Closing the app or a crash does not lose results.

- **Settings > Back up now** saves all lists and results into one file. **Restore from a backup** loads such a file.
- The app also keeps one automatic backup per day (the last 7 days) in the data folder (**Settings > Open folder**).
- To move to a new computer: back up on the old one, install the app on the new one, restore.

## Updates

The app checks for updates by itself, downloads them in the background and installs them the next time you close it.

## Trouble?

| Problem | Fix |
|---|---|
| Nothing happens when a call should dial | Repeat step 3 of the setup: **TEL** must point to Linkus Desktop Client. Make sure Linkus is running and signed in. |
| "Test mode: would dial ..." appears instead of a call | Test mode is on. Turn it off in Settings. |
| A number has "No country code" | Add the lead's country, or set a Default country in Settings. |
| Windows warns about an unknown publisher when installing | Click **More info > Run anyway**. The installer is not code-signed yet. |
