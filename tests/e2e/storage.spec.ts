import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentName, key, launch, NUMBERS, newProfile, pasteList, rowNames, rows, toastText } from './harness';

test('data survives closing and reopening the app', async () => {
  const profile = newProfile();
  let a = await launch(profile);
  await pasteList(a.page);
  await key(a.page, 'p');
  await a.page.getByTestId('notes').fill('Call back in May');
  await a.page.keyboard.press('Alt+2');
  await a.page.getByTestId('cb-none').click();
  await key(a.page, '1'); // Marko: No Answer, retry queued, moved to the end
  await expect(currentName(a.page)).toHaveText('Ana Kovač');
  await a.page.getByTestId('btn-stop').click();
  await a.page.getByTestId('status-cb').click();
  await a.page.getByTestId('cb-tomorrow').click();
  await a.page.getByTestId('cb-save').click();
  await a.page.getByTestId('setup-dismiss').click();
  await a.close();

  a = await launch(profile);
  expect(await rowNames(a.page)).toEqual(['Elena Petrova', 'Ana Kovač', 'Stefan Nikolić', 'Marko Jovanovski']);
  await expect(a.page.getByTestId('lead-status')).toHaveText(['Pitched', /^Callback 20\d\d-\d\d-\d\d 10:00$/, 'Queued', 'No Answer, retry queued']);
  await expect(rows(a.page).nth(0).locator('td.notes')).toHaveText('Call back in May');
  await expect(a.page.getByTestId('counter-calls-made').locator('b')).toHaveText('3');
  await expect(a.page.getByTestId('setup-banner')).toHaveCount(0);
  // Call history is kept per call.
  await rows(a.page).nth(0).getByTestId('row-edit').click();
  await expect(a.page.getByTestId('edit-modal')).toContainText('Call history');
  await expect(a.page.getByTestId('edit-modal')).toContainText('Call back in May');
  await a.page.keyboard.press('Escape');
  await a.close();
});

test('crash recovery: a lead stuck in Calling goes back to its previous status', async () => {
  const profile = newProfile();
  let a = await launch(profile);
  await pasteList(a.page);
  await key(a.page, 'p');
  await key(a.page, '1'); // Elena: No Answer, retry queued
  await key(a.page, '2'); // Marko: Pitched
  await a.page.getByTestId('cb-none').click();
  await key(a.page, '2'); // Ana: Pitched
  await a.page.getByTestId('cb-none').click();
  await key(a.page, '2'); // Stefan: Pitched, Elena's retry is now ringing
  await a.page.getByTestId('cb-none').click();
  await expect(currentName(a.page)).toHaveText('Elena Petrova');
  await expect(a.page.getByTestId('attempt')).toHaveText('2nd attempt');
  await expect(rows(a.page).nth(3).getByTestId('lead-status')).toHaveText('Calling');
  await a.page.waitForTimeout(300); // let the last save reach the database
  await a.crash();

  a = await launch(profile);
  await expect(rows(a.page)).toHaveCount(4);
  await expect(rows(a.page).nth(3).locator('.nm')).toHaveText('Elena Petrova');
  await expect(rows(a.page).nth(3).getByTestId('lead-status')).toHaveText('No Answer, retry queued');
  await expect(rows(a.page).nth(3).getByTestId('lead-calls')).toHaveText('1');
  await expect(a.page.getByTestId('current-card')).toHaveAttribute('data-state', 'ready');
  await expect(a.page.getByTestId('next-up')).toHaveText('Elena Petrova');
  // The session picks up where it left off.
  await key(a.page, 'p');
  expect(await a.dialed()).toEqual([NUMBERS.elena]);
  await a.close();
});

