import { describe, expect, it } from 'vitest';
import { callLogRows, EXPORT_COLS, exportRows, fileBase, fmtStamp, safeSheetName, toCsv } from '../../src/shared/exporter';
import { buildLeads, guessMapping, parseDelimited } from '../../src/shared/importer';
import { listStats, sessionRate } from '../../src/shared/stats';
import type { CallRecord, Lead } from '../../src/shared/types';
import { fmtDur, ordinal } from '../../src/shared/format';

const at = (h: number, m: number) => new Date(2026, 11, 2, h, m).getTime();
const lead = (p: Partial<Lead>): Lead => ({
  id: 'x', listId: 'L', position: 1, name: '', company: '', title: '', country: '', timezone: '', industry: '', mobileRaw: '', workRaw: '', email: '', number: '', numberWarning: '',
  status: 'Queued', prevStatus: null, pendingRetry: false, attempts: 0, notes: '', lastCalledAt: null, holdUntil: null, callbackAt: null, totalCallSeconds: 0, createdAt: 0, ...p,
});
const rec = (p: Partial<CallRecord>): CallRecord => ({
  id: 'r', leadId: 'x', listId: 'L', startedAt: 0, endedAt: 0, durationSec: 0, status: 'Pitched', note: '', source: 'uri', ...p,
});

const leads: Lead[] = [
  lead({ id: 'a', name: 'Elena Petrova', company: 'Balkan Freight', title: 'Head of Procurement', country: 'Bulgaria', timezone: '+1', industry: 'Logistics', workRaw: '+359 2 555 0100', email: 'elena@example.com', mobileRaw: '+359 88 412 7730', number: '+359884127730', status: 'Pitched', attempts: 2, notes: 'Wants agenda by email', lastCalledAt: at(11, 2), totalCallSeconds: 95 }),
  lead({ id: 'b', position: 2, name: 'Marko', mobileRaw: '070 123 456', number: '+38970123456', status: 'No Answer', pendingRetry: true, attempts: 1, lastCalledAt: at(10, 20), totalCallSeconds: 20 }),
  lead({ id: 'c', position: 3, name: '=cmd()', mobileRaw: '091', number: '+385915550101', status: 'Calling', prevStatus: 'Queued' }),
];
const records: CallRecord[] = [
  rec({ id: 'r2', leadId: 'a', startedAt: at(11, 0), endedAt: at(11, 2), durationSec: 75, status: 'Pitched', note: 'Wants agenda by email', userName: 'Filip' }),
  rec({ id: 'r1', leadId: 'a', startedAt: at(10, 14), endedAt: at(10, 14), durationSec: 20, status: 'No Answer' }),
  rec({ id: 'r3', leadId: 'b', startedAt: at(10, 20), endedAt: at(10, 20), durationSec: 20, status: 'No Answer' }),
];

describe('export rows', () => {
  it('has the columns in the agreed order', () => {
    expect(EXPORT_COLS).toEqual(['Timezone vs Skopje', 'Industry', 'Country', 'Company', 'Job Title', 'Name', 'Mobile', 'Work Number', 'Email', 'Dialed Number', 'Status', 'Retry Pending', 'Calls', 'Notes', 'Last Called', 'On Hold Until', 'Next Call', 'Time on Calls (min)', 'Call Log']);
  });
  it('builds one row per lead', () => {
    const rows = exportRows(leads, records);
    expect(rows[0]).toEqual([
      '+1', 'Logistics', 'Bulgaria', 'Balkan Freight', 'Head of Procurement', 'Elena Petrova', '+359 88 412 7730', '+359 2 555 0100', 'elena@example.com', '+359884127730', 'Pitched', 'No', 2,
      'Wants agenda by email', '2026-12-02 11:02', '', '', 1.6, '2026-12-02 10:14 No Answer; 2026-12-02 11:02 Pitched (Wants agenda by email)',
    ]);
    expect(rows[1].slice(10, 13)).toEqual(['No Answer', 'Yes', 1]);
  });
  it('exports a lead that is mid-call with its previous status', () => {
    expect(exportRows(leads, records)[2][10]).toBe('Queued');
  });
  it('builds the call log, oldest first', () => {
    const rows = callLogRows(leads, records);
    expect(rows.map((r) => [r[0], r[1], r[7], r[8], r[10]])).toEqual([
      ['2026-12-02 10:14', 'Elena Petrova', 'No Answer', 20, ''],
      ['2026-12-02 10:20', 'Marko', 'No Answer', 20, ''],
      ['2026-12-02 11:00', 'Elena Petrova', 'Pitched', 75, 'Filip'],
    ]);
  });
});

