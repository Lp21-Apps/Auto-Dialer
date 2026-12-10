import { expect, test } from '@playwright/test';
import { currentName, key, launch, NUMBERS, pasteList, rowNames, rows, toastText, type Launched, filterBy } from './harness';

let a: Launched;
const errors: string[] = [];

test.beforeEach(async () => {
  a = await launch();
  errors.length = 0;
  a.page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  a.page.on('pageerror', (e) => errors.push(String(e)));
});
test.afterEach(async () => {
  await a.close();
  expect(errors).toEqual([]);
});

const counter = (name: string) => a.page.getByTestId('counter-' + name).locator('b');
const card = () => a.page.getByTestId('current-card');

test('first run shows the setup banner, an empty list and disabled controls', async () => {
  const { page } = a;
  await expect(page.getByTestId('setup-banner')).toBeVisible();
  await expect(card()).toHaveAttribute('data-state', 'empty');
  await expect(page.getByTestId('btn-start')).toBeDisabled();
  await expect(page.getByTestId('status-pi')).toBeDisabled();
  await page.getByTestId('setup-dismiss').click();
  await expect(page.getByTestId('setup-banner')).toHaveCount(0);
});

test('paste with a header: 4 imported, 1 duplicate and 1 without a number skipped', async () => {
  const { page } = a;
  await pasteList(page);
  await expect(toastText(page)).toContainText('Added 4 leads, skipped 1 duplicate, 1 without a number.');
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Marko Jovanovski', 'Ana Kovač', 'Stefan Nikolić']);
  await expect(page.getByTestId('lead-mobile')).toHaveText(['+359884127730', '+38970123456', '+385915550101', '+381645550199']);
  await expect(page.getByTestId('list-select')).toContainText('My call list (4)');
  await expect(card()).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('next-up')).toHaveText('Elena Petrova');
});

test('full session with keys only: auto-next, retry at the end, undo, list complete', async () => {
  const { page } = a;
  await pasteList(page);
  // This scenario uses 2 calls per lead (the default is 5).
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('nav-set_calling').click();
  await page.getByTestId('set-max').selectOption('2');
  await page.getByTestId('settings-save').click();
  await page.locator('body').click({ position: { x: 5, y: 5 } });

  await key(page, 'p'); // Start
  await expect(currentName(page)).toHaveText('Elena Petrova');
  await expect(page.getByTestId('attempt')).toHaveText('1st attempt');
  await expect(page.locator('tr.isCurrent .nm')).toHaveText('Elena Petrova');
  expect(await a.dialed()).toEqual([NUMBERS.elena]);

  // Notes typed in the box are saved with the status. Alt+number works while typing.
  await page.getByTestId('notes').fill('Wants agenda by email');
  await page.keyboard.press('Alt+2'); // Pitched
  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Marko Jovanovski');
  await expect(page.getByTestId('notes')).toHaveValue('');
  // Focus left the notes box, so a plain 1 tags the call instead of typing a digit.
  await expect(page.getByTestId('notes')).not.toBeFocused();

  await key(page, '1'); // Marko: No Answer, moves to the end
  await expect(currentName(page)).toHaveText('Ana Kovač');
  await expect(page.getByTestId('notes')).toHaveValue('');
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Ana Kovač', 'Stefan Nikolić', 'Marko Jovanovski']);
  await expect(rows(page).nth(3).getByTestId('lead-status')).toHaveText('No Answer, retry queued');
  await expect(rows(page).nth(0).locator('td.notes')).toHaveText('Wants agenda by email');

  // Ana: Callback, from the numpad (numpad digits count too)
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '5', code: 'Numpad5', bubbles: true })));
  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Stefan Nikolić');
  await key(page, '2'); // Stefan: Pitched, then the retry comes up
  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Marko Jovanovski');
  await expect(page.getByTestId('attempt')).toHaveText('2nd attempt');

  // Undo: Stefan is the current call again and auto-dial pauses.
  await key(page, 'u');
  await expect(currentName(page)).toHaveText('Stefan Nikolić');
  await expect(page.getByTestId('btn-start')).toHaveText('Resume');
  await expect(toastText(page)).toContainText('Undone. Auto-dial is paused');
  await expect(rows(page).nth(3).getByTestId('lead-status')).toHaveText('No Answer, retry queued');
  await key(page, '2'); // tag Stefan again, nothing dials while paused
  await page.getByTestId('cb-none').click();
  await expect(card()).toHaveAttribute('data-state', 'paused');
  await key(page, 'p'); // Resume
  await expect(currentName(page)).toHaveText('Marko Jovanovski');
  await key(page, '1'); // second No Answer finishes him

  await expect(card()).toHaveAttribute('data-state', 'complete');
  await expect(card()).toContainText('All 4 leads have a status');
  await expect(page.getByTestId('btn-start')).toHaveText('Start');
  await expect(rows(page).nth(3).getByTestId('lead-status')).toHaveText('No Answer');
  await expect(rows(page).nth(3).getByTestId('lead-calls')).toHaveText('2');

  // Exactly the expected tel: links, in order.
  expect(await a.dialed()).toEqual([NUMBERS.elena, NUMBERS.marko, NUMBERS.ana, NUMBERS.stefan, NUMBERS.marko, NUMBERS.marko]);

  // 5 calls: 2 Pitched, 1 Callback, 2 No Answer; 4 of 4 done.
  await expect(counter('calls-made')).toHaveText('5');
  await expect(counter('pitched')).toHaveText('2');
  await expect(counter('callback')).toHaveText('1');
  await expect(counter('no-answer')).toHaveText('2');
  await expect(page.getByTestId('progress-text')).toHaveText('4 of 4 leads done (100%)');
  await expect(page.getByTestId('session-rate')).toContainText('This session: 5 calls');
});

