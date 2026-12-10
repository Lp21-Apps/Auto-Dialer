import { describe, expect, it } from 'vitest';
import { buildLeads, guessMapping, makeLead, mergeDetails, rememberMapping, sheetMapping, type FieldKey } from '../../src/shared/importer';
import { sheetsScript, SCRIPT_VERSION } from '../../src/shared/sheetsScript';
import { applyColors, applyUpdates, explainHttpError, explainNonJson, pageText, planPush, resultColumns } from '../../src/shared/sheetsync';
import type { Lead } from '../../src/shared/types';
import { FakeSheet } from '../helpers/fakeSheet';

const importRows = (rows: string[][], map: FieldKey[] = guessMapping(rows).map, existingLeads?: Lead[]) =>
  buildLeads(rows, { listId: 'L', hasHeader: true, map, skipDuplicates: true, existingNumbers: [], existingLeads, startPosition: 1, defaultCountry: 'BG' });
const withScript = (rows: string[][]) => {
  const s = new FakeSheet(rows);
  s.script = sheetsScript('k');
  return s;
};
const write = (s: FakeSheet, updates: unknown[]) => s.call({ action: 'write', key: 'k', updates });

describe('1.22: the row must still hold the same person before a result is written', () => {
  const FL = ['First Name', 'Last Name', 'Company', 'Work Phone', 'Status'];
  const SHEET = () => [FL, ['Ana', 'Petrova', 'Acme', '02 912 3456', ''], ['Boris', 'Ivanov', 'Beta', '02 912 7777', '']];

  it('checks first name, last name and work number on a sheet without Name, Mobile or Email columns', () => {
    const rows = SHEET();
    const leads = importRows(rows).leads;
    Object.assign(leads[0], { status: 'Not Interested', attempts: 1 });
    const plan = planPush(rows, leads, []);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0].expect).toEqual([{ col: 1, value: 'Ana' }, { col: 2, value: 'Petrova' }, { col: 4, value: '02 912 3456' }, { col: 5, value: '' }]); // and the Status cell is still empty
  });

  it('writes nothing when a teammate sorted the sheet between the read and the write', () => {
    const rows = SHEET();
    const leads = importRows(rows).leads;
    Object.assign(leads[0], { status: 'Not Interested', attempts: 1 });
    const plan = planPush(rows, leads, [], '', undefined, rows.map(() => '#ffffff'));
    const s = withScript(rows);
    // Sorted Z to A by first name: Boris is now where Ana was.
    s.grid = [FL, SHEET()[2], SHEET()[1]];
    expect(write(s, plan.updates)).toMatchObject({ ok: true, written: 0, skipped: [2] });
    expect(s.grid[1]).toEqual(SHEET()[2]); // Boris's row keeps its status
    expect(s.colors[1]).toBeUndefined(); // and is not painted red
    expect(s.writes).toEqual([]);
  });

  it('a work-only lead on a sheet with Mobile and Email columns is checked by its name and work number too', () => {
    const header = ['Name', 'Mobile', 'Work Number', 'Email', 'Status'];
    const rows = [header, ['Ana Petrova', '', '02 912 3456', '', ''], ['Boris Ivanov', '', '02 912 7777', '', '']];
    const leads = importRows(rows).leads;
    Object.assign(leads[1], { status: 'Pitched', attempts: 1 });
    const u = planPush(rows, leads, []).updates[0];
    expect(u.row).toBe(3);
    expect(u.expect).toEqual([{ col: 1, value: 'Boris Ivanov' }, { col: 2, value: '' }, { col: 3, value: '02 912 7777' }, { col: 4, value: '' }, { col: 5, value: '' }]);
    // Ana's row (blank mobile and email as well) no longer passes the check.
    const s = withScript([header, rows[2], rows[1]]);
    expect(write(s, [u])).toMatchObject({ written: 0, skipped: [3] });
    expect(s.grid[2][4]).toBe('');
  });

  it('checks the company when the sheet has no name columns', () => {
    const rows = [['Company', 'Phone', 'Status'], ['Acme', '0884 127 730', '']];
    const leads = importRows(rows).leads;
    Object.assign(leads[0], { status: 'Pitched', attempts: 1 });
    expect(planPush(rows, leads, []).updates[0].expect).toEqual([{ col: 1, value: 'Acme' }, { col: 2, value: '0884 127 730' }, { col: 3, value: '' }]);
  });
});

