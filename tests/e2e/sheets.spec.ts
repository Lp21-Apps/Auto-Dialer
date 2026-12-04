import { expect, test } from '@playwright/test';
import { FakeSheet } from '../helpers/fakeSheet';
import { currentName, key, launch, rowNames, rows, toastText } from './harness';

const HEADER = ['Timezone vs Skopje', 'Industry', 'Country', 'Company', 'Job Title', 'Name', 'Mobile', 'Work Number', 'Email', 'LinkedIn', 'Notes', 'Status / comment', 'Next Call', 'Call 1', 'Call 2', 'Call 3', 'Call 4', 'Call 5'];
const line = (name: string, mobile: string, extra: Record<string, string> = {}) =>
  HEADER.map((h) => (h === 'Name' ? name : h === 'Mobile' ? mobile : h === 'Country' ? 'Bulgaria' : h === 'Company' ? name + ' Ltd' : extra[h] || ''));
const col = (name: string) => HEADER.indexOf(name);

test('Google Sheets: connect, get leads, send results back, and send each result as it is tapped', async () => {
  const sheet = new FakeSheet([
    HEADER,
    line('Elena Petrova', '0884 127 730', { Industry: 'Logistics', Notes: 'Met at the expo', 'Status / comment': 'Warm lead' }),
    line('Ivan Ivanov', '0884 127 731', { Industry: 'Retail' }),
    line('Maria Koleva', '0884 127 732', { 'Status / comment': 'No Answer - try the CEO', 'Call 1': '11/30/2026' }),
  ]);
  const url = await sheet.listen();
  const a = await launch();
  const { page } = a;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    // Not set up yet: the menu takes you to the setup.
    await page.getByTestId('btn-add').click();
    await page.getByTestId('sheet-pull').click();
    await expect(page.getByTestId('sheets-modal')).toBeVisible();

    // 1. Copy the script (it carries a private key) and "paste it into the sheet".
    await page.getByTestId('sheets-copy').click();
    await expect(toastText(page)).toContainText('Script copied');
    sheet.script = await a.app.evaluate(({ clipboard }) => clipboard.readText());
    expect(sheet.script).toContain('var KEY = "');
    expect(sheet.call({ action: 'read', key: 'guess' })).toEqual({ ok: false, error: 'Wrong key' });

    // 2. A wrong address is refused, the right one connects.
    await page.getByTestId('sheets-url').fill('https://example.com/not-a-script');
    await page.getByTestId('sheets-test').click();
    await expect(toastText(page)).toContainText('not a Google Apps Script web app address');
    await page.getByTestId('sheets-url').fill(url);
    await page.getByTestId('sheets-tab').fill('Wrong tab');
    await page.getByTestId('sheets-test').click();
    await expect(page.getByTestId('sheets-result')).toContainText('There is no tab named "Wrong tab"');
    await page.getByTestId('sheets-tab').fill('');
    await page.getByTestId('sheets-test').click();
    await expect(page.getByTestId('sheets-result')).toHaveText('Connected to "Team CRM", tab "Leads": 3 rows.');
    await page.getByTestId('sheets-save').click();

    // 3. Get the leads.
    await page.getByTestId('btn-add').click();
    await page.getByTestId('sheet-pull').click();
    await expect(page.getByTestId('import-modal')).toContainText('Import Google Sheet "Team CRM"');
    await expect(page.getByTestId('import-count')).toContainText('3 rows found');
    await page.getByTestId('import-go').click();
    expect(await rowNames(page)).toEqual(['Elena Petrova', 'Ivan Ivanov', 'Maria Koleva']);
    await expect(page.getByTestId('lead-status')).toHaveText(['Queued', 'Queued', 'No Answer, retry queued']); // read from "No Answer - try the CEO"
    await expect(page.getByTestId('lead-calls')).toHaveText(['', '', '1']);

    // 4. Make calls, then send the results.
    await key(page, 'p');
    await page.getByTestId('notes').fill('Wants a demo');
    await page.keyboard.press('Alt+4'); // Elena: Not Interested
    await expect(currentName(page)).toHaveText('Ivan Ivanov');
    await page.getByTestId('btn-stop').click();
    await key(page, '5'); // Ivan: Callback tomorrow 10:00
    await page.getByTestId('cb-tomorrow').click();
    await page.getByTestId('cb-save').click();

    const today = await page.evaluate(() => { const d = new Date(); return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`; });
    const tomorrow = await page.evaluate(() => { const d = new Date(Date.now() + 86400000); return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`; });
    await page.getByTestId('btn-export').click();
    await page.getByTestId('sheet-push').click();
    await expect(toastText(page)).toContainText('Sent results for 3 leads to the sheet.'); // two with new results, and Maria's row gets its color
    expect(sheet.grid[1][col('Status / comment')]).toBe('Not Interested - Warm lead'); // the typed comment is kept
    expect(sheet.grid[1][col('Notes')]).toBe('Met at the expo | Wants a demo');
    expect(sheet.grid[1][col('Call 1')]).toBe(today);
    expect([sheet.grid[2][col('Status / comment')], sheet.grid[2][col('Next Call')], sheet.grid[2][col('Call 1')]]).toEqual(['Callback', `${tomorrow} 10:00`, today]);
    expect(sheet.grid[3][col('Status / comment')]).toBe('No Answer - try the CEO'); // Maria was not called from the dialer: untouched
    expect(sheet.grid[3][col('Call 1')]).toBe('11/30/2026');
    expect(sheet.grid[1][col('Mobile')]).toBe('0884 127 730'); // contact details are never written
    // The rows are painted in the color of the result: Not Interested red, Callback yellow, No Answer orange. The header is not.
    expect([sheet.colors[0], sheet.colors[1], sheet.colors[2], sheet.colors[3]]).toEqual([undefined, '#ea4335', '#fbbc04', '#ff9900']);

    // Sending again changes nothing.
    await page.getByTestId('btn-export').click();
    await page.getByTestId('sheet-push').click();
    await expect(toastText(page)).toContainText('The sheet is already up to date.');

    // 5. Someone changes a number in the sheet and adds a person: getting leads again updates and adds.
    sheet.grid[2][col('Mobile')] = '0884 555 777';
    sheet.grid.push(line('New Person', '0884 999 000'));
    await page.getByTestId('btn-add').click();
    await page.getByTestId('sheet-pull').click();
    await page.getByTestId('import-go').click();
    await expect(toastText(page)).toContainText('Added 1 lead, updated 1 already in the list');
    await expect(rows(page).filter({ hasText: 'Ivan Ivanov' }).getByTestId('lead-mobile')).toHaveText('+359884555777');

    // 6. Send each result by itself.
    await page.getByTestId('btn-export').click();
    await page.getByTestId('sheet-setup').click();
    await expect(page.getByTestId('sheets-newkey')).toBeVisible(); // the key is kept, not shown again
    await page.getByTestId('sheets-auto').check();
    await page.getByTestId('sheets-save').click();
    await rows(page).filter({ hasText: 'Maria Koleva' }).getByTestId('row-call').click();
    await key(page, '6'); // Wrong Number
    await expect.poll(() => sheet.grid[3][col('Status / comment')], { timeout: 10_000 }).toBe('Wrong Number - try the CEO');
    expect([sheet.grid[3][col('Call 1')], sheet.grid[3][col('Call 2')]]).toEqual(['11/30/2026', today]);
    expect(sheet.colors[3]).toBe('#999999'); // Wrong Number: grey

    // A row that moved in the sheet is found again before writing.
    sheet.grid.splice(1, 0, line('Inserted Above', '0884 000 111'));
    sheet.colors.splice(1, 0, '');
    await rows(page).filter({ hasText: 'New Person' }).getByTestId('row-call').click();
    await key(page, '1'); // No Answer
    await expect.poll(() => sheet.grid[5][col('Status / comment')], { timeout: 10_000 }).toBe('No Answer');
    expect(sheet.grid[5][col('Name')]).toBe('New Person');
    expect(sheet.grid[1][col('Status / comment')]).toBe(''); // the inserted row was not written to
    // 7. The automatic check: a person added in the sheet arrives without pressing "Get leads".
    sheet.grid.push(line('Auto Arrived', '0884 777 000'));
    await page.getByTestId('btn-export').click();
    await page.getByTestId('sheet-setup').click();
    await page.getByTestId('sheets-autopull').selectOption('15');
    await page.getByTestId('sheets-save').click();
    expect(await rowNames(page)).not.toContain('Auto Arrived');
    await page.evaluate(() => (document.querySelector('[data-testid=btn-export]') as HTMLElement).click());
    await page.getByTestId('sheet-setup').click();
    await page.getByTestId('sheets-pullnow').click(); // waits while this dialog is open
    await page.getByTestId('sheets-save').click();
    await page.getByTestId('btn-export').click();
    await page.getByTestId('sheet-setup').click();
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    expect(errors).toEqual([]);
  } finally {
    await a.close();
    await sheet.close();
  }
});
