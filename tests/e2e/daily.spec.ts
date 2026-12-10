import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import * as fs from 'node:fs';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { currentName, key, launch, newProfile, pasteList, rowNames, rows, toastText, type Launched } from './harness';

const TEAM = [
  'Industry\tCountry\tCompany\tJob Title\tName\tMobile\tWork Number\tEmail',
  'Logistics\tBulgaria\tBalkan Freight\tHead of Procurement\tElena Petrova\t0884127730\t02 800 1234\telena@example.com',
  'Logistics\tBulgaria\tBalkan Freight\tCEO\tIvan Ivanov\t0884127731\t\t',
  'Retail\tBulgaria\tShop Ltd\tOwner\tMaria Koleva\t0884127732\t\t',
].join('\n');

let a: Launched;
const errors: string[] = [];
const watch = () => a.page.on('pageerror', (e) => errors.push(String(e)));
test.beforeEach(async () => {
  a = await launch();
  errors.length = 0;
  watch();
});
test.afterEach(async () => {
  await a.close();
  expect(errors).toEqual([]);
});
const listMenu = async (name: string | RegExp) => {
  await a.page.getByTestId('list-options').click();
  await a.page.getByRole('menuitem', { name }).click();
};
const newList = async (name: string) => {
  await listMenu('New list');
  await a.page.getByTestId('ask-input').fill(name);
  await a.page.getByTestId('ask-ok').click();
  await expect(a.page.getByTestId('list-title')).toContainText(name);
};
/** Change something in Settings and save. `tab` is the page of Settings it is on. */
const setting = async (fn: () => Promise<void>, tab = 'set_day') => {
  await a.page.getByTestId('btn-settings').click();
  await a.page.getByTestId('nav-' + tab).click();
  await fn();
  await a.page.getByTestId('settings-save').click();
  await expect(a.page.getByTestId('settings-modal')).toHaveCount(0);
};
const status = (name: string) => rows(a.page).filter({ hasText: name }).getByTestId('lead-status');

