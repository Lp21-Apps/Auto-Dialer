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

Want to practice first? Press **Try the practice list** (or Help > Practice list). It opens a list of invented leads where nothing is really dialed and nothing counts in your numbers.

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
| **Meeting Booked** | A meeting was agreed. Asks when it is, shows in your Agenda, and is counted apart from Pitched. The dialer does not call this lead by itself |

### Keyboard shortcuts

| Key | Action |
|---|---|
| `1` `2` `3` | No Answer, Pitched, Voicemail |
| `4` `5` `6` | Not Interested, Callback, Wrong Number |
| `7` | Meeting Booked |
| `Alt` + number | The same, while you are typing in the notes box |
| `Esc` | Leave the notes box, or close a dialog |
| `P` | Start, Pause, Resume |
| `S` | Skip this lead for now (it moves to the end) |
| `R` | Redial the current number |
| `U` | Undo the last status |
| `H` | End the call in Linkus |
| `Z` | Snooze this lead until a day you pick |
| `A` | Agenda: what is due today and tomorrow |
| `F` | Find a person in any list |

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

## Your day

- **Agenda** (button at the top, or `A`): every callback, follow-up and meeting that is overdue, due today, tomorrow
  or later, from all your lists. **Show** takes you to the lead, **Call** dials it. The number on the button is what is
  due today.
- **Find** (button at the top, or `F`): type a name, company, email, phone number or a word from a note. It searches
  every list and shows the status, the number of calls and the last call. **Show** takes you to the lead.
- **Daily goal** (Settings > Your day): set how many calls and pitches you want per day. A bar under the counters
  shows how far you are. Meetings booked count as pitches. It counts all your lists together.
- **Today's recap** (button under the counters): your numbers for today, with **Copy as text** to paste into a chat or
  an email.
