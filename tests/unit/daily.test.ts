import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calendarEvent, dayRecap, dayStart, googleCalendarUrl, groupAgenda, icsText, isCalendarEvent, normalizeObjections, recapText, timeAdvice,
  DEFAULT_OBJECTIONS, type AgendaItem,
} from '../../src/shared/daily';
import { buildLeads, makeLead } from '../../src/shared/importer';
import { cleanDial, dialsWorkNumber, recleanLead } from '../../src/shared/phone';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { isCallbackDue, isOpen, parseStatus, statusLabel } from '../../src/shared/statuses';
import { DEFAULT_SETTINGS, normalizeSettings, type CallRecord, type Lead, type Settings } from '../../src/shared/types';

const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime(); // Wednesday 10:00
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

function rig(leads: Lead[], settings: Partial<Settings> = {}) {
  const r = { dialed: [] as string[], toasts: [] as string[], settings: { ...DEFAULT_SETTINGS, retrySpread: false, ...settings } };
  const host: EngineHost = {
    settings: () => r.settings, dial: (n) => { r.dialed.push(n); }, dialSource: () => 'uri', toast: (m) => r.toasts.push(m),
    saveLeads: () => {}, deleteLeads: () => {}, clearList: () => {}, addRecord: () => {}, deleteRecords: () => {}, deleteRecordsForList: () => {}, changed: () => {},
  };
  const engine = new SessionEngine(host);
  engine.load('L', leads, []);
  return { ...r, engine, r };
}

describe('local time warning', () => {
  it('warns when it is early, lunch, late or the weekend for the lead, and stays quiet otherwise', () => {
    expect(timeAdvice('+1', NOW)).toBe(''); // 11:00 there
    expect(timeAdvice('+2', NOW)).toBe('Lunch time there: it is 12:00 for this lead.');
    expect(timeAdvice('-6', NOW)).toBe('Early there: it is 04:00 for this lead.');
    expect(timeAdvice('+9', NOW)).toBe('Late there: it is 19:00 for this lead.');
    expect(timeAdvice('+1', new Date(2026, 11, 5, 10, 0).getTime())).toBe('It is Saturday there (11:00).');
    // No timezone, or one that cannot be read: nothing to go by.
    expect(timeAdvice('', NOW)).toBe('');
    expect(timeAdvice('soon', NOW)).toBe('');
  });
});

describe('Meeting Booked', () => {
  it('keeps the lead with the meeting time, never dials it by itself, and is never put on hold', () => {
    const lead = makeLead({ name: 'Elena', mobile: '+359884127730' }, 'L', 1);
    const { engine } = rig([lead]);
    const at = NOW + 3 * 86_400_000;
    for (let i = 0; i < 4; i++) { engine.callLead(lead.id); engine.tag('No Answer'); }
    engine.callLead(lead.id);
    engine.tag('Meeting Booked', { callbackAt: at });
    const l = engine.leads[0];
    expect(l).toMatchObject({ status: 'Meeting Booked', callbackAt: at, holdUntil: null, pendingRetry: false, attempts: 5 });
    expect(statusLabel(l)).toBe('Meeting Booked, 2026-12-05 10:00');
    vi.setSystemTime(at + 60_000);
    expect(isCallbackDue(l)).toBe(false); // a meeting is not a call
    expect(isOpen(l)).toBe(false);
    expect(engine.pickNext()).toBeNull();
    expect(engine.dueCallbacks()).toEqual([]);
    expect(parseStatus('Meeting Booked - with the CFO')).toBe('Meeting Booked');
  });
  it('a call that is not answered does not wipe the meeting', () => {
    const lead = makeLead({ name: 'Elena', mobile: '+359884127730' }, 'L', 1);
    const { engine, toasts } = rig([lead], { maxAttempts: 5 });
    const at = NOW + 3 * 86_400_000;
    engine.callLead(lead.id);
    engine.tag('Meeting Booked', { callbackAt: at });
    for (let i = 0; i < 5; i++) { engine.callLead(lead.id); engine.tag('No Answer'); } // calling to confirm, five times
    expect(engine.leads[0]).toMatchObject({ status: 'Meeting Booked', callbackAt: at, pendingRetry: false, holdUntil: null, attempts: 6 });
    expect(toasts.at(-1)).toContain('Elena: No Answer (still Meeting Booked, ');
    expect(engine.pickNext()).toBeNull();
  });
});