test('Meeting Booked: its own result with a meeting time, in the agenda and the calendar, never dialed by itself', async () => {
  const { page } = a;
  await pasteList(page, TEAM);
  await setting(() => page.getByTestId('set-calendar').selectOption('google').then(() => {}));
  await key(page, 'p');
  await key(page, '7'); // Elena: Meeting Booked
  await expect(page.getByTestId('callback-modal')).toContainText('Meeting booked with Elena Petrova. When is it?');
  await expect(page.getByTestId('cb-calendar')).toBeChecked();
  await page.getByTestId('cb-3days').click();
  await page.getByTestId('cb-save').click();
  await expect(toastText(page)).toContainText('Elena Petrova: Meeting Booked (meeting ');
  await expect(status('Elena Petrova')).toContainText(/^Meeting Booked, \d{4}-\d{2}-\d{2} 10:00$/);
  await expect(page.getByTestId('counter-meeting-booked').locator('b')).toHaveText('1');
  await expect(currentName(page)).toHaveText('Ivan Ivanov'); // auto-next carries on
  // The meeting opened in Google Calendar, filled in.
  const cal = (await a.dialed()).find((u) => u.startsWith('https://calendar.google.com/'))!;
  expect(cal).toContain('action=TEMPLATE&text=Meeting%3A%20Elena%20Petrova%20(Balkan%20Freight)');
  expect(decodeURIComponent(cal)).toContain('Phone: +359884127730');
  expect(cal).toMatch(/&dates=\d{8}T\d{6}Z\/\d{8}T\d{6}Z&/);

  // A callback in half an hour is not put in the calendar unless the rep ticks it.
  await page.getByTestId('btn-stop').click();
  await key(page, '5');
  await expect(page.getByTestId('cb-calendar')).not.toBeChecked();
  await page.getByTestId('cb-30min').click();
  await page.getByTestId('cb-save').click();
  expect((await a.dialed()).filter((u) => u.startsWith('https://calendar'))).toHaveLength(1);

  // Outlook: a follow-up opens as an appointment file.
  await setting(() => page.getByTestId('set-calendar').selectOption('outlook').then(() => {}));
  await key(page, 'p'); // Maria
  await expect(currentName(page)).toHaveText('Maria Koleva');
  await key(page, '2');
  await page.getByTestId('cb-tomorrow').click();
  await page.getByTestId('cb-save').click();
  await expect.poll(async () => (await a.dialed()).some((u) => u.startsWith('open:'))).toBe(true);
  const file = (await a.dialed()).find((u) => u.startsWith('open:'))!.slice(5);
  expect(file).toMatch(/appointment-\d+\.ics$/);
  const ics = readFileSync(file, 'utf8');
  expect(ics).toContain('SUMMARY:Follow-up call: Maria Koleva (Shop Ltd)\r\n');
  expect(ics).toMatch(/DTSTART:\d{8}T\d{6}Z\r\nDTEND:/);

  // Nothing left to call: the meeting is not a call, and the others wait for their time.
  await expect(page.getByTestId('btn-start')).toHaveText('Start');
  expect((await a.dialed()).filter((u) => u.startsWith('tel:'))).toEqual(['tel:+359884127730', 'tel:+359884127731', 'tel:+359884127732']);

  // Agenda: the callback today, the follow-up tomorrow, the meeting later.
  // Late in the evening "in 30 minutes" is already tomorrow, so the callback is listed there and nothing is due today.
  const ivanAt = await page.evaluate(async () => (await window.api.agenda()).find((i) => i.name === 'Ivan Ivanov')!.callbackAt);
  const ivanDay = new Date(ivanAt).toDateString() === new Date().toDateString() ? 'agenda-today' : 'agenda-tomorrow';
  if (ivanDay === 'agenda-today') await expect(page.getByTestId('agenda-badge')).toHaveText('1');
  else await expect(page.getByTestId('agenda-badge')).toHaveCount(0);
  await key(page, 'a');
  await expect(page.getByTestId(ivanDay)).toContainText('Ivan Ivanov');
  await expect(page.getByTestId(ivanDay)).toContainText('Callback');
  await expect(page.getByTestId('agenda-tomorrow')).toContainText('Maria Koleva');
  await expect(page.getByTestId('agenda-tomorrow')).toContainText('Follow-up');
  await expect(page.getByTestId('agenda-later')).toContainText('Elena Petrova');
  await expect(page.getByTestId('agenda-later')).toContainText('Meeting');
  await page.keyboard.press('Escape');

  // Only real calendar entries are opened.
  const bad = await page.evaluate(async () => {
    const out: string[] = [];
    for (const [k, e] of [['google', { title: 1 }], ['file:///c:/x', { title: 't', details: '', start: 1, end: 2 }]] as const) {
      out.push(await window.api.openCalendar(k as never, e as never).then(() => 'opened', (x) => String(x)));
    }
    return out;
  });
  expect(bad[0]).toContain('not a calendar entry');
  expect(bad[1]).toContain('Blocked');
});

