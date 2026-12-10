import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { key, launch, newProfile, pasteList, rowNames, rows, toastText, type Launched, filterBy } from './harness';

const DAY = 24 * 60 * 60 * 1000;
const VERSION = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')).version as string;

const TEAM = [
  'Industry\tCountry\tCompany\tJob Title\tName\tMobile\tEmail\tNotes',
  'Logistics\tBulgaria\tBalkan Freight\tCEO\tIvan Ivanov\t0884127731\t\t',
  'Retail\tBulgaria\tShop Ltd\tOwner\tMaria Koleva\t0884127732\tmaria@example.com\tGatekeeper',
  'Logistics\tBulgaria\tBalkan Freight\tHead of Procurement\tElena Petrova\t0884127730\telena@example.com\t',
].join('\n');

const errorsOf = (a: Launched) => {
  const errors: string[] = [];
  a.page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
};

test('first-run tour: offered once, walks through the screen, and stays in Help', async () => {
  const profile = newProfile();
  let a = await launch(profile);
  let { page } = a;
  const errors = errorsOf(a);
  try {
    await expect(page.getByTestId('tour-banner')).toBeVisible();
    await page.getByTestId('tour-start').click();
    await expect(page.getByTestId('tour-title')).toHaveText('Welcome');
    await expect(page.getByTestId('tour-count')).toHaveText('Step 1 of 10');
    // Keys do nothing to the session while the tour is showing.
    await key(page, 'f');
    await expect(page.getByTestId('search-modal')).toHaveCount(0);
    const titles: string[] = [];
    for (let i = 0; i < 9; i++) {
      await page.getByTestId('tour-next').click();
      titles.push((await page.getByTestId('tour-title').textContent()) || '');
      // The card stays inside the window at every step.
      const box = await page.locator('.tourCard').boundingBox();
      const size = page.viewportSize() || (await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })));
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(size.width + 1);
    }
    expect(titles[0]).toBe('1. Bring in your leads');
    expect(titles[2]).toBe('3. Tap the result');
    expect(titles[8]).toBe('That is it');
    await page.getByTestId('tour-back').click();
    await expect(page.getByTestId('tour-title')).toHaveText('8. Simple or full view');
    await page.getByTestId('tour-next').click();
    await page.getByTestId('tour-next').click(); // Done
    await expect(page.getByTestId('tour')).toHaveCount(0);
    await expect(page.getByTestId('tour-banner')).toHaveCount(0);

    // It is not offered again after a restart, and Help still has it. Escape closes it.
    await a.close();
    a = await launch(profile);
    page = a.page;
    await expect(page.getByTestId('tour-banner')).toHaveCount(0);
    await page.getByTestId('btn-help-menu').click();
    await page.getByTestId('btn-help').click();
    await page.getByTestId('help-tour').click();
    await expect(page.getByTestId('help-modal')).toHaveCount(0);
    await expect(page.getByTestId('tour-title')).toHaveText('Welcome');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tour')).toHaveCount(0);
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

test('simple view, settings search, text size, high contrast and the problem report', async () => {
  const profile = newProfile();
  const a = await launch(profile);
  const { page } = a;
  const errors = errorsOf(a);
  try {
    await page.getByTestId('tour-skip').click();
    await expect(page.getByTestId('tour-banner')).toHaveCount(0);
    await pasteList(page, TEAM);

    // Simple view hides the extra tools; full view brings them back.
    await page.getByTestId('btn-add').click();
    await expect(page.getByTestId('sheet-pull')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('btn-snooze')).toBeVisible();
    await page.getByTestId('btn-help-menu').click();
    await page.getByTestId('btn-mode').click();
    await expect(page.getByTestId('btn-mode')).toHaveText(/^Full view/);
    for (const id of ['btn-snooze', 'filter-tag', 'btn-tidy']) await expect(page.getByTestId(id)).toBeHidden();
    // The menus keep the basics and lose the extras.
    await page.getByTestId('btn-add').click();
    await expect(page.getByTestId('btn-paste')).toBeVisible();
    await expect(page.getByTestId('sheet-pull')).toBeHidden();
    await page.keyboard.press('Escape');
    for (const id of ['btn-add', 'btn-export', 'btn-start', 'notes', 'search', 'btn-filter', 'btn-agenda', 'btn-dictate', 'btn-results']) await expect(page.getByTestId(id)).toBeVisible();
    await page.getByTestId('list-options').click();
    await expect(page.getByTestId('open-dnc')).toBeHidden();
    await expect(page.getByTestId('open-stale')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByTestId('btn-help-menu').click();
    await page.getByTestId('btn-mode').click();
    await expect(page.getByTestId('btn-mode')).toHaveText(/^Simple view/);
    await page.getByTestId('btn-export').click();
    await expect(page.getByTestId('sheet-push')).toBeVisible();
    await page.keyboard.press('Escape');
    // The top bar is short: seven buttons.
    await expect(page.locator('header.top .actions > button, header.top .actions > .dropdown')).toHaveCount(7);

    // Settings: one page at a time, and a setting is found by typing, whichever page it is on.
    await page.getByTestId('btn-settings').click();
    await expect(page.getByTestId('nav-set_basics')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('set-method')).toBeVisible();
    await expect(page.getByTestId('set-goal-calls')).toBeHidden();
    await expect(page.getByTestId('settings-nav').getByRole('tab')).toHaveText(['Basics', 'Calling rules', 'Your day', 'Look', 'Connections', 'Backup and updates']);
    await page.getByTestId('settings-find').fill('goal');
    await expect(page.getByTestId('set-goal-calls')).toBeVisible();
    await expect(page.getByTestId('set-method')).toBeHidden();
    await expect(page.getByTestId('set-textsize')).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Your day' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Basics', exact: true })).toBeHidden();
    await page.getByTestId('settings-find').fill('zzzz');
    await expect(page.getByTestId('settings-form')).toHaveAttribute('data-shown', '0');
    await page.getByTestId('nav-set_look').click();
    await expect(page.getByTestId('settings-find')).toHaveValue('');
    await expect(page.getByTestId('set-method')).toBeHidden();
    await expect(page.getByTestId('set-textsize')).toBeVisible();
    await page.getByTestId('nav-set_conn').click();
    await expect(page.getByTestId('conn-sheet')).toHaveText('Not connected.');
    await expect(page.getByTestId('conn-claude')).toHaveText('Not connected.');
    await page.getByTestId('nav-set_pc').click();
    await expect(page.getByTestId('update-state')).toContainText(`You have version ${VERSION}`);

    // Bigger text and stronger colours.
    await page.getByTestId('nav-set_look').click();
    await page.getByTestId('set-textsize').selectOption('125');
    await page.getByTestId('set-contrast').check();
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-modal')).toHaveCount(0);
    await expect(page.locator('html')).toHaveClass(/hc/);
    const zoom = () => a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
    await expect.poll(zoom).toBeCloseTo(1.25, 2);
    // Still usable at that size: nothing is pushed off the side, and the main buttons can be reached.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await expect(page.getByTestId('btn-settings')).toBeInViewport();
    await page.getByTestId('btn-start').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('btn-start')).toBeInViewport();

    // The problem report: version, set-up and errors, and nothing about the leads.
    const file = join(profile, 'report.txt');
    await a.saveTo(file);
    await page.evaluate(() => setTimeout(() => { throw new Error('Boom for +359 88 412 7730'); }, 0));
    await page.getByTestId('btn-help-menu').click();
    await page.getByTestId('btn-help').click();
    await page.getByTestId('help-report').click();
    await expect(toastText(page)).toContainText('Report saved');
    const text = readFileSync(file, 'utf8');
    expect(text).toContain(`Version: ${VERSION}`);
    expect(text).toContain('Lists: 1, leads: 3, calls logged: 0');
    expect(text).toContain('text size: 125%, high contrast: true');
    expect(text).toContain('Boom for [number]');
    expect(text).not.toContain('Elena');
    expect(text).not.toContain('884127730');
    expect(text).not.toContain('example.com');
    await page.keyboard.press('Escape');

    // Back to normal, and both survive a restart of the page.
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('nav-set_look').click();
    await page.getByTestId('set-textsize').selectOption('100');
    await page.getByTestId('set-contrast').uncheck();
    await page.getByTestId('settings-save').click();
    await expect(page.locator('html')).not.toHaveClass(/hc/);
    await expect.poll(zoom).toBeCloseTo(1, 2);
  } finally {
    await a.close();
  }
  expect(errors.filter((e) => !e.includes('Boom'))).toEqual([]);
});