test('pause during the countdown cancels the dial', async () => {
  const { page } = a;
  await pasteList(page);
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('set-delay').selectOption('3');
  await page.getByTestId('settings-save').click();

  await page.getByTestId('btn-start').click();
  await expect(card()).toHaveAttribute('data-state', 'countdown');
  await expect(page.getByTestId('countdown')).toHaveText('3');
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Up next');
  await expect(page.getByTestId('status-pi')).toBeDisabled();

  await key(page, 'p'); // Pause
  await expect(card()).toHaveAttribute('data-state', 'paused');
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Queued');
  await page.waitForTimeout(3500);
  expect(await a.dialed()).toEqual([]);

  await key(page, 'p'); // Resume: counts down again, then dials
  await expect(card()).toHaveAttribute('data-state', 'countdown');
  await expect(card()).toHaveAttribute('data-state', 'calling', { timeout: 6000 });
  expect(await a.dialed()).toEqual([NUMBERS.elena]);
});

test('skip with a single lead left ends the session and keeps the lead', async () => {
  const { page } = a;
  await pasteList(page, 'Solo Lead\tSolo Co\tCEO\tBulgaria\t0884127730');
  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Solo Lead');
  await key(page, 's');
  await expect(card()).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('next-up')).toHaveText('Solo Lead');
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Queued');
  await expect(page.getByTestId('btn-start')).toHaveText('Start');
  expect(await a.dialed()).toEqual([NUMBERS.elena]);
});

test('calling a specific row mid-session asks first, then dials at once', async () => {
  const { page } = a;
  await pasteList(page);
  await page.getByTestId('btn-start').click();
  await expect(currentName(page)).toHaveText('Elena Petrova');

  await rows(page).nth(3).getByTestId('row-call').click();
  await expect(page.getByTestId('ask-dialog')).toContainText('no status yet');
  await page.getByTestId('ask-cancel').click();
  await expect(currentName(page)).toHaveText('Elena Petrova');

  await rows(page).nth(3).getByTestId('row-call').click();
  await page.getByTestId('ask-ok').click();
  await expect(currentName(page)).toHaveText('Stefan Nikolić');
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Queued'); // Elena was released
  await page.getByTestId('status-pi').click();
  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Elena Petrova'); // the session carries on from the top
  expect(await a.dialed()).toEqual([NUMBERS.elena, NUMBERS.stefan, NUMBERS.elena]);
});

test('redial sends the number again; Stop keeps the call taggable', async () => {
  const { page } = a;
  await pasteList(page);
  await key(page, 'p');
  await key(page, 'r');
  await page.getByTestId('btn-stop').click();
  await expect(page.getByTestId('btn-start')).toHaveText('Start');
  await expect(currentName(page)).toHaveText('Elena Petrova');
  await page.getByTestId('status-cb').click();
  await page.getByTestId('cb-none').click();
  await expect(card()).toHaveAttribute('data-state', 'ready');
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Callback');
  expect(await a.dialed()).toEqual([NUMBERS.elena, NUMBERS.elena]);
});

test('switching lists mid-call asks, stops the session and releases the lead', async () => {
  const { page } = a;
  await pasteList(page);
  // New list
  await page.getByTestId('list-options').click();
  await page.getByRole('menuitem', { name: 'New list' }).click();
  await page.getByTestId('ask-input').fill('Sofia event');
  await page.getByTestId('ask-ok').click();
  await expect(page.getByTestId('list-title')).toContainText('Sofia event');
  await expect(page.getByTestId('empty-state')).toBeVisible();

  // Back to the first list, start a call, then switch away mid-call.
  await page.getByTestId('list-select').selectOption({ label: 'My call list (4)' });
  await expect(rows(page)).toHaveCount(4);
  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Elena Petrova');
  await page.getByTestId('list-select').selectOption({ label: 'Sofia event (0)' });
  await expect(page.getByTestId('ask-dialog')).toContainText('no status yet');
  await page.getByTestId('ask-ok').click();
  await expect(page.getByTestId('list-title')).toContainText('Sofia event');
  await expect(page.getByTestId('btn-start')).toHaveText('Start');

  await page.getByTestId('list-select').selectOption({ label: 'My call list (4)' });
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Queued');
  await expect(rows(page).nth(0).getByTestId('lead-calls')).toHaveText('');
  await expect(card()).toHaveAttribute('data-state', 'ready');
  expect(await a.dialed()).toEqual([NUMBERS.elena]);
});

test('the practice list: nothing is dialed and nothing counts', async () => {
  const { page } = a;
  await page.getByTestId('btn-sample').click();
  await expect(rows(page)).toHaveCount(6);
  await expect(page.getByTestId('practice-badge')).toBeVisible();
  await expect(page.getByTestId('practice-bar')).toContainText('Nothing is really dialed here');
  await expect(page.getByTestId('list-title')).toContainText('Practice list');
  await key(page, 'p');
  await expect(toastText(page)).toContainText('Practice: would dial +359884127730');
  await key(page, '2');
  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Marko Jovanovski');
  expect(await a.dialed()).toEqual([]);
  // The practice call is in the list's own counters, but not in today's numbers.
  await expect(page.getByTestId('counter-pitched')).toContainText('1');
  await expect(page.getByTestId('today-text')).toHaveText('Today: 0 calls, 0 pitched');
  // Start over: the same leads, fresh.
  await page.getByTestId('practice-restart').click();
  await page.getByTestId('ask-ok').click();
  await expect(rows(page)).toHaveCount(6);
  await expect(page.getByTestId('counter-pitched')).toContainText('0');
  // The first list is still there, and it is not a practice list.
  await page.getByTestId('list-select').selectOption({ index: 0 });
  await expect(page.getByTestId('practice-badge')).toHaveCount(0);
  await expect(rows(page)).toHaveCount(0);
  // The Help menu leads back to the same practice list.
  await page.getByTestId('btn-help-menu').click();
  await page.getByTestId('menu-practice').click();
  await expect(page.getByTestId('practice-bar')).toBeVisible();
  await expect(page.getByTestId('list-select').locator('option')).toHaveCount(2);
});