describe('1.22: notes edited in the sheet by a teammate do not double', () => {
  it('takes the sheet text when it holds the lead notes, and adds it at the end otherwise', () => {
    const base = makeLead({ name: 'Ana', mobile: '+359884127730', notes: 'Met at the expo' }, 'L', 1, '');
    const inc = (notes: string) => ({ ...base, notes });
    expect(mergeDetails(base, inc('Met at the expo - CEO back Monday'))?.notes).toBe('Met at the expo - CEO back Monday');
    expect(mergeDetails(base, inc('Called before: Met at the expo'))?.notes).toBe('Called before: Met at the expo');
    expect(mergeDetails(base, inc('Wants a demo'))?.notes).toBe('Met at the expo | Wants a demo');
    expect(mergeDetails(base, inc('Met at the expo'))).toBeNull();
    expect(mergeDetails(base, inc('expo'))).toBeNull(); // already in the lead's notes
    expect(mergeDetails({ ...base, notes: '' }, inc('Wants a demo'))?.notes).toBe('Wants a demo');
  });

  it('send, teammate adds a line, automatic read, send again: the notes appear once, in the dialer and the sheet', () => {
    const header = ['Name', 'Mobile', 'Notes', 'Status / comment'];
    let rows = [header, ['Elena Petrova', '0884 127 730', 'Met at the expo', '']];
    let leads = importRows(rows).leads;
    Object.assign(leads[0], { status: 'Pitched', attempts: 1, notes: 'Met at the expo | Wants a demo' });
    for (const added of [' - CEO back Monday', ' - send the deck']) {
      const plan = planPush(rows, leads, []);
      rows = applyUpdates(rows, plan.updates);
      rows[1][2] += added; // a teammate adds to the notes cell the dialer wrote
      const pulled = importRows(rows, guessMapping(rows).map, leads); // the automatic read
      expect(pulled.updates).toHaveLength(1);
      leads = [pulled.updates[0]];
      expect(leads[0].notes).toBe(rows[1][2]);
      expect(planPush(rows, leads, []).updates).toEqual([]); // nothing left to send
    }
    expect(leads[0].notes).toBe('Met at the expo | Wants a demo - CEO back Monday - send the deck');
    expect(rows[1][2]).toBe(leads[0].notes);
  });
});

describe('1.22: the automatic read and sending results use the columns the rep chose at import', () => {
  const header = ['Name', 'Phone', 'Contact', 'Call Result', 'Callback Time', 'Call 1'];
  const rows = [header, ['Ana Petrova', '02 912 3456', 'Assistant Mila', '', '', '']];
  // The rep set Phone to Work Number (it holds office numbers) and Contact to Ignore.
  const chosen: FieldKey[] = ['name', 'work', 'ignore', 'status', 'nextCall', 'callDate'];
  const maps = rememberMapping({}, header, chosen);

  it('remembers the choice for this header, and guesses when there is none or it has no number column', () => {
    expect(sheetMapping(maps, rows)).toEqual({ hasHeader: true, map: chosen });
    expect(sheetMapping({}, rows).map[1]).toBe('mobile'); // the guess
    expect(sheetMapping(rememberMapping({}, header, ['name', 'ignore', 'ignore', 'status', 'nextCall', 'callDate']), rows).map[1]).toBe('mobile');
    const wider = [[...header, 'Email'], [...rows[1], '']];
    expect(sheetMapping(maps, wider).map[1]).toBe('mobile'); // a column was added: guessed again
  });

  it('the automatic read keeps the number as the work number and does not rename the lead', () => {
    const first = importRows(rows, chosen).leads;
    expect(first[0]).toMatchObject({ name: 'Ana Petrova', mobileRaw: '', workRaw: '02 912 3456' });
    expect(importRows(rows, sheetMapping(maps, rows).map, first).updates).toEqual([]);
    // Guessing (what 1.21 did) would make the office number a mobile.
    expect(importRows(rows, guessMapping(rows).map, first).updates[0]?.mobileRaw).toBe('02 912 3456');
  });

  it('sending results finds the lead through the chosen columns and writes Call Result and Callback Time', () => {
    const leads = importRows(rows, chosen).leads;
    Object.assign(leads[0], { status: 'Not Interested', attempts: 1 });
    const plan = planPush(rows, leads, [], 'BG', undefined, null, chosen);
    expect(plan).toMatchObject({ matched: 1, unmatched: [], missingColumns: [] });
    expect(plan.updates[0].expect).toEqual([{ col: 1, value: 'Ana Petrova' }, { col: 2, value: '02 912 3456' }, { col: 4, value: '' }]);
    expect(plan.updates[0].set[0]).toEqual({ col: 4, value: 'Not Interested' });
  });

  it('knows every result column name the import knows, and still prefers the usual ones', () => {
    expect(resultColumns(['Name', 'Call Result', 'Callback Time'])).toMatchObject({ status: 1, nextCall: 2 });
    expect(resultColumns(['Call Result', 'Result', 'Next Call', 'Callback Time'])).toMatchObject({ status: 1, nextCall: 2 });
  });
});

