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
    // The top bar shows, quietly, when the sheet was last reached.
    await expect(page.getByTestId('sheet-chip')).toHaveText(/^Sheet: (sent|read) \d\d:\d\d$/);
    await expect(page.getByTestId('sheet-chip')).not.toHaveClass(/err/);

    // 7. Check now: a person added in the sheet, and a changed number, arrive at once, with the dialog still open.
    sheet.grid.push(line('Auto Arrived', '0884 777 000'));
    await page.getByTestId('btn-export').click();
    await page.getByTestId('sheet-setup').click();
    await page.getByTestId('sheets-autopull').selectOption('0'); // Check now works even with Never
    expect(await rowNames(page)).not.toContain('Auto Arrived');
    await expect(page.getByTestId('sheets-list')).toContainText('go into the list');
    await expect(page.getByTestId('sheets-status')).toContainText(/Last read from the sheet at \d\d:\d\d\.\s*Last results sent at \d\d:\d\d\./);
    await page.getByTestId('sheets-pullnow').click();
    await expect(page.getByTestId('sheets-checked')).toHaveText(/^Checked at \d\d:\d\d\. Added 2 leads/); // and the row inserted above in step 6
    await expect(page.getByTestId('sheets-modal')).toBeVisible();
    await expect.poll(() => rowNames(page)).toContain('Auto Arrived');
    await page.getByTestId('sheets-pullnow').click();
    await expect(page.getByTestId('sheets-checked')).toHaveText(/^Checked at \d\d:\d\d: nothing new in the sheet\.$/);
    const ivan = sheet.grid.findIndex((r) => r[col('Name')] === 'Ivan Ivanov');
    sheet.grid[ivan][col('Mobile')] = '0884 555 778';
    await page.getByTestId('sheets-pullnow').click();
    await expect(page.getByTestId('sheets-checked')).toContainText('updated 1 already in the list');
    await expect(rows(page).filter({ hasText: 'Ivan Ivanov' }).getByTestId('lead-mobile')).toHaveText('+359884555778');
    // Typed changes are not used until they are saved.
    await page.getByTestId('sheets-tab').fill('Other tab');
    await page.getByTestId('sheets-pullnow').click();
    await expect(page.getByTestId('sheets-checked')).toHaveText('Press Save and test first, then Check now.');
    await page.getByTestId('sheets-tab').fill('');
    await page.keyboard.press('Escape');

    // 8. The sheet's people never go into the practice list.
    sheet.grid.push(line('Practice Intruder', '0884 777 001'));
    await page.getByTestId('btn-help-menu').click();
    await page.getByTestId('menu-practice').click();
    await expect(page.getByTestId('practice-badge')).toBeVisible();
    await page.getByTestId('btn-export').click();
    await page.getByTestId('sheet-setup').click();
    await expect(page.getByTestId('sheets-uselist')).toHaveCount(0); // the practice list cannot be fed
    await page.getByTestId('sheets-pullnow').click();
    await expect(page.getByTestId('sheets-checked')).toContainText('The practice list is open');
    expect(await rowNames(page)).not.toContain('Practice Intruder');
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  } finally {
    await a.close();
    await sheet.close();
  }
});