test('extra statuses, add lead, edit lead, search and filter', async () => {
  const { page } = a;
  await pasteList(page);
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('set-country').fill('North Macedonia');
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('status-buttons').locator('button')).toHaveCount(7);

  // Add lead row: Enter submits, the default country fills in the code.
  await page.getByTestId('btn-add').click();
  await page.getByTestId('btn-add-lead').click();
  const form = page.getByTestId('add-form');
  await form.getByPlaceholder('Name').fill('Late Lead');
  await form.getByPlaceholder('Mobile').fill('071 222 333');
  await form.getByPlaceholder('Mobile').press('Enter');
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).nth(4).getByTestId('lead-mobile')).toHaveText('+38971222333');
  // A duplicate number asks first.
  await form.getByPlaceholder('Mobile').fill('+389 71 222 333');
  await form.getByPlaceholder('Mobile').press('Enter');
  await expect(page.getByTestId('ask-dialog')).toContainText('already in this list');
  await page.getByTestId('ask-cancel').click();
  await expect(rows(page)).toHaveCount(5);
  await form.getByPlaceholder('Mobile').fill('');

  // Key 5 = Callback: marked and kept in the list
  await rows(page).nth(4).getByTestId('row-call').click();
  await key(page, '5');
  await page.getByTestId('cb-none').click();
  await expect(rows(page).nth(4).getByTestId('lead-status')).toHaveText('Callback');
  await expect(page.getByTestId('counter-callback').locator('b')).toHaveText('1');

  // Edit by double-click: the number preview updates as you type.
  await rows(page).nth(1).locator('.nm').dblclick();
  await page.locator('#e_mobile').fill('070 999 888');
  await expect(page.getByTestId('edit-clean')).toHaveText('Will dial +38970999888');
  await page.locator('#e_name').fill('Marko J.');
  await page.getByTestId('edit-save').click();
  await expect(rows(page).nth(1).locator('.nm')).toHaveText('Marko J.');
  await expect(rows(page).nth(1).getByTestId('lead-mobile')).toHaveText('+38970999888');

  await page.getByTestId('search').fill('adria');
  expect(await rowNames(page)).toEqual(['Ana Kovač']);
  await page.getByTestId('search').fill('');
  await filterBy(page, 'filter', 'Callback');
  expect(await rowNames(page)).toEqual(['Late Lead']);
  await filterBy(page, 'filter', 'open');
  await expect(rows(page)).toHaveCount(4);
});

test('only phone links can be handed to Windows', async () => {
  const { page } = a;
  for (const bad of ['https://example.com', 'file:///C:/Windows/System32/calc.exe', 'tel:+359 88', 'ms-settings:defaultapps', 'tel:+35988;ext=1']) {
    const err = await page.evaluate((u) => window.api.dial(u).then(() => '', (e) => String(e)), bad);
    expect(err).toContain('not a phone number');
  }
  await page.evaluate(() => window.api.dial('sip:+359884127730'));
  expect(await a.dialed()).toEqual(['sip:+359884127730']);
  // The page has no Node.js access.
  expect(await page.evaluate(() => typeof (window as unknown as { require?: unknown }).require)).toBe('undefined');
});

test('Not Interested removes the lead from the dialer list but keeps it for export', async () => {
  const { page } = a;
  await pasteList(page);
  await expect(page.getByTestId('status-buttons').locator('button')).toHaveText([/No Answer/, /Pitched/, /Voicemail/, /Not Interested/, /Callback/, /Wrong Number/, /Meeting Booked/]);
  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Elena Petrova');
  await key(page, '4'); // Not Interested
  await expect(toastText(page)).toContainText('Elena Petrova: Not Interested (removed from the list)');
  await expect(currentName(page)).toHaveText('Marko Jovanovski'); // auto-next carries on
  expect(await rowNames(page)).toEqual(['Marko Jovanovski', 'Ana Kovač', 'Stefan Nikolić']);
  await expect(page.getByTestId('list-count')).toHaveText('3 leads, 1 removed');
  await expect(page.getByTestId('counter-not-interested').locator('b')).toHaveText('1');
  await expect(page.getByTestId('progress-text')).toHaveText('1 of 4 leads done (25%)');
  await page.getByTestId('btn-stop').click();
  await page.getByTestId('status-pi').click();
  await page.getByTestId('cb-none').click();

  // Still there under its own filter, without a Call button. Edit can bring it back.
  await filterBy(page, 'filter', 'Not Interested');
  expect(await rowNames(page)).toEqual(['Elena Petrova']);
  await expect(rows(page).nth(0).getByTestId('row-call')).toHaveCount(0);
  await rows(page).nth(0).getByTestId('row-edit').click();
  await page.getByTestId('edit-status').selectOption('Queued');
  await page.getByTestId('edit-save').click();
  await filterBy(page, 'filter', 'all');
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Marko Jovanovski', 'Ana Kovač', 'Stefan Nikolić']);

  // Wrong Number (key 6) removes the lead the same way.
  await rows(page).nth(3).getByTestId('row-call').click();
  await key(page, '6');
  await expect(toastText(page)).toContainText('Stefan Nikolić: Wrong Number (removed from the list)');
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Marko Jovanovski', 'Ana Kovač']);
  await filterBy(page, 'filter', 'Wrong Number');
  expect(await rowNames(page)).toEqual(['Stefan Nikolić']);
  await expect(rows(page).nth(0).getByTestId('row-call')).toHaveCount(0);
  await filterBy(page, 'filter', 'all');

  // Undo also brings a removed lead back.
  await rows(page).nth(2).getByTestId('row-call').click();
  await key(page, '4');
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Marko Jovanovski']);
  await key(page, 'u');
  await expect(currentName(page)).toHaveText('Ana Kovač');
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Marko Jovanovski', 'Ana Kovač']);
});

test('notes: save during a call without tagging, and add a note from any row', async () => {
  const { page } = a;
  await pasteList(page);
  await expect(page.getByTestId('save-note')).toBeDisabled();
  await key(page, 'p');
  await page.getByTestId('notes').fill('Asked for the price list');
  await page.getByTestId('save-note').click();
  await expect(page.getByTestId('notes')).toHaveValue('');
  await expect(rows(page).nth(0).locator('td.notes')).toHaveText('Asked for the price list');
  await expect(currentName(page)).toHaveText('Elena Petrova'); // still on the same call
  await page.getByTestId('notes').fill('Decision in January');
  await page.keyboard.press('Alt+2');
  await page.getByTestId('cb-none').click();
  await expect(rows(page).nth(0).locator('td.notes')).toHaveText('Asked for the price list | Decision in January');

  // A note for a lead that is not being called.
  await rows(page).nth(3).getByTestId('row-note').click();
  await page.getByTestId('ask-input').fill('Only reachable after 3 pm');
  await page.getByTestId('ask-ok').click();
  await expect(rows(page).nth(3).locator('td.notes')).toHaveText('Only reachable after 3 pm');
  await expect(rows(page).nth(3).getByTestId('lead-status')).toHaveText('Queued');
});