describe('1.22: the script writes only the cells the dialer changed', () => {
  const HEADER = ['Name', 'Notes', 'Status / comment'];
  const sheet = (n: number) => [HEADER, ...Array.from({ length: n }, (_, i) => [`Lead ${i + 2}`, `note ${i + 2}`, ''])];
  const upd = (row: number, value = 'No Answer') => ({ row, expect: [{ col: 1, value: `Lead ${row}` }], set: [{ col: 3, value }] });

  it('a large send never writes the rows in between', () => {
    const s = withScript(sheet(300));
    s.grid[3][2] = '+1 for the pilot'; // shown text of a cell stored as plain text, between written rows
    const touched = Array.from({ length: 60 }, (_, i) => 2 + i * 3);
    expect(write(s, touched.map((r) => upd(r)))).toMatchObject({ ok: true, version: SCRIPT_VERSION, written: 60, skipped: [] });
    expect(s.writes.map(([r]) => r)).toEqual(touched);
    expect(s.writes.every(([, c]) => c === 3)).toBe(true);
    expect(s.grid[3][2]).toBe('+1 for the pilot');
  });

  it('runs of rows are split correctly, numbers sorted as numbers and repeated rows written once', () => {
    const s = withScript(sheet(150));
    const touched = [100, 9, 10, 11, 2, 3, ...Array.from({ length: 40 }, (_, i) => 40 + i), 120, 10, 99];
    expect(write(s, touched.map((r) => upd(r, `done ${r}`)))).toMatchObject({ written: touched.length, skipped: [] });
    const want = [...new Set(touched)].sort((a, b) => a - b);
    expect(s.writes.map(([r]) => r)).toEqual(want);
    for (let r = 2; r <= 151; r++) expect(s.grid[r - 1][2]).toBe(want.includes(r) ? `done ${r}` : '');
  });

  it('an error inside the sheet comes back as a message, not as Google\'s error page', () => {
    const s = withScript(sheet(3));
    s.failWith = 'Lock timeout: another process was holding the lock for too long.';
    expect(write(s, [upd(2)])).toEqual({ ok: false, error: 'The sheet script stopped: Lock timeout: another process was holding the lock for too long.' });
    s.failWith = '';
    expect(write(s, [upd(2)])).toMatchObject({ ok: true, written: 1 });
  });
});