describe('work number', () => {
  const both = () => makeLead({ name: 'Elena', mobile: '+359884127730', work: '+35928001234' }, 'L', 1);
  it('dials the mobile unless the work number was chosen', () => {
    expect(cleanDial('+359884127730', '+35928001234')).toMatchObject({ number: '+359884127730', source: 'mobile' });
    expect(cleanDial('+359884127730', '+35928001234', '', '', true)).toMatchObject({ number: '+35928001234', source: 'work' });
    expect(cleanDial('+359884127730', '', '', '', true)).toMatchObject({ source: 'mobile' }); // no work number to choose
    const l = { ...both(), dialWork: true, number: '+35928001234' };
    expect(dialsWorkNumber(l)).toBe(true);
    expect(recleanLead(l, 'Bulgaria')).toBe(l); // a change of default country keeps the choice
  });
  it('the rep can switch a lead to its work number and back', () => {
    const { engine, toasts } = rig([both(), makeLead({ name: 'Solo', mobile: '+38970123456' }, 'L', 2)]);
    const [a, b] = engine.leads;
    expect(engine.setDialWork(a.id, true)).toBe(true);
    expect(engine.leads[0]).toMatchObject({ dialWork: true, number: '+35928001234' });
    engine.updateLead(a.id, { name: 'Elena P', company: '', title: '', country: '', timezone: '', industry: '', mobileRaw: a.mobileRaw, workRaw: a.workRaw, email: '', notes: '', status: 'Queued', pendingRetry: false });
    expect(engine.leads[0]).toMatchObject({ name: 'Elena P', number: '+35928001234' }); // an edit keeps the choice
    expect(engine.setDialWork(a.id, false)).toBe(true);
    expect(engine.leads[0]).toMatchObject({ dialWork: false, number: '+359884127730' });
    expect(engine.setDialWork(b.id, true)).toBe(false); // only one number
    expect(toasts).toEqual([]);
  });
  it('after two unanswered calls on the mobile the next try goes to the work number, when switched on', () => {
    const on = rig([both()], { workFallback: true, maxAttempts: 5 });
    on.engine.start();
    on.engine.tag('No Answer');
    expect(on.engine.leads[0].dialWork).toBeFalsy();
    on.engine.start();
    on.engine.tag('Voicemail');
    expect(on.engine.leads[0]).toMatchObject({ dialWork: true, number: '+35928001234', pendingRetry: true });
    expect(on.toasts.some((t) => t.includes('will retry at the end, on the work number'))).toBe(true);
    on.engine.start();
    expect(on.dialed).toEqual(['+359884127730', '+359884127730', '+35928001234']);
    on.engine.undo(); // nothing tagged on the third call
    // Off by default: the mobile is always called.
    const off = rig([both()], { maxAttempts: 5 });
    for (let i = 0; i < 3; i++) { off.engine.start(); off.engine.tag('No Answer'); }
    expect(off.engine.leads[0].dialWork).toBeFalsy();
    expect(new Set(off.dialed)).toEqual(new Set(['+359884127730']));
  });
  it('the fallback leaves a lead on its mobile when the work number is on the do-not-call list', () => {
    const t = rig([both()], { workFallback: true, maxAttempts: 5 });
    (t.engine as unknown as { host: EngineHost }).host.isBlocked = (l) => l.number === '+35928001234';
    for (let i = 0; i < 3; i++) { t.engine.start(); t.engine.tag('No Answer'); }
    expect(t.engine.leads[0].dialWork).toBeFalsy();
    expect(t.engine.pickNext()?.name).toBe('Elena'); // still called, on the mobile
  });
  it('taking the work number away ends the choice', () => {
    const { engine } = rig([both()]);
    const a = engine.leads[0];
    engine.setDialWork(a.id, true);
    const edit = { name: 'Elena', company: '', title: '', country: '', timezone: '', industry: '', mobileRaw: a.mobileRaw, email: '', notes: '', status: 'Queued' as const, pendingRetry: false };
    engine.updateLead(a.id, { ...edit, workRaw: '' });
    expect(engine.leads[0]).toMatchObject({ dialWork: false, number: '+359884127730' });
    engine.updateLead(a.id, { ...edit, workRaw: '+35928009999' }); // a new work number later: the mobile stays the one dialed
    expect(engine.leads[0]).toMatchObject({ dialWork: false, number: '+359884127730' });
  });
  it('undo takes the switch back', () => {
    const { engine } = rig([both()], { workFallback: true, maxAttempts: 5 });
    engine.start(); engine.tag('No Answer');
    engine.start(); engine.tag('No Answer');
    expect(engine.leads[0].dialWork).toBe(true);
    engine.undo();
    expect(engine.leads[0]).toMatchObject({ number: '+359884127730' });
    expect(engine.leads[0].dialWork).toBeFalsy();
  });
});