test('CRM sheet: timezone and industry are imported, shown in the list and on the call card', async () => {
  const { page } = a;
  await pasteList(page, [
    'Timezone vs Skopje\tIndustry\tCountry\tCompany\tJob Title\tName\tMobile\tWork Number\tEmail\tLinkedIn\tNotes\tStatus / comment\tNext Call\tCall 1',
    '+1\tLogistics\tBulgaria\tBalkan Freight Group\tHead of Procurement\tElena Petrova\t+359 88 412 7730\t+359 2 555 0100\telena@example.com\tlinkedin.com/in/elena\tMet at the expo\tWarm\t2026-12-10\t',
    '-6\tRetail\tUSA\tAcme Stores\tBuyer\tJohn Smith\t(415) 555-2671\t\t\t\t\t\t\t',
  ].join('\n'));
  await expect(page.locator('thead th')).toHaveText(['', 'Timezone', 'Industry', 'Country', 'Company', 'Job Title', 'Name', 'Mobile', 'Work Number', 'Email', 'Notes', 'Status', 'Calls', '']);
  await expect(page.getByTestId('lead-tz')).toHaveText(['+1', '-6']);
  await expect(page.getByTestId('lead-industry')).toHaveText(['Logistics', 'Retail']);
  await expect(page.getByTestId('lead-company')).toHaveText(['Balkan Freight Group', 'Acme Stores']);
  await expect(page.getByTestId('lead-title')).toHaveText(['Head of Procurement', 'Buyer']);
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'John Smith']);
  await expect(page.getByTestId('lead-mobile')).toHaveText(['+359884127730', '+14155552671']);
  await expect(page.getByTestId('lead-work')).toHaveText(['+359 2 555 0100', '']);
  await expect(page.getByTestId('lead-email')).toHaveText(['elena@example.com', '']);

  await key(page, 'p');
  await expect(page.getByTestId('current-tz')).toContainText('+1');
  await expect(page.getByTestId('current-industry')).toHaveText('Logistics');
  await page.getByTestId('search').fill('retail');
  expect(await rowNames(page)).toEqual(['John Smith']);
});

test('mobiles first: a mobile that was never called goes before the work-only leads', async () => {
  const { page } = a;
  await pasteList(page, [
    'Name\tCountry\tMobile\tWork Number',
    'Office One\tBulgaria\t\t02 555 0100',
    'Mobile One\tBulgaria\t0884127730\t',
    'Office Two\tBulgaria\t\t02 555 0200',
    'Mobile Two\tBulgaria\t0884127731\t02 555 0300',
  ].join('\n'));
  await expect(page.getByTestId('next-up')).toHaveText('Office One'); // the tests start with it off: list order
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('nav-set_calling').click();
  await page.getByTestId('set-mobile-first').check();
  await page.getByTestId('settings-save').click();
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await expect(page.getByTestId('next-up')).toHaveText('Mobile One');
  await key(page, 'p');
  const order: string[] = [];
  for (let i = 0; i < 4; i++) {
    order.push((await currentName(page).textContent()) || '');
    await key(page, '2');
    await page.getByTestId('cb-none').click();
  }
  expect(order).toEqual(['Mobile One', 'Mobile Two', 'Office One', 'Office Two']);
  expect(await a.dialed()).toEqual(['tel:+359884127730', 'tel:+359884127731', 'tel:+35925550100', 'tel:+35925550200']);
});

test('Wrong Number on the mobile: the lead stays and its work number is called', async () => {
  const { page } = a;
  await pasteList(page, [
    'Name\tCountry\tMobile\tWork Number',
    'Has Both\tBulgaria\t0884127730\t02 555 0100',
    'Mobile Only\tBulgaria\t0884127731\t',
  ].join('\n'));
  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Has Both');
  await key(page, '6');
  await expect(toastText(page)).toContainText('Has Both: Wrong Number (the mobile was wrong: the work number will be called)');
  await expect(currentName(page)).toHaveText('Mobile Only');
  await key(page, '6');
  await expect(toastText(page)).toContainText('Mobile Only: Wrong Number (removed from the list)');
  await expect(currentName(page)).toHaveText('Has Both');
  await expect(page.getByTestId('current-number')).toHaveText('+35925550100');
  await expect(page.getByTestId('current-card')).toContainText('Work number');
  expect(await a.dialed()).toEqual(['tel:+359884127730', 'tel:+359884127731', 'tel:+35925550100']);
});

test('1.22: a mobile marked wrong stays visible, struck through, and is not redialed by accident', async () => {
  const { page } = a;
  await pasteList(page, [
    'Name\tCountry\tMobile\tWork Number',
    'Has Both\tBulgaria\t0884127730\t02 555 0100',
    'Mobile Only\tBulgaria\t0884127731\t',
  ].join('\n'));
  await key(page, 'p');
  await key(page, '6');
  await expect(currentName(page)).toHaveText('Mobile Only');
  // The list still shows the old mobile, greyed and struck through, next to the work number that is called now.
  const row = rows(page).filter({ hasText: 'Has Both' });
  await expect(row.getByTestId('lead-mobile')).toHaveText('0884127730');
  await expect(row.getByTestId('lead-mobile')).toHaveClass(/struck/);
  await expect(row.getByTestId('lead-mobile')).toHaveAttribute('title', 'Marked as a wrong number: the work number is called');
  await expect(row.getByTestId('lead-work')).toHaveAttribute('title', 'The dialer calls this work number');
  await key(page, '6');
  await expect(currentName(page)).toHaveText('Has Both');
  await expect(page.getByTestId('current-number')).toHaveText('+35925550100');
  // The card says the mobile was wrong, and asks before going back to it.
  await expect(page.getByTestId('mobile-wrong')).toHaveText('(marked wrong)');
  await page.getByTestId('use-mobile').click();
  await expect(page.getByTestId('ask-dialog')).toContainText('was marked as a wrong number');
  await page.getByTestId('ask-cancel').click();
  await expect(page.getByTestId('current-number')).toHaveText('+35925550100');
  expect(await a.dialed()).toEqual(['tel:+359884127730', 'tel:+359884127731', 'tel:+35925550100']);
});