test('agenda and find work across lists, and take you to the lead', async () => {
  const { page } = a;
  await pasteList(page, TEAM);
  await key(page, 'p');
  await key(page, '5'); // Elena: Callback
  await page.getByTestId('cb-hour').click();
  await page.getByTestId('cb-save').click();
  await page.getByTestId('btn-stop').click();
  await key(page, '4'); // Ivan: Not Interested (removed)
  // Make Elena's callback overdue, as if the hour had passed.
  await page.evaluate(async () => {
    const list = (await window.api.boot()).activeListId;
    const elena = (await window.api.loadList(list)).leads.find((l) => l.name === 'Elena Petrova')!;
    await window.api.saveLeads([{ ...elena, callbackAt: Date.now() - 3 * 3600_000 }]);
  });
  await newList('Second campaign');
  await pasteList(page, 'Name\tCompany\tCountry\tMobile\nPetar Petrov\tBalkan Rail\tBulgaria\t0884 555 111');
  await key(page, 'p');
  await page.getByTestId('notes').fill('asked about pricing');
  await page.keyboard.press('Alt+2'); // Pitched
  await page.getByTestId('cb-tomorrow').click();
  await page.getByTestId('cb-save').click();

  // The overdue callback from the other list shows in the agenda, with the list it is in.
  await expect(page.getByTestId('btn-agenda')).toHaveClass(/attn/);
  await expect(page.getByTestId('agenda-badge')).toHaveText('1');
  await page.getByTestId('btn-agenda').click();
  await expect(page.getByTestId('agenda-overdue')).toContainText('Elena Petrova');
  await expect(page.getByTestId('agenda-overdue')).toContainText('in "My call list"');
  await expect(page.getByTestId('agenda-tomorrow')).toContainText('Petar Petrov');
  const before = (await a.dialed()).length;
  await page.getByTestId('agenda-overdue').getByTestId('agenda-call').click();
  await expect(page.getByTestId('list-title')).toContainText('My call list');
  await expect(currentName(page)).toHaveText('Elena Petrova');
  expect((await a.dialed()).slice(before)).toEqual(['tel:+359884127730']);
  await key(page, '2');
  await page.getByTestId('cb-none').click();

  // Find: by name part, by company, by a word in a note, by a number typed any way.
  await key(page, 'f');
  const find = page.getByTestId('find-input');
  await expect(find).toBeFocused();
  await find.fill('petr');
  await expect(page.getByTestId('find-hit')).toHaveCount(2);
  await find.fill('pricing');
  await expect(page.getByTestId('find-hit')).toHaveCount(1);
  await expect(page.getByTestId('find-hit')).toContainText('Petar Petrov at Balkan Rail');
  await expect(page.getByTestId('find-hit')).toContainText('Pitched');
  await expect(page.getByTestId('find-hit')).toContainText('in "Second campaign", 1 call');
  await find.fill('zzzz');
  await expect(page.getByTestId('find-none')).toBeVisible();
  await find.fill('0884 127 731');
  await expect(page.getByTestId('find-hit')).toContainText('Ivan Ivanov');
  await expect(page.getByTestId('find-hit')).toContainText('on the do-not-call list');
  // Show: a removed lead opens under its own filter.
  await page.getByTestId('find-show').click();
  await expect(page.getByTestId('search-modal')).toHaveCount(0);
  await expect(page.getByTestId('filter')).toHaveValue('Not Interested');
  expect(await rowNames(page)).toEqual(['Ivan Ivanov']);
  // Show: a lead in another list switches to that list.
  await page.getByTestId('btn-find').click();
  await page.getByTestId('find-input').fill('balkan rail');
  await page.getByTestId('find-show').click();
  await expect(page.getByTestId('list-title')).toContainText('Second campaign');
  expect(await rowNames(page)).toEqual(['Petar Petrov']);
});