test('export to Excel and CSV, then import the Excel file back with its progress', async () => {
  const a = await launch();
  const { page } = a;
  await pasteList(page);
  await key(page, 'p');
  await page.getByTestId('notes').fill('Wants agenda, "by email"');
  await page.keyboard.press('Alt+2'); // Elena: Pitched
  await page.getByTestId('cb-none').click();
  await key(page, '1'); // Marko: No Answer (retry queued)
  await key(page, '5'); // Ana: Callback, tomorrow at 10:00
  await page.getByTestId('cb-tomorrow').click();
  await page.getByTestId('cb-save').click();
  await page.getByTestId('btn-stop').click(); // Stefan stays current and untagged
  await expect(currentName(page)).toHaveText('Stefan Nikolić');

  const xlsxPath = join(a.userData, 'out.xlsx');
  await a.saveTo(xlsxPath);
  await page.getByTestId('btn-export').click();
  await page.getByTestId('export-xlsx').click();
  await expect(toastText(page)).toContainText('out.xlsx'); // shown once the file is fully written
  expect(existsSync(xlsxPath)).toBe(true);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(xlsxPath);
  const ws = wb.worksheets[0];
  expect(ws.name).toBe('My call list');
  expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
  expect(ws.autoFilter).toBeTruthy();
  expect(ws.getRow(1).font?.bold).toBe(true);
  const header = (ws.getRow(1).values as unknown[]).slice(1);
  expect(header).toEqual(['Timezone vs Skopje', 'Industry', 'Country', 'Company', 'Job Title', 'Name', 'Mobile', 'Work Number', 'Email', 'Dialed Number', 'Status', 'Retry Pending', 'Calls', 'Notes', 'Last Called', 'On Hold Until', 'Next Call', 'Time on Calls (min)', 'Call Log']);
  const cell = (r: number, c: number) => ws.getRow(r).getCell(c).value;
  expect([cell(2, 6), cell(2, 10), cell(2, 11), cell(2, 12), cell(2, 13), cell(2, 14)]).toEqual(['Elena Petrova', '+359884127730', 'Pitched', 'No', 1, 'Wants agenda, "by email"']);
  expect(typeof cell(2, 10)).toBe('string'); // +359... stays text
  expect(String(cell(2, 19))).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} Pitched \(Wants agenda, "by email"\)$/);
  // List order: Elena, Ana, Stefan (mid-call exports as Queued), Marko (retry pending)
  expect([cell(3, 6), cell(3, 11)]).toEqual(['Ana Kovač', 'Callback']);
  expect(String(cell(3, 17))).toMatch(/^\d{4}-\d{2}-\d{2} 10:00$/); // Next Call
  expect([cell(4, 6), cell(4, 11), cell(4, 13)]).toEqual(['Stefan Nikolić', 'Queued', 0]);
  expect([cell(5, 6), cell(5, 11), cell(5, 12), cell(5, 13)]).toEqual(['Marko Jovanovski', 'No Answer', 'Yes', 1]);

  const csvPath = join(a.userData, 'out.csv');
  await a.saveTo(csvPath);
  await page.getByTestId('btn-export').click();
  await page.getByTestId('export-csv').click();
  await expect(toastText(page)).toContainText('out.csv');
  expect(existsSync(csvPath)).toBe(true);
  const csv = readFileSync(csvPath, 'utf8');
  expect(csv.charCodeAt(0)).toBe(0xfeff); // UTF-8 BOM
  const lines = csv.slice(1).split('\r\n');
  expect(lines[0]).toBe('Timezone vs Skopje,Industry,Country,Company,Job Title,Name,Mobile,Work Number,Email,Dialed Number,Status,Retry Pending,Calls,Notes,Last Called,On Hold Until,Next Call,Time on Calls (min),Call Log');
  expect(lines[1]).toContain(',,Bulgaria,Balkan Freight Group,Head of Procurement,Elena Petrova,+359 88 412 7730,,,+359884127730,Pitched,No,1,"Wants agenda, ""by email"""');
  expect(lines).toHaveLength(5);

  // Round trip: import the exported workbook into a new list.
  await page.getByTestId('status-pi').click(); // tag Stefan so switching lists does not ask
  await page.getByTestId('cb-none').click();
  await page.getByTestId('list-options').click();
  await page.getByRole('menuitem', { name: 'New list' }).click();
  await page.getByTestId('ask-input').fill('Round trip');
  await page.getByTestId('ask-ok').click();
  await expect(page.getByTestId('empty-state')).toBeVisible();
  await a.openFrom(xlsxPath);
  await page.getByTestId('btn-import').click();
  await expect(page.getByTestId('import-modal')).toContainText('Import out.xlsx');
  await expect(page.getByTestId('import-header')).toBeChecked();
  await expect(page.getByTestId('import-count')).toContainText('4 rows found');
  await expect(page.getByTestId('import-col-6')).toHaveValue('mobile');
  await expect(page.getByTestId('import-col-10')).toHaveValue('status');
  await page.getByTestId('import-go').click();
  expect(await rowNames(page)).toEqual(['Elena Petrova', 'Ana Kovač', 'Stefan Nikolić', 'Marko Jovanovski']);
  await expect(page.getByTestId('lead-status')).toHaveText(['Pitched', /^Callback 20\d\d-\d\d-\d\d 10:00$/, 'Queued', 'No Answer, retry queued']);
  await expect(page.getByTestId('lead-calls')).toHaveText(['1', '1', '', '1']);
  await expect(rows(page).nth(0).locator('td.notes')).toHaveText('Wants agenda, "by email"');
  await expect(page.getByTestId('lead-mobile')).toHaveText(['+359884127730', '+385915550101', '+381645550199', '+38970123456']);
  await expect(page.getByTestId('progress-text')).toHaveText('2 of 4 leads done (50%), 1 to retry');
  await a.close();
});