test('1.22: a new mobile typed in Edit is called, although the lead was moved to its work number', async () => {
  const { page } = a;
  await pasteList(page, [
    'Name\tCountry\tMobile\tWork Number',
    'Has Both\tBulgaria\t0884127730\t02 555 0100',
    'Mobile Only\tBulgaria\t0884127731\t',
  ].join('\n'));
  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Has Both');
  await key(page, '6');
  await expect(toastText(page)).toContainText('Has Both: Wrong Number (the mobile was wrong: the work number will be called)');
  await expect(currentName(page)).toHaveText('Mobile Only');

  await rows(page).filter({ hasText: 'Has Both' }).getByTestId('row-edit').click();
  await expect(page.getByTestId('edit-clean')).toHaveText('Will dial +35925550100 (work number)');
  // The same wrong mobile written another way is not a new number.
  await page.locator('#e_mobile').fill('+359 88 412 7730');
  await expect(page.getByTestId('edit-clean')).toHaveText('Will dial +35925550100 (work number)');
  await page.locator('#e_mobile').fill('0884 127 799');
  await expect(page.getByTestId('edit-clean')).toHaveText('Will dial +359884127799');
  await page.getByTestId('edit-save').click();
  await expect(page.getByTestId('edit-modal')).toHaveCount(0);

  await key(page, '6');
  await expect(toastText(page)).toContainText('Mobile Only: Wrong Number (removed from the list)');
  await expect(currentName(page)).toHaveText('Has Both');
  await expect(page.getByTestId('current-number')).toHaveText('+359884127799');
  expect(await a.dialed()).toEqual(['tel:+359884127730', 'tel:+359884127731', 'tel:+359884127799']);
});

test('mobile is always dialed when there is one; otherwise the work number', async () => {
  const { page } = a;
  await pasteList(page, [
    'Name\tCountry\tMobile\tWork Number\tEmail',
    'Has Both\tBulgaria\t0884127730\t02 555 0100\tboth@example.com',
    'Work Only\tBulgaria\t\t02 555 0200\twork@example.com',
    'No Numbers\tBulgaria\t\t\tnone@example.com',
  ].join('\n'));
  await expect(toastText(page)).toContainText('Added 2 leads, 1 without a number.');
  await expect(page.getByTestId('lead-mobile')).toHaveText(['+359884127730', '']);
  await expect(page.getByTestId('lead-work')).toHaveText(['02 555 0100', '+35925550200']);

  await key(page, 'p');
  await expect(page.getByTestId('current-number')).toHaveText('+359884127730');
  await expect(page.getByTestId('current-email')).toHaveText('both@example.com');
  await key(page, '2');
  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Work Only');
  await expect(page.getByTestId('current-number')).toHaveText('+35925550200');
  await expect(page.getByTestId('current-card')).toContainText('Work number');
  expect(await a.dialed()).toEqual(['tel:+359884127730', 'tel:+35925550200']);

  // Adding a mobile later switches the lead to the mobile.
  await key(page, '2');
  await page.getByTestId('cb-none').click();
  await rows(page).nth(1).getByTestId('row-edit').click();
  await expect(page.getByTestId('edit-clean')).toHaveText('Will dial +35925550200 (work number, no mobile)');
  await page.locator('#e_mobile').fill('0884 127 731');
  await expect(page.getByTestId('edit-clean')).toHaveText('Will dial +359884127731');
  await page.getByTestId('edit-save').click();
  await expect(rows(page).nth(1).getByTestId('lead-mobile')).toHaveText('+359884127731');
  await expect(rows(page).nth(1).getByTestId('lead-work')).toHaveText('02 555 0200');
});

test('after 5 calls without a pitch the lead is on hold for 2 weeks and leaves the list', async () => {
  const { page } = a;
  await pasteList(page, 'Name\tCountry\tMobile\nRests Soon\tBulgaria\t0884127730\nStays Here\tBulgaria\t0884127731');
  for (let i = 0; i < 4; i++) {
    await rows(page).filter({ hasText: 'Rests Soon' }).getByTestId('row-call').click();
    await key(page, '1');
  }
  await expect(rows(page).filter({ hasText: 'Rests Soon' }).getByTestId('lead-status')).toHaveText('No Answer, retry queued');
  await rows(page).filter({ hasText: 'Rests Soon' }).getByTestId('row-call').click();
  await expect(page.getByTestId('attempt')).toHaveText('5th attempt');
  await key(page, '1');
  await expect(toastText(page)).toContainText('Rests Soon: No Answer (5 calls: on hold for 14 days)');
  expect(await rowNames(page)).toEqual(['Stays Here']);
  await expect(page.getByTestId('list-count')).toHaveText('1 lead, 1 on hold');

  // A pitched lead stays in the list however many calls it took.
  for (let i = 0; i < 5; i++) {
    await rows(page).filter({ hasText: 'Stays Here' }).getByTestId('row-call').click();
    await key(page, '2');
    await page.getByTestId('cb-none').click();
  }
  expect(await rowNames(page)).toEqual(['Stays Here']);
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Pitched');
  await expect(rows(page).nth(0).getByTestId('lead-calls')).toHaveText('5');

  // The session does not dial the lead on hold.
  await key(page, 'p');
  await expect(toastText(page)).toContainText('Nothing left to call');
  await filterBy(page, 'filter', 'hold');
  expect(await rowNames(page)).toEqual(['Rests Soon']);
  await expect(rows(page).nth(0).getByTestId('lead-status')).toContainText('No Answer, on hold until 20');
  await expect(rows(page).nth(0).getByTestId('row-call')).toHaveCount(0);
});