describe('today: goal and recap', () => {
  const rec = (status: string, endedAt: number, durationSec = 60, listId = 'L'): CallRecord =>
    ({ id: status + endedAt, leadId: 'x', listId, startedAt: endedAt - durationSec * 1000, endedAt, durationSec, status: status as CallRecord['status'], note: '', source: 'uri' });
  it('counts today only, with pitches and conversations', () => {
    const start = dayStart(NOW);
    expect(new Date(start).getHours()).toBe(0);
    const records = [
      rec('Pitched', start - 1000), // yesterday
      rec('No Answer', start + 1000, 20), rec('Voicemail', start + 2000, 30), rec('Pitched', start + 3000, 300), rec('Meeting Booked', start + 4000, 600, 'M'),
      rec('Callback', start + 5000, 90), rec('Not Interested', start + 6000, 45), rec('Wrong Number', start + 7000, 10),
    ];
    const r = dayRecap(records, start);
    expect(r).toMatchObject({ calls: 7, pitches: 2, conversations: 4, talkSec: 1095, lists: 2 });
    expect(r.byStatus).toMatchObject({ 'No Answer': 1, Pitched: 1, 'Meeting Booked': 1 });
    expect(recapText(r, 'Filip', NOW, 2)).toBe([
      'Calling recap for Filip, 2/12/2026', 'Calls: 7', 'Conversations: 4', 'Pitched: 1', 'Meetings booked: 1', 'Callbacks agreed: 1',
      'No Answer: 1, Voicemail: 1', 'Not Interested: 1, Wrong Number: 1', 'Time on calls: 18 min', 'Due tomorrow: 2 callbacks, follow-ups or meetings',
    ].join('\n'));
    expect(recapText(dayRecap([], start), '', NOW)).toContain('Calling recap, 2/12/2026\nCalls: 0');
  });
});

describe('agenda', () => {
  it('groups by overdue, today, tomorrow and later; a past meeting drops out', () => {
    const item = (id: string, status: string, callbackAt: number): AgendaItem => ({ id, listId: 'L', listName: 'A', name: id, company: '', number: '', status, callbackAt, timezone: '' });
    const H = 3_600_000;
    const a = groupAgenda([
      item('late', 'Callback', NOW - 26 * H), item('justnow', 'Pitched', NOW), item('pm', 'Callback', NOW + 5 * H), item('tom', 'Pitched', NOW + 24 * H),
      item('week', 'Callback', NOW + 6 * 24 * H), item('meetEarlier', 'Meeting Booked', NOW - 1 * H), item('meetOld', 'Meeting Booked', NOW - 30 * H),
      item('meetTom', 'Meeting Booked', NOW + 20 * H),
    ], NOW);
    expect(a.overdue.map((i) => i.id)).toEqual(['late', 'justnow']);
    expect(a.today.map((i) => i.id)).toEqual(['meetEarlier', 'pm']); // a meeting earlier today still shows; it is never "overdue"
    expect(a.tomorrow.map((i) => i.id)).toEqual(['meetTom', 'tom']);
    expect(a.later.map((i) => i.id)).toEqual(['week']);
  });
});

describe('objections, quick notes and other settings', () => {
  it('gives examples to start with, and keeps what the rep wrote', () => {
    expect(normalizeObjections(null)).toEqual(DEFAULT_OBJECTIONS);
    expect(normalizeObjections([])).toEqual([]); // the rep deleted them all
    expect(normalizeObjections([{ id: 'a', title: ' Too busy ', answer: 'When then?' }, { title: '' }, 'x'])).toEqual([{ id: 'a', title: 'Too busy', answer: 'When then?' }]);
  });
  it('cleans the new settings', () => {
    const s = normalizeSettings({ quickNotes: [' Gatekeeper ', '', 'x'.repeat(100), ...Array(20).fill('n')] as string[], goalCalls: 5000, goalPitches: -3, calendar: 'yahoo' as never, workFallback: 1 as never });
    expect(s.quickNotes.length).toBe(12);
    expect(s.quickNotes[0]).toBe('Gatekeeper');
    expect(s.quickNotes[1].length).toBe(60);
    expect(s).toMatchObject({ goalCalls: 999, goalPitches: 0, calendar: 'off', workFallback: true });
    expect(normalizeSettings({}).quickNotes).toEqual(DEFAULT_SETTINGS.quickNotes);
    expect(normalizeSettings({ quickNotes: [] }).quickNotes).toEqual([]);
  });
});