- **Quick notes**: the small buttons under the notes box add a phrase with one tap ("Gatekeeper", "Asked for
  email"). Change them in Settings > Your day, one per line.
- **Objections** (Pitch panel > Objections): your standard answers to "too expensive", "send me an email" and so
  on. One click shows the answer, with the lead's name and company filled in. The four answers that come with the
  app are examples: replace them with your own under List options > Objection answers.
- **Local time warning**: when a lead has a Timezone, the call card warns if it is early, lunch time, late or the
  weekend there.
- **Mobiles first**: the dialer calls the leads with a mobile first. Someone with a mobile who was never called
  goes before the leads that only have a work number, and before the retries. Among the mobiles the order of the
  list is kept. Starred leads and callbacks that are due still go first. Settings > Calling rules > Mobiles first
  switches it off. A mobile that did not answer is retried on the mobile.
- **Wrong Number on a mobile**: when the lead also has a work number, the lead is not removed. It goes back in the
  queue and the work number is called. The wrong mobile goes on the do-not-call list. Wrong Number on the work number
  as well removes the lead. When the Mobile and Work Number columns hold the same number, Wrong Number removes the
  lead straight away.
- **A mobile added later**: when someone who only had a work number gets a mobile (from the sheet, an import or
  Edit), the lead moves ahead of the work-only leads. If the work number had not answered, the lead is Queued again,
  because the mobile was never called. The same goes for a new mobile on a lead that was being called on its work
  number. The new mobile gets a full round of 5 calls before the two-week hold.
- **Work number**: for a lead with a mobile and a work number, **Call this number** on the call card dials the work
  number instead. After two unanswered calls on the mobile the card points this out. Settings > Work number can make
  the switch by itself.
- **Calendar** (Settings > Your day): choose Google Calendar or Outlook, and a follow-up, callback or meeting time
  also opens as an appointment, filled in. You press Save there. Untick "Add to my calendar" to skip one.
- **Import check**: before an import is added you see how many leads are new, already in the list, duplicates,
  without a number, or have a number that looks wrong (with the option to leave those out).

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

## Easier to start, easier on the eyes

- **Tour.** The first time the app opens it offers a 1-minute tour that points at each part of the screen. It is in
  **Help** and in **Settings > Look** whenever you want it again.
- **Simple view** (button at the top). Hides the extra tools and leaves the list, the call card, notes, results, Agenda
  and Find. **Full view** brings everything back. Nothing is turned off: hidden tools keep working.
- **Settings are easier to find.** Type in the box at the top of Settings ("goal", "backup", "text size") or jump to a
  section: Calling, Your day, Look, Connections, This computer.
- **Text size and high contrast** (Settings > Look). Make everything in the window bigger or smaller (90% to 150%),
  and turn on stronger text, borders and colours.

## Small helpers while you call (1.11)

- **Voicemail script.** Key `V` shows what to say after the beep, in the Voicemail tab of the Pitch panel, with the
  lead's name filled in. One button logs the call as Voicemail and moves on.
- **Double dial.** Switch it on in Settings: when nobody answers, the same number is called once more right away.
  The first No Answer is not counted, only the second result is saved. Once a day per lead.
- **Best time hint.** Under "Next up" the app says at which hours people in that lead's country pick up most, once
  you have made enough calls there (about 8 per hour of the day).
- **Overdue calls at start-up.** When calls you promised are overdue, the Agenda opens by itself when the app starts.
- **Recap after a session.** When a session of 5 or more calls is finished, today's recap opens by itself.
- **Dark colours.** Settings > Look > Colours: Light, Dark, or the same as Windows.

The last three can be switched off in Settings.

## Fixes and improvements (1.22)

- **A new mobile is always called.** When a lead was moved to its work number (the mobile was wrong, or you chose
  the work number) and you type a new mobile in Edit, or the sheet or an import brings one, the new mobile is the
  number that is called. A lead whose mobile and work number were both wrong comes back in the queue on the new
  mobile. The Edit window shows the number that will really be dialed.
- **The same number twice.** Many CRM sheets copy one number into both Mobile and Work Number. Wrong Number on such a
  lead now removes it and puts the number on the do-not-call list, instead of calling the same stranger again "on the
  work number".
- **A work number from the sheet.** When the sheet or an import adds a work number for someone whose mobile was a
  Wrong Number, the lead comes back in the queue and the work number is called, as it already did after Edit. Not
  when that work number is on the do-not-call list.
- **The wrong mobile is blocked.** When Wrong Number on a mobile moves the lead to its work number, the mobile now
  goes on the do-not-call list, so it is never called again from any list or import. Undo takes it off again.
- **Export and import again.** A lead that was being called on its work number is still called on its work number
  after you export the list and import the file again (the Dialed Number column tells the dialer).
- **A full round for a new number.** A mobile added after some unanswered calls on the work number gets its own 5
  calls before the two-week hold, instead of only the calls that were left. The same for the work number after a
  wrong mobile. The Calls count still shows every call.
- **Do-not-call wins over a callback.** A callback that comes due is not dialed when its number is on the do-not-call
  list (for example, the person asked not to be called on another list). It is not announced as due and is not counted
  under "Callbacks and follow-ups due now". You can still call it by hand after the do-not-call question.
- **Skip on a callback really moves it back.** When you press Skip on a callback that is due, it no longer comes back
  right after the next call. It waits until the other leads have been called, and then it is called. Press Stop and
  Start, or give it a new callback time, and it goes first again.
- **Time to read where a lead goes.** When a result sends the lead to its work number (Wrong Number on the mobile, or a
  retry that moves to the work number), the message stays on screen for 5 seconds instead of about 2.
- **Your own reason is kept in full.** A Not Interested reason you type yourself keeps all 80 characters the box allows,
  and your capitals ("SAP" stays "SAP" in the notes and the sheet). My results counts "Too expensive" and "too
  expensive" as one reason.
- **A wrong mobile stays visible.** After Wrong Number on a mobile, the list still shows the old mobile, greyed and
  struck through, next to the work number that is called now. On the call card it says "(marked wrong)", and **Call
  this number** asks before it goes back to that mobile.
- **Google Sheets: results only go to the right row.** Before a result is written, the dialer checks that the row
  still holds the same person by every column that names them: Name or First and Last Name, Mobile, Work Number and
  Email. A sheet with First Name, Last Name and Work Phone columns that a teammate sorted in the meantime no longer
  gets a result in someone else's row. That row is left alone and the dialer tries again.
- **Google Sheets: notes do not repeat.** When a teammate adds to the notes the dialer wrote in the sheet, the dialer
  now takes the sheet's notes as they are, instead of adding the whole cell again after every automatic check.
- **Google Sheets: your column choices are kept.** The automatic check and sending results read the sheet the way you
  set the columns at import (for example Phone set to Work Number, or a column set to Ignore). Before, they guessed
  again every time. A "Call Result" or "Callback Time" column now also gets your results.
- **Google Sheets: a new script (version 3).** Paste it once (Sheets setup, steps under "How to use it"). It never
  touches rows the dialer did not change, even when you send many results at once (the old script could turn notes
  like "+1 for the pilot" into an error, or formulas into plain text). It colors rows faster, and when something goes
  wrong inside Google the message says what happened. Only a real Google sign-in page now tells you to change "Who
  has access". A script from 1.21 keeps working until you paste the new one, and you are reminded once per session.
  Until then the dialer sends at most 30 rows at a time, so the old script cannot damage other rows either.
- **Google Sheets: a teammate's typing is kept.** If someone changes the Status / comment or Notes cell of a lead after
  the dialer last read the sheet, the dialer does not write over it. It reads that row again first and keeps what
  they typed.
- **Google Sheets: you can see that it works.** With a sheet connected, a small sign next to the buttons on top says
  when the sheet was last read or sent to, for example "Sheet: sent 14:07". When results cannot be sent it turns red
  ("Sheet: 2 not sent"). Click it to open the Google Sheets setup, which says the same in full sentences.
- **Google Sheets: a result that could not be sent is sent by itself later.** When the internet or Google is down,
  the dialer keeps the results and tries again after 1, 2 and 5 minutes, then every 10 minutes, and right away when
  the computer is back online. You get one message when it starts failing and one when it works again. Results still
  waiting when you close the app are sent at the next start.
- **Google Sheets: Check now really checks.** In the Google Sheets setup, **Check now** reads the sheet at once, even
  with the setup open or the automatic check set to Never, and says what happened ("Added 2 leads", "nothing new in
  the sheet", or what went wrong).
- **Google Sheets: the sheet's people stay in their own list.** The automatic check now adds people only to the list
  you got leads from the sheet into (the setup shows which, with **Use this list** to change it). It never fills the
  practice list, and it waits while a call is going on.
- **Google Sheets: messages point to places that exist.** They name Add leads > Get leads from Google Sheets, Export >
  Send results to Google Sheets and Settings > Connections > Google Sheet > Set up. With a sheet connected, Send
  results to Google Sheets is also in the Export menu in Simple view.
- **The copy in your own folder is up to date.** The backup copy in a folder of yours (OneDrive, a network drive) is
  now refreshed with the newest data every few hours. Before, it kept the copy from the start of the day, so a PC lost
  in the evening lost that day's calls.
- **The call log shows the number that was called.** The Dialed Number column of the call log export now shows the
  number each call went to. A Wrong Number on a mobile is no longer listed under the work number the lead moved to.
  Calls made before 1.22 still show the lead's number of today.
- **A restore that goes wrong keeps your data.** If going back to a backup fails halfway (a file locked by OneDrive or
  antivirus, a full disk), the app keeps your current lists open and keeps saving results. It never shows an empty
  list in their place.
- **Undo going back to a backup.** The safety copy made before **Go back to this day** now shows in the same list in
  **Settings > Backup**, as "Before going back". Pick it and press **Undo going back** to return to where you were.
  The last 3 such copies are kept.
- **A damaged data file no longer locks you out.** If the app cannot open its data because the file is damaged, it
  offers to open the latest automatic backup. The damaged file is kept, not deleted. Updates now change the data file
  all at once or not at all, and keep a copy of it from before the update in the backups folder. If an update cannot
  change the file, your data stays as it was and the app says so, instead of swapping in an older backup.
- **Undo going back, even to an old copy.** Going back to the oldest "Before going back" copy no longer deletes that
  copy on the way.
- **Typed work is not lost by accident.** Edit lead, Settings, Paste a list, Email templates and Objection answers
  now ask "Discard your changes?" when you press Esc or the cross after changing something. A click beside such a
  window does nothing. Nothing changed: they close at once, as before. Cancel still closes without asking. The question
  puts the cursor on **Keep editing**, so pressing Enter by habit keeps your work.
- **Esc in the Settings search box** clears the search. Settings stays open.
- **Your own reason for a no.** Pressing Esc while typing your own reason (key 6) clears the text and goes back to the
  reasons. The question stays open. A second Esc closes it. Help now mentions key 6.
- **Odd columns stay out of the job title.** When a pasted list has no header row, a third phone column, a second
  email column or a second LinkedIn column is left as "Ignore" in the preview instead of becoming the job title. A job
  title that is only a phone number or an email address is left empty.
- **Numbers like 070/123-456 are removed** from notes and reasons before they go to the coach or a problem report,
  the same as numbers written with spaces. Dates such as 10/12/2026 stay readable.
- **Email addresses are checked more strictly.** An email cell with extra parts such as "?bcc=" (which could add
  hidden recipients) is shown as plain text, and no email opens for it. Fix it with Edit.

## A simpler screen and simpler Settings (1.20)

- **Result buttons right under the lead.** The left column now reads top to bottom the way a call goes: the lead,
  your notes, the result buttons, Start and the other controls. Your numbers (today, the list's progress and the
  counters) moved to the bottom.
- **A tidy row of four buttons** on top of the numbers: My results, Pipeline, Plan my day, Recap. They always sit
  in one row and stay in view when the window is low; the rest of the numbers scrolls.
- **Settings in six short pages**: Basics, Calling rules, Your day, Look, Connections, Backup and updates. One page
  shows at a time, and Basics (your name, default country, how to dial, Test mode, the End call shortcut) opens
  first. The search box at the top still finds any setting, whichever page it is on.
- **Small laptops.** On a low window everything in the left column is a little tighter, so the lead's number stays
  in view above the buttons.

## Pipeline and a weekly goal (1.19)

- **Pipeline** (button under the counters, next to My results). One screen with everyone who heard your pitch and is
  still in play, from all your lists, in four columns: **Pitched**, **Meeting booked**, **Meeting held** and **Deal
  won**, with the value of the deals added up. Each card shows the follow-up or meeting date; a marked card is one
  whose date has passed or where the person did not turn up. Click a name to go to that lead. On a held meeting,
  **Deal won** moves it to the last column, with the value if you want.
- **Weekly goal** (Settings > Your day). A number of calls and pitches per week, Monday to Sunday, next to the daily
  goal. "Week: 120/300 calls" shows under the counters; hover it to see how many calls a day the rest of the week needs.
  Today's recap says the same.

## One Filter button, a practice list, and what became of your meetings (1.18)

- **One Filter button.** Country, industry, notes, status and "Warm first" now sit behind one **Filter** button above
  the list. The button shows how many filters are on ("Filter (2)") and has **Clear the filters**. Next to it are only
  the search box and **Columns**.
- **Practice list.** Help > **Practice list** (or **Try the practice list** on an empty list) opens a list of six
  invented leads. Nothing is dialed there, whatever your settings say, and its calls stay out of today's numbers, My
  results, the streak, the do-not-call list and Google Sheets. **Start over** makes it fresh again. Good for a new
  colleague's first five minutes.
- **How did the meeting go?** When the time of a booked meeting has passed, the Agenda asks: **Held**, **No-show**,
  or **Deal won** (with the value, if you want). **Skip** stops the question for that meeting. My results then shows
  meetings held, the share of people who turned up, no-shows, and deals won with their value. It asks about meetings
  of the last 30 days.
- **Talk time.** My results shows the **average conversation** (calls where you spoke to the person) and the longest
  one, and the pitch table has an **Avg talk** column. The time runs from dialing to the moment you tap the result,
  so it includes the ringing.
- **Streaks and personal bests.** Next to today's goal: "🔥 4 days" when you reached your goal (or, with no goal set,
  made calls) on several working days in a row. A weekend without calls does not break it, and today only counts
  against you once it is over. "Best: 62" is your best day this month; hover for the best ever. Today's recap says the
  same in words.

## Why people say no, a day plan, and working on many leads at once (1.17)

- **A shorter top bar.** Seven buttons, down from ten. **Add leads** holds Paste a list, Import a file, Get leads
  from Google Sheets and Add one by hand. **Export** holds the file exports, Send results to Google Sheets and the
  Sheets setup. **Help** holds How everything works, Keyboard shortcuts, the tour, and the Simple view switch.
- **Reason for Not Interested.** After Not Interested the app asks why, in one click: no budget, no need,
  bad timing, not the right person, unknown reason (keys 1 to 5), or key 6 to write the issue in your own words
  (Enter for no reason, Esc to go back to the call; Esc while typing your own reason clears it first). The
  reason is saved with the call and in the notes, and My results shows **Why people say no**. Settings > Calling
  switches the question off.
- **Plan my day.** Next to My results. For each country with leads still to call: when their working day is open
  today (in your time), how many leads wait there, and the hour that country picks up best for you. **Work on it**
  shows only that country.
- **When people pick up.** A chart in My results: countries down, the hours of your day across, darker where more
  people picked up.
- **Several leads at once.** Tick the boxes in the first column (the box in the header ticks all the leads shown).
  Then star them, take the star off, put them back in the queue, move them to another list with their history, or
  delete them. Moving and deleting can be undone with the Undo bar.
- **Starred reminder.** The Agenda lists starred leads you have not called for 7 days. Settings changes the number
  of days; 0 switches it off.
- **Move and size columns.** Drag a column title onto another one to move it there. Drag the right edge of a title
  to make the column wider or narrower. Columns > **Show all columns, standard layout** puts everything back.
- **Coach me on this week.** In My results. Claude reads your numbers from the last 7 days and the notes you wrote
  on calls, and names three things to change. It is for you only. Names, phone numbers and email addresses of leads
  are not sent. It needs the Claude key and at least 10 calls in those 7 days.
- **The brief names the next step.** "Brief me before this call" now has a fourth line: what to aim for on this call.
- **A copy of the backup in your own folder.** Settings > Backup > **Also copy to a folder of mine**. Choose a folder
  in OneDrive or on a shared drive: it gets a copy of each day's backup (the last 7 days), so a lost or broken PC
  does not cost you your lists.

## Stars, your own columns, and Claude from one document (1.16)

- **Star a lead.** The ☆ at the end of a row marks a lead you want to keep an eye on. A starred lead is called
  first (once a day, like a warm lead), carries the Warm mark, and shows by itself under the **Starred** filter.
  Click the star again to take it off.
- **Choose your columns.** The **Columns** button above the list hides the columns you do not need (Timezone,
  Industry, Country, Company, Job Title, Name, Mobile, Work Number, Email, Notes). This only hides them: nothing
  is deleted, search still finds the hidden details, they are in the Edit box and in every export, and **Show all
  columns** brings them back. Status, Calls and the buttons always stay.
- **The right voicemail shows by itself.** When your voicemail text has several messages under headings (First
  voicemail:, Second voicemail:, Last voicemail:), the Voicemail tab shows the one that fits the lead: the first on
  the first call, the second on the next, the last from then on. **Show all** shows them together.
- **A document for objection answers and voicemails.** Write with Claude in the Objections and Voicemail tabs now
  opens a small box where you can attach a document too. With a document it works even before you have a pitch.
- **Write everything in one go.** In Pitch > Write with Claude, tick **Write everything in one go**: Claude writes
  the pitch, then the objection answers and the three voicemails, from your description and the document.
- **Results per industry.** My results has a By industry table: calls, picked up, pitched and meetings.
- **Retries at the hour people pick up.** A lead that did not answer still comes back in the other half of the
  day. Once you have enough calls (8 or more for that country and hour), the retry aims at the hour that country
  picks up best for you, when it is clearly better than the first possible moment.
- **Import remembers your columns.** When you match the columns of a sheet by hand, the app remembers it for
  that header row. The next sheet with the same headers is matched the same way, with a note saying so.
- **Shortcut card.** Press **?** for every key on one card.

## More that Claude writes for you (1.15)

All three need the Claude API key (Pitch > Claude setup) and work from the pitch that is selected.

- **A pitch from a document.** In Pitch > Write with Claude, press **Attach a document** and choose an agenda, a
  brochure or a one-pager: PDF, Word (.docx), PowerPoint (.pptx) or a text file. Claude reads it and writes the
  pitch about it. You can add what you want from the call, or leave the description empty. The document is sent to
  Claude for that one request and is not stored in the app. A PDF may be up to 10 MB.
- **Objection answers.** In the Objections tab, **Write with Claude** works out the objections your pitch is likely
  to meet and writes a short answer to each. You can name the ones you hear most. They are added to your list;
  the answers you already have are never changed.
- **Voicemails.** In the Voicemail tab, **Write with Claude** writes three short messages from your pitch: a first
  one, a second one and a last one. It asks before replacing a text you already have.

Read what Claude writes before you use it, and fill in anything it left in [brackets].

## Better timed retries and lower rows (1.14)

- **Try again at another time of day** (on by itself; Settings > Calling > Call again switches it off). Someone who does not pick up at 10:00
  rarely picks up at 10:20. With this on, a No Answer or Voicemail lead is not called again a few minutes later at
  the end of the list. It waits at least 3 hours and comes back in the other half of the day, by its own clock:
  a morning try is followed by an afternoon try, an afternoon try by the next morning. The lead waits in the list
  until then, also over night. When only such leads are left, the app says when the first one is back. Call on a
  row still works at any time.
- **Lower rows** (switch it on in Settings > Look > List rows). One line of text per row, so about half as many more leads fit
  on the screen.

## Everything on one screen (1.13)

- **No more scrolling the window.** The top bar stays put. The call column, the list and the pitch each fill the
  height of the window and scroll on their own.
- **Notes and result buttons always in reach.** The notes box, No Answer, Pitched, Voicemail and the rest, with
  Pause, Stop and End call, stay at the bottom of the call column, whatever is above them.
- **A shorter call card.** Country, industry and the lead's local time sit on one line under the name.
- **A one-row top bar** on a normal laptop screen, and a one-row list header.
- **Add lead** is a button above the list. The boxes for typing a lead by hand open when you press it.
- **Fewer pop-up messages.** Only the two newest show, over the list and not over the call buttons.

## Smarter with every call (1.12)

- **Lead time by itself.** When the CRM has no "Timezone" for a lead, the app works out the lead's local time from the
  country, or from the country code of the number. Calling hours and the "early / late there" warning now work for
  every lead. A filled-in Timezone cell still wins. For countries with several time zones (USA, Canada, Russia,
  Australia, Brazil...) the time is the main zone's and is shown as "about".
- **Which pitch works.** Keep the Pitch panel open while you call. Each call is counted for the pitch that was showing,
  and **My results** shows calls, conversations, pitched, meetings and the win rate per pitch. The best one is marked
  once two pitches have 10 conversations each.
- **Write with Claude.** Describe in a few sentences what you sell and to whom. Claude writes a first pitch, laid out
  with headings and points, and adds it as a new pitch. It does not invent prices or results: missing facts are left in
  [brackets] for you.
- **Improve with Claude.** Claude reads the pitch, your own numbers for it and up to 40 recent call notes, says what
  it would change and why, and shows the new version. You read it, edit it if you like, and keep it as a **new
  version** (so the results of old and new can be compared) or in place of the old one. Nothing changes without you.
- **It keeps improving.** After every 30 new calls with a pitch, the Pitch panel offers "Improve it". "Not now" waits
  for the next 30.
- **Tailored to each lead.** As before: "Tailor with Claude" in the Pitch panel, or automatically for each lead
  (Claude setup). The tailoring always starts from your current pitch, so a better pitch gives better tailoring.
- **Brief before a call.** For someone you called before, "Brief me before this call" gives three lines: what happened
  last time, what they care about, and how to open.
- **Funnel.** My results shows how many people went from called, to reached, to pitched, to a meeting, overall and per
  list, each person counted once.

What is sent to Claude for these: the pitch, your description, your numbers, and call notes as you wrote them. Phone
numbers and email addresses of leads are never sent.

### Wrong Number leads come back only with a new number

A lead tagged Wrong Number stays out of the calling queue. It returns by itself, as Queued, only when its mobile or work
number is changed: in **Edit**, or by a new import or the sheet that brings another number. The same number written
another way (with or without the country code, with spaces) does not count as a new number. Setting the status back by hand or
"Reset all statuses" does not bring it back. The old, wrong number stays on the do-not-call list. A mistaken tap can
still be taken back with **Undo** right after it.

### A pitch that is easy to read

The pitch is laid out for reading while you talk. No special setup is needed, just write it the natural way:

- A line that starts with `#`, a short line that ends with a colon (`Questions to ask:`) or a short line in CAPITALS
  becomes a **heading**.
- Lines that start with `-` or `1.` become indented **points**.
- `**two stars**` around words makes them **bold**.
- The lead's first name and company are **highlighted**, so you find them at a glance.
- **Bigger** (top of the Pitch panel) makes the pitch take most of the window. **A+** and **A-** change the text size.

## Know your numbers and your list

- **My results** (under the counters). Your own calls, conversations and pitches per day for the last 7, 14 or 30
  days, compared with the period before, with your best hours and your countries. It counts your calls on this
  computer, in every list.
- **Warm leads.** A lead gets a **Warm** mark when you spoke to them before, they asked for a callback, a call with
  them was long, their notes sound promising (interested, send info, demo, pricing...) or a colleague at the same
  company was pitched. Hover the mark, or look at the call card, to see why. Tick **Warm first** above the list to
  call them before the others (once a day each: a warm lead who does not answer, or whom you skip, goes back in line). The status
  filter also has **Warm leads**. A callback without an agreed time is still never dialed by itself.
- **Note tags.** Your quick-note phrases work as tags: pick one above the list ("Gatekeeper", "Asked for email") to
  see, and call, only the leads noted with it.
- **Clean up old leads** (List options). Shows the leads nobody touched for 30, 60 or 90 days. Put them **back in the
  queue** with a fresh call count (notes and history stay), or **move them to the Archive list** with their history.
  Pitched leads, meetings, removed leads, snoozed leads and anything scheduled ahead are left alone. Stop the session
  first. Both actions have Undo, until your next call or a switch to another list.

## Notes and emails with less typing

- **Dictate** (notes box). Opens Windows voice typing in the notes box so you can speak your note. It is the same as
  clicking in the box and pressing the **Windows key + H**; Windows does the listening, in the language of your
  keyboard.
- **Tidy with Claude** (notes box). Rewrites rough or dictated notes as two short lines and a next step. Read it, then
  tap the result as usual.
- **Email from notes** (call card, for a lead with an email address). Claude drafts a follow-up email from your notes
  about the lead, following your first email template if you have one. You read and edit the draft, then it opens in
  your mail program. You always press Send yourself.

Tidy and Email from notes need the Claude API key (Pitch > Claude setup, or Settings > Connections). The lead's name,
job, company, industry, country and notes are sent. The Mobile, Work number and Email fields are never sent. Your
notes go as you wrote them, so a number or an address typed into a note is sent with it.

## Google Sheets

The dialer can read leads from your Google Sheet and write results back into the same rows. Set it up once with
**Export > Set up Google Sheets** (or **Settings > Connections > Google Sheet > Set up**):

1. Press **Copy the script**. It contains a private key made for you.
2. In your Google Sheet choose **Extensions > Apps Script**, delete what is there, paste the script and press **Save**.
3. Press **Deploy > New deployment**, choose type **Web app**, set **Execute as: Me** and **Who has access: Anyone**, press
   **Deploy** and allow it when Google asks. Copy the **Web app URL**.
4. Paste the Web app URL into the dialer and press **Save and test**. It should say "Connected to ...".

Then:

- **Add leads > Get leads from Google Sheets** reads the tab. New people are added, and people already in the list are
  updated (the same matching as a repeat import).
- **Export > Send results to Google Sheets** writes Status / comment, Next Call, Call 1 to Call 5 and Notes into each
  called lead's row. A comment already typed in Status / comment is kept, for example "Pitched - Warm lead".
- **Send each result to the sheet by itself** is on: every result you tap goes to the sheet right away. When that
  does not work, the results are kept and sent again by themselves.
- **The sign on top** ("Sheet: sent 14:07") shows when the sheet was last read or sent to. Red means results are
  waiting to be sent. Click it for the details.
- **Row colors**: each row is painted in the color of its result. Not Interested red, Wrong Number grey, Pitched
  green, Meeting Booked blue, Callback yellow, No Answer orange, Voicemail purple. The colors are strong, not pastel. A row of a lead that was never called is
  left as it is. A script pasted before 1.21 cannot paint, and one pasted before 1.22 is slower and less safe with
  big sends: in Sheets setup press **Make a new script and key** and
  **Copy the script**, paste it over the old one in Apps Script, Save, then **Deploy > Manage deployments > Edit >
  Version: New version > Deploy** (the Web app URL stays the same), and press **Save and test** in the dialer.
- **Check the sheet for new and changed leads by itself** is on, every 5 minutes, so new people and changed numbers
  arrive without pressing anything. You can set it to 15, 30 or 60 minutes, or Never. It waits while you are in a call or in a dialog.
  It adds people only to the list you got leads from the sheet into, never to the practice list. **Check now** in the
  setup reads the sheet right away and says what it found.

Good to know: the dialer never writes names, numbers or emails into the sheet, only the result columns and the row
color. It does not add
or delete rows. A lead that is not in the sheet is reported, not added. Keep the Web app URL and the key to yourself:
together they give access to that tab. To cut the connection, delete the deployment in Apps Script.

## Your data

Everything is saved on your computer the moment you tap a status. Closing the app or a crash does not lose results.

- **Settings > Back up now** saves all lists and results into one file. **Restore from a backup** loads such a file.
- The app also backs up by itself: a copy from the start of each day (the last 7 days) and a latest copy every few
  hours. In **Settings > Backup** pick one and press
  **Go back to this day**. Your current data is saved as a safety copy first. It shows in the same list as "Before
  going back", so a wrong pick can be undone.
- With a folder of your own chosen (OneDrive, a network drive), a copy of the newest backup goes there too, one file
  per day for the last 7 days.
- If the data file is ever damaged, the app offers to open its latest automatic backup when it starts.
- To move to a new computer: back up on the old one, install the app on the new one, restore.

## Updates

The app checks for updates by itself, downloads them in the background and installs them the next time you close it.
Your version number shows next to the app's name at the top. Click it to check for a newer version right away
(Help has the same button). When a newer version exists, an **Older version** mark
appears there and a bar at the top says which version is coming and how far the download is. If the download does not
work, the bar gets a button that opens the page with the installer. Settings > This computer shows the same and has
**Check for updates**.

If something goes wrong, **Help > Save a problem report** (also in Settings) saves a small text file with the version,
your settings and recent errors. Send that file to whoever looks after the app. It contains no leads, numbers, notes
or keys.

## Trouble?

| Problem | Fix |
|---|---|
| Nothing happens when a call should dial | Repeat step 3 of the setup: **TEL** must point to Linkus Desktop Client. Make sure Linkus is running and signed in. |
| "Test mode: would dial ..." appears instead of a call | Test mode is on. Turn it off in Settings. |
| A number has "No country code" | Add the lead's country, or set a Default country in Settings. |
| Windows warns about an unknown publisher when installing | Click **More info > Run anyway**. The installer is not code-signed yet. |

## License

The code is public to read, and you may use the app for free. You may not copy, redistribute or sell it. See [LICENSE](LICENSE).