test('Voicemail is called again; Callback is marked and kept without more calls', async () => {
  const { page } = a;
  await pasteList(page);
  await key(page, 'p');
  await key(page, '3'); // Elena: Voicemail, goes to the end for another call
  await expect(toastText(page)).toContainText('Elena Petrova: Voicemail (will retry at the end)');
  await key(page, '5'); // Marko: Callback
  await page.getByTestId('cb-none').click();
  await key(page, '2'); // Ana: Pitched
  await page.getByTestId('cb-none').click();
  await key(page, '2'); // Stefan: Pitched, then Elena comes up again
  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Elena Petrova');
  await expect(page.getByTestId('attempt')).toHaveText('2nd attempt');
  expect(await rowNames(page)).toEqual(['Marko Jovanovski', 'Ana Kovač', 'Stefan Nikolić', 'Elena Petrova']);
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Callback');
  await key(page, '2');
  await page.getByTestId('cb-none').click();
  await expect(page.getByTestId('current-card')).toHaveAttribute('data-state', 'complete');
  // The Callback lead was dialed once only.
  expect(await a.dialed()).toEqual([NUMBERS.elena, NUMBERS.marko, NUMBERS.ana, NUMBERS.stefan, NUMBERS.elena]);
});

test('End call presses the Linkus hang-up shortcut; it can also hang up on every result', async () => {
  const { page } = a;
  await pasteList(page);
  await expect(page.getByTestId('btn-endcall')).toBeDisabled();
  await key(page, 'p');
  await page.getByTestId('btn-endcall').click();
  await expect(toastText(page)).toContainText('Hang up sent to Linkus');
  await expect(currentName(page)).toHaveText('Elena Petrova'); // still waiting for a result
  await key(page, 'h');
  await expect.poll(() => a.hotkeys()).toEqual(['^+f', '^+f']);

  // Change the shortcut and turn on automatic hang-up.
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('set-hangup').fill('nonsense');
  await expect(page.getByTestId('settings-modal')).toContainText('Not a valid shortcut');
  await page.getByTestId('set-hangup').fill('alt+f9');
  await page.getByTestId('set-hangup-tag').check();
  await page.getByTestId('set-hangup-focus').check();
  await page.getByTestId('settings-save').click();
  await page.locator('body').click({ position: { x: 5, y: 5 } });

  await key(page, '2'); // Pitched: hangs up, then dials Marko

  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Marko Jovanovski');
  expect(await a.hotkeys()).toEqual(['^+f', '^+f', '%{F9} focus']);
  expect(await a.dialed()).toEqual([NUMBERS.elena, NUMBERS.marko]);

  // Only a real shortcut can be sent.
  const err = await page.evaluate(() => window.api.hangup("^+f'); calc", false).then(() => '', (e) => String(e)));
  expect(err).toContain('not valid');
});

test('importing again updates the details of leads already in the list and keeps their progress', async () => {
  const { page } = a;
  const head = 'Timezone vs Skopje\tIndustry\tCountry\tCompany\tJob Title\tName\tMobile\tWork Number\tEmail\n';
  await pasteList(page, head + '+1\tLogistics\tBulgaria\tBalkan Freight\tBuyer\tElena Petrova\t0884127730\t\t\n0\tRetail\tBulgaria\tShop Ltd\tOwner\tIvan Ivanov\t0884127731\t\t');
  await key(page, 'p');
  await page.getByTestId('notes').fill('Asked for prices');
  await page.keyboard.press('Alt+1'); // Elena: No Answer, moves to the end
  await page.getByTestId('btn-stop').click();
  await page.getByTestId('status-cb').click(); // Ivan: Callback
  await page.getByTestId('cb-none').click();

  await pasteList(page, head + '+2\tFreight\tBulgaria\tBalkan Freight Group\tHead of Procurement\tElena Petrova\t0884127730\t02 555 0100\telena@example.com\n0\tRetail\tBulgaria\tShop Ltd\tOwner\tIvan Ivanov\t0884127731\t\t\n0\tIT\tBulgaria\tNew Co\tCEO\tNew Person\t0884 999 000\t\t');
  await expect(toastText(page)).toContainText('Added 1 lead, updated 1 already in the list, 1 already up to date.');
  expect(await rowNames(page)).toEqual(['Ivan Ivanov', 'Elena Petrova', 'New Person']);
  const elena = rows(page).nth(1);
  await expect(elena.getByTestId('lead-tz')).toHaveText('+2');
  await expect(elena.getByTestId('lead-industry')).toHaveText('Freight');
  await expect(elena.getByTestId('lead-company')).toHaveText('Balkan Freight Group');
  await expect(elena.getByTestId('lead-title')).toHaveText('Head of Procurement');
  await expect(elena.getByTestId('lead-work')).toHaveText('02 555 0100');
  await expect(elena.getByTestId('lead-email')).toHaveText('elena@example.com');
  // Progress is untouched.
  await expect(elena.getByTestId('lead-status')).toHaveText('No Answer, retry queued');
  await expect(elena.getByTestId('lead-calls')).toHaveText('1');
  await expect(elena.locator('td.notes')).toHaveText('Asked for prices');
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Callback');
  await expect(page.getByTestId('list-count')).toHaveText('3 leads');

  // The CRM has a new mobile for Elena: the list gets it, and the next call goes to the new number.
  await pasteList(page, head + '+2\tFreight\tBulgaria\tBalkan Freight Group\tHead of Procurement\tElena Petrova\t0884 555 777\t02 555 0100\telena@example.com');
  await expect(toastText(page)).toContainText('Added 0 leads, updated 1 already in the list.');
  await expect(rows(page).nth(1).getByTestId('lead-mobile')).toHaveText('+359884555777');
  await expect(rows(page).nth(1).getByTestId('lead-status')).toHaveText('No Answer, retry queued');
  await expect(page.getByTestId('list-count')).toHaveText('3 leads');
  await rows(page).nth(1).getByTestId('row-call').click();
  expect((await a.dialed()).at(-1)).toBe('tel:+359884555777');
});