test('Google Sheets 1.22: the automatic check keeps the columns chosen at import, and errors from Google are explained', async () => {
  test.setTimeout(150_000); // a failed send is tried again after one minute
  const header = ['Name', 'Phone', 'Status', 'Next Call', 'Call 1'];
  const sheet = new FakeSheet([header, ['Ana Petrova', '+359 2 912 3456', '', '', '']]);
  const url = await sheet.listen();
  const a = await launch();
  const { page } = a;
  try {
    await page.getByTestId('btn-add').click();
    await page.getByTestId('sheet-pull').click();
    await page.getByTestId('sheets-copy').click();
    await expect(toastText(page)).toContainText('Script copied');
    const script = await a.app.evaluate(({ clipboard }) => clipboard.readText());
    expect(script).toContain('(version 3)');
    await page.getByTestId('sheets-url').fill(url);

    // An error inside Google is named as such, not mistaken for a sign-in problem.
    sheet.htmlAnswer = '<html><head><title>Error</title></head><body><div>Exception: Service Spreadsheets timed out while accessing document.</div></body></html>';
    sheet.script = script;
    await page.getByTestId('sheets-test').click();
    await expect(page.getByTestId('sheets-result')).toHaveText('The script in the Google Sheet stopped with an error: Exception: Service Spreadsheets timed out while accessing document. Try again in a minute.');
    // A sign-in page is.
    sheet.htmlAnswer = '<html><head><title>Sign in - Google Accounts</title></head><body><a href="https://accounts.google.com/ServiceLogin">Sign in</a></body></html>';
    await page.getByTestId('sheets-test').click();
    await expect(page.getByTestId('sheets-result')).toContainText('set "Who has access" to Anyone');
    // A script from 1.21 works, and the rep is told why the new one is worth pasting.
    sheet.htmlAnswer = '';
    sheet.script = script.replace('var VERSION = 3;', 'var VERSION = 2;');
    await page.getByTestId('sheets-test').click();
    await expect(page.getByTestId('sheets-result')).toContainText('Connected to "Team CRM", tab "Leads": 1 row. The script in the sheet is an older version. The new script is safer');
    sheet.script = script;
    await page.getByTestId('sheets-test').click();
    await expect(page.getByTestId('sheets-result')).toHaveText('Connected to "Team CRM", tab "Leads": 1 row.');
    await page.getByTestId('sheets-save').click();

    // Get the leads: the Phone column holds office numbers, so the rep sets it to Work Number.
    await page.getByTestId('btn-add').click();
    await page.getByTestId('sheet-pull').click();
    await expect(page.getByTestId('import-col-1')).toHaveValue('mobile');
    await page.getByTestId('import-col-1').selectOption('work');
    await page.getByTestId('import-go').click();
    const ana = rows(page).filter({ hasText: 'Ana Petrova' });
    await expect(ana.getByTestId('lead-work')).toContainText('912');
    await expect(ana.getByTestId('lead-mobile')).toHaveText('');

    // The automatic check reads the sheet the same way: the number stays a work number, and a new person's too.
    sheet.grid.push(['Boris Ivanov', '+359 2 912 7777', '', '', '']);
    await page.getByTestId('btn-export').click();
    await page.getByTestId('sheet-setup').click();
    await page.getByTestId('sheets-autopull').selectOption('60');
    await page.getByTestId('sheets-pullnow').click();
    await expect(page.getByTestId('sheets-checked')).toContainText('Added 1 lead');
    await page.getByTestId('sheets-save').click();
    await expect.poll(() => rowNames(page)).toContain('Boris Ivanov');
    await expect(ana.getByTestId('lead-mobile')).toHaveText('');
    await expect(ana.getByTestId('lead-work')).toContainText('912');
    const boris = rows(page).filter({ hasText: 'Boris Ivanov' });
    await expect(boris.getByTestId('lead-mobile')).toHaveText('');
    await expect(boris.getByTestId('lead-work')).toContainText('7777');

    // 1.22: a result that cannot be sent is kept, shown in the top bar, and sent by itself once Google answers again.
    await page.getByTestId('btn-export').click();
    await page.getByTestId('sheet-setup').click();
    await page.getByTestId('sheets-auto').check();
    await page.getByTestId('sheets-save').click();
    sheet.failWith = 'Service Spreadsheets failed while accessing document.';
    await ana.getByTestId('row-call').click();
    await key(page, '1'); // No Answer
    await expect(toastText(page)).toContainText('Could not send to Google Sheets');
    await expect(toastText(page)).toContainText('tries again by itself');
    const chip = page.getByTestId('sheet-chip');
    await expect(chip).toHaveText('Sheet: 1 not sent');
    await expect(chip).toHaveClass(/err/);
    // The problem shows in Simple view too, and sending by hand is still in the Export menu there.
    await page.getByTestId('btn-help-menu').click();
    await page.getByTestId('btn-mode').click();
    await expect(chip).toBeVisible();
    await page.getByTestId('btn-export').click();
    await expect(page.getByTestId('sheet-push')).toBeVisible();
    await page.keyboard.press('Escape');
    await chip.click();
    await expect(page.getByTestId('sheets-status')).toContainText(/1 result waiting to be sent: the dialer tries again by itself at \d\d:\d\d\./);
    await expect(page.getByTestId('sheets-status')).toContainText('Sending has not worked since');
    await page.keyboard.press('Escape');
    expect(sheet.grid[1][2]).toBe('');
    // Google answers again: without another tap, the waiting result arrives on the next try (one minute later).
    sheet.failWith = '';
    await expect.poll(() => sheet.grid[1][2], { timeout: 100_000 }).toBe('No Answer');
    await expect(chip).toHaveText(/^Sheet: sent \d\d:\d\d$/);
    await expect(chip).toBeHidden(); // all is well: in Simple view the quiet sign is not shown
  } finally {
    await a.close();
    await sheet.close();
  }
});