describe('1.22: row colors from the script', () => {
  const HEADER = ['Name', 'Status / comment'];
  const rows = () => [HEADER, ['A', ''], ['B', ''], ['C', ''], ['D', '']];
  const read = (s: FakeSheet) => s.call({ action: 'read', key: 'k' }) as { rows: string[][]; bg: string[] };

  it('a read returns one color per row', () => {
    const r = read(withScript(rows()));
    expect(r.bg).toHaveLength(r.rows.length);
  });

  it('paints, takes a color away, ignores colors it does not know, and leaves skipped rows alone', () => {
    const s = withScript(rows());
    s.colors[2] = '#34a853';
    s.colors[3] = '#4285f4';
    const r = write(s, [
      { row: 2, expect: [{ col: 1, value: 'A' }], set: [], color: '#ea4335' },
      { row: 3, expect: [{ col: 1, value: 'B' }], set: [], color: 'none' },
      { row: 4, expect: [{ col: 1, value: 'Someone else' }], set: [{ col: 2, value: 'Pitched' }], color: '#ea4335' },
      { row: 5, expect: [{ col: 1, value: 'D' }], set: [{ col: 2, value: 'Pitched' }], color: 'red' },
    ]);
    expect(r).toMatchObject({ ok: true, written: 3, skipped: [4] });
    expect([s.colors[1], s.colors[2], s.colors[3], s.colors[4]]).toEqual(['#ea4335', '', '#4285f4', undefined]);
    expect([s.grid[3][1], s.grid[4][1]]).toEqual(['', 'Pitched']);
    write(s, [{ row: 5, expect: [], set: [{ col: 2, value: 'Callback' }], color: '#fff' }]);
    expect([s.grid[4][1], s.colors[4]]).toEqual(['Callback', undefined]);
  });

  it('paints a large send with one call per color, over the whole width of the table', () => {
    const header = Array.from({ length: 30 }, (_, i) => (i === 0 ? 'Name' : i === 1 ? 'Status / comment' : `Col ${i}`));
    const many = [header, ...Array.from({ length: 200 }, (_, i) => header.map((_h, j) => (j === 0 ? `Lead ${i + 2}` : '')))];
    const s = withScript(many);
    const palette = ['#ea4335', '#34a853', '#ff9900'];
    const updates = Array.from({ length: 200 }, (_, i) => ({ row: i + 2, expect: [{ col: 1, value: `Lead ${i + 2}` }], set: [{ col: 2, value: 'x' }], color: palette[i % 3] }));
    expect(write(s, updates)).toMatchObject({ written: 200 });
    expect(s.backgroundCalls).toBe(3);
    expect(s.colors.slice(1)).toEqual(updates.map((u) => u.color));
    expect(s.colors[0]).toBeUndefined(); // the header is not painted
  });

  it('a full round trip with the colors read back has nothing left to send', () => {
    const header = ['Name', 'Mobile', 'Status / comment', 'Next Call', 'Call 1'];
    const s = withScript([header, ['Ana Petrova', '0884 127 730', '', '', ''], ['Boris Ivanov', '0884 127 731', '', '', '']]);
    const r1 = read(s);
    const leads = importRows(r1.rows).leads;
    Object.assign(leads[0], { status: 'Not Interested', attempts: 1 });
    const plan = planPush(r1.rows, leads, [], '', undefined, r1.bg);
    expect(write(s, plan.updates)).toMatchObject({ written: 1 });
    expect(s.colors[1]).toBe('#ea4335');
    const r2 = read(s);
    expect(planPush(r2.rows, leads, [], '', undefined, r2.bg).updates).toEqual([]);
    expect(applyColors(r1.bg, plan.updates)).toEqual(r2.bg);
  });
});

describe('1.22: what the rep is told when Google does not answer with data', () => {
  const SIGN_IN = /set "Who has access" to Anyone/;
  it('only a sign-in page sends the rep to the deployment settings', () => {
    expect(explainNonJson('<html><body><form action="https://accounts.google.com/ServiceLogin?continue=x"></form></body></html>')).toMatch(SIGN_IN);
    expect(explainNonJson('<html></html>', 'https://accounts.google.com/v3/signin/identifier?continue=x')).toMatch(SIGN_IN);
    expect(explainNonJson('<html><head><title>Sign in - Google Accounts</title></head><body></body></html>')).toMatch(SIGN_IN);
  });
  it('an error page of the script names the error', () => {
    const page = '<html><head><title>Error</title><style>body{}</style></head><body><div>Exception: Service Spreadsheets failed while accessing document with id 1x2.</div></body></html>';
    const m = explainNonJson(page, 'https://script.googleusercontent.com/macros/echo?x=1');
    expect(m).toBe('The script in the Google Sheet stopped with an error: Exception: Service Spreadsheets failed while accessing document with id 1x2. Try again in a minute.');
    expect(m).not.toMatch(SIGN_IN);
    expect(explainNonJson('')).toBe('Google Sheets sent an answer the dialer could not read. Try again in a minute.');
    expect(pageText('<p>' + 'x'.repeat(500) + '</p>')).toHaveLength(200);
    expect(pageText('<p>Tom &amp; Jerry&nbsp;&lt;3</p>')).toBe('Tom & Jerry <3');
  });
  it('an error status is explained by what it means', () => {
    expect(explainHttpError(403, '')).toMatch(SIGN_IN);
    expect(explainHttpError(404, '<html>Not Found</html>')).toMatch(/could not find the script/);
    expect(explainHttpError(500, '<html><body>Internal error</body></html>')).toBe('Google Sheets had a problem (error 500): Internal error. Try again in a minute.');
    expect(explainHttpError(503, '')).not.toMatch(SIGN_IN);
  });
});

describe('1.22: older scripts get small batches', () => {
  it('30 updates per request before script version 3, so they never write a whole column in one block', async () => {
    const { batchSize } = await import('../../src/main/sheets');
    expect(batchSize(0)).toBe(30);
    expect(batchSize(1)).toBe(30);
    expect(batchSize(2)).toBe(30);
    expect(batchSize(3)).toBe(500);
  });
});