test('Callback asks when, shows the time, and the lead is dialed first once it is due', async () => {
  const { page } = a;
  await pasteList(page);
  await key(page, 'p');
  await key(page, '5'); // Callback: asks when
  await expect(page.getByTestId('callback-modal')).toContainText('Call Elena Petrova back when?');
  await expect(page.locator('.cbQuick button')).toHaveText(['In 30 minutes', 'In 1 hour', 'In 2 hours', 'Later today 16:00', 'Tomorrow 10:00']);
  await page.keyboard.press('Escape'); // changed my mind: nothing is saved
  await expect(currentName(page)).toHaveText('Elena Petrova');
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Calling');

  await page.getByTestId('status-cb').click();
  // The rep picks the day and types the time. A time that is not a time cannot be saved.
  await page.getByTestId('cb-tomorrow').click();
  await page.getByTestId('cb-time').fill('25:99');
  await expect(page.getByTestId('cb-save')).toBeDisabled();
  await page.getByTestId('cb-time').fill('10');
  await expect(page.getByTestId('cb-preview')).toContainText('10:00');
  await page.getByTestId('cb-time').press('Enter'); // Enter saves
  await expect(toastText(page)).toContainText('Elena Petrova: Callback (call back 20');
  await expect(currentName(page)).toHaveText('Marko Jovanovski'); // auto-next carries on
  await expect(rows(page).nth(0).getByTestId('lead-status')).toContainText(/^Callback 20\d\d-\d\d-\d\d 10:00$/);
  await expect(page.getByTestId('due-chip')).toHaveCount(0);

  // Marko asks to be called back "a minute ago", so his callback is due at once.
  await key(page, 'p'); // pause first, so the next dial does not start when the result is saved
  await key(page, '5');
  const past = await page.evaluate(() => {
    const d = new Date(Date.now() - 60_000);
    const p = (n: number) => String(n).padStart(2, '0');
    return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
  });
  await page.getByTestId('cb-date').fill(past.date);
  await page.getByTestId('cb-time').fill(past.time);
  await page.getByTestId('cb-save').click();
  await expect(rows(page).nth(1).getByTestId('lead-status')).toHaveText('Callback due now');
  await expect(page.getByTestId('due-chip')).toHaveText('1 due now');
  await page.getByTestId('due-chip').click();
  expect(await rowNames(page)).toEqual(['Marko Jovanovski']);
  await filterBy(page, 'filter', 'all');

  // Resume: the due callback is dialed before the Queued leads.
  await expect(page.getByTestId('next-up')).toHaveText('Marko Jovanovski');
  await page.getByTestId('btn-start').click();
  await expect(currentName(page)).toHaveText('Marko Jovanovski');
  await expect(page.getByTestId('cb-tag')).toBeVisible();
  await expect(page.getByTestId('attempt')).toHaveText('2nd attempt');
  await key(page, '2'); // Pitched: the callback is done
  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Ana Kovač');
  await expect(rows(page).nth(1).getByTestId('lead-status')).toHaveText('Pitched');
  await expect(page.getByTestId('due-chip')).toHaveCount(0);
  expect(await a.dialed()).toEqual([NUMBERS.elena, NUMBERS.marko, NUMBERS.marko, NUMBERS.ana]);

  // The agreed time can be changed in Edit.
  await rows(page).nth(0).getByTestId('row-edit').click();
  await expect(page.getByTestId('edit-cbtime')).toHaveValue('10:00');
  await page.getByTestId('edit-cbtime').fill('15:30');
  await page.getByTestId('edit-save').click();
  await expect(rows(page).nth(0).getByTestId('lead-status')).toContainText('15:30');
});

test('Pitched asks for a follow-up time; a pitched lead that does not answer stays Pitched', async () => {
  const { page } = a;
  await pasteList(page);
  await key(page, 'p');
  await key(page, 'p'); // pause: tag without dialing the next lead
  await key(page, '2');
  await expect(page.getByTestId('callback-modal')).toContainText('Pitched. Follow up with Elena Petrova when?');
  await expect(page.getByTestId('cb-none')).toHaveText('No follow-up');
  await expect(page.getByTestId('cb-time')).toHaveValue('10:00'); // a follow-up defaults to tomorrow morning
  await expect(page.locator('.cbQuick button')).toHaveText(['Tomorrow 10:00', 'In 3 days', 'Next week', 'In 2 weeks', 'In 1 month']);
  const past = await page.evaluate(() => {
    const d = new Date(Date.now() - 60_000);
    const p = (n: number) => String(n).padStart(2, '0');
    return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
  });
  await page.getByTestId('cb-date').fill(past.date);
  await page.getByTestId('cb-time').fill(past.time);
  await page.getByTestId('cb-save').click();
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Pitched, follow-up due now');
  await expect(page.getByTestId('due-chip')).toHaveText('1 due now');

  // Resume: the follow-up is dialed first. No answer: the lead stays Pitched and the app asks for a new time.
  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Elena Petrova');
  await expect(page.getByTestId('cb-tag')).toHaveText('Scheduled follow-up');
  await key(page, '1');
  await expect(page.getByTestId('callback-modal')).toContainText('No Answer. Follow up with Elena Petrova again when?');
  await expect(page.getByTestId('callback-modal')).toContainText('The lead stays Pitched');
  await page.getByTestId('cb-3days').click();
  await page.getByTestId('cb-save').click();
  await expect(toastText(page)).toContainText('Elena Petrova: No Answer (still Pitched, follow-up moved to 20');
  await expect(currentName(page)).toHaveText('Marko Jovanovski');
  await expect(rows(page).nth(0).locator('.nm')).toHaveText('Elena Petrova'); // not moved to the end
  await expect(rows(page).nth(0).getByTestId('lead-status')).toContainText(/^Pitched, follow-up 20\d\d-\d\d-\d\d 10:00$/);
  await expect(rows(page).nth(0).getByTestId('lead-calls')).toHaveText('2');
  await expect(page.getByTestId('due-chip')).toHaveCount(0);
  await expect(page.getByTestId('counter-pitched').locator('b')).toHaveText('1');
  await expect(page.getByTestId('counter-no-answer').locator('b')).toHaveText('1');

  // Voicemail on a pitched lead asks too. "No follow-up" keeps it Pitched without a new time.
  await page.getByTestId('btn-stop').click();
  await page.getByTestId('status-pi').click(); // Marko: Pitched
  await page.getByTestId('cb-none').click();
  await rows(page).nth(1).getByTestId('row-call').click();
  await key(page, '3');
  await expect(page.getByTestId('callback-modal')).toContainText('Voicemail. Follow up with Marko Jovanovski again when?');
  await page.getByTestId('cb-none').click();
  await expect(toastText(page)).toContainText('Marko Jovanovski: Voicemail (still Pitched, no follow-up set)');
  await expect(rows(page).nth(1).getByTestId('lead-status')).toHaveText('Pitched');
  // An ordinary lead is not asked: Voicemail just goes to the end for another call.
  await rows(page).nth(2).getByTestId('row-call').click();
  await key(page, '3');
  await expect(page.getByTestId('callback-modal')).toHaveCount(0);
  await expect(toastText(page)).toContainText('Ana Kovač: Voicemail (will retry at the end)');
});