test('quick notes, the local time warning, and switching to the work number', async () => {
  const { page } = a;
  // A timezone that makes it the small hours for the lead, whatever time the test runs.
  const off = await page.evaluate(() => {
    const h = new Date().getHours();
    for (let o = -12; o <= 12; o++) if ((((h + o) % 24) + 24) % 24 === 3) return o;
    return 0;
  });
  await pasteList(page, [
    'Name\tCountry\tTimezone\tMobile\tWork Number',
    `Elena Petrova\tBulgaria\t${off >= 0 ? '+' + off : off}\t0884127730\t02 800 1234`,
    'Ivan Ivanov\tBulgaria\t\t0884127731\t',
  ].join('\n'));
  // The warning shows before the call goes out, and on the call itself.
  await expect(page.getByTestId('time-warn')).toContainText(/Early there: it is 03:\d\d for this lead\.|It is (Saturday|Sunday) there/);
  await key(page, 'p');
  await expect(page.getByTestId('time-warn')).toBeVisible();

  // Quick notes: one tap each, no doubles, saved with the result.
  await expect(page.getByTestId('quick-note')).toHaveCount(6);
  await page.getByTestId('quick-note').filter({ hasText: 'Gatekeeper' }).click();
  await page.getByTestId('quick-note').filter({ hasText: 'Asked for email' }).click();
  await page.getByTestId('quick-note').filter({ hasText: 'Gatekeeper' }).click();
  await expect(page.getByTestId('notes')).toHaveValue('Gatekeeper, Asked for email');

  // Work number: one click dials it instead, and back.
  await expect(page.getByTestId('work-hint')).toHaveCount(0);
  await page.getByTestId('use-work').click();
  await expect(page.getByTestId('current-number')).toHaveText('+35928001234');
  expect(await a.dialed()).toEqual(['tel:+359884127730', 'tel:+35928001234']);
  await expect(page.getByTestId('notes')).toHaveValue('Gatekeeper, Asked for email'); // the note is still there
  await page.getByTestId('use-mobile').click();
  await expect(page.getByTestId('current-number')).toHaveText('+359884127730');
  await page.getByTestId('btn-stop').click();
  await key(page, '1'); // No Answer
  await expect(rows(page).filter({ hasText: 'Elena Petrova' })).toContainText('Gatekeeper, Asked for email');
  // Ivan has no Timezone cell: his time is worked out from the country, and the warning follows the clock in Sofia.
  await rows(page).filter({ hasText: 'Ivan Ivanov' }).getByTestId('row-call').click();
  await expect(currentName(page)).toHaveText('Ivan Ivanov');
  const sofia = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Sofia' }));
  const poorMoment = [0, 6].includes(sofia.getDay()) || sofia.getHours() < 8 || sofia.getHours() === 12 || sofia.getHours() >= 18;
  // Not checked in the minute before or after the hour turns, when the app and this test may read different hours.
  if (sofia.getMinutes() > 0 && sofia.getMinutes() < 59) await expect(page.getByTestId('time-warn')).toHaveCount(poorMoment ? 1 : 0);
  await expect(page.getByTestId('use-work')).toHaveCount(0);
  await key(page, '4');

  // Second unanswered call on the mobile: the card points at the work number.
  await rows(page).filter({ hasText: 'Elena Petrova' }).getByTestId('row-call').click();
  await key(page, '1');
  await rows(page).filter({ hasText: 'Elena Petrova' }).getByTestId('row-call').click();
  await expect(page.getByTestId('work-hint')).toHaveText('The mobile was not answered 2 times.');
  await key(page, '4');

  // New phrases from Settings replace the buttons.
  await setting(() => page.getByTestId('set-quicknotes').fill('Budget next quarter\n\nSpeaks German').then(() => {}));
  await expect(page.getByTestId('quick-note')).toHaveText(['Budget next quarter', 'Speaks German']);
});

test('with the fallback switched on, the third try goes to the work number by itself', async () => {
  const { page } = a;
  await pasteList(page, 'Name\tCountry\tMobile\tWork Number\nElena Petrova\tBulgaria\t0884127730\t02 800 1234');
  await setting(() => page.getByTestId('set-workfallback').check(), 'set_calling');
  for (let i = 0; i < 2; i++) {
    await key(page, 'p');
    await expect(currentName(page)).toHaveText('Elena Petrova');
    await key(page, '1');
    await expect(page.getByTestId('btn-start')).toHaveText('Start'); // the only lead: the session waits
  }
  await expect(toastText(page)).toContainText('will retry at the end, on the work number');
  await key(page, 'p');
  await expect(page.getByTestId('current-number')).toHaveText('+35928001234');
  expect(await a.dialed()).toEqual(['tel:+359884127730', 'tel:+359884127730', 'tel:+35928001234']);
  // Undo of the result that switched it goes back to the mobile.
  await page.getByTestId('btn-skip').click();
  await key(page, 'u');
  await expect(page.getByTestId('current-number')).toHaveText('+359884127730');
});

