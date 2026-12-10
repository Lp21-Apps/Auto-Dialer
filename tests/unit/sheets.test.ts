import { describe, expect, it } from 'vitest';
import { buildLeads, guessMapping } from '../../src/shared/importer';
import { sheetsScript, SCRIPT_VERSION } from '../../src/shared/sheetsScript';
import { applyColors, applyUpdates, isScriptUrl, SHEET_COLORS, mergeStatusComment, planPush, resultColumns } from '../../src/shared/sheetsync';
import type { CallRecord, Lead } from '../../src/shared/types';
import { FakeSheet } from '../helpers/fakeSheet';

const HEADER = ['Timezone vs Skopje', 'Industry', 'Country', 'Company', 'Job Title', 'Name', 'Mobile', 'Work Number', 'Email', 'LinkedIn', 'Notes', 'Status / comment', 'Next Call', 'Call 1', 'Call 2', 'Call 3', 'Call 4', 'Call 5'];
const row = (name: string, mobile: string, extra: Partial<Record<string, string>> = {}) =>
  HEADER.map((h) => (h === 'Name' ? name : h === 'Mobile' ? mobile : h === 'Country' ? 'Bulgaria' : h === 'Company' ? name + ' Ltd' : extra[h] || ''));
const SHEET = () => [
  HEADER,
  row('Elena Petrova', '0884 127 730', { Notes: 'Met at the expo', 'Status / comment': 'Warm lead' }),
  row('Ivan Ivanov', '0884 127 731'),
  row('Maria Koleva', '0884 127 732', { 'Status / comment': 'No Answer - try the CEO', 'Call 1': '11/30/2026' }),
  row('Not In App', '0884 127 799'),
];
const importAll = (rows: string[][]): Lead[] => {
  const g = guessMapping(rows);
  return buildLeads(rows, { listId: 'L', hasHeader: true, map: g.map, skipDuplicates: true, existingNumbers: [], startPosition: 1 }).leads;
};
const day = (d: number, h = 10) => new Date(2026, 11, d, h, 0).getTime();
const rec = (leadId: string, d: number, status: CallRecord['status']): CallRecord =>
  ({ id: leadId + d, leadId, listId: 'L', startedAt: day(d), endedAt: day(d), durationSec: 30, status, note: '', source: 'uri' });
const col = (name: string) => HEADER.indexOf(name) + 1;

describe('the result columns and the Status / comment cell', () => {
  it('finds the columns the dialer writes', () => {
    expect(resultColumns(HEADER)).toEqual({ status: 11, nextCall: 12, notes: 10, calls: [13, 14, 15, 16, 17] });
    expect(resultColumns(['Name', 'Phone'])).toEqual({ status: -1, nextCall: -1, notes: -1, calls: [] });
  });
  it('keeps a typed comment when the status changes', () => {
    expect(mergeStatusComment('', 'Pitched')).toBe('Pitched');
    expect(mergeStatusComment('no answer', 'Pitched')).toBe('Pitched');
    expect(mergeStatusComment('No Answer - try the CEO', 'Pitched')).toBe('Pitched - try the CEO');
    expect(mergeStatusComment('Not Interested: bad timing', 'Callback')).toBe('Callback: bad timing');
    expect(mergeStatusComment('Warm lead', 'Pitched')).toBe('Pitched - Warm lead');
    expect(mergeStatusComment('Pitched - Warm lead', 'Pitched')).toBe('Pitched - Warm lead'); // sending twice changes nothing
  });
  it('only accepts a Google Apps Script web app address', () => {
    expect(isScriptUrl('https://script.google.com/macros/s/AKfycbx1234567890abcdefghij_-KLMNOP/exec')).toBe(true);
    for (const bad of ['', 'http://script.google.com/macros/s/AKfycbx1234567890abcdefghij/exec', 'https://evil.example/macros/s/AKfycbx1234567890abcdefghij/exec', 'https://script.google.com/macros/s/x/exec', 'https://script.google.com/macros/s/AKfycbx1234567890abcdefghij/dev']) {
      expect(isScriptUrl(bad)).toBe(false);
    }
  });
});

