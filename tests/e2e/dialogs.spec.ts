import { expect, test, type Page } from '@playwright/test';
import { currentName, key, launch, newProfile, pasteList, rows } from './harness';

const LIST = [
  'Name\tCompany\tJob Title\tCountry\tMobile\tEmail',
  'Elena Petrova\tBalkan Freight\tHead of Procurement\tBulgaria\t0884127730\telena@example.com',
  'Ivan Ivanov\tBalkan Freight\tCEO\tBulgaria\t0884127731\tivan@acme.mk?bcc=boss%40other.com',
].join('\n');

const backdrop = (page: Page) => page.locator('.modalBack').first();

test('dialogs ask before typed input is thrown away, and the own reason box keeps the question open', async () => {
  const a = await launch(newProfile(), { AUTO_DIALER_TEST_SETTINGS: '{"retrySpread":false,"askReason":true,"mobileFirst":false,"sheetAutoPullMin":0,"sheetAutoSend":false}' });
  const { page } = a;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    await pasteList(page, LIST);

    // Edit lead, untouched: one Esc closes it at once, as before.
    await rows(page).filter({ hasText: 'Elena Petrova' }).getByTestId('row-edit').click();
    await expect(page.getByTestId('edit-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('edit-modal')).toHaveCount(0);
    await expect(page.getByTestId('ask-dialog')).toHaveCount(0);

    // With a change: Esc asks. Keeping it leaves the dialog and the text as they were.
    await rows(page).filter({ hasText: 'Elena Petrova' }).getByTestId('row-edit').click();
    await page.locator('#e_title').fill('Head of Buying');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ask-dialog')).toContainText('Discard your changes?');
    await page.getByTestId('ask-cancel').click();
    await expect(page.getByTestId('ask-dialog')).toHaveCount(0);
    await expect(page.getByTestId('edit-modal')).toBeVisible();
    await expect(page.locator('#e_title')).toHaveValue('Head of Buying');
    // Esc by mistake while typing, then Enter as if for a new line: the question has the cursor on Keep editing,
    // so nothing is thrown away and nothing is typed behind it.
    await page.locator('#e_title').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ask-cancel')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('ask-dialog')).toHaveCount(0);
    await expect(page.getByTestId('edit-modal')).toBeVisible();
    await expect(page.locator('#e_title')).toHaveValue('Head of Buying');
    // A click beside the dialog does nothing now.
    await backdrop(page).click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('edit-modal')).toBeVisible();
    await expect(page.getByTestId('ask-dialog')).toHaveCount(0);
    // The cross asks too; Discard closes without saving.
    await page.getByTestId('edit-modal').getByTestId('modal-close').click();
    await expect(page.getByTestId('ask-dialog')).toContainText('Discard your changes?');
    await page.getByTestId('ask-ok').click();
    await expect(page.getByTestId('edit-modal')).toHaveCount(0);
    await rows(page).filter({ hasText: 'Elena Petrova' }).getByTestId('row-edit').click();
    await expect(page.locator('#e_title')).toHaveValue('Head of Procurement');
    // Untouched, a click beside it still closes it.
    await backdrop(page).click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId('edit-modal')).toHaveCount(0);

    // A pasted list: Esc asks before it is lost.
    await page.getByTestId('btn-add').click();
    await page.getByTestId('btn-paste').click();
    await page.getByTestId('paste-text').fill('Ana Kovač\t091 555 0101');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ask-dialog')).toContainText('Discard your changes?');
    await page.keyboard.press('Escape'); // the question's own Esc keeps the dialog
    await expect(page.getByTestId('import-modal')).toBeVisible();
    await expect(page.getByTestId('paste-text')).toHaveValue('Ana Kovač\t091 555 0101');
    await page.getByTestId('import-modal').getByRole('button', { name: 'Cancel' }).click(); // Cancel is a deliberate choice: no question
    await expect(page.getByTestId('import-modal')).toHaveCount(0);

    // Settings: Esc in the search box clears it and Settings stays open. A changed setting asks before closing.
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('settings-find').fill('goal');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-find')).toHaveValue('');
    await expect(page.getByTestId('settings-modal')).toBeVisible();
    await page.keyboard.press('Escape'); // nothing changed: closes at once
    await expect(page.getByTestId('settings-modal')).toHaveCount(0);
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('set-rep').fill('Filip');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ask-dialog')).toContainText('Discard your changes?');
    await page.getByTestId('ask-ok').click();
    await expect(page.getByTestId('settings-modal')).toHaveCount(0);

    // Objection answers: a typed answer is not lost to a stray Esc.
    await page.getByTestId('list-options').click();
    await page.getByTestId('open-objections').click();
    await page.getByTestId('obj-new').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ask-dialog')).toBeVisible();
    await page.getByTestId('ask-ok').click();
    await expect(page.getByTestId('objections-modal')).toHaveCount(0);

    // Not Interested, own reason: Esc with text clears it and keeps the question; a second Esc closes it.
    await rows(page).filter({ hasText: 'Ivan Ivanov' }).getByTestId('row-call').click();
    await expect(currentName(page)).toHaveText('Ivan Ivanov');
    await key(page, '4');
    await page.keyboard.press('6');
    await expect(page.getByTestId('reason-own')).toBeFocused();
    await page.keyboard.type('Has a contrct');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('reason-modal')).toBeVisible();
    await expect(page.getByTestId('reason-own')).toHaveValue('');
    await expect(page.getByTestId('reason-1')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('reason-modal')).toHaveCount(0);
    await expect(currentName(page)).toHaveText('Ivan Ivanov'); // the call is still open, nothing saved

    // An email cell that is not a plain address is shown as text, not as a button that opens an email.
    await expect(page.getByTestId('current-email')).toHaveText('ivan@acme.mk?bcc=boss%40other.com');
    await expect(page.getByTestId('current-email').getByRole('button')).toHaveCount(0);
    await expect(page.getByTestId('email-claude')).toHaveCount(0);

    // Help names key 6.
    await page.getByTestId('btn-help-menu').click();
    await page.getByTestId('btn-help').click();
    await expect(page.getByTestId('help-modal')).toContainText('keys 1 to 5, 6 to write your own, Enter for none');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('help-modal')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await a.close();
  }
});