test('daily goal and the recap count every call of today, in every list', async () => {
  const profile = newProfile();
  await a.close();
  a = await launch(profile);
  watch();
  let { page } = a;
  await pasteList(page, TEAM);
  await expect(page.getByTestId('today-text')).toHaveText('Today: 0 calls, 0 pitched');
  await setting(async () => {
    await page.getByTestId('nav-set_day').click();
    await page.getByTestId('set-goal-calls').fill('3');
    await page.getByTestId('set-goal-pitches').fill('1');
    await page.getByTestId('nav-set_basics').click();
    await page.getByTestId('set-rep').fill('Filip');
  });
  await expect(page.getByTestId('goal-calls')).toContainText('Calls today: 0 of 3');
  await key(page, 'p');
  await key(page, '1'); // Elena: No Answer
  await key(page, '2'); // Ivan: Pitched
  await page.getByTestId('cb-tomorrow').click();
  await page.getByTestId('cb-save').click();
  await page.getByTestId('btn-stop').click();
  await expect(page.getByTestId('goal-calls')).toContainText('Calls today: 2 of 3');
  await expect(page.getByTestId('goal-pitches')).toContainText('Pitches today: 1 of 1 ✓');
  await expect(page.getByTestId('goal-pitches')).toHaveClass(/met/);
  // Undo takes the call out of today's numbers again.
  await key(page, 'u');
  await expect(page.getByTestId('goal-pitches')).toContainText('Pitches today: 0 of 1');
  await key(page, '7');
  await page.getByTestId('cb-none').click();
  await expect(page.getByTestId('goal-pitches')).toContainText('Pitches today: 1 of 1 ✓'); // a meeting counts as a pitch

  // Another list: the day carries over.
  await newList('Afternoon');
  await pasteList(page, 'Name\tCountry\tMobile\nPetar Petrov\tBulgaria\t0884 555 111');
  await expect(page.getByTestId('goal-calls')).toContainText('Calls today: 2 of 3');
  await key(page, 'p');
  await key(page, '5');
  await page.getByTestId('cb-none').click();
  await expect(page.getByTestId('goal-calls')).toContainText('Calls today: 3 of 3 ✓');

  await page.getByTestId('btn-recap').click();
  await expect(page.getByTestId('recap-calls')).toContainText('3 / 3');
  await expect(page.getByTestId('recap-conversations')).toContainText('2');
  await expect(page.getByTestId('recap-meetings')).toContainText('1');
  await expect(page.getByTestId('recap-callbacks')).toContainText('1');
  await expect(page.getByTestId('recap-modal')).toContainText('(2 lists)');
  const text = (await page.getByTestId('recap-text').textContent()) || '';
  expect(text).toMatch(/^Calling recap for Filip, \d+\/\d+\/\d{4}\nCalls: 3\nConversations: 2\nPitched: 0\nMeetings booked: 1\nCallbacks agreed: 1\nNo Answer: 1, Voicemail: 0\n/);
  await page.getByTestId('recap-copy').click();
  await expect(toastText(page)).toContainText('Recap copied.');
  expect((await page.evaluate(() => window.api.readClipboard())).replace(/\r/g, '')).toBe(text);
  await page.keyboard.press('Escape');

  // Still there after a restart.
  await a.close();
  a = await launch(profile);
  watch();
  page = a.page;
  await expect(page.getByTestId('goal-calls')).toContainText('Calls today: 3 of 3 ✓');
});

test('objection answers: in the pitch panel, editable, and kept', async () => {
  const profile = newProfile();
  await a.close();
  a = await launch(profile);
  watch();
  let { page } = a;
  await pasteList(page, TEAM);
  await key(page, 't');
  await page.getByTestId('tab-objections').click();
  await expect(page.getByTestId('objection')).toHaveText(['Too expensive', 'Send me an email', 'We already have a supplier', 'No time right now']);
  await expect(page.getByTestId('objection-answer')).toHaveCount(0);
  await page.getByTestId('objection').nth(0).click();
  await expect(page.getByTestId('objection-answer')).toContainText('I understand, Elena.'); // the next lead's name is filled in
  await page.getByTestId('objection').nth(2).click();
  await expect(page.getByTestId('objection-answer')).toHaveCount(1);
  await expect(page.getByTestId('objection-answer')).toContainText('That makes sense for Balkan Freight.');
  await page.getByTestId('objection').nth(2).click();
  await expect(page.getByTestId('objection-answer')).toHaveCount(0);

  await page.getByTestId('objections-edit').click();
  await page.getByTestId('obj-select').selectOption({ label: 'No time right now' });
  await page.getByTestId('obj-delete').click();
  await page.getByTestId('obj-new').click();
  await page.getByTestId('obj-title').fill('Call me next year');
  await page.getByTestId('obj-answer').fill('Sure, {first name}. What changes for {company} by then?');
  await page.getByTestId('obj-save').click();
  await expect(page.getByTestId('objection')).toHaveText(['Too expensive', 'Send me an email', 'We already have a supplier', 'Call me next year']);
  await page.getByTestId('objection').nth(3).click();
  await expect(page.getByTestId('objection-answer')).toHaveText('Sure, Elena. What changes for Balkan Freight by then?');
  // The pitch itself is still one click away.
  await page.getByTestId('tab-pitch').click();
  await expect(page.getByTestId('pitch-edit')).toBeVisible();

  await a.close();
  a = await launch(profile);
  watch();
  page = a.page;
  await page.getByTestId('tab-objections').click();
  await expect(page.getByTestId('objection')).toHaveCount(4);
  await expect(page.getByTestId('objection').nth(3)).toHaveText('Call me next year');
});