describe('planning what to send', () => {
  it('writes only what changed, for leads that were called, into their own rows', () => {
    const rows = SHEET();
    const leads = importAll(rows).slice(0, 3); // "Not In App" is not in the dialer list
    const [elena, ivan, maria] = leads;
    Object.assign(elena, { status: 'Pitched', attempts: 2, callbackAt: day(9), notes: 'Met at the expo | Wants a demo' });
    Object.assign(maria, { status: 'Callback', attempts: 2, callbackAt: null });
    const records = [rec(elena.id, 1, 'No Answer'), rec(elena.id, 2, 'Pitched'), rec(maria.id, 2, 'Callback')];
    const plan = planPush(rows, leads, records);
    expect(plan).toMatchObject({ matched: 3, unmatched: [], missingColumns: [] });
    expect(plan.updates).toEqual([
      {
        row: 2,
        expect: [
          { col: col('Name'), value: 'Elena Petrova' }, { col: col('Mobile'), value: '0884 127 730' }, { col: col('Work Number'), value: '' }, { col: col('Email'), value: '' },
          // The cells a teammate may type in must still say what this copy of the sheet says.
          { col: col('Status / comment'), value: 'Warm lead' }, { col: col('Notes'), value: 'Met at the expo' },
        ],
        set: [
          { col: col('Status / comment'), value: 'Pitched - Warm lead' },
          { col: col('Next Call'), value: '12/9/2026 10:00' },
          { col: col('Call 1'), value: '12/1/2026' },
          { col: col('Call 2'), value: '12/2/2026' },
          { col: col('Notes'), value: 'Met at the expo | Wants a demo' },
        ],
        color: '#34a853', // Pitched: green
      },
      {
        row: 4, // Ivan (row 3) was never called: nothing is written for him
        expect: [{ col: col('Name'), value: 'Maria Koleva' }, { col: col('Mobile'), value: '0884 127 732' }, { col: col('Work Number'), value: '' }, { col: col('Email'), value: '' }, { col: col('Status / comment'), value: 'No Answer - try the CEO' }],
        set: [{ col: col('Status / comment'), value: 'Callback - try the CEO' }, { col: col('Call 2'), value: '12/2/2026' }],
        color: '#fbbc04', // Callback: yellow
      },
    ]);
    expect(ivan.status).toBe('Queued');

    // After the write the sheet is up to date: a second plan has nothing to send.
    const after = applyUpdates(rows, plan.updates);
    expect(after[1][col('Status / comment') - 1]).toBe('Pitched - Warm lead');
    expect(planPush(after, leads, records).updates).toEqual([]);
  });
  it('a note a teammate typed after the last read is not written over: the row is skipped and read again', () => {
    const rows = SHEET();
    const leads = importAll(rows).slice(0, 3);
    Object.assign(leads[0], { status: 'Not Interested', attempts: 1, notes: 'Met at the expo | Reason: price' });
    const plan = planPush(rows, leads, []);
    const live = rows.map((r) => r.slice());
    live[1][col('Notes') - 1] = 'Met at the expo | spoke to wife, call Tue';
    const s = new FakeSheet(live);
    s.script = sheetsScript('k');
    expect(s.call({ action: 'write', key: 'k', updates: plan.updates })).toMatchObject({ ok: true, written: 0, skipped: [2] });
    expect(s.grid[1][col('Notes') - 1]).toBe('Met at the expo | spoke to wife, call Tue');
    expect(s.grid[1][col('Status / comment') - 1]).toBe('Warm lead');
    // Planned again from the fresh copy: the teammate's note is kept (not contained in the dialer notes), the status goes in.
    const again = planPush(live, leads, []);
    expect(s.call({ action: 'write', key: 'k', updates: again.updates })).toMatchObject({ ok: true, written: 1, skipped: [] });
    expect(s.grid[1][col('Notes') - 1]).toBe('Met at the expo | spoke to wife, call Tue');
    expect(s.grid[1][col('Status / comment') - 1]).toBe('Not Interested - Warm lead');
  });
  it('paints each row in the color of its result, and only the rows that differ', () => {
    const rows = SHEET();
    const leads = importAll(rows).slice(0, 3);
    const [elena, ivan, maria] = leads;
    Object.assign(elena, { status: 'Not Interested', attempts: 1 });
    Object.assign(maria, { status: 'Pitched', attempts: 2 });
    const white = rows.map(() => '#ffffff');
    const plan = planPush(rows, leads, [], '', undefined, white);
    expect(plan.updates.map((u) => [u.row, u.color])).toEqual([[2, SHEET_COLORS['Not Interested']], [4, SHEET_COLORS.Pitched]]);
    expect(SHEET_COLORS['Not Interested']).toBe('#ea4335'); // red
    // Everything written and painted: nothing left to send.
    const after = applyUpdates(rows, plan.updates);
    const bg = applyColors(white, plan.updates)!;
    expect(bg).toEqual(['#ffffff', '#ea4335', '#ffffff', '#34a853', '#ffffff']);
    expect(planPush(after, leads, [], '', undefined, bg).updates).toEqual([]);
    // Only the color is missing (the sheet was written before the colors existed): the row is painted with nothing else.
    const paintOnly = planPush(after, leads, [], '', undefined, white).updates;
    expect(paintOnly.map((u) => [u.row, u.set.length, u.color])).toEqual([[2, 0, '#ea4335'], [4, 0, '#34a853']]);
    // Back to Queued by hand: the dialer's color is taken away. A color the rep chose in the sheet is left alone.
    Object.assign(elena, { status: 'Queued' });
    expect(planPush(after, leads, [], '', undefined, bg).updates.map((u) => [u.row, u.color])).toEqual([[2, 'none']]);
    const own = bg.slice();
    own[1] = '#00ffff';
    expect(planPush(after, leads, [], '', undefined, own).updates).toEqual([]);
    // A pastel color from 1.21.0 is repainted in the darker one, and taken away for a Queued lead.
    const pastel = bg.slice();
    pastel[1] = '#f4cccc';
    expect(planPush(after, leads, [], '', undefined, pastel).updates.map((u) => [u.row, u.color])).toEqual([[2, 'none']]);
    Object.assign(elena, { status: 'Not Interested' });
    expect(planPush(after, leads, [], '', undefined, pastel).updates.map((u) => [u.row, u.color])).toEqual([[2, '#ea4335']]);
    Object.assign(elena, { status: 'Queued' });
    // A lead that was never called keeps whatever color its row has.
    expect(ivan.status).toBe('Queued');
    expect(applyColors(null, plan.updates)).toBeNull();
  });
  it('can plan for one lead only, reports leads that are not in the sheet, and never overwrites notes it does not know', () => {
    const rows = SHEET();
    const leads = importAll(rows).slice(0, 3);
    Object.assign(leads[0], { status: 'Not Interested', attempts: 1, notes: 'Wants a demo' }); // does not contain "Met at the expo"
    Object.assign(leads[2], { status: 'Pitched', attempts: 2 });
    const one = planPush(rows, leads, [], '', new Set([leads[0].id]));
    expect(one.updates.map((u) => u.row)).toEqual([2]);
    expect(one.updates[0].set.map((c) => c.col)).toEqual([col('Status / comment')]); // the notes cell is left alone
    const stranger = { ...leads[1], id: 'x', name: 'Someone Else', company: 'Other', mobileRaw: '0884 000 000', number: '+359884000000', email: '', status: 'Pitched' as const, attempts: 1 };
    expect(planPush(rows, [stranger], []).unmatched.map((l) => l.name)).toEqual(['Someone Else']);
    expect(planPush([['Name', 'Mobile'], ['Elena Petrova', '0884 127 730']], leads, []).missingColumns).toEqual(['Status / comment', 'Next Call', 'Call 1 to Call 5']);
  });
  it('writes notes that would look like a formula as plain text', () => {
    const rows = SHEET();
    const leads = importAll(rows).slice(1, 2);
    Object.assign(leads[0], { status: 'Pitched', attempts: 1, notes: '+1 for the pilot' });
    expect(planPush(rows, leads, []).updates[0].set.at(-1)).toEqual({ col: col('Notes'), value: "'+1 for the pilot" });
  });
});