test('my results, warm leads, note tags and cleaning up old leads', async () => {
  const profile = newProfile();
  let a = await launch(profile);
  await a.page.getByTestId('tour-skip').click();
  await pasteList(a.page, TEAM);
  await a.close();

  // Give the list a past: Elena was spoken to 40 days ago, Ivan was never called since he was added 100 days ago, Maria was pitched yesterday.
  const now = Date.now();
  const yesterday = new Date(now - DAY);
  yesterday.setHours(10, 0, 0, 0);
  const db = new Database(join(profile, 'auto-next-dialer.db'));
  const id = (name: string) => (db.prepare('SELECT id FROM leads WHERE name = ?').get(name) as { id: string }).id;
  const listId = (db.prepare('SELECT list_id FROM leads LIMIT 1').get() as { list_id: string }).list_id;
  const call = db.prepare("INSERT INTO call_records (id, lead_id, list_id, started_at, ended_at, duration_sec, status, note, source) VALUES (?, ?, ?, ?, ?, ?, ?, '', 'uri')");
  db.prepare("UPDATE leads SET created_at = ?, last_called_at = ?, status = 'No Answer', attempts = 2, pending_retry = 1 WHERE id = ?").run(now - 100 * DAY, now - 40 * DAY, id('Elena Petrova'));
  db.prepare('UPDATE leads SET created_at = ? WHERE id = ?').run(now - 100 * DAY, id('Ivan Ivanov'));
  call.run('r1', id('Elena Petrova'), listId, now - 40 * DAY, now - 40 * DAY + 120_000, 120, 'Callback');
  call.run('r2', id('Elena Petrova'), listId, now - 40 * DAY + DAY, now - 40 * DAY + DAY + 20_000, 20, 'No Answer');
  call.run('r3', id('Maria Koleva'), listId, yesterday.getTime(), yesterday.getTime() + 90_000, 90, 'No Answer');
  call.run('r4', id('Maria Koleva'), listId, yesterday.getTime() + 600_000, yesterday.getTime() + 780_000, 180, 'Pitched');
  db.prepare("UPDATE leads SET status = 'Pitched', attempts = 2, last_called_at = ? WHERE id = ?").run(yesterday.getTime() + 780_000, id('Maria Koleva'));
  db.close();

  a = await launch(profile);
  const { page } = a;
  const errors = errorsOf(a);
  try {
    // Warm: Elena spoke before and had a long call. Ivan works at the company... of nobody pitched, so he is not.
    await expect(page.getByTestId('lead-warm')).toHaveCount(1);
    await expect(rows(page).filter({ hasText: 'Elena Petrova' }).getByTestId('lead-warm')).toHaveAttribute('title', 'Warm lead: You spoke before. A call of 2 min');
    expect(await rowNames(page)).toEqual(['Ivan Ivanov', 'Maria Koleva', 'Elena Petrova']);
    await expect(page.getByTestId('next-up')).toHaveText('Ivan Ivanov');
    await filterBy(page, 'warm-first', true);
    expect(await rowNames(page)).toEqual(['Elena Petrova', 'Ivan Ivanov', 'Maria Koleva']);
    await expect(page.getByTestId('next-up')).toHaveText('Elena Petrova');
    await expect(page.getByTestId('view-bar')).toContainText('warm leads first');
    await page.getByTestId('view-reset').click();
    await expect(page.getByTestId('warm-first')).not.toBeChecked();
    await filterBy(page, 'filter', 'warm');
    expect(await rowNames(page)).toEqual(['Elena Petrova']);
    await filterBy(page, 'filter', 'all');

    // Note tags: the quick-note phrase found in the notes narrows the list, and the dialer with it.
    await expect(page.getByTestId('filter-tag').locator('option')).toHaveText(['All notes', 'Gatekeeper (1)']);
    await filterBy(page, 'filter-tag', 'Gatekeeper');
    expect(await rowNames(page)).toEqual(['Maria Koleva']);
    await expect(page.getByTestId('view-bar')).toContainText('noted "Gatekeeper"');
    // Maria is pitched, so nothing is left to call under this tag: "Show all leads" clears the tag too.
    await page.getByTestId('clear-view').click();
    await expect(page.getByTestId('filter-tag')).toHaveValue('');
    await filterBy(page, 'filter-tag', 'Gatekeeper');
    await page.getByTestId('view-reset').click();
    await expect(rows(page)).toHaveCount(3);

    // My results.
    await page.getByTestId('btn-results').click();
    await expect(page.getByTestId('res-calls')).toContainText('2');
    await expect(page.getByTestId('res-conversations')).toContainText('1');
    await expect(page.getByTestId('res-conversations')).toContainText('50% of calls');
    await expect(page.getByTestId('res-pitches')).toContainText('50.0 per 100 calls');
    await expect(page.getByTestId('res-time')).toContainText('4:30');
    await expect(page.getByTestId('res-day')).toHaveCount(14);
    await expect(page.getByTestId('res-countries')).toContainText('Bulgaria');
    await expect(page.getByTestId('res-industries').locator('thead th')).toHaveText(['Industry', 'Calls', 'Picked up', 'Pitched', 'Meetings']);
    await expect(page.getByTestId('res-industries').locator('tbody tr')).not.toHaveCount(0);
    await page.getByTestId('res-days-7').click();
    await expect(page.getByTestId('res-day')).toHaveCount(7);
    await page.getByTestId('res-days-30').click();
    await expect(page.getByTestId('res-day')).toHaveCount(30);
    await expect(page.getByTestId('res-calls')).toContainText('2'); // Elena's calls are older than 30 days
    await page.keyboard.press('Escape');

    // Old leads: Elena (40 days) and Ivan (100 days). Maria is pitched and left alone.
    const openStale = async () => {
      await page.getByTestId('list-options').click();
      await page.getByTestId('open-stale').click();
    };
    await openStale();
    await expect(page.getByTestId('stale-row')).toHaveCount(2);
    await expect(page.getByTestId('stale-count')).toHaveText('2 of 2 chosen');
    await page.getByTestId('stale-row').filter({ hasText: 'Ivan Ivanov' }).getByRole('checkbox').uncheck();
    await expect(page.getByTestId('stale-count')).toHaveText('1 of 2 chosen');
    await page.getByTestId('stale-requeue').click();
    await expect(toastText(page)).toContainText('1 lead is back in the queue');
    const elena = rows(page).filter({ hasText: 'Elena Petrova' });
    await expect(elena.getByTestId('lead-status')).toHaveText('Queued');
    await expect(elena.getByTestId('lead-calls')).toHaveText('');
    await expect(elena).toContainText('Back in the queue on');
    // It can be taken back.
    await page.getByTestId('bulk-undo-btn').click();
    await expect(elena.getByTestId('lead-status')).toContainText('No Answer');
    await expect(elena.getByTestId('lead-calls')).toHaveText('2');

    // 60 days: only Ivan. He moves to the Archive list with nothing lost, and that can be undone too.
    await openStale();
    await page.getByTestId('stale-days-60').click();
    await expect(page.getByTestId('stale-row')).toHaveCount(1);
    await page.getByTestId('stale-archive').click();
    await expect(toastText(page)).toContainText('1 lead moved to the "Archive" list');
    expect(await rowNames(page)).toEqual(['Maria Koleva', 'Elena Petrova']);
    await expect(page.getByTestId('list-select').locator('option')).toHaveText([/\(2\)/, 'Archive (1)']);
    await page.getByTestId('bulk-undo-btn').click();
    await expect(rows(page)).toHaveCount(3);
    await openStale();
    await page.getByTestId('stale-days-90').click();
    await expect(page.getByTestId('stale-row')).toHaveCount(1);
    await page.getByTestId('stale-days-30').click();
    await expect(page.getByTestId('stale-row')).toHaveCount(2);
    await page.keyboard.press('Escape');

    // The dialer follows "Warm first": Elena is called before the fresh leads, and her card says why she is warm.
    // The keys still work right after ticking the box.
    await filterBy(page, 'warm-first', true);
    await key(page, 'p');
    await expect.poll(async () => (await a.dialed()).at(-1)).toBe('tel:+359884127730');
    await expect(page.getByTestId('warm-why')).toContainText('You spoke before. A call of 2 min.');
    // Skipped: she does not come straight back, the fresh lead is called and then the session carries on past her.
    await key(page, 's');
    await expect.poll(async () => (await a.dialed()).at(-1)).toBe('tel:+359884127731');
    // An Undo bar from a clean-up goes away once a call is logged: it would no longer fit the list.
    await page.getByTestId('btn-stop').click();
    await key(page, '1');
    await openStale();
    await page.getByTestId('stale-requeue').click();
    await expect(page.getByTestId('bulk-undo')).toBeVisible();
    await key(page, 'p');
    await expect(toastText(page)).toContainText(/./);
    await page.getByTestId('bulk-undo-btn').click();
    await expect(toastText(page)).toContainText('Stop the session first, then press Undo.');
    await key(page, '1');
    await expect(page.getByTestId('bulk-undo')).toHaveCount(0);
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

/** A stand-in for the Claude API that answers a notes request and an email request differently, and records what it was sent. */
async function fakeClaude() {
  const seen: { system: string; user: string; pdf: string }[] = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const body = JSON.parse(data || '{}');
      const system = String(body.system?.[0]?.text || '');
      const content = body.messages?.[0]?.content;
      // A message is plain text, or a PDF followed by the text.
      const part = (type: string) => (Array.isArray(content) ? content.find((c: { type: string }) => c.type === type) : null);
      seen.push({ system, user: String(Array.isArray(content) ? part('text')?.text || '' : content || ''), pdf: String(part('document')?.source?.data || '') });
      const text = system.includes('You write cold-call pitch scripts')
        ? 'Opening:\nHi {first name}, this is {my name}. Do you have a minute?\n\nClose:\n- Book a **demo**'
        : system.includes('You write short answers to common objections')
        ? 'OBJECTION: We use Excel\nANSWER: Many of our clients did, {first name}. What takes the most time in it?\n\nOBJECTION: Too expensive\nANSWER: A repeat of one that is there.\n\nOBJECTION: Call me next year\nANSWER: Happy to. What changes for {company} by then?'
        : system.includes('You write voicemail scripts')
        ? 'First voicemail:\nHi {first name}, this is {my name}. I am calling about freight costs at {company}.\n\nSecond voicemail:\nHi {first name}, {my name} again.\n\nLast voicemail:\nHi {first name}, my last try for now.'
        : system.includes('You improve a cold-call pitch')
        ? 'Changes:\n- Shorter opening, because people hung up early.\n- Added an answer about suppliers.\n---\nOpening:\nHi {first name}, quick question.\n\nIf they hesitate:\n- Many of our customers kept their supplier.'
        : system.includes('You coach a sales rep')
        ? '1. **Change:** Call Bulgaria before 11:00.\nWhy: most pickups were in the morning.\nTry: start with the Bulgarian leads tomorrow.\n\nChange: Answer the budget worry early.\nWhy: No budget was the reason given.\nTry: ask what they spend today.\n\nChange: Write a note on every call.\nWhy: few calls have notes.\nTry: one line after each call.'
        : system.includes('You brief a sales rep')
        ? 'Last time: she asked for prices.\nThey care about: cost.\nOpen with: Hi Maria, I have the prices you asked for.'
        : system.includes('follow-up email')
        ? 'Subject: Prices for Shop Ltd\n\nHi Maria,\n\nThank you for the call. As agreed, I will send the prices by Friday.\n\nFilip'
        : '- Wants prices | has budget\nNext: send prices by Friday';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 10 },
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  return { url: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test('dictate, tidy the notes with Claude, and an email drafted from the notes', async () => {
  const claude = await fakeClaude();
  const a = await launch(newProfile(), { AUTO_DIALER_CLAUDE_TEST_URL: claude.url });
  const { page } = a;
  const errors = errorsOf(a);
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, TEAM);
    await expect(page.getByTestId('btn-dictate')).toBeDisabled(); // nobody on the call yet
    await rows(page).filter({ hasText: 'Maria Koleva' }).getByTestId('row-call').click();
    await expect(page.getByTestId('current-name')).toHaveText('Maria Koleva');

    // Dictate puts the cursor in the notes box and opens Windows voice typing.
    await page.getByTestId('btn-dictate').click();
    await expect(page.getByTestId('notes')).toBeFocused();
    await expect.poll(() => a.hotkeys()).toContain('dictate');

    // Without a key both Claude buttons lead to the setup.
    await page.getByTestId('notes').fill('wants prises has budjet send fri');
    await page.getByTestId('btn-tidy').click();
    await expect(page.getByTestId('claude-modal')).toBeVisible();
    await page.getByTestId('claude-key').fill('sk-ant-test-key');
    await page.getByTestId('claude-save').click();
    await expect(page.getByTestId('claude-modal')).toHaveCount(0);

    // Tidy: the rough note becomes a short record with a next step, and fits the notes box.
    await page.getByTestId('btn-tidy').click();
    await expect(page.getByTestId('notes')).toHaveValue('Wants prices / has budget\nNext: send prices by Friday');
    expect(claude.seen[0].system).toContain('call notes');
    expect(claude.seen[0].user).toContain('wants prises has budjet send fri');
    expect(claude.seen[0].user).toContain('Name: Maria Koleva');
    // The number and the address never leave the computer.
    expect(JSON.stringify(claude.seen[0])).not.toContain('884127732');
    expect(JSON.stringify(claude.seen[0])).not.toContain('maria@example.com');

    // Email from notes: uses the saved notes and what is in the box, shows the draft, then opens the mail program.
    await page.getByTestId('email-claude').click();
    await expect(page.getByTestId('draft-modal')).toBeVisible();
    await expect(page.getByTestId('draft-to')).toHaveText('maria@example.com');
    await expect(page.getByTestId('draft-subject')).toHaveValue('Prices for Shop Ltd');
    await expect(page.getByTestId('draft-body')).toHaveValue(/As agreed, I will send the prices by Friday\./);
    expect(claude.seen[1].system).toContain('follow-up email');
    expect(claude.seen[1].user).toContain('Gatekeeper | Wants prices / has budget');
    expect(JSON.stringify(claude.seen[1])).not.toContain('maria@example.com');
    await page.getByTestId('draft-subject').fill('Our prices');
    await page.getByTestId('draft-open').click();
    await expect(page.getByTestId('draft-modal')).toHaveCount(0);
    const mail = (await a.dialed()).at(-1)!;
    expect(mail.startsWith('mailto:maria@example.com?subject=Our%20prices&body=Hi%20Maria')).toBe(true);

    // The tidied note is saved with the result as usual.
    await key(page, 'Escape');
    await page.getByTestId('notes').blur();
    await key(page, '1');
    await expect(rows(page).filter({ hasText: 'Maria Koleva' })).toContainText('Next: send prices by Friday');
  } finally {
    await a.close();
    await claude.close();
  }
  expect(errors).toEqual([]);
});

test('an older version says so: in the header, in a bar at the top and in Settings', async () => {
  const a = await launch();
  const { page } = a;
  const errors = errorsOf(a);
  const send = (status: object) => a.app.evaluate(({ BrowserWindow }, st) => BrowserWindow.getAllWindows()[0].webContents.send('updateStatus', st), status);
  try {
    await page.getByTestId('tour-skip').click();
    // Up to date: just the version number next to the name.
    await expect(page.getByTestId('app-version')).toHaveText(`v${VERSION}`);
    // One click on it checks for a newer version (here, outside the installed app, it says it cannot).
    await page.getByTestId('app-version').click();
    await expect(toastText(page)).toContainText('Updates are only checked in the installed app.');
    await page.getByTestId('btn-help-menu').click();
    await page.getByTestId('btn-help').click();
    await expect(page.getByTestId('help-updates')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('old-version')).toHaveCount(0);
    await expect(page.getByTestId('update-banner')).toHaveCount(0);

    // A newer version was found and downloads by itself.
    await send({ state: 'available', version: '9.9.9' });
    await expect(page.getByTestId('old-version')).toHaveText('Older version');
    await expect(page.getByTestId('update-banner')).toContainText(`You are on an older version (${VERSION}). Version 9.9.9 is downloading`);
    await expect(toastText(page)).toContainText('You are on an older version.');
    await send({ state: 'downloading', version: '9.9.9', percent: 40 });
    await expect(page.getByTestId('update-banner')).toContainText('(40%)');
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('nav-set_pc').click();
    await expect(page.getByTestId('update-state')).toContainText('This is an older version. Downloading version 9.9.9 (40%).');
    await page.keyboard.press('Escape');

    // Downloaded: it installs when the app closes, or now.
    await send({ state: 'ready', version: '9.9.9' });
    await expect(page.getByTestId('update-banner')).toContainText('Version 9.9.9 is ready.');
    await expect(page.getByTestId('update-restart')).toBeVisible();
    await expect(page.getByTestId('old-version')).toBeVisible();

    // It could not be downloaded: the rep is told, with a button to the installer.
    await send({ state: 'manual', version: '9.9.9' });
    await expect(page.getByTestId('update-banner')).toContainText('could not be downloaded by itself');
    await page.getByTestId('update-download').click();
    await expect.poll(async () => (await a.dialed()).at(-1)).toBe('https://github.com/Lp21-Apps/Auto-Dialer/releases/latest');

    // Back on the latest version: the marks go away.
    await send({ state: 'none' });
    await expect(page.getByTestId('old-version')).toHaveCount(0);
    await expect(page.getByTestId('update-banner')).toHaveCount(0);
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

const SIX = [
  'Name\tCompany\tCountry\tMobile',
  ...['Ana', 'Boris', 'Cveta', 'Dimo', 'Eva', 'Filip'].map((n, i) => `${n} Test\tFirm ${i}\tBulgaria\t088412774${i}`),
].join('\n');

test('dark colours, the voicemail script, double dial, the recap after a session and overdue calls at start-up', async () => {
  const profile = newProfile();
  let a = await launch(profile);
  let { page } = a;
  const errors = errorsOf(a);
  // Asked of the app itself: on the test machine the page does not follow it, on Windows it does.
  const dark = () => a.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource === 'dark' && nativeTheme.shouldUseDarkColors);
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, SIX);

    // Colours: dark and light by choice, whatever Windows uses.
    for (const [theme, want] of [['dark', true], ['light', false], ['dark', true]] as const) {
      await page.getByTestId('btn-settings').click();
      await page.getByTestId('nav-set_look').click();
      await page.getByTestId('set-theme').selectOption(theme);
      await page.getByTestId('nav-set_calling').click();
      if (theme === 'dark') await page.getByTestId('set-double').check();
      await page.getByTestId('settings-save').click();
      await expect.poll(dark).toBe(want);
    }

    // Voicemail: key V shows what to say after the beep, with the lead's name filled in.
    await key(page, 'v');
    await expect(page.getByTestId('voicemail')).toBeVisible();
    await page.getByTestId('vm-text').fill('Hi {first name}, I will call again tomorrow.');
    await expect(page.getByTestId('vm-log')).toBeDisabled();
    await page.getByTestId('vm-edit').click();
    await page.getByTestId('vm-edit').click();
    await expect(page.getByTestId('vm-read')).toHaveText('Hi Ana, I will call again tomorrow.');
    await key(page, 'v');
    await expect(page.getByTestId('pitch-panel')).toHaveCount(0);
    await key(page, 'v');
    await expect(page.getByTestId('vm-read')).toBeVisible();

    // Double dial: the first No Answer calls Ana again and is not counted.
    await page.getByTestId('btn-start').click();
    await expect.poll(a.dialed).toEqual(['tel:+359884127740']);
    await key(page, '1');
    await expect(toastText(page)).toContainText('Ana Test: no answer. Calling once more.');
    await expect.poll(a.dialed).toEqual(['tel:+359884127740', 'tel:+359884127740']);
    await expect(page.getByTestId('current-name')).toHaveText('Ana Test');
    // The message is left: one button logs Voicemail and the session moves on.
    await page.getByTestId('vm-log').click();
    await expect(toastText(page)).toContainText('Ana Test: Voicemail');
    await expect(page.getByTestId('current-name')).toHaveText('Boris Test');

    // Five more results finish the list (Ana waits for her retry): the recap opens by itself.
    for (let i = 0; i < 5; i++) await key(page, '4');
    await key(page, '4');
    await expect(page.getByTestId('recap-modal')).toBeVisible();
    await expect(page.getByTestId('recap-text')).toContainText('7');
    await page.keyboard.press('Escape');
  } finally {
    await a.close();
  }

  // A callback that was promised for yesterday: the Agenda opens at start-up.
  const db = new Database(join(profile, 'auto-next-dialer.db'));
  db.prepare("UPDATE leads SET status = 'Callback', callback_at = ?, pending_retry = 0 WHERE name = 'Ana Test'").run(Date.now() - DAY);
  db.close();
  a = await launch(profile);
  page = a.page;
  try {
    await expect(page.getByTestId('agenda-modal')).toBeVisible();
    await expect(toastText(page)).toContainText('1 call you promised is overdue.');
    expect(await dark()).toBe(true);
    // Switched off, it stays closed.
    await page.keyboard.press('Escape');
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('nav-set_day').click();
    await page.getByTestId('set-agenda-start').uncheck();
    await page.getByTestId('settings-save').click();
  } finally {
    await a.close();
  }
  a = await launch(profile);
  try {
    await a.page.waitForTimeout(800);
    await expect(a.page.getByTestId('agenda-modal')).toHaveCount(0);
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

test('the pitch is laid out for reading: headings, points, the lead marked, and a big view', async () => {
  const a = await launch();
  const { page } = a;
  const errors = errorsOf(a);
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, TEAM);
    await key(page, 't');
    await page.getByTestId('pitch-text').fill('# Opening\nHi {first name}, I am calling **today** about {company}.\n\nIf they say no:\n- Ask why');
    await page.getByTestId('pitch-edit').click();
    await page.getByTestId('btn-start').click();
    const read = page.getByTestId('pitch-read');
    await expect(read).toHaveText('Opening\nHi Ivan, I am calling today about Balkan Freight.\n\nIf they say no:\n- Ask why');
    await expect(read.locator('.pLine.h')).toHaveText(['Opening', 'If they say no:']);
    await expect(read.locator('.pLine.li')).toHaveText(['- Ask why']);
    await expect(read.locator('mark')).toHaveText(['Ivan', 'Balkan Freight']);
    await expect(read.locator('b')).toHaveText(['today']);
    expect(await read.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(17);

    // The CRM gave no time difference: the lead's local time is worked out from the country.
    await expect(page.getByTestId('current-tz')).toContainText('worked out from the country');
    await expect(page.getByTestId('lead-tz').first()).toHaveText(/^[+-]\d/);

    // Big view: the panel takes most of the window, the call card stays reachable, and it is remembered.
    const width = async () => (await page.getByTestId('pitch-panel').boundingBox())!.width;
    const before = await width();
    await page.getByTestId('pitch-wide').click();
    await expect(page.getByTestId('pitch-wide')).toHaveText('Smaller');
    expect(await width()).toBeGreaterThan(before);
    const card = (await page.getByTestId('status-buttons').boundingBox())!;
    const panel = (await page.getByTestId('pitch-panel').boundingBox())!;
    expect(card.x + card.width).toBeLessThanOrEqual(panel.x + 1);
    await page.getByTestId('pitch-wide').click();
    await expect(page.getByTestId('pitch-wide')).toHaveText('Bigger');
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

test('a Wrong Number lead comes back only when its number is changed', async () => {
  const a = await launch();
  const { page } = a;
  const errors = errorsOf(a);
  const editIvan = async () => {
    await filterBy(page, 'filter', 'Wrong Number');
    await rows(page).filter({ hasText: 'Ivan Ivanov' }).getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByTestId('edit-modal')).toBeVisible();
  };
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, TEAM);
    await page.getByTestId('btn-start').click();
    await key(page, '6');
    await expect(toastText(page)).toContainText('Ivan Ivanov: Wrong Number (removed from the list)');
    await key(page, 'p');

    // Setting it back to Queued by hand does nothing while the number is the same.
    await editIvan();
    await expect(page.getByTestId('edit-wrong-hint')).toBeVisible();
    await page.getByTestId('edit-status').selectOption('Queued');
    await page.getByTestId('edit-save').click();
    await expect(toastText(page)).toContainText('Ivan Ivanov stays Wrong Number until the mobile or work number is changed.');
    await expect(rows(page).filter({ hasText: 'Ivan Ivanov' })).toContainText('Wrong Number');

    // A new mobile number: back in the queue, and called on that number.
    await editIvan();
    await page.locator('#e_mobile').fill('0884127799');
    await page.getByTestId('edit-save').click();
    await expect(toastText(page)).toContainText('Ivan Ivanov has a new number and is back in the queue.');
    await expect(rows(page)).toHaveCount(0); // nobody is Wrong Number any more
    await filterBy(page, 'filter', 'all');
    await expect(rows(page).filter({ hasText: 'Ivan Ivanov' })).toContainText('Queued');
    await rows(page).filter({ hasText: 'Ivan Ivanov' }).getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByTestId('edit-clean')).toContainText('+359884127799');
    await expect(page.getByTestId('edit-wrong-hint')).toHaveCount(0);
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

test('Claude writes and improves the pitch, briefs before a call, and My results shows the pitch table and the funnel', async () => {
  const claude = await fakeClaude();
  const profile = newProfile();
  let a = await launch(profile, { AUTO_DIALER_CLAUDE_TEST_URL: claude.url });
  let { page } = a;
  const errors = errorsOf(a);
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, TEAM);
    await key(page, 't');

    // Without a key the button leads to the setup.
    await page.getByTestId('pitch-write').click();
    await page.getByTestId('write-pitch-brief').fill('We sell freight software to logistics companies. I want a demo.');
    await page.getByTestId('write-pitch-go').click();
    await expect(page.getByTestId('claude-modal')).toBeVisible();
    await page.getByTestId('claude-key').fill('sk-ant-test-key');
    await page.getByTestId('claude-save').click();
    await expect(page.getByTestId('claude-modal')).toHaveCount(0);

    // Claude writes a first pitch from the description: it becomes a new pitch, laid out for reading.
    await page.getByTestId('pitch-write').click();
    await page.getByTestId('write-pitch-brief').fill('We sell freight software to logistics companies. I want a demo.');
    await page.getByTestId('write-pitch-go').click();
    await expect(page.getByTestId('write-pitch-modal')).toHaveCount(0);
    await expect(page.getByTestId('pitch-select')).toHaveValue(/.+/);
    await expect(page.getByTestId('pitch-select').locator('option:checked')).toHaveText('Pitch by Claude');
    await page.getByTestId('pitch-edit').click(); // Done: reading view
    await expect(page.getByTestId('pitch-read').locator('.pLine.h')).toHaveText(['Opening:', 'Close:']);
    expect(claude.seen.at(-1)!.user).toContain('We sell freight software');

    // A call with the pitch open is counted for that pitch.
    await page.getByTestId('btn-start').click();
    await expect(page.getByTestId('current-name')).toHaveText('Ivan Ivanov');
    await page.getByTestId('notes').fill('Already has a supplier');
    await page.getByTestId('notes').blur();
    await key(page, '4'); // Not Interested
    await expect(page.getByTestId('current-name')).toHaveText('Maria Koleva');
    await key(page, '1'); // No Answer: Maria will be called again
    await key(page, 'p'); // pause on Elena

    // Improve: Claude gets the pitch, the numbers and the note, and the result is reviewed before it is kept.
    await page.getByTestId('pitch-improve').click();
    await expect(page.getByTestId('improve-info')).toContainText('2 calls so far');
    await page.getByTestId('improve-wish').fill('Shorter opening');
    await page.getByTestId('improve-go').click();
    await expect(page.getByTestId('improve-changes')).toContainText('Shorter opening, because people hung up early.');
    const sent = claude.seen.at(-1)!.user;
    expect(sent).toContain('Calls: 2');
    expect(sent).toContain('Not interested: 1');
    expect(sent).toContain('- [Not Interested] Already has a supplier');
    expect(sent).toContain('<rep_asks>\nShorter opening\n</rep_asks>');
    expect(sent).not.toContain('0884127731');
    await page.getByTestId('improve-keep-new').click();
    await expect(toastText(page)).toContainText('Saved as "Pitch by Claude v2"');
    await expect(page.getByTestId('pitch-select').locator('option:checked')).toHaveText('Pitch by Claude v2');
    await expect(page.getByTestId('pitch-select').locator('option')).toHaveText(['Pitch by Claude', 'Pitch by Claude v2']);
    await expect(page.getByTestId('pitch-read')).toContainText('Many of our customers kept their supplier.');

    // Brief: offered for someone who was called before, with the history sent along.
    // (On a narrow window the pitch floats over the right side of the list: put it away to reach the Filter button.)
    await key(page, 't');
    await filterBy(page, 'filter', 'all');
    await key(page, 't');
    await key(page, '2'); // Elena: Pitched (asks for a follow-up)
    await page.getByTestId('cb-none').click();
    await expect(page.getByTestId('next-up')).toHaveText('Maria Koleva'); // paused: Maria is next
    await page.getByTestId('btn-brief').click();
    await expect(page.getByTestId('brief-text')).toContainText('Open with: Hi Maria, I have the prices you asked for.');
    expect(claude.seen.at(-1)!.system).toContain('You brief a sales rep');
    expect(claude.seen.at(-1)!.user).toContain('(today): No Answer');
    expect(claude.seen.at(-1)!.user).toContain('Gatekeeper');

    // My results: the funnel counts people, and each pitch has its own row.
    await page.getByTestId('btn-results').click();
    await expect(page.getByTestId('funnel-called')).toContainText('3');
    await expect(page.getByTestId('funnel-reached')).toContainText('2');
    await expect(page.getByTestId('funnel-pitched')).toContainText('1');
    await expect(page.getByTestId('funnel-meetings')).toContainText('0');
    const scripts = page.getByTestId('res-scripts').locator('tbody tr');
    await expect(scripts).toHaveCount(2);
    await expect(scripts.filter({ hasText: 'Pitch by Claude v2' })).toContainText('too few');
    await page.keyboard.press('Escape');
  } finally {
    await a.close();
    await claude.close();
  }

  // After 30 calls with a pitch the app offers to improve it; "Not now" waits for more calls.
  const db = new Database(join(profile, 'auto-next-dialer.db'));
  const lead = db.prepare("SELECT id, list_id FROM leads WHERE name = 'Ivan Ivanov'").get() as { id: string; list_id: string };
  const add = db.prepare("INSERT INTO call_records (id, lead_id, list_id, started_at, ended_at, duration_sec, status, note, source, script) VALUES (?, ?, ?, ?, ?, 20, 'No Answer', '', 'uri', 'Pitch by Claude v2')");
  for (let i = 0; i < 30; i++) add.run('bulk' + i, lead.id, lead.list_id, Date.now() - DAY - i * 60_000, Date.now() - DAY - i * 60_000 + 20_000);
  db.close();
  a = await launch(profile);
  page = a.page;
  try {
    await expect(page.getByTestId('improve-hint')).toContainText('31 calls');
    await page.getByTestId('improve-hint-later').click();
    await expect(page.getByTestId('improve-hint')).toHaveCount(0);
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

test('everything fits on one screen: the window does not scroll and the result buttons stay in view', async () => {
  const a = await launch();
  const { page } = a;
  const errors = errorsOf(a);
  try {
    await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 690));
    await page.getByTestId('tour-skip').click();
    const many = ['Industry\tCountry\tCompany\tJob Title\tName\tMobile\tEmail\tNotes']
      .concat(Array.from({ length: 40 }, (_, i) => `Logistics\tBulgaria\tFirm ${i}\tCEO\tLead ${i}\t08841277${String(i).padStart(2, '0')}\tlead${i}@example.com\tA long note about this lead`))
      .join('\n');
    await pasteList(page, many);
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('set-test').check();
    await page.getByTestId('settings-save').click();
    await page.getByTestId('setup-dismiss').click();
    await key(page, 'p');
    await expect(page.getByTestId('current-name')).toHaveText('Lead 0');

    // The window itself has nothing to scroll: the columns scroll on their own.
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
    // The top bar is one row, and the lead, the notes box, the result buttons and the controls are all on screen.
    expect(await page.locator('header.top').evaluate((el) => (el as HTMLElement).offsetHeight)).toBeLessThan(60);
    // In the evening and at weekends the card has one more line (the "late there" warning) and scrolls on a low window:
    // then the number may sit just under the fold, while the notes and the buttons stay pinned.
    const warned = (await page.getByTestId('time-warn').count()) > 0;
    for (const id of ['current-name', ...(warned ? [] : ['current-number']), 'notes', 'status-na', 'status-mb', 'btn-start', 'btn-undo']) {
      await expect(page.getByTestId(id)).toBeInViewport({ ratio: 0.99 });
    }
    // Scrolling the call column to its end shows the numbers, and the notes box and the result buttons are still there.
    await page.getByTestId('stats').scrollIntoViewIfNeeded();
    await expect(page.getByTestId('btn-results')).toBeInViewport();
    await expect(page.getByTestId('notes')).toBeInViewport({ ratio: 0.99 });
    await expect(page.getByTestId('status-na')).toBeInViewport({ ratio: 0.99 });
    // The list fills the height: its last row on screen is close to the bottom of the window.
    const wrap = await page.locator('.tableWrap').boundingBox();
    expect(wrap!.y + wrap!.height).toBeGreaterThan(690 - 40);

    // Adding a lead by hand: the boxes open on request and close again.
    await expect(page.getByTestId('add-form')).toHaveCount(0);
    await page.getByTestId('btn-add').click();
    await page.getByTestId('btn-add-lead').click();
    await expect(page.getByTestId('add-form').getByPlaceholder('Name')).toBeFocused();
    await page.getByTestId('add-close').click();
    await expect(page.getByTestId('add-form')).toHaveCount(0);
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

test('retries wait for another time of day, and the list can have lower rows', async () => {
  const a = await launch(newProfile(), { AUTO_DIALER_TEST_SETTINGS: '' }); // the settings a new user gets
  const { page } = a;
  const errors = errorsOf(a);
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, TEAM);
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('nav-set_calling').click();
    await expect(page.getByTestId('set-retry-spread')).toBeChecked(); // on from the start
    await page.getByTestId('nav-set_look').click();
    await page.getByTestId('set-compact').check();
    await page.getByTestId('settings-save').click();

    // Lower rows: one line each.
    const row = await rows(page).first().boundingBox();
    expect(Math.round(row!.height)).toBe(34);

    await key(page, 'p');
    await expect(page.getByTestId('current-name')).toHaveText('Ivan Ivanov');
    await key(page, '1'); // No Answer
    await expect(toastText(page)).toContainText('Ivan Ivanov: No Answer (will retry at another time of day)');
    await expect(page.getByTestId('current-name')).toHaveText('Maria Koleva');
    await key(page, '3'); // Voicemail
    await expect(page.getByTestId('current-name')).toHaveText('Elena Petrova');
    await key(page, '4'); // Not Interested: one more click says why
    await expect(page.getByTestId('reason-modal')).toContainText('Elena Petrova said no');
    await expect(page.getByTestId('current-name')).toHaveText('Elena Petrova'); // nothing is saved before the answer
    await page.keyboard.press('2');
    await expect(page.getByTestId('reason-modal')).toHaveCount(0);
    await expect(rows(page).filter({ hasText: 'Elena Petrova' })).toHaveCount(0); // out of the list, like every Not Interested

    // Only the two that did not answer are left: they are not dialed again now.
    await expect(page.getByTestId('current-card')).toHaveAttribute('data-state', 'retry-wait');
    await expect(page.getByTestId('retry-text')).toContainText('2 leads did not answer and wait for another time of day. The next one is back at');
    await expect(page.getByTestId('btn-start')).toHaveText('Start');
    await key(page, 'p');
    expect(await a.dialed()).toHaveLength(3);

    // A row can still be called by hand.
    await rows(page).first().getByTestId('row-call').click();
    await expect(page.getByTestId('current-name')).toHaveText('Ivan Ivanov');
    expect(await a.dialed()).toHaveLength(4);
    await key(page, '4');
    await page.getByTestId('reason-skip').click(); // no reason is fine too

    // Switched off, the lead that is left is next again right away.
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('nav-set_calling').click();
    await page.getByTestId('set-retry-spread').uncheck();
    await page.getByTestId('nav-set_look').click();
    await page.getByTestId('set-compact').uncheck();
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('next-up')).toHaveText('Maria Koleva');
    expect(Math.round((await rows(page).first().boundingBox())!.height)).toBe(52);
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

test('Claude writes objection answers and voicemails, and a pitch from an attached document', async () => {
  const claude = await fakeClaude();
  const profile = newProfile();
  const a = await launch(profile, { AUTO_DIALER_CLAUDE_TEST_URL: claude.url });
  const { page } = a;
  const errors = errorsOf(a);
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, TEAM);
    await key(page, 't');
    // Without a key the button leads to the setup.
    await page.getByTestId('tab-voicemail').click();
    await page.getByTestId('vm-write').click();
    await page.getByTestId('claude-key').fill('sk-ant-test-key');
    await page.getByTestId('claude-save').click();
    await expect(page.getByTestId('claude-modal')).toHaveCount(0);

    // Without a pitch there is nothing to work from, until a document is attached: then it works without a pitch.
    const agenda = join(profile, 'Summit agenda.txt');
    writeFileSync(agenda, 'Logistics Summit 2027\nDay 1: keynote on empty kilometres\nDay 2: workshops');
    await page.getByTestId('vm-write').click();
    await expect(page.getByTestId('claude-write-need')).toBeVisible();
    await expect(page.getByTestId('claude-write-go')).toBeDisabled();
    await a.openFrom(agenda);
    await page.getByTestId('claude-write-attach').click();
    await expect(page.getByTestId('claude-write-doc-name')).toContainText('Summit agenda.txt');
    await page.getByTestId('claude-write-wish').fill('Mention the date.');
    await page.getByTestId('claude-write-go').click();
    await expect(page.getByTestId('claude-write-modal')).toHaveCount(0);
    expect(claude.seen.at(-1)!.system).toContain('You write voicemail scripts');
    expect(claude.seen.at(-1)!.user).toContain('There is no pitch yet');
    expect(claude.seen.at(-1)!.user).toContain('<document name="Summit agenda.txt">\nLogistics Summit 2027');
    expect(claude.seen.at(-1)!.user).toContain('Mention the date.');
    expect(claude.seen.at(-1)!.user).not.toContain('<pitch>');
    // The voicemail that fits the lead shows by itself: nobody was called yet, so it is the first one.
    await expect(page.getByTestId('vm-which')).toContainText('First voicemail');
    await expect(page.getByTestId('vm-read')).toContainText('I am calling about freight costs');
    await expect(page.getByTestId('vm-read')).not.toContainText('my last try');
    await page.getByTestId('vm-all').click();
    await expect(page.getByTestId('vm-read').locator('.pLine.h')).toHaveText(['First voicemail:', 'Second voicemail:', 'Last voicemail:']);
    await page.getByTestId('vm-all').click();

    // A text document: Claude gets its text, and the description is optional.
    await page.getByTestId('tab-pitch').click();
    await page.getByTestId('pitch-write').click();
    await expect(page.getByTestId('write-pitch-go')).toBeDisabled();
    await a.openFrom(agenda);
    await page.getByTestId('write-pitch-attach').click();
    await expect(page.getByTestId('write-pitch-doc-name')).toContainText('Summit agenda.txt');
    await expect(page.getByTestId('write-pitch-go')).toBeEnabled();
    await page.getByTestId('write-pitch-go').click();
    await expect(page.getByTestId('write-pitch-modal')).toHaveCount(0);
    expect(claude.seen.at(-1)!.user).toContain('<document name="Summit agenda.txt">\nLogistics Summit 2027');
    expect(claude.seen.at(-1)!.user).not.toContain('<offer>');
    expect(claude.seen.at(-1)!.pdf).toBe('');
    await expect(page.getByTestId('pitch-select').locator('option:checked')).toHaveText('Pitch by Claude');

    // A PDF goes to Claude as the file itself. Removing it sends nothing.
    const pdf = join(profile, 'agenda.pdf');
    writeFileSync(pdf, '%PDF-1.4\n% a stand-in for a real file\n');
    await page.getByTestId('pitch-write').click();
    await a.openFrom(pdf);
    await page.getByTestId('write-pitch-attach').click();
    await expect(page.getByTestId('write-pitch-doc-name')).toContainText('agenda.pdf');
    await expect(page.getByTestId('write-pitch-doc-name')).toContainText('PDF');
    await page.getByTestId('write-pitch-brief').fill('I want them to buy a ticket.');
    await page.getByTestId('write-pitch-go').click();
    await expect(page.getByTestId('write-pitch-modal')).toHaveCount(0);
    expect(Buffer.from(claude.seen.at(-1)!.pdf, 'base64').toString()).toContain('%PDF-1.4');
    expect(claude.seen.at(-1)!.user).toContain('I want them to buy a ticket.');
    // Something that is not a document is refused with a reason.
    const bad = join(profile, 'old.doc');
    writeFileSync(bad, 'x');
    await page.getByTestId('pitch-write').click();
    await a.openFrom(bad);
    await page.getByTestId('write-pitch-attach').click();
    await expect(toastText(page)).toContainText('Old DOC files cannot be read');
    await expect(page.getByTestId('write-pitch-doc-name')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('pitch-edit').click(); // Done: reading view

    // Objection answers: the new ones are added, the one that is already there is not doubled.
    await page.getByTestId('tab-objections').click();
    await expect(page.getByTestId('objection')).toHaveCount(4);
    await page.getByTestId('objections-write').click();
    await page.getByTestId('claude-write-wish').fill('They say they use Excel');
    await a.openFrom(pdf);
    await page.getByTestId('claude-write-attach').click();
    await expect(page.getByTestId('claude-write-doc-name')).toContainText('agenda.pdf');
    await page.getByTestId('claude-write-go').click();
    await expect(page.getByTestId('claude-write-modal')).toHaveCount(0);
    expect(Buffer.from(claude.seen.at(-1)!.pdf, 'base64').toString()).toContain('%PDF-1.4'); // the document went along
    expect(claude.seen.at(-1)!.user).toContain('<pitch>');
    await expect(page.getByTestId('objection')).toHaveCount(6);
    await expect(toastText(page)).toContainText('Claude added 2 objection answers.');
    expect(claude.seen.at(-1)!.user).toContain('They say they use Excel');
    expect(claude.seen.at(-1)!.user).toContain('- Too expensive');
    await page.getByTestId('objection').filter({ hasText: 'We use Excel' }).click();
    await expect(page.getByTestId('objection-answer')).toContainText('Many of our clients did');

    // Voicemails from the pitch: writing again asks before it replaces the ones that are there.
    await page.getByTestId('tab-voicemail').click();
    await page.getByTestId('vm-write').click();
    await page.getByTestId('claude-write-go').click();
    await expect(page.getByTestId('ask-dialog')).toContainText('replaces the voicemail text');
    await page.getByTestId('ask-cancel').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('claude-write-modal')).toHaveCount(0);

    // Everything in one go: the pitch, then the objection answers and the voicemails written from it.
    await page.getByTestId('tab-pitch').click();
    await page.getByTestId('pitch-write').click();
    await page.getByTestId('write-pitch-brief').fill('We sell tickets to the Logistics Summit.');
    await page.getByTestId('write-pitch-all').check();
    await expect(page.getByTestId('write-pitch-foot')).toContainText('the voicemails are replaced');
    const before = claude.seen.length;
    await page.getByTestId('write-pitch-go').click();
    await expect(page.getByTestId('write-pitch-modal')).toHaveCount(0);
    expect(claude.seen.slice(before).map((r) => r.system.split('\n')[0].slice(0, 40))).toEqual([
      'You write cold-call pitch scripts for a ', 'You write short answers to common object', 'You write voicemail scripts for a sales ',
    ]);
    expect(claude.seen.at(-1)!.user).toContain('<pitch>\nOpening:'); // written from the pitch Claude just made
  } finally {
    await a.close();
    await claude.close();
  }
  expect(errors).toEqual([]);
});

test('stars, hidden columns, the shortcut card and remembered import columns', async () => {
  const profile = newProfile();
  let a = await launch(profile);
  let { page } = a;
  const errors = errorsOf(a);
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, TEAM);

    // A star: the lead is marked, shows under Starred, counts as warm, and is called first.
    const elena = rows(page).filter({ hasText: 'Elena Petrova' });
    await expect(elena.getByTestId('row-star')).toHaveAttribute('aria-pressed', 'false');
    await elena.getByTestId('row-star').click();
    await expect(elena.getByTestId('row-star')).toHaveAttribute('aria-pressed', 'true');
    await expect(elena.getByTestId('lead-warm')).toHaveAttribute('title', /You starred this lead/);
    await filterBy(page, 'filter', 'starred');
    expect(await rowNames(page)).toEqual(['Elena Petrova']);
    await filterBy(page, 'filter', 'all');
    await expect(rows(page)).toHaveCount(3);
    await key(page, 'p');
    await expect(page.getByTestId('current-name')).toHaveText('Elena Petrova'); // third in the list, first to be called
    await key(page, 'p');

    // Columns: hiding takes the column off the screen, not out of the lead.
    await expect(page.getByTestId('lead-email').first()).toBeVisible();
    await page.getByTestId('btn-columns').click();
    await page.getByTestId('col-email').uncheck();
    await expect(page.getByTestId('columns-menu')).toBeVisible(); // ticking does not close the menu
    await page.getByTestId('col-industry').uncheck();
    await expect(page.getByTestId('lead-email')).toHaveCount(0);
    await expect(page.getByTestId('lead-industry')).toHaveCount(0);
    await expect(page.locator('table.leads thead th')).toHaveText(['', /Timezone/, /Country/, /Company/, /Job Title/, /Name/, 'Mobile', 'Work Number', 'Notes', /Status/, /Calls/, '']);
    await expect(page.getByTestId('btn-columns')).toContainText('Columns (2 hidden)');
    await page.keyboard.press('Escape');
    await expect(rows(page).first().getByTestId('lead-status')).toBeVisible();
    // The hidden details are still there: search finds them, and the edit box shows them.
    await page.getByTestId('search').fill('maria@example.com');
    expect(await rowNames(page)).toEqual(['Maria Koleva']);
    await page.getByTestId('search').fill('');

    // The shortcut card opens on the ? key.
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Shift+?');
    await expect(page.getByTestId('keys-modal')).toContainText('Skip this lead');
    await expect(page.getByTestId('keys-statuses').locator('tr')).not.toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('keys-modal')).toHaveCount(0);
    await a.close();

    // After a restart the star and the hidden columns are as they were left.
    a = await launch(profile);
    page = a.page;
    await expect(rows(page).filter({ hasText: 'Elena Petrova' }).getByTestId('row-star')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('lead-email')).toHaveCount(0);
    await page.getByTestId('btn-columns').click();
    await page.getByTestId('col-all').click();
    await expect(page.getByTestId('lead-email').filter({ hasText: 'maria@example.com' })).toHaveCount(1); // nothing was lost
    await expect(page.getByTestId('lead-industry').first()).toHaveText('Logistics');
    await page.keyboard.press('Escape');

    // Import: a sheet with its own headers is matched by hand once, and by itself the next time.
    const sheet = (rowsText: string[]) => ['Contact\tReach\tOffice\tRemarks', ...rowsText].join('\n');
    await page.getByTestId('btn-add').click();
    await page.getByTestId('btn-paste').click();
    await page.getByTestId('paste-text').fill(sheet(['Petar Petrov\t0884127741\tAlpha Ltd\tfirst']));
    await expect(page.getByTestId('import-remembered')).toHaveCount(0);
    await page.getByTestId('import-header').check();
    await page.getByTestId('import-col-0').selectOption('name');
    await page.getByTestId('import-col-1').selectOption('mobile');
    await page.getByTestId('import-col-2').selectOption('company');
    await page.getByTestId('import-col-3').selectOption('notes');
    await page.getByTestId('import-go').click();
    await expect(page.getByTestId('import-modal')).toHaveCount(0);
    await expect(rows(page).filter({ hasText: 'Petar Petrov' }).getByTestId('lead-company')).toHaveText('Alpha Ltd');
    await page.getByTestId('btn-add').click();
    await page.getByTestId('btn-paste').click();
    await page.getByTestId('paste-text').fill(sheet(['Georgi Georgiev\t0884127742\tBeta Ltd\tsecond']));
    await expect(page.getByTestId('import-remembered')).toBeVisible();
    await expect(page.getByTestId('import-header')).toBeChecked();
    await expect(page.getByTestId('import-col-2')).toHaveValue('company');
    await expect(page.getByTestId('import-col-3')).toHaveValue('notes');
    await page.getByTestId('import-go').click();
    await expect(rows(page).filter({ hasText: 'Georgi Georgiev' }).getByTestId('lead-company')).toHaveText('Beta Ltd');
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

test('reasons for a no, the day plan, several leads at once, movable columns, the coach and the backup folder', async () => {
  const claude = await fakeClaude();
  const profile = newProfile();
  const env = { AUTO_DIALER_CLAUDE_TEST_URL: claude.url, AUTO_DIALER_TEST_SETTINGS: '{"retrySpread":false}' }; // the reason question as a new user gets it
  let a = await launch(profile, env);
  let { page } = a;
  const errors = errorsOf(a);
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, TEAM);

    // Not Interested asks why. Cancel keeps the call; a click saves the result with the reason.
    await rows(page).filter({ hasText: 'Ivan Ivanov' }).getByTestId('row-call').click();
    await key(page, '4');
    await expect(page.getByTestId('reason-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('current-name')).toHaveText('Ivan Ivanov');
    await key(page, '4');
    await expect(page.getByTestId('reason-2')).toContainText('No need');
    await expect(page.getByTestId('reason-5')).toContainText('Unknown Reason');
    await expect(page.getByTestId('reason-modal')).not.toContainText('Has a supplier');
    // Key 6: the issue in the rep's own words. Digits typed there are text, not shortcuts.
    await expect(page.getByTestId('reason-own-save')).toBeDisabled();
    await page.keyboard.press('6');
    await expect(page.getByTestId('reason-own')).toBeFocused();
    // 1.22: all 80 characters and the rep's capitals are kept.
    const own = 'Contract with SAP until 2028, ask again in the spring once the new budget is set';
    expect(own).toHaveLength(80);
    await page.keyboard.type(own);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('reason-modal')).toHaveCount(0);
    await expect(rows(page)).toHaveCount(2);
    await page.getByTestId('btn-results').click();
    await expect(page.getByTestId('res-reasons')).toContainText(own);
    // The chart of pickups by country and hour.
    await expect(page.getByTestId('res-heat').locator('tbody th')).toHaveText(['Bulgaria']);
    await expect(page.getByTestId('res-heat').locator('tbody td:not(.none)')).toHaveText(['100']);
    // The coach needs a week with enough calls in it.
    await page.getByTestId('btn-coach').click();
    await page.getByTestId('coach-go').click();
    await page.getByTestId('claude-key').fill('sk-ant-test-key');
    await page.getByTestId('claude-save').click();
    await expect(page.getByTestId('claude-modal')).toHaveCount(0);
    await page.getByTestId('btn-results').click();
    await page.getByTestId('btn-coach').click();
    await page.getByTestId('coach-go').click();
    await expect(toastText(page)).toContainText('There are only 1 call(s) in the last 7 days');
    await page.keyboard.press('Escape');

    // Plan my day: one line per country with leads still to call, and a way to work on just that country.
    await page.getByTestId('btn-plan').click();
    await expect(page.getByTestId('plan-row')).toHaveCount(1);
    await expect(page.getByTestId('plan-row').locator('td').nth(0)).toHaveText('Bulgaria');
    await expect(page.getByTestId('plan-row').locator('td').nth(1)).toHaveText('2');
    if (await page.getByTestId('plan-work').count()) {
      await page.getByTestId('plan-work').click();
      await expect(page.getByTestId('filter-country')).toHaveValue('Bulgaria');
      await page.getByTestId('view-reset').click();
    } else await page.keyboard.press('Escape'); // late in the evening Bulgaria is closed for today

    // Several leads at once: tick, then star them together.
    const maria = rows(page).filter({ hasText: 'Maria Koleva' });
    const elena = rows(page).filter({ hasText: 'Elena Petrova' });
    await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
    await maria.getByTestId('row-select').check();
    await expect(page.getByTestId('bulk-count')).toHaveText('1 selected');
    await page.getByTestId('select-all').check();
    await expect(page.getByTestId('bulk-count')).toHaveText('2 selected');
    await page.getByTestId('bulk-star').click();
    await expect(maria.getByTestId('row-star')).toHaveAttribute('aria-pressed', 'true');
    await expect(elena.getByTestId('row-star')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('select-all').uncheck();
    await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
    // Delete with undo.
    await elena.getByTestId('row-select').check();
    await page.getByTestId('bulk-delete').click();
    await expect(page.getByTestId('ask-dialog')).toContainText('Delete 1 lead and their call history?');
    await page.getByTestId('ask-ok').click();
    await expect(rows(page)).toHaveCount(1);
    await page.getByTestId('bulk-undo-btn').click();
    await expect(rows(page)).toHaveCount(2);
    // Move to another list, with undo.
    await page.getByTestId('list-options').click();
    await page.getByRole('menuitem', { name: 'New list' }).click();
    await page.getByTestId('ask-input').fill('Second');
    await page.getByTestId('ask-ok').click();
    await expect(page.getByTestId('list-title')).toContainText('Second');
    await page.getByTestId('list-select').selectOption({ index: 0 });
    await expect(rows(page)).toHaveCount(2);
    await elena.getByTestId('row-select').check();
    await page.getByTestId('bulk-move').selectOption({ label: 'Second' });
    await expect(rows(page)).toHaveCount(1);
    await expect(toastText(page)).toContainText('1 lead moved to "Second", with their history.');
    await expect(page.getByTestId('list-select').locator('option')).toHaveText([/\(2\)/, 'Second (1)']); // 1 shown and Ivan, who is removed
    await page.getByTestId('bulk-undo-btn').click();
    await expect(rows(page)).toHaveCount(2);

    // Columns: drag a title onto another to move it, drag its edge to make it wider.
    const heads = page.locator('table.leads thead th');
    await expect(heads.nth(1)).toContainText('Timezone');
    await page.locator('th[data-col="industry"]').dragTo(page.locator('th[data-col="timezone"]'));
    await expect(heads.nth(1)).toContainText('Industry');
    await expect(heads.nth(2)).toContainText('Timezone');
    await expect(rows(page).first().locator('td').nth(1)).toHaveText('Retail');
    const before = (await page.locator('th[data-col="industry"]').boundingBox())!.width;
    const grip = (await page.getByTestId('grip-industry').boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 + 70, grip.y + grip.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await page.locator('th[data-col="industry"]').boundingBox())!.width - before)).toBe(70);
    await expect(heads.nth(1)).toContainText('Industry'); // making it wider did not sort or move anything
    await expect(page.getByTestId('view-bar')).toHaveCount(0);

    // A folder of your own gets a copy of the backup, at once and then every day.
    const copies = join(profile, 'my-onedrive');
    mkdirSync(copies);
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('nav-set_calling').click();
    await expect(page.getByTestId('set-ask-reason')).toBeChecked();
    await a.openFrom(copies);
    await page.getByTestId('nav-set_pc').click();
    await page.getByTestId('btn-backup-folder').click();
    await expect(page.getByTestId('backup-folder')).toContainText('my-onedrive');
    expect(readdirSync(copies).filter((f) => /^Auto-Next Dialer backup \d{4}-\d{2}-\d{2}\.db$/.test(f))).toHaveLength(1);
    await page.getByTestId('settings-save').click();
    await a.close();

    // A week later in the data: twelve more calls, and the starred leads were added long ago.
    const db = new Database(join(profile, 'auto-next-dialer.db'));
    const one = db.prepare('SELECT id, list_id FROM leads WHERE name = ?').get('Maria Koleva') as { id: string; list_id: string };
    const add = db.prepare("INSERT INTO call_records (id, lead_id, list_id, started_at, ended_at, duration_sec, status, note, source) VALUES (?, ?, ?, ?, ?, 30, ?, ?, 'manual')");
    for (let i = 0; i < 12; i++) add.run('seed' + i, one.id, one.list_id, Date.now() - DAY - i * 60_000, Date.now() - DAY - i * 60_000 + 30_000, i % 3 ? 'No Answer' : 'Pitched', i === 0 ? 'Asked about price, call 0884127732' : '');
    db.prepare('UPDATE leads SET created_at = ? WHERE starred = 1').run(Date.now() - 30 * DAY);
    db.close();

    a = await launch(profile, env);
    page = a.page;
    // The column layout was kept. "Standard layout" puts it back.
    await expect(page.locator('table.leads thead th').nth(1)).toContainText('Industry');
    await page.getByTestId('btn-columns').click();
    await page.getByTestId('col-all').click();
    await expect(page.locator('table.leads thead th').nth(1)).toContainText('Timezone');
    await page.keyboard.press('Escape');

    // The Agenda reminds of starred leads nobody called for a week.
    await page.getByTestId('btn-agenda').click();
    await expect(page.getByTestId('agenda-stars')).toContainText('Starred, not called for 7 days or more (2)');
    await expect(page.getByTestId('agenda-star').first()).toContainText('30 days');
    await page.keyboard.press('Escape');

    // The coach: three points, from numbers and notes without the lead's phone number.
    await page.getByTestId('btn-results').click();
    await page.getByTestId('btn-coach').click();
    await page.getByTestId('coach-go').click();
    await expect(page.getByTestId('coach-text').locator('.coachPoint')).toHaveCount(3);
    await expect(page.getByTestId('coach-text')).toContainText('Change: Call Bulgaria before 11:00.');
    const sent = claude.seen.at(-1)!;
    expect(sent.system).toContain('You coach a sales rep');
    expect(sent.user).toContain('Calls: 13');
    expect(sent.user).toContain('- Contract with SAP until 2028, ask again in the spring once the new budget is set: 1');
    expect(sent.user).toContain('- Pitched: Asked about price, call [number]');
    expect(sent.user).not.toContain('0884127732');
    expect(sent.user).not.toContain('Maria');
  } finally {
    await a.close();
    await claude.close();
  }
  expect(errors).toEqual([]);
});

test('one Filter button, talk time, streaks and how the meetings went', async () => {
  const profile = newProfile();
  let a = await launch(profile);
  let { page } = a;
  const errors = errorsOf(a);
  try {
    await page.getByTestId('tour-skip').click();
    await pasteList(page, TEAM);

    // The filters sit behind one button, which says how many are on.
    await expect(page.getByTestId('btn-filter')).toHaveText(/^Filter/);
    await expect(page.getByTestId('filter-menu')).toBeHidden();
    await page.getByTestId('row-star').first().click();
    await filterBy(page, 'filter', 'starred');
    await filterBy(page, 'filter-industry', 'Logistics');
    await expect(page.getByTestId('btn-filter')).toHaveText(/Filter \(2\)/);
    await expect(rows(page)).toHaveCount(1);
    await page.getByTestId('btn-filter').click();
    await page.getByTestId('filter-clear').click();
    await expect(page.getByTestId('btn-filter')).toHaveText(/^Filter [^(]*$/);
    await expect(rows(page)).toHaveCount(3);
    await page.keyboard.press('Escape');
    await a.close();

    // Earlier days: calls on each of the last three days, and two meetings whose time has passed.
    const db = new Database(join(profile, 'auto-next-dialer.db'));
    const lead = (name: string) => db.prepare('SELECT id, list_id FROM leads WHERE name = ?').get(name) as { id: string; list_id: string };
    const ivan = lead('Ivan Ivanov');
    const maria = lead('Maria Koleva');
    const add = db.prepare("INSERT INTO call_records (id, lead_id, list_id, started_at, ended_at, duration_sec, status, note, source, script) VALUES (?, ?, ?, ?, ?, ?, ?, '', 'manual', 'My pitch')");
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    const call = (id: string, daysAgo: number, sec: number, status: string) => add.run(id, ivan.id, ivan.list_id, noon.getTime() - daysAgo * DAY, noon.getTime() - daysAgo * DAY + sec * 1000, sec, status);
    call('t1', 1, 120, 'Pitched');
    call('t2', 1, 120, 'Pitched');
    call('t3', 1, 20, 'No Answer');
    call('t4', 2, 60, 'Pitched');
    call('t5', 3, 15, 'No Answer');
    db.prepare("UPDATE leads SET status = 'Meeting Booked', callback_at = ? WHERE id = ?").run(noon.getTime() - 2 * DAY, ivan.id);
    db.prepare("UPDATE leads SET status = 'Meeting Booked', callback_at = ? WHERE id = ?").run(noon.getTime() - DAY, maria.id);
    db.close();

    a = await launch(profile);
    page = a.page;
    // Three days in a row with calls; today is still open, so the streak stands.
    await expect(page.getByTestId('streak')).toContainText('3 days');
    await expect(page.getByTestId('streak')).toHaveAttribute('title', /3 days in a row\. Today is still open/);
    await page.getByTestId('btn-recap').click();
    await expect(page.getByTestId('recap-streak')).toContainText('3 days in a row (today is still open)');
    await page.keyboard.press('Escape');

    // The Agenda asks how the meetings went.
    await page.getByTestId('btn-agenda').click();
    await expect(page.getByTestId('agenda-past')).toContainText('How did the meeting go? (2)');
    const past = (name: string) => page.getByTestId('agenda-past-item').filter({ hasText: name });
    await past('Maria Koleva').getByTestId('meet-noshow').click();
    await expect(page.getByTestId('agenda-past-item')).toHaveCount(1);
    await past('Ivan Ivanov').getByTestId('meet-won').click();
    await page.getByTestId('deal-amount').fill('5000');
    await page.getByTestId('deal-save').click();
    await expect(page.getByTestId('agenda-past')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // My results: how long conversations last, per pitch too, and what became of the meetings.
    await page.getByTestId('btn-results').click();
    await expect(page.getByTestId('res-avg-talk')).toContainText('1:40');
    await expect(page.getByTestId('res-avg-talk')).toContainText('longest 2:00');
    await expect(page.getByTestId('res-scripts').locator('tbody tr').first().locator('td').last()).toHaveText('1:40');
    await expect(page.getByTestId('res-held')).toContainText('1');
    await expect(page.getByTestId('res-held')).toContainText('50% turned up');
    await expect(page.getByTestId('res-noshow')).toContainText('1');
    await expect(page.getByTestId('res-won')).toContainText('value 5,000');
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});

test('the pipeline from pitched to a deal, and a goal for the week', async () => {
  const profile = newProfile();
  const env = { AUTO_DIALER_TEST_SETTINGS: '{"retrySpread":false,"askReason":false,"tourDone":true,"goalWeekCalls":10,"goalWeekPitches":3}' };
  let a = await launch(profile, env);
  let { page } = a;
  const errors = errorsOf(a);
  try {
    await pasteList(page, TEAM);
    // Nobody pitched yet.
    await page.getByTestId('btn-pipeline').click();
    await expect(page.getByTestId('pipeline-empty')).toBeVisible();
    await page.keyboard.press('Escape');
    // The weekly goal counts the calls of this week, the one made just now included.
    await expect(page.getByTestId('week-calls')).toHaveText('0/10 calls');
    await rows(page).filter({ hasText: 'Ivan Ivanov' }).getByTestId('row-call').click();
    await key(page, '2');
    await page.getByTestId('cb-none').click();
    await expect(page.getByTestId('week-calls')).toHaveText('1/10 calls');
    await expect(page.getByTestId('week-pitches')).toHaveText('1/3 pitches');
    await expect(page.getByTestId('week-goal')).toHaveAttribute('title', /^9 calls to go this week\./);
    await page.getByTestId('btn-recap').click();
    await expect(page.getByTestId('recap-week')).toContainText('This week: 1 of 10 calls, 1 of 3 pitches.');
    await page.keyboard.press('Escape');
    await a.close();

    // Two meetings: one held yesterday, one still to come.
    const db = new Database(join(profile, 'auto-next-dialer.db'));
    const id = (name: string) => (db.prepare('SELECT id FROM leads WHERE name = ?').get(name) as { id: string }).id;
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    db.prepare("UPDATE leads SET status = 'Meeting Booked', callback_at = ? WHERE id = ?").run(noon.getTime() - DAY, id('Maria Koleva'));
    db.prepare("UPDATE leads SET status = 'Meeting Booked', callback_at = ? WHERE id = ?").run(noon.getTime() + 3 * DAY, id('Elena Petrova'));
    db.prepare("INSERT INTO meeting_outcomes (lead_id, meeting_at, outcome, amount, at) VALUES (?, ?, 'held', NULL, ?)").run(id('Maria Koleva'), noon.getTime() - DAY, Date.now());
    db.close();

    a = await launch(profile, env);
    page = a.page;
    await page.getByTestId('btn-pipeline').click();
    const count = (stage: string) => page.getByTestId('pipe-count-' + stage);
    await expect(count('pitched')).toHaveText('1');
    await expect(count('booked')).toHaveText('1');
    await expect(count('held')).toHaveText('1');
    await expect(count('won')).toHaveText('0');
    await expect(page.getByTestId('pipe-pitched')).toContainText('Ivan Ivanov');
    await expect(page.getByTestId('pipe-pitched')).toContainText('no follow-up set');
    await expect(page.getByTestId('pipe-booked')).toContainText('Elena Petrova');
    // A held meeting becomes a deal right here.
    await page.getByTestId('pipe-deal').click();
    await page.getByTestId('pipe-amount').fill('2500');
    await page.getByTestId('pipe-save').click();
    await expect(count('held')).toHaveText('0');
    await expect(count('won')).toHaveText('1');
    await expect(page.getByTestId('pipe-value')).toHaveText('2,500');
    await expect(page.getByTestId('pipe-won')).toContainText('Maria Koleva');
    // A name leads to the lead in its list.
    await page.getByTestId('pipe-pitched').getByTestId('pipe-show').click();
    await expect(page.getByTestId('pipeline-modal')).toHaveCount(0);
    // The weekly goal is in Settings.
    await page.getByTestId('btn-settings').click();
    await page.getByTestId('nav-set_day').click();
    await expect(page.getByTestId('set-week-calls')).toHaveValue('10');
    await page.getByTestId('set-week-calls').fill('0');
    await page.getByTestId('set-week-pitches').fill('0');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('week-goal')).toHaveCount(0);
  } finally {
    await a.close();
  }
  expect(errors).toEqual([]);
});