test('the import check shows problems before anything is added', async () => {
  const { page } = a;
  await pasteList(page, 'Name\tCountry\tMobile\nMaria Koleva\tBulgaria\t0884127732\nGone Away\tBulgaria\t0884127740');
  await rows(page).filter({ hasText: 'Gone Away' }).getByTestId('row-call').click();
  await key(page, '6'); // Wrong Number: on the do-not-call list
  await page.getByTestId('btn-add').click();
  await page.getByTestId('btn-paste').click();
  await page.getByTestId('paste-text').fill([
    'Name\tCountry\tMobile',
    'Too Short\tBulgaria\t0884',
    'No Code\t\t0884127799',
    'No Number\tBulgaria\t',
    'Maria Koleva\tBulgaria\t0884127732',
    'New One\tBulgaria\t0884127755',
    'New One Again\tBulgaria\t0884 127 755',
    'Gone Away\tBulgaria\t0884127740',
  ].join('\n'));
  const check = page.getByTestId('import-check');
  await expect(page.getByTestId('check-add')).toHaveText('3 new');
  await expect(check).toContainText('2 already up to date'); // Maria, and Gone Away who is still stored in this list
  await expect(page.getByTestId('check-dup')).toHaveText('1 duplicate left out');
  await expect(page.getByTestId('check-nonumber')).toHaveText('1 without a number left out');
  await expect(page.getByTestId('check-warned')).toContainText('2 numbers look wrong: Too Short (+359884: number looks too short), No Code (0884127799: no country code).');
  await expect(check).toContainText('set a Default country in Settings');
  expect(await rowNames(page)).toEqual(['Maria Koleva']); // nothing added yet
  // Leave the wrong ones out.
  await page.getByTestId('import-skipwarned').check();
  await expect(page.getByTestId('check-add')).toHaveText('1 new');
  // The check follows the column choice.
  await page.getByTestId('import-col-2').selectOption('ignore');
  await expect(check).toHaveCount(0);
  await page.getByTestId('import-col-2').selectOption('mobile');
  await expect(page.getByTestId('check-add')).toHaveText('1 new');
  await page.getByTestId('import-go').click();
  await expect(toastText(page)).toContainText('Added 1 lead, 2 already up to date, skipped 1 duplicate, 1 without a number, 2 left out because the number looks wrong.');
  expect(await rowNames(page)).toEqual(['Maria Koleva', 'New One']);
});