describe('the connection script itself', () => {
  const make = () => {
    const sheet = new FakeSheet(SHEET());
    sheet.script = sheetsScript('secret-key-123');
    return sheet;
  };
  it('refuses a wrong key and an unknown tab', () => {
    const s = make();
    expect(s.call({ action: 'read', key: 'nope' })).toEqual({ ok: false, error: 'Wrong key' });
    expect(s.call({ action: 'read' })).toEqual({ ok: false, error: 'Wrong key' });
    expect(s.call({ action: 'read', key: 'secret-key-123', tab: 'Missing' })).toMatchObject({ ok: false, error: 'There is no tab named "Missing" in this sheet' });
    expect(s.call({ action: 'delete', key: 'secret-key-123' })).toEqual({ ok: false, error: 'Unknown action' });
  });
  it('reads the tab', () => {
    const r = make().call({ action: 'read', key: 'secret-key-123', tab: 'Leads' });
    expect(r).toMatchObject({ ok: true, version: SCRIPT_VERSION, name: 'Team CRM', tab: 'Leads' });
    expect((r.rows as string[][])[1][5]).toBe('Elena Petrova');
    expect((r.rows as string[][]).every((x) => x.length === HEADER.length)).toBe(true);
  });
  it('writes cells when the row still holds the expected lead, and skips it when it does not', () => {
    const s = make();
    const r = s.call({
      action: 'write', key: 'secret-key-123',
      updates: [
        { row: 2, expect: [{ col: col('Name'), value: 'Elena Petrova' }], set: [{ col: col('Status / comment'), value: 'Pitched' }, { col: col('Call 1'), value: '12/2/2026' }] },
        { row: 3, expect: [{ col: col('Name'), value: 'Somebody Else' }], set: [{ col: col('Status / comment'), value: 'Pitched' }] },
        { row: 1, expect: [], set: [{ col: 1, value: 'never touch the header' }] },
        { row: 99, expect: [], set: [{ col: 1, value: 'beyond the data' }] },
      ],
    });
    expect(r).toEqual({ ok: true, version: SCRIPT_VERSION, written: 1, skipped: [3, 1, 99] });
    expect(s.grid[1][col('Status / comment') - 1]).toBe('Pitched');
    expect(s.grid[1][col('Call 1') - 1]).toBe('12/2/2026');
    expect(s.grid[2][col('Status / comment') - 1]).toBe('');
    expect(s.grid[0][0]).toBe('Timezone vs Skopje');
  });
  it('writes a large batch column by column without touching other cells', () => {
    const rows = [HEADER, ...Array.from({ length: 200 }, (_, i) => row(`Lead ${i}`, `0884 1${String(i).padStart(5, '0')}`, { Notes: `note ${i}` }))];
    const s = new FakeSheet(rows);
    s.script = sheetsScript('k');
    const updates = Array.from({ length: 100 }, (_, i) => ({ row: 2 + i * 2, expect: [{ col: col('Name'), value: `Lead ${i * 2}` }], set: [{ col: col('Status / comment'), value: 'No Answer' }] }));
    expect(s.call({ action: 'write', key: 'k', updates })).toMatchObject({ written: 100, skipped: [] });
    expect(s.grid[1][col('Status / comment') - 1]).toBe('No Answer');
    expect(s.grid[2][col('Status / comment') - 1]).toBe(''); // the rows in between are unchanged
    expect(s.grid[199][col('Status / comment') - 1]).toBe('No Answer');
    expect(s.grid.slice(1).every((r, i) => r[col('Notes') - 1] === `note ${i}` && r[col('Name') - 1] === `Lead ${i}`)).toBe(true);
    expect(s.writes).toEqual(updates.map((u) => [u.row, col('Status / comment')])); // only the cells that were set are written
  });
  it('a full round trip: read, import, call, plan, write', () => {
    const s = make();
    const read = s.call({ action: 'read', key: 'secret-key-123' }).rows as string[][];
    const leads = importAll(read);
    expect(leads.map((l) => [l.name, l.attempts])).toEqual([['Elena Petrova', 0], ['Ivan Ivanov', 0], ['Maria Koleva', 1], ['Not In App', 0]]);
    Object.assign(leads[1], { status: 'Wrong Number', attempts: 1 });
    const plan = planPush(read, leads, [rec(leads[1].id, 2, 'Wrong Number')]);
    expect(leads[2]).toMatchObject({ name: 'Maria Koleva', status: 'No Answer', pendingRetry: true }); // read from "No Answer - try the CEO"
    expect(s.call({ action: 'write', key: 'secret-key-123', updates: plan.updates })).toMatchObject({ written: 1, skipped: [] });
    expect([s.grid[2][col('Status / comment') - 1], s.grid[2][col('Call 1') - 1]]).toEqual(['Wrong Number', '12/2/2026']);
    expect(s.grid[3][col('Status / comment') - 1]).toBe('No Answer - try the CEO'); // Maria's row was already right and is untouched
  });
});