describe('calendar entries', () => {
  const lead = { name: 'Elena Petrova', company: 'Balkan Freight; Group', title: 'CEO', number: '+359884127730', email: 'e@example.com', notes: 'Wants a demo,\nsecond line' };
  const at = Date.UTC(2026, 11, 4, 9, 30);
  it('names the entry after what was agreed', () => {
    expect(calendarEvent(lead, 'Meeting Booked', at)).toMatchObject({ title: 'Meeting: Elena Petrova (Balkan Freight; Group)', start: at, end: at + 30 * 60_000 });
    expect(calendarEvent(lead, 'Pitched', at).title).toBe('Follow-up call: Elena Petrova (Balkan Freight; Group)');
    expect(calendarEvent(lead, 'Callback', at)).toMatchObject({ title: 'Call back: Elena Petrova (Balkan Freight; Group)', end: at + 15 * 60_000 });
    expect(calendarEvent(lead, 'Callback', at).details).toBe('Job title: CEO\nPhone: +359884127730\nEmail: e@example.com\nNotes: Wants a demo,\nsecond line');
  });
  it('builds a Google Calendar address and an .ics file, with everything escaped', () => {
    const e = calendarEvent(lead, 'Meeting Booked', at);
    const url = googleCalendarUrl(e);
    expect(url.startsWith('https://calendar.google.com/calendar/render?action=TEMPLATE&text=Meeting%3A%20Elena%20Petrova')).toBe(true);
    expect(url).toContain('&dates=20261204T093000Z/20261204T100000Z&details=');
    expect(url).not.toMatch(/[\s;]/);
    const ics = icsText(e, 'abc 1', at);
    expect(ics).toContain('UID:abc1@auto-next-dialer\r\n');
    expect(ics).toContain('DTSTART:20261204T093000Z\r\nDTEND:20261204T100000Z\r\n');
    expect(ics).toContain(String.raw`SUMMARY:Meeting: Elena Petrova (Balkan Freight\; Group)` + '\r\n');
    expect(ics).toContain(String.raw`Notes: Wants a demo\,\nsecond line` + '\r\n');
    expect(icsText({ ...e, details: 'a\rb\\c' }, 'x', at)).toContain(String.raw`DESCRIPTION:a\nb\\c` + '\r\n');
    expect(ics.split('\r\n').every((line) => !/\n/.test(line))).toBe(true);
    expect(isCalendarEvent(e)).toBe(true);
    for (const bad of [null, {}, { ...e, start: 'x' }, { ...e, end: e.start - 1 }, { ...e, title: 5 }]) expect(isCalendarEvent(bad)).toBe(false);
  });
});

describe('import check', () => {
  const rows = [
    ['Name', 'Country', 'Mobile'], ['Good', 'Bulgaria', '0884127730'], ['Short', 'Bulgaria', '0884'], ['NoCode', '', '0884127731'], ['None', 'Bulgaria', ''],
    ['Good again', 'Bulgaria', '0884127730'],
  ];
  const opts = { listId: 'L', hasHeader: true, map: ['name', 'country', 'mobile'] as never, skipDuplicates: true, existingNumbers: [], existingLeads: [], startPosition: 1 };
  it('reports numbers that look wrong and can leave them out', () => {
    const r = buildLeads(rows, opts);
    expect(r).toMatchObject({ added: 3, warned: 2, leftOut: 0, noNumber: 1, duplicates: 1 });
    expect(r.problems).toEqual([
      { name: 'Short', number: '+359884', warning: 'Number looks too short' },
      { name: 'NoCode', number: '0884127731', warning: 'No country code' },
    ]);
    const strict = buildLeads(rows, { ...opts, skipWarned: true });
    expect(strict).toMatchObject({ added: 1, warned: 0, leftOut: 2 });
    expect(strict.leads.map((l) => l.name)).toEqual(['Good']);
  });
});
