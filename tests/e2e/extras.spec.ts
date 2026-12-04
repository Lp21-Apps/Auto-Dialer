import { expect, test } from '@playwright/test';
import { currentName, key, launch, newProfile, pasteList, rowNames, rows, toastText, type Launched, filterBy } from './harness';

const TEAM = [
  'Industry\tCountry\tCompany\tJob Title\tName\tMobile\tEmail',
  'Logistics\tBulgaria\tBalkan Freight\tHead of Procurement\tElena Petrova\t0884127730\telena@example.com',
  'Logistics\tBulgaria\tBalkan Freight\tCEO\tIvan Ivanov\t0884127731\t',
  'Retail\tBulgaria\tShop Ltd\tOwner\tMaria Koleva\t0884127732\t',
].join('\n');

let a: Launched;
const errors: string[] = [];
test.beforeEach(async () => {
  a = await launch();
  errors.length = 0;
  a.page.on('pageerror', (e) => errors.push(String(e)));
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

test('call card: earlier calls, colleagues at the same company, and email templates', async () => {
  const { page } = a;
  await pasteList(page, TEAM);
  // An email template with the lead's details filled in.
  await listMenu('Email templates…');
  await page.getByTestId('emails-new').click();
  await page.getByTestId('emails-name').fill('Follow-up');
  await page.getByTestId('emails-subject').fill('For {company}');
  await page.getByTestId('emails-body').fill('Hi {first name},\nthanks for the call.');
  await page.getByTestId('emails-save').click();

  await key(page, 'p'); // Elena
  await expect(page.getByTestId('colleagues')).toContainText('Also at Balkan Freight (1)');
  await expect(page.getByTestId('colleagues')).toContainText('Ivan Ivanov, CEO');
  await expect(page.getByTestId('history')).toHaveCount(0);
  await page.getByTestId('email-template').click();
  await expect(toastText(page)).toContainText('Email to Elena Petrova opened.');
  const mail = 'mailto:elena@example.com?subject=For%20Balkan%20Freight&body=Hi%20Elena%2C%0Athanks%20for%20the%20call.';
  expect(await a.dialed()).toEqual(['tel:+359884127730', mail]);

  await page.getByTestId('notes').fill('Gatekeeper answered');
  await page.keyboard.press('Alt+1'); // No Answer
  await expect(currentName(page)).toHaveText('Ivan Ivanov');
  await expect(page.getByTestId('colleagues')).toContainText('Elena Petrova'); // and her result so far
  await expect(page.getByTestId('colleagues')).toContainText('No Answer, retry queued');
  await expect(page.getByTestId('email-template')).toHaveCount(0); // Ivan has no email address
  await page.getByTestId('btn-stop').click();
  await key(page, '4'); // Ivan: Not Interested

  // Elena again: her earlier call is on the card, and Pitched can open the follow-up email by itself.
  await rows(page).filter({ hasText: 'Elena Petrova' }).getByTestId('row-call').click();
  await expect(page.getByTestId('history')).toContainText('Earlier calls (1)');
  await expect(page.getByTestId('history')).toContainText('No Answer');
  await expect(page.getByTestId('history')).toContainText('Gatekeeper answered');
  await key(page, '2');
  await page.getByTestId('cb-email').selectOption({ label: 'Follow-up' });
  await page.getByTestId('cb-none').click();
  await expect.poll(() => a.dialed()).toEqual(['tel:+359884127730', mail, 'tel:+359884127731', 'tel:+359884127730', mail]);
  await expect(rows(page).filter({ hasText: 'Elena Petrova' }).getByTestId('lead-status')).toHaveText('Pitched');
  // Only a plain address can be mailed.
  const bad = await page.evaluate(() => window.api.openEmail('a@b.com?bcc=evil@example.com', 's', 'b').then(() => '', (e) => String(e)));
  expect(bad).toContain('not an email address');
});

test('snooze puts a lead aside until a chosen day without logging a call', async () => {
  const { page } = a;
  await pasteList(page, TEAM);
  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Elena Petrova');
  await key(page, 'z');
  await expect(page.getByTestId('snooze-modal')).toContainText('Snooze Elena Petrova');
  await page.getByTestId('snooze-3').click();
  await expect(toastText(page)).toContainText('Elena Petrova snoozed until 20');
  await expect(currentName(page)).toHaveText('Ivan Ivanov'); // the session moved on
  expect(await rowNames(page)).toEqual(['Ivan Ivanov', 'Maria Koleva']);
  await expect(page.getByTestId('list-count')).toHaveText('2 leads, 1 on hold');
  await expect(page.getByTestId('counter-calls-made').locator('b')).toHaveText('0'); // no call was logged
  await filterBy(page, 'filter', 'hold');
  await expect(rows(page).nth(0).getByTestId('lead-status')).toContainText('Queued, on hold until 20');
  // Bringing it back early: set the status in Edit.
  await filterBy(page, 'filter', 'all');
  expect(await a.dialed()).toEqual(['tel:+359884127730', 'tel:+359884127731']);
});

test('do-not-call list: filled by Not Interested, blocks imports and dialing in every list, and can be edited', async () => {
  const { page } = a;
  await pasteList(page, TEAM);
  await key(page, 'p');
  await key(page, '4'); // Elena: Not Interested -> on the list
  await page.getByTestId('btn-stop').click();
  await page.getByTestId('btn-skip').click();

  await listMenu('Do-not-call list…');
  await expect(page.getByTestId('dnc-count')).toHaveText('1 number on the list');
  await expect(page.getByTestId('dnc-rows')).toContainText('+359884127730');
  await expect(page.getByTestId('dnc-rows')).toContainText('Not Interested');
  // Block Maria's number by hand.
  await page.getByTestId('dnc-number').fill('0884127732');
  await page.getByTestId('dnc-name').fill('Asked by email');
  await page.getByTestId('dnc-add').click();
  await expect(toastText(page)).toContainText('That does not look like a phone number'); // no country code and no default country
  await page.getByTestId('dnc-number').fill('+359 88 412 7732');
  await page.getByTestId('dnc-add').click();
  await expect(page.getByTestId('dnc-count')).toHaveText('2 numbers on the list');
  await page.keyboard.press('Escape');

  // Maria is still Queued here, but she is marked and the session will not dial her.
  await expect(rows(page).filter({ hasText: 'Maria Koleva' }).getByTestId('lead-status')).toHaveText('Do not call');
  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Ivan Ivanov');
  await key(page, '2');
  await page.getByTestId('cb-none').click();
  await expect(page.getByTestId('btn-start')).toHaveText('Start'); // nothing left: Maria was skipped
  expect((await a.dialed()).filter((u) => u.includes('127732'))).toEqual([]);
  // Calling her by hand warns first.
  await rows(page).filter({ hasText: 'Maria Koleva' }).getByTestId('row-call').click();
  await expect(page.getByTestId('ask-dialog')).toContainText('is on the do-not-call list');
  await page.getByTestId('ask-cancel').click();

  // A new list: the blocked numbers are left out of an import and cannot be added by hand.
  await newList('Second campaign');
  await pasteList(page, 'Name\tCountry\tMobile\nElena Petrova\tBulgaria\t0884127730\nNew Person\tBulgaria\t0884 999 000');
  await expect(toastText(page)).toContainText('Added 1 lead, 1 on the do-not-call list.');
  expect(await rowNames(page)).toEqual(['New Person']);
  await page.getByTestId('btn-add').click();
  await page.getByTestId('btn-add-lead').click();
  const form = page.getByTestId('add-form');
  await form.getByPlaceholder('Mobile', { exact: true }).fill('+359884127732');
  await form.getByPlaceholder('Mobile', { exact: true }).press('Enter');
  await expect(toastText(page)).toContainText('is on the do-not-call list, so it was not added');
  await form.getByPlaceholder('Mobile', { exact: true }).fill('');

  // Taken off the list, the number can be imported again.
  await listMenu('Do-not-call list…');
  await page.getByTestId('dnc-search').fill('127730');
  await page.getByTestId('dnc-remove').click();
  await expect(page.getByTestId('dnc-count')).toHaveText('1 number on the list');
  await page.keyboard.press('Escape');
  await page.getByTestId('btn-add').click();
  await page.getByTestId('btn-paste').click();
  await page.getByTestId('paste-text').fill('Name\tCountry\tMobile\nElena Petrova\tBulgaria\t0884127730');
  await page.getByTestId('import-go').click();
  await page.getByTestId('ask-cancel').click(); // she is also in the first list: import her here too
  expect(await rowNames(page)).toEqual(['New Person', 'Elena Petrova']);
});

test('importing someone who is already in another list asks first', async () => {
  const { page } = a;
  await pasteList(page, TEAM);
  await key(page, 'p');
  await key(page, '2');
  await page.getByTestId('cb-none').click(); // Elena: Pitched
  await page.getByTestId('btn-stop').click();
  await page.getByTestId('btn-skip').click();
  await newList('Follow-ups');
  await page.getByTestId('btn-add').click();
  await page.getByTestId('btn-paste').click();
  await page.getByTestId('paste-text').fill('Name\tCountry\tMobile\nElena Petrova\tBulgaria\t0884127730\nBrand New\tBulgaria\t0884 999 111');
  await page.getByTestId('import-go').click();
  await expect(page.getByTestId('ask-dialog')).toContainText('1 of these lead is already in another list: Elena Petrova (Pitched in "My call list")');
  await page.getByTestId('ask-ok').click(); // Leave it out
  await expect(toastText(page)).toContainText('Added 1 lead, 1 already in another list.');
  expect(await rowNames(page)).toEqual(['Brand New']);
});

test('undo for big changes: reset statuses, remove all leads, delete the list', async () => {
  const { page } = a;
  await pasteList(page, TEAM);
  await key(page, 'p');
  await page.getByTestId('notes').fill('Wants a demo');
  await page.keyboard.press('Alt+1'); // Elena: No Answer (moves to the end)
  await page.getByTestId('btn-stop').click();
  await key(page, '3'); // Ivan: Voicemail
  const before = async () => ({ names: await rowNames(page), status: await page.getByTestId('lead-status').allTextContents(), calls: await page.getByTestId('lead-calls').allTextContents() });
  const state = await before();
  expect(state.status).toEqual(['Queued', 'No Answer, retry queued', 'Voicemail, retry queued']);

  await listMenu('Reset all statuses to Queued');
  await page.getByTestId('ask-ok').click();
  await expect(page.getByTestId('lead-status')).toHaveText(['Queued', 'Queued', 'Queued']);
  await expect(page.getByTestId('bulk-undo')).toContainText('All statuses in "My call list" were reset.');
  await page.getByTestId('bulk-undo-btn').click();
  await expect(toastText(page)).toContainText('Brought back.');
  expect(await before()).toEqual(state);
  await expect(page.getByTestId('counter-calls-made').locator('b')).toHaveText('2'); // the call history is back too
  await expect(page.getByTestId('bulk-undo')).toHaveCount(0);

  await listMenu('Remove all leads');
  await page.getByTestId('ask-ok').click();
  await expect(page.getByTestId('empty-state')).toBeVisible();
  await page.getByTestId('bulk-undo-btn').click();
  expect(await before()).toEqual(state);

  await newList('Scratch');
  await page.getByTestId('list-select').selectOption({ label: 'My call list (3)' });
  await listMenu('Delete this list');
  await page.getByTestId('ask-ok').click();
  await expect(page.getByTestId('list-title')).toContainText('Scratch');
  await expect(page.getByTestId('bulk-undo')).toContainText('The list "My call list" was deleted.');
  await page.getByTestId('bulk-undo-btn').click();
  await expect(page.getByTestId('list-title')).toContainText('My call list');
  expect(await before()).toEqual(state);
});

test('smart order: the leads most likely to pick up at this hour are called first', async () => {
  const profile = newProfile();
  await a.close();
  a = await launch(profile);
  let { page } = a;
  await pasteList(page, 'Name\tCountry\tMobile\nBoris\tBulgaria\t0884127730\nGreta\tGermany\t+49 30 1234567\nBogdan\tBulgaria\t0884127731\nGunther\tGermany\t+49 30 1234568');
  // Past results at this hour of the day: Germany picks up, Bulgaria does not.
  await page.evaluate(async () => {
    const list = (await window.api.boot()).activeListId;
    const leads = (await window.api.loadList(list)).leads;
    const by = (c: string) => leads.find((l) => l.country === c)!;
    const now = Date.now();
    const recs = [];
    for (let i = 0; i < 20; i++) {
      recs.push({ id: 'g' + i, leadId: by('Germany').id, listId: list, startedAt: now - i * 86400000, endedAt: now - i * 86400000, durationSec: 60, status: i < 17 ? 'Pitched' : 'No Answer', note: '', source: 'uri' });
      recs.push({ id: 'b' + i, leadId: by('Bulgaria').id, listId: list, startedAt: now - i * 86400000, endedAt: now - i * 86400000, durationSec: 5, status: i < 2 ? 'Pitched' : 'No Answer', note: '', source: 'uri' });
    }
    await window.api.addRecords(recs as never);
  });
  await a.close();
  a = await launch(profile);
  page = a.page;
  a.page.on('pageerror', (e) => errors.push(String(e)));
  await expect(page.getByTestId('next-up')).toHaveText('Boris'); // off by default: list order
  await page.getByTestId('btn-settings').click();
  await page.getByTestId('nav-set_calling').click();
  await expect(page.getByTestId('smart-info')).toContainText('40 so far');
  await page.getByTestId('set-smart').check();
  await page.getByTestId('settings-save').click();
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await expect(page.getByTestId('next-up')).toHaveText('Greta');
  await key(page, 'p');
  const order: string[] = [];
  for (let i = 0; i < 4; i++) {
    order.push((await currentName(page).textContent()) || '');
    await key(page, '4');
    if (i < 3) await expect(currentName(page)).not.toHaveText(order[i]);
  }
  expect(order).toEqual(['Greta', 'Gunther', 'Boris', 'Bogdan']);
});