test('calling hours: leads outside their own hours are skipped, shown, and can still be called by hand', async () => {
  const { page } = a;
  // A window of two hours around now, so the test works at any time of day: +0 is inside it, +6 and -6 are not.
  const win = await page.evaluate(() => {
    const p = (n: number) => String(n).padStart(2, '0');
    const f = (d: Date) => `${p(d.getHours())}:${p(d.getMinutes())}`;
    return { from: f(new Date(Date.now() - 3600_000)), to: f(new Date(Date.now() + 3600_000)) };
  });
  await pasteList(page, 'Timezone vs Skopje\tCountry\tName\tMobile\n+6\tBulgaria\tFar East\t0884127730\n0\tBulgaria\tNear By\t0884127731\n-6\tBulgaria\tFar West\t0884127732');
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('nav-set_calling').click();
  await page.getByTestId('set-hours').check();
  await page.getByTestId('set-hours-from').fill(win.from);
  await page.getByTestId('set-hours-to').fill(win.to);
  await page.getByTestId('set-hours-weekend').uncheck();
  await page.getByTestId('settings-save').click();
  await page.locator('body').click({ position: { x: 5, y: 5 } });

  // The list shows each lead's local time and marks the two that are outside their hours.
  await expect(page.getByTestId('lead-clock')).toHaveCount(3);
  await expect(page.locator('td.tz.closed')).toHaveCount(2);
  await expect(page.getByTestId('next-up')).toHaveText('Near By');

  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Near By'); // the first lead in the list was skipped
  await key(page, '4'); // Not Interested
  await expect(page.getByTestId('current-card')).toHaveAttribute('data-state', 'hours');
  await expect(page.getByTestId('hours-text')).toContainText('2 leads are outside calling hours right now. The next one opens at');
  await expect(page.getByTestId('btn-start')).toHaveText('Start');
  expect(await a.dialed()).toEqual(['tel:+359884127731']);

  await filterBy(page, 'filter', 'closed');
  expect(await rowNames(page)).toEqual(['Far East', 'Far West']);
  await filterBy(page, 'filter', 'all');

  // Calling by hand warns first.
  await rows(page).nth(0).getByTestId('row-call').click();
  await expect(page.getByTestId('ask-dialog')).toContainText('outside the calling hours');
  await page.getByTestId('ask-cancel').click();
  expect(await a.dialed()).toHaveLength(1);
  await rows(page).nth(0).getByTestId('row-call').click();
  await page.getByTestId('ask-ok').click();
  await expect(currentName(page)).toHaveText('Far East');
  await expect(page.getByTestId('current-tz')).toContainText('there now'); // the call card shows the lead's local time
  expect(await a.dialed()).toEqual(['tel:+359884127731', 'tel:+359884127730']);

  // Switched off: everything is callable again.
  await key(page, '4');
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('nav-set_calling').click();
  await page.getByTestId('set-hours').uncheck();
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('next-up')).toHaveText('Far West');
  await expect(page.getByTestId('lead-clock')).toHaveCount(0);
});

test('sort by a column and work on one country: the dialer follows what the list shows', async () => {
  const { page } = a;
  await pasteList(page, [
    'Industry\tCountry\tCompany\tName\tMobile',
    'Logistics\tBulgaria\tBalkan Freight\tElena\t0884127730',
    'Retail\tGermany\tKaufhaus\tJonas\t+49 30 1234567',
    'Logistics\tGermany\tSpedition Nord\tAnja\t+49 30 1234568',
    'Retail\tBulgaria\tShop Ltd\tBoris\t0884127731',
  ].join('\n'));

  // Sort by name: A to Z, Z to A, then back to the list order.
  await page.getByTestId('sort-name').click();
  expect(await rowNames(page)).toEqual(['Anja', 'Boris', 'Elena', 'Jonas']);
  await expect(page.getByTestId('next-up')).toHaveText('Anja');
  await expect(page.getByTestId('view-bar')).toContainText('Calling order: Name');
  await page.getByTestId('sort-name').click();
  expect(await rowNames(page)).toEqual(['Jonas', 'Elena', 'Boris', 'Anja']);
  await page.getByTestId('sort-name').click();
  expect(await rowNames(page)).toEqual(['Elena', 'Jonas', 'Anja', 'Boris']);
  await expect(page.getByTestId('view-bar')).toHaveCount(0);

  // Work on Germany only, sorted by company.
  await expect(page.getByTestId('filter-country').locator('option')).toHaveText(['All countries', 'Bulgaria (2)', 'Germany (2)']);
  await filterBy(page, 'filter-country', 'Germany');
  await page.getByTestId('sort-company').click();
  expect(await rowNames(page)).toEqual(['Jonas', 'Anja']); // Kaufhaus, Spedition Nord
  await expect(page.getByTestId('view-bar')).toContainText('The dialer is working on Germany only.');

  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Jonas');
  await key(page, '4');
  await expect(currentName(page)).toHaveText('Anja');
  await key(page, '4');
  // Germany is done, the Bulgarian leads were not touched.
  await expect(page.getByTestId('current-card')).toHaveAttribute('data-state', 'selection-done');
  await expect(page.getByTestId('current-card')).toContainText('2 leads outside it are still to call');
  expect(await a.dialed()).toEqual(['tel:+49301234567', 'tel:+49301234568']);

  await page.getByTestId('clear-view').click();
  await expect(page.getByTestId('filter-country')).toHaveValue('');
  await expect(page.getByTestId('next-up')).toHaveText('Elena'); // still sorted by company: Balkan Freight is first
  await page.getByTestId('view-reset').click();
  expect(await rowNames(page)).toEqual(['Elena', 'Boris']); // the two removed German leads are hidden
  await expect(page.getByTestId('view-bar')).toHaveCount(0);
});