test('backup writes a database file that can be opened again', async () => {
  const a = await launch();
  await pasteList(a.page);
  const file = join(a.userData, 'my-backup.db');
  await a.saveTo(file);
  await a.page.getByTestId('btn-settings').click();
  await expect(a.page.getByTestId('data-dir')).toHaveText(a.userData);
  await a.page.getByTestId('btn-backup').click();
  // The file appears first and is filled a moment later, so wait for the content, not just the file.
  await expect.poll(() => (existsSync(file) ? readFileSync(file).subarray(0, 15).toString() : '')).toBe('SQLite format 3');
  await expect(toastText(a.page)).toContainText('Backup saved');
  // The automatic daily backup was made at start-up.
  await expect.poll(() => existsSync(join(a.userData, 'backups'))).toBe(true);
  await a.close();

  // Restore it into a fresh profile.
  const b = await launch();
  await expect(b.page.getByTestId('empty-state')).toBeVisible();
  await b.openFrom(file);
  await b.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox;
  });
  await b.page.getByTestId('btn-settings').click();
  await b.page.getByRole('button', { name: 'Restore from a backup...' }).click();
  await expect(rows(b.page)).toHaveCount(4);
  expect(await rowNames(b.page)).toEqual(['Elena Petrova', 'Marko Jovanovski', 'Ana Kovač', 'Stefan Nikolić']);
  await b.close();
});

test('a full 9,999 lead list: quick paste, the size limit, and a fast session', async () => {
  const a = await launch();
  const { page } = a;
  const header = 'Timezone vs Skopje\tIndustry\tCountry\tCompany\tJob Title\tName\tMobile\tWork Number\tEmail';
  const text = [header]
    .concat(Array.from({ length: 10050 }, (_, i) => `+1\tLogistics\tBulgaria\tCompany ${i}\tBuyer\tLead ${i}\t088${String(4000000 + i)}\t02 555 ${1000 + (i % 9000)}\tlead${i}@example.com`))
    .join('\r\n');
  await page.getByTestId('btn-paste').click();
  await page.getByTestId('paste-text').focus();
  let t = Date.now();
  await a.app.evaluate(({ clipboard, BrowserWindow }, v) => {
    clipboard.writeText(v);
    BrowserWindow.getAllWindows()[0].webContents.paste();
  }, text);
  await expect(page.getByTestId('import-count')).toContainText('10050 rows found');
  expect(Date.now() - t).toBeLessThan(6000);
  await page.getByTestId('import-go').click();
  await expect(page.getByTestId('list-count')).toHaveText('9999 leads');
  await expect(toastText(page)).toContainText('Added 9999 leads. 51 left out: a list holds up to 9,999 leads.');
  // Only the rows on screen are drawn.
  expect(await rows(page).count()).toBeLessThan(100);

  await key(page, 'p');
  await expect(currentName(page)).toHaveText('Lead 0');
  t = Date.now();
  await key(page, '2');
  await page.getByTestId('cb-none').click();
  await expect(currentName(page)).toHaveText('Lead 1');
  expect(Date.now() - t).toBeLessThan(1500);
  expect(await a.dialed()).toEqual(['tel:+359884000000', 'tel:+359884000001']);

  // The list is full: one more lead is refused.
  const form = page.getByTestId('add-form');
  await form.getByPlaceholder('Mobile').fill('+359 88 999 0000');
  await form.getByPlaceholder('Mobile').press('Enter');
  await expect(toastText(page)).toContainText('This list is full');

  // Search finds a lead far down the list and Call scrolls to it.
  await page.getByTestId('search').fill('Lead 9500');
  expect(await rowNames(page)).toContain('Lead 9500'); // other leads match too, by the digits in their numbers
  expect(await rows(page).count()).toBeLessThan(40);
  await a.close();
});