describe('CSV', () => {
  it('quotes commas, quotes and newlines, and neutralises formulas', () => {
    const csv = toCsv(['A', 'B'], [['x,y', 'say "hi"'], ['=1+1', '@SUM(A1)'], ['+359884127730', 'two\nlines'], [3, '']]);
    expect(csv).toBe('A,B\r\n"x,y","say ""hi"""\r\n\'=1+1,\'@SUM(A1)\r\n+359884127730,"two\nlines"\r\n3,');
  });
  it('round-trips through the importer with statuses, calls and notes', () => {
    const csv = '\uFEFF' + toCsv(EXPORT_COLS, exportRows(leads.slice(0, 2), records));
    const rows = parseDelimited(csv);
    const g = guessMapping(rows);
    expect(g.hasHeader).toBe(true);
    const r = buildLeads(rows, { listId: 'N', hasHeader: true, map: g.map, skipDuplicates: true, existingNumbers: [], startPosition: 1 });
    expect(r.leads[0]).toMatchObject({ workRaw: '+359 2 555 0100', email: 'elena@example.com', timezone: '+1', industry: 'Logistics', company: 'Balkan Freight', title: 'Head of Procurement', country: 'Bulgaria' });
    expect(r.leads.map((l) => [l.name, l.number, l.status, l.pendingRetry, l.attempts, l.notes, l.lastCalledAt, l.totalCallSeconds])).toEqual([
      ['Elena Petrova', '+359884127730', 'Pitched', false, 2, 'Wants agenda by email', at(11, 2), 96],
      ['Marko', '+38970123456', 'No Answer', true, 1, '', at(10, 20), 18],
    ]);
  });
});

describe('names and formats', () => {
  it('names files and sheets safely', () => {
    expect(fileBase('Q4: Sofia/Skopje?', 'results', new Date(2026, 11, 2))).toBe('Q4 Sofia Skopje results 2026-12-02');
    expect(fileBase('', 'call log', new Date(2026, 0, 5))).toBe('call-list call log 2026-01-05');
    expect(safeSheetName('A very long list name that goes past the limit [2026]')).toHaveLength(31);
    expect(safeSheetName('[]')).toBe('Calls');
  });
  it('formats stamps, durations and ordinals', () => {
    expect(fmtStamp(null)).toBe('');
    expect(fmtStamp(at(9, 5))).toBe('2026-12-02 09:05');
    expect(fmtDur(0)).toBe('0:00');
    expect(fmtDur(75)).toBe('1:15');
    expect(fmtDur(3725)).toBe('1:02:05');
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th']);
  });
});

describe('stats', () => {
  it('counts calls, outcomes and progress', () => {
    const s = listStats(leads, records);
    expect(s).toMatchObject({ total: 3, calls: 3, done: 1, pct: 33, retry: 1 });
    expect(s.byStatus).toEqual({ Pitched: 1, 'No Answer': 2 });
    expect(s.segments).toEqual([{ status: 'Pitched', count: 1, pct: (1 / 3) * 100 }]);
  });
  it('counts imported progress that has no call records', () => {
    const s = listStats([lead({ id: 'i', status: 'Voicemail', attempts: 2 })], []);
    expect(s).toMatchObject({ calls: 2, done: 1, pct: 100 });
    expect(s.byStatus).toEqual({ Voicemail: 2 });
  });
  it('reports the session rate', () => {
    expect(sessionRate(0, 0, 1000)).toBe('');
    expect(sessionRate(1000, 1, 2000)).toBe('This session: 1 call');
    expect(sessionRate(0 + 1, 20, 1 + 30 * 60000)).toBe('This session: 20 calls, about 40 per hour');
  });
});

describe('typed times', () => {
  it('reads a time the way people type it', async () => {
    const { parseTime } = await import('../../src/shared/format');
    const cases: [string, string | null][] = [
      ['14:30', '14:30'], ['14.30', '14:30'], ['1430', '14:30'], ['930', '09:30'], ['9', '09:00'], ['09:05', '09:05'],
      ['9am', '09:00'], ['2pm', '14:00'], ['2:15 pm', '14:15'], ['12am', '00:00'], ['12pm', '12:00'], ['14h30', '14:30'], [' 8:5', '08:05'],
      ['', null], ['25:00', null], ['12:60', null], ['13pm', null], ['abc', null], ['1:2:3', null],
    ];
    for (const [input, expected] of cases) expect([input, parseTime(input)]).toEqual([input, expected]);
  });
});