test('automatic backups: listed in Settings and one click goes back to that day', async () => {
  const { page } = a;
  // The first backup of the day is made at start-up, before anything is in the list.
  await expect.poll(() => page.evaluate(() => window.api.autoBackups().then((b) => b.length))).toBe(1);
  await pasteList(page, TEAM);
  await expect(rows(page)).toHaveCount(3);
  expect(await page.evaluate(() => window.api.restoreAuto('../../auto-next-dialer.db'))).toEqual({ ok: false, error: 'That is not an automatic backup.' });
  expect(await page.evaluate(() => window.api.restoreAuto('auto-1999-01-01.db'))).toEqual({ ok: false, error: 'That backup is no longer there.' });
  await a.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox;
  });
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('nav-set_pc').click();
  await expect(page.getByTestId('auto-backups').locator('option')).toHaveCount(1);
  await expect(page.getByTestId('auto-backups').locator('option')).toContainText(/^\d{4}-\d{2}-\d{2}, start of the day, saved /);
  await page.getByTestId('auto-restore').click();
  await expect(page.getByTestId('empty-state')).toBeVisible(); // back to the start of the day
  // The data from before the restore was kept as a safety copy.
  const kept = await a.app.evaluate(async () => {
    const fs = process.mainModule!.require('node:fs') as typeof import('node:fs');
    const path = process.mainModule!.require('node:path') as typeof import('node:path');
    return fs.readdirSync(path.join(process.env.AUTO_DIALER_USER_DATA!, 'backups'));
  });
  expect(kept.some((f) => f.startsWith('before-restore-'))).toBe(true);
  expect(kept.filter((f) => f.endsWith('.tmp') || f.endsWith('.new'))).toEqual([]);

  // The wrong day was picked: the safety copy is in the same list, and one click undoes it.
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('nav-set_pc').click();
  const options = page.getByTestId('auto-backups').locator('option');
  await expect(options).toHaveCount(2);
  await expect(options.first()).toContainText(/^Before going back, \d{4}-\d{2}-\d{2}, saved /);
  await expect(page.getByTestId('auto-restore')).toHaveText('Undo going back...');
  await page.getByTestId('auto-restore').click();
  await expect(rows(page)).toHaveCount(3);
  expect(await page.evaluate(() => window.api.restoreAuto('before-restore-../x.db'))).toEqual({ ok: false, error: 'That is not an automatic backup.' });
});

test('the copy in a folder of your own has the calls of later in the day, not only the morning', async () => {
  const { page } = a;
  await expect.poll(() => page.evaluate(() => window.api.autoBackups().then((b) => b.length))).toBe(1); // the copy made at start-up
  const mine = path.join(a.userData, 'my-onedrive');
  fs.mkdirSync(mine);
  await a.openFrom(mine);
  await setting(async () => {
    await page.getByTestId('btn-backup-folder').click();
    await expect(page.getByTestId('backup-folder')).toContainText('my-onedrive');
  }, 'set_pc');
  await pasteList(page, TEAM);
  await expect(rows(page)).toHaveCount(3);
  // The next automatic backup, a few hours on.
  await a.app.evaluate(() => (globalThis as unknown as { __autoBackup: () => Promise<void> }).__autoBackup());
  const copies = fs.readdirSync(mine).filter((f) => /^Auto-Next Dialer backup \d{4}-\d{2}-\d{2}\.db$/.test(f));
  expect(copies).toHaveLength(1);
  const db = new Database(path.join(mine, copies[0]), { readonly: true });
  try {
    expect((db.prepare('SELECT COUNT(*) AS n FROM leads').get() as { n: number }).n).toBe(3);
  } finally {
    db.close();
  }
});

test('a damaged data file: the app offers its latest automatic backup and keeps the damaged file', async () => {
  await expect.poll(() => a.page.evaluate(() => window.api.autoBackups().then((b) => b.length))).toBe(1);
  await pasteList(a.page, TEAM);
  await expect(rows(a.page)).toHaveCount(3);
  await a.app.evaluate(() => (globalThis as unknown as { __autoBackup: () => Promise<void> }).__autoBackup());
  const profile = a.userData;
  await a.close();
  const file = path.join(profile, 'auto-next-dialer.db');
  for (const s of ['-wal', '-shm']) fs.rmSync(file + s, { force: true });
  fs.writeFileSync(file, 'this is not a database '.repeat(400));

  // Button 0 is "Open the latest automatic backup".
  a = await launch(profile, { AUTO_DIALER_TEST_STARTUP_ANSWER: '0' });
  watch();
  await expect(rows(a.page)).toHaveCount(3);
  expect(fs.readdirSync(profile).filter((f) => /^broken-\d{4}-\d{2}-\d{2}-\d+\.db$/.test(f))).toHaveLength(1);
});
