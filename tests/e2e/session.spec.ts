import { expect, test } from '@playwright/test';
import { currentName, key, launch, NUMBERS, pasteList, rowNames, rows, toastText, type Launched } from './harness';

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
  await expect(page.locator('td.mob')).toHaveText(['+359884127730', '+38970123456', '+385915550101', '+381645550199']);
  await expect(page.getByTestId('list-select')).toContainText('My call list (4)');
  await expect(card()).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('next-up')).toHaveText('Elena Petrova');
});

test('full session with keys only: auto-next, retry at the end, undo, list complete', async () => {
  const { page } = a;
  await pasteList(page);

  await key(page, 'p'); // Start
  await expect(currentName(page)).toHaveText('Elena Petrova');
  await expect(page.getByTestId('attempt')).toHaveText('1st attempt');
  await expect(page.locator('tr.isCurrent .nm')).toHaveText('Elena Petrova');
  expect(await a.dialed()).toEqual([NUMBERS.elena]);

  // Notes typed in the box are saved with the status. Alt+number works while typing.
  await page.getByTestId('notes').fill('Wants agenda by email');
  await page.keyboard.press('Alt+2'); // Pitched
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

  // Ana: Voicemail, from the numpad (numpad digits count too)
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '3', code: 'Numpad3', bubbles: true })));
  await expect(currentName(page)).toHaveText('Stefan Nikolić');
  await key(page, '2'); // Stefan: Pitched, then the retry comes up
  await expect(currentName(page)).toHaveText('Marko Jovanovski');
  await expect(page.getByTestId('attempt')).toHaveText('2nd attempt');

  // Undo: Stefan is the current call again and auto-dial pauses.
  await key(page, 'u');
  await expect(currentName(page)).toHaveText('Stefan Nikolić');
  await expect(page.getByTestId('btn-start')).toHaveText('Resume');
  await expect(toastText(page)).toContainText('Undone. Auto-dial is paused');
  await expect(rows(page).nth(3).getByTestId('lead-status')).toHaveText('No Answer, retry queued');
  await key(page, '2'); // tag Stefan again, nothing dials while paused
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

  // 5 calls: 2 Pitched, 1 Voicemail, 2 No Answer; 4 of 4 done.
  await expect(counter('calls-made')).toHaveText('5');
  await expect(counter('pitched')).toHaveText('2');
  await expect(counter('voicemail')).toHaveText('1');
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
  await page.getByTestId('status-vm').click();
  await expect(card()).toHaveAttribute('data-state', 'ready');
  await expect(rows(page).nth(0).getByTestId('lead-status')).toHaveText('Voicemail');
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

test('test mode and sample leads: nothing is dialed', async () => {
  const { page } = a;
  await page.getByTestId('btn-sample').click();
  await expect(rows(page)).toHaveCount(6);
  await expect(page.getByTestId('test-mode-badge')).toBeVisible();
  await key(page, 'p');
  await expect(toastText(page)).toContainText('Test mode: would dial +359884127730');
  await key(page, '2');
  await expect(currentName(page)).toHaveText('Marko Jovanovski');
  expect(await a.dialed()).toEqual([]);
});

test('extra statuses, add lead, edit lead, search and filter', async () => {
  const { page } = a;
  await pasteList(page);
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('set-extra').check();
  await page.getByTestId('set-country').fill('North Macedonia');
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('status-buttons').locator('button')).toHaveCount(6);

  // Add lead row: Enter submits, the default country fills in the code.
  const form = page.getByTestId('add-form');
  await form.getByPlaceholder('Name').fill('Late Lead');
  await form.getByPlaceholder('Mobile').fill('071 222 333');
  await form.getByPlaceholder('Mobile').press('Enter');
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).nth(4).locator('td.mob')).toHaveText('+38971222333');
  // A duplicate number asks first.
  await form.getByPlaceholder('Mobile').fill('+389 71 222 333');
  await form.getByPlaceholder('Mobile').press('Enter');
  await expect(page.getByTestId('ask-dialog')).toContainText('already in this list');
  await page.getByTestId('ask-cancel').click();
  await expect(rows(page)).toHaveCount(5);
  await form.getByPlaceholder('Mobile').fill('');

  // Key 5 = Callback (an extra status)
  await rows(page).nth(4).getByTestId('row-call').click();
  await key(page, '5');
  await expect(rows(page).nth(4).getByTestId('lead-status')).toHaveText('Callback');
  await expect(page.getByTestId('counter-callback').locator('b')).toHaveText('1');

  // Edit by double-click: the number preview updates as you type.
  await rows(page).nth(1).locator('.nm').dblclick();
  await page.locator('#e_mobile').fill('070 999 888');
  await expect(page.getByTestId('edit-clean')).toHaveText('Will dial +38970999888');
  await page.locator('#e_name').fill('Marko J.');
  await page.getByTestId('edit-save').click();
  await expect(rows(page).nth(1).locator('.nm')).toHaveText('Marko J.');
  await expect(rows(page).nth(1).locator('td.mob')).toHaveText('+38970999888');

  await page.getByTestId('search').fill('adria');
  expect(await rowNames(page)).toEqual(['Ana Kovač']);
  await page.getByTestId('search').fill('');
  await page.getByTestId('filter').selectOption('Callback');
  expect(await rowNames(page)).toEqual(['Late Lead']);
  await page.getByTestId('filter').selectOption('open');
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
  await expect(page.getByTestId('status-buttons').locator('button')).toHaveCount(4);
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

  // Still there under its own filter, without a Call button. Edit can bring it back.
  await page.getByTestId('filter').selectOption('Not Interested');
  expect(await rowNames(page)).toEqual(['Elena Petrova']);
  await expect(rows(page).nth(0).getByTestId('row-call')).toHaveCount(0);
  await rows(page).nth(0).getByTestId('row-edit').click();
  await page.getByTestId('edit-status').selectOption('Queued');
  await page.getByTestId('edit-save').click();
  await page.getByTestId('filter').selectOption('all');
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Marko Jovanovski', 'Ana Kovač', 'Stefan Nikolić']);

  // Undo also brings a removed lead back.
  await rows(page).nth(2).getByTestId('row-call').click();
  await key(page, '4');
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Marko Jovanovski', 'Stefan Nikolić']);
  await key(page, 'u');
  await expect(currentName(page)).toHaveText('Ana Kovač');
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Marko Jovanovski', 'Ana Kovač', 'Stefan Nikolić']);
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
  await expect(rows(page).nth(0).locator('td.notes')).toHaveText('Asked for the price list | Decision in January');

  // A note for a lead that is not being called.
  await rows(page).nth(3).getByTestId('row-note').click();
  await page.getByTestId('ask-input').fill('Only reachable after 3 pm');
  await page.getByTestId('ask-ok').click();
  await expect(rows(page).nth(3).locator('td.notes')).toHaveText('Only reachable after 3 pm');
  await expect(rows(page).nth(3).getByTestId('lead-status')).toHaveText('Queued');
});
