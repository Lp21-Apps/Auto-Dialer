import Database from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../../src/main/db';
import { recleanLead } from '../../src/shared/phone';
import { cleanTidied, emailSystem, emailUser, parseEmailDraft, tidyUser } from '../../src/shared/assist';
import { makeLead } from '../../src/shared/importer';
import {
  lastTouch, noteTags, reportText, requeued, results, resultsSince, scrub, staleLeads, trend, warmFirst, warmLeads, ARCHIVE_LIST_NAME, type ResultRow,
} from '../../src/shared/insights';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { arrange, DEFAULT_VIEW, describeView, isNarrowed } from '../../src/shared/view';
import { DEFAULT_SETTINGS, normalizeSettings, type CallRecord, type Lead } from '../../src/shared/types';

const NOW = new Date(2026, 11, 2, 15, 0, 0).getTime(); // Wednesday 2 December 2026, 15:00
const DAY = 24 * 60 * 60 * 1000;
const at = (daysAgo: number, hour = 10) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
};
let n = 0;
const lead = (over: Partial<Lead> = {}): Lead => ({ ...makeLead({ name: 'Person ' + ++n, mobile: '+3897012' + String(1000 + n) }, 'L', n, ''), createdAt: NOW - 200 * DAY, ...over });
const rec = (leadId: string, status: CallRecord['status'], over: Partial<CallRecord> = {}): CallRecord => ({
  id: 'r' + ++n, leadId, listId: 'L', startedAt: NOW - DAY, endedAt: NOW - DAY + 30_000, durationSec: 30, status, note: '', source: 'uri', ...over,
});
const row = (daysAgo: number, status: string, country = 'Germany', hour = 10, durationSec = 60, more: Partial<ResultRow> = {}): ResultRow => ({ startedAt: at(daysAgo, hour), durationSec, status, country, leadId: 'x', listName: 'Main', script: '', ...more });

describe('my results', () => {
  it('counts calls, conversations and pitches per day for the chosen period', () => {
    const rows = [
      row(0, 'No Answer'), row(0, 'Pitched'), row(0, 'Callback'), row(1, 'Voicemail'), row(1, 'Meeting Booked'),
      row(6, 'Not Interested'), row(7, 'Pitched'), row(8, 'No Answer'), row(13, 'Wrong Number'),
    ];
    const r = results(rows, 7, NOW);
    expect(r.days).toHaveLength(7);
    expect(r.days[6].label).toBe('Wed 2');
    expect(r.days[6]).toMatchObject({ calls: 3, conversations: 2, pitches: 1 });
    expect(r.days[5]).toMatchObject({ calls: 2, conversations: 1, pitches: 1 });
    expect(r.days[0]).toMatchObject({ calls: 1, conversations: 1, pitches: 0 });
    expect(r).toMatchObject({ calls: 6, conversations: 4, pitches: 2, meetings: 1, talkSec: 360, activeDays: 3 });
    expect(r.pickupRate).toBeCloseTo(4 / 6);
    expect(r.pitchRate).toBeCloseTo((2 / 6) * 100);
    // The seven days before are only for comparing. A wrong number is a call, not a conversation.
    expect(r.prev).toEqual({ calls: 3, conversations: 1, pitches: 1 });
    expect(r.bestDay?.label).toBe('Wed 2');
  });

  it('reads far enough back to compare with the period before', () => {
    expect(resultsSince(7, NOW)).toBe(at(13, 0));
    expect(results([row(13, 'Pitched'), row(14, 'Pitched')], 7, NOW).prev.calls).toBe(1);
  });

  it('ranks hours only with enough calls, and lists countries by calls', () => {
    const rows = [
      ...Array.from({ length: 5 }, () => row(1, 'Pitched', 'Germany', 9)),
      ...Array.from({ length: 6 }, (_, i) => row(2, i < 2 ? 'Callback' : 'No Answer', 'France', 14)),
      row(3, 'Pitched', '', 16),
    ];
    const r = results(rows, 14, NOW);
    expect(r.bestHours).toEqual([{ hour: 9, calls: 5, rate: 1 }, { hour: 14, calls: 6, rate: 2 / 6 }]);
    expect(r.countries.map((c) => [c.country, c.calls, c.pitches])).toEqual([['France', 6, 0], ['Germany', 5, 5], ['No country', 1, 1]]);
  });

  it('is empty without calls, and describes the trend in words', () => {
    const r = results([], 30, NOW);
    expect(r.calls).toBe(0);
    expect(r.bestDay).toBeNull();
    expect(r.days).toHaveLength(30);
    expect(trend(12, 10)).toBe('+20% vs the period before');
    expect(trend(5, 10)).toBe('-50% vs the period before');
    expect(trend(10, 10)).toBe('same as before');
    expect(trend(10, 0)).toBe('');
  });
});

describe('warm leads', () => {
  it('marks a lead with an earlier conversation, a callback, a long call or a promising note', () => {
    const spoke = lead({ status: 'No Answer' });
    const cb = lead({ status: 'Callback' });
    const longCall = lead({ status: 'Voicemail', notes: 'Asked for email' });
    const cold = lead();
    const noteOnly = lead({ notes: 'interested maybe' });
    const records = [rec(spoke.id, 'Callback'), rec(spoke.id, 'No Answer'), rec(longCall.id, 'Voicemail', { durationSec: 130 })];
    const warm = warmLeads([spoke, cb, longCall, cold, noteOnly], records);
    expect(warm.get(spoke.id)).toEqual({ score: 2, reasons: ['You spoke before'] });
    expect(warm.get(cb.id)?.reasons).toEqual(['Asked for a callback']);
    expect(warm.get(longCall.id)).toEqual({ score: 2, reasons: ['A call of 2 min', 'Notes mention "asked for email"'] });
    expect(warm.has(cold.id)).toBe(false);
    expect(warm.has(noteOnly.id)).toBe(false); // one weak hint is not enough
  });

  it('leaves out finished leads and people who said no, and counts a pitched colleague', () => {
    const pitched = lead({ status: 'Pitched', company: 'Acme' });
    const peer = lead({ company: 'ACME', notes: 'send info' });
    const no = lead({ status: 'Not Interested', notes: 'interested once' });
    const refused = lead({ status: 'Callback', notes: 'Not interested, stop calling' });
    const onCall = lead({ status: 'Calling', prevStatus: 'Callback' });
    const warm = warmLeads([pitched, peer, no, refused, onCall], [rec(no.id, 'Callback')]);
    expect(warm.has(pitched.id)).toBe(false);
    expect(warm.get(peer.id)?.reasons).toEqual(['Notes mention "send info"', 'A colleague at the company was pitched']);
    expect(warm.has(no.id)).toBe(false);
    expect(warm.has(refused.id)).toBe(false);
    expect(warm.has(onCall.id)).toBe(true); // judged by what it was before the call
  });

  it('does not read "no budget" or "not interested in a demo" as interest', () => {
    const no = lead({ notes: 'No budget, no demo needed' });
    const yes = lead({ notes: 'No answer twice. Has budget now' });
    const long = [rec(no.id, 'No Answer', { durationSec: 70 }), rec(yes.id, 'No Answer', { durationSec: 70 })];
    const warm = warmLeads([no, yes], long);
    expect(warm.has(no.id)).toBe(false);
    expect(warm.get(yes.id)?.reasons).toEqual(['A call of 1 min', 'Notes mention "budget"']);
  });

  it('puts warm leads first, warmest on top, and keeps the rest in order', () => {
    const a = lead(), b = lead({ status: 'Callback' }), c = lead(), d = lead({ status: 'Callback', notes: 'wants a demo' });
    const all = [a, b, c, d];
    const warm = warmLeads(all, []);
    expect(warmFirst(all, warm).map((l) => l.id)).toEqual([d.id, b.id, a.id, c.id]);
    expect(warmFirst(all, new Map())).toBe(all);
  });
});

describe('warm first in the session', () => {
  it('calls a priority lead before fresh ones, also one that waits for a retry', () => {
    const fresh = lead(), retry = lead({ status: 'No Answer', pendingRetry: true, attempts: 1 }), cb = lead({ status: 'Callback' });
    let on = true;
    const host: EngineHost = {
      settings: () => DEFAULT_SETTINGS, dial: () => {}, dialSource: () => 'uri', toast: () => {}, saveLeads: () => {}, deleteLeads: () => {}, clearList: () => {},
      addRecord: () => {}, deleteRecords: () => {}, deleteRecordsForList: () => {}, changed: () => {},
      priority: (l) => on && (l.id === retry.id || l.id === cb.id),
    };
    const engine = new SessionEngine(host);
    engine.load('L', [fresh, retry, cb], []);
    expect(engine.pickNext()?.id).toBe(retry.id);
    // A callback without a time is never dialed by the session, warm or not.
    expect(engine.pickNext(retry.id)?.id).toBe(fresh.id);
    on = false;
    expect(engine.pickNext()?.id).toBe(fresh.id);
  });
});

describe('old leads', () => {
  it('finds leads still to be worked that had no call for the chosen time', () => {
    const fresh = lead({ lastCalledAt: NOW - 5 * DAY });
    const old = lead({ lastCalledAt: NOW - 40 * DAY, status: 'No Answer', attempts: 3 });
    const never = lead({ createdAt: NOW - 100 * DAY });
    const prior = lead({ createdAt: NOW - 100 * DAY, priorCalls: [NOW - 10 * DAY] });
    const pitched = lead({ lastCalledAt: NOW - 90 * DAY, status: 'Pitched' });
    const gone = lead({ lastCalledAt: NOW - 90 * DAY, status: 'Not Interested' });
    const planned = lead({ lastCalledAt: NOW - 90 * DAY, status: 'Callback', callbackAt: NOW + DAY });
    const missed = lead({ lastCalledAt: NOW - 90 * DAY, status: 'Callback', callbackAt: NOW - 50 * DAY });
    const held = lead({ lastCalledAt: NOW - 35 * DAY, status: 'No Answer', attempts: 5, holdUntil: NOW - 21 * DAY });
    const all = [fresh, old, never, prior, pitched, gone, planned, missed, held];
    expect(staleLeads(all, 30, NOW).map((l) => l.id)).toEqual([old.id, never.id, missed.id, held.id]);
    expect(staleLeads(all, 60, NOW).map((l) => l.id)).toEqual([never.id, missed.id]);
    expect(lastTouch(prior)).toBe(NOW - 10 * DAY);
    // Snoozed until a day ahead: the rep already decided when it comes back.
    const snoozed = lead({ lastCalledAt: NOW - 40 * DAY, holdUntil: NOW + 20 * DAY });
    expect(staleLeads([snoozed], 30, NOW)).toEqual([]);
  });

  it('puts a lead back in the queue with a fresh count and keeps the notes', () => {
    const l = lead({ status: 'No Answer', attempts: 5, holdUntil: NOW + DAY, pendingRetry: true, callbackAt: NOW - DAY, notes: 'Gatekeeper', dialWork: true });
    const q = requeued(l, NOW);
    expect(q).toMatchObject({ status: 'Queued', attempts: 0, holdUntil: null, pendingRetry: false, callbackAt: null, dialWork: false });
    expect(q.notes).toBe('Gatekeeper | Back in the queue on 2026-12-02 after 5 calls');
    expect(requeued(lead(), NOW).notes).toBe('');
    // A lead that was switched to its work number goes back to the mobile, number included.
    const viaWork = recleanLead({ ...lead({ mobileRaw: '+38970111222', workRaw: '+38923111222' }), dialWork: true }, '');
    expect(viaWork.number).toBe('+38923111222');
    expect(recleanLead(requeued(viaWork, NOW), '').number).toBe('+38970111222');
  });

  it('moves leads and their history to the Archive list', () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), 'auto-dialer-arch-')), 'auto-next-dialer.db'));
    const listId = store.getActiveListId();
    const a = { ...lead(), listId }, b = { ...lead(), listId }, c = { ...lead({ status: 'Calling', prevStatus: 'No Answer' }), listId };
    store.saveLeads([a, b, c]);
    store.addRecord({ ...rec(a.id, 'No Answer'), listId });
    const res = store.archiveLeads([a.id, c.id, 'nope'], listId, NOW);
    expect(res.moved).toBe(2);
    const archive = store.getLists().find((l) => l.name === ARCHIVE_LIST_NAME)!;
    expect(archive.id).toBe(res.listId);
    expect(store.loadList(listId).leads.map((l) => l.id)).toEqual([b.id]);
    expect(store.loadList(listId).records).toHaveLength(0);
    const moved = store.loadList(archive.id);
    expect(moved.leads.map((l) => [l.id, l.status])).toEqual([[a.id, 'Queued'], [c.id, 'No Answer']]);
    expect(moved.records).toHaveLength(1);
    // A second round uses the same list and adds after what is there.
    expect(store.archiveLeads([b.id], listId, NOW).listId).toBe(archive.id);
    expect(store.getLists().filter((l) => l.name === ARCHIVE_LIST_NAME)).toHaveLength(1);
    expect(store.loadList(archive.id).leads.map((l) => l.id)).toEqual([a.id, c.id, b.id]);
    expect(store.counts()).toEqual({ lists: 2, leads: 3, calls: 1 });
    // Nothing is archived out of the archive, and no second "Archive" appears. A list the rep named "archive" is reused.
    expect(store.archiveLeads([a.id], archive.id, NOW)).toEqual({ listId: archive.id, moved: 0 });
    expect(store.getLists()).toHaveLength(2);
    // An overdue callback in the archive no longer shows in the agenda.
    store.saveLeads([{ ...store.loadList(archive.id).leads[0], status: 'Callback', callbackAt: NOW - DAY }]);
    expect(store.agenda()).toEqual([]);
    // Undo: exactly these leads go back to their places, with their calls.
    expect(store.unarchiveLeads([{ id: a.id, position: 1 }, { id: 'nope', position: 9 }], listId)).toBe(1);
    expect(store.loadList(listId).leads.map((l) => l.id)).toEqual([a.id]);
    expect(store.loadList(listId).records).toHaveLength(1);
    expect(store.agenda().map((x) => x.id)).toEqual([a.id]);
    expect(store.unarchiveLeads([{ id: b.id, position: 2 }], 'no-such-list')).toBe(0);
    expect(store.resultRows(0)).toMatchObject([{ startedAt: NOW - DAY, durationSec: 30, status: 'No Answer', country: '', script: '' }]);
    store.close();
  });
});

describe('note tags', () => {
  it('finds the quick-note phrases in the notes and narrows the list to one', () => {
    const a = lead({ notes: 'gatekeeper | Call after lunch' }), b = lead({ notes: 'Spoke to the GATEKEEPER' }), c = lead({ notes: 'nothing' }), d = lead();
    const all = [a, b, c, d];
    expect(noteTags(all, ['Gatekeeper', 'Call after lunch', 'On holiday', ''])).toEqual([{ tag: 'Gatekeeper', count: 2 }, { tag: 'Call after lunch', count: 1 }]);
    const view = { ...DEFAULT_VIEW, tag: 'Gatekeeper' };
    expect(arrange(all, view).map((l) => l.id)).toEqual([a.id, b.id]);
    expect(isNarrowed(view)).toBe(true);
    expect(describeView({ ...view, country: 'Germany' })).toBe('Germany, noted "Gatekeeper"');
    expect(isNarrowed({ ...DEFAULT_VIEW, warmFirst: true })).toBe(false);
  });
});

describe('look settings', () => {
  it('keeps only known text sizes', () => {
    expect(normalizeSettings({ textSize: 125, simpleMode: 1 as unknown as boolean, highContrast: true, tourDone: true })).toMatchObject({ textSize: 125, simpleMode: true, highContrast: true, tourDone: true });
    expect(normalizeSettings({ textSize: 500 }).textSize).toBe(100);
    expect(normalizeSettings({}).tourDone).toBe(false);
  });
});

describe('problem report', () => {
  it('takes numbers, emails and keys out of error lines', () => {
    expect(scrub('Could not dial +389 70 123 456 for ana@example.com with sk-ant-api03-AbC_12')).toBe('Could not dial [number] for [email] with [key]');
    expect(scrub('Error at line 12')).toBe('Error at line 12');
    expect(scrub('call 555 0199 or 5550199')).toBe('call [number] or [number]');
    // Dates and times stay readable, and the Windows user name goes.
    expect(scrub('2026-12-03 10:15 failed at 10:15:30')).toBe('2026-12-03 10:15 failed at 10:15:30');
    expect(scrub('at C:\\Users\\Filip N\\AppData\\x.js and /home/filip/app.js')).toBe('at C:\\Users\\[user]\\AppData\\x.js and /home/[user]/app.js');
  });

  it('describes the set-up without any lead details', () => {
    const text = reportText({
      version: '1.10.0', os: 'win32 10.0', now: NOW, settings: { ...DEFAULT_SETTINGS, repName: '', textSize: 125 }, lists: 2, leads: 300, calls: 1200,
      sheetConnected: true, claudeConnected: false,
      errors: [{ at: NOW, where: 'window', message: 'Dial failed for +38970123456' }],
    });
    expect(text).toContain('Version: 1.10.0');
    expect(text).toContain('Lists: 2, leads: 300, calls logged: 1200');
    expect(text).toContain('Google Sheet connected: yes, Claude connected: no');
    expect(text).toContain('text size: 125%');
    expect(text).toContain('[window] Dial failed for [number]');
    expect(text).not.toContain('+38970123456');
    expect(reportText({ version: '1', os: '', now: NOW, settings: DEFAULT_SETTINGS, lists: 0, leads: 0, calls: 0, sheetConnected: false, claudeConnected: false, errors: [] })).toContain('None recorded');
  });
});

describe('notes and email with Claude', () => {
  const who = { name: 'Ana Kova', company: 'Acme', title: 'COO', industry: 'Logistics', country: 'Germany', notes: 'asked for prices | call friday' };

  it('sends the lead details and the notes as written, and has no place for the number or email fields', () => {
    const u = tidyUser({ lead: who, notes: '  wants prises   call fri  ' });
    expect(u).toContain('Name: Ana Kova');
    expect(u).toContain('<notes>\nwants prises   call fri\n</notes>');
    expect(emailUser(who)).toContain('asked for prices | call friday');
    expect(emailUser({ ...who, notes: '' })).toContain('No notes were taken.');
  });

  it('keeps the tidied note fit for the notes box', () => {
    expect(cleanTidied('```\n- Wants prices | budget ok\n\n* Next: call Friday\n```')).toBe('Wants prices / budget ok\nNext: call Friday');
  });

  it('adds the rep, the rules and the template to the email instructions', () => {
    const s = emailSystem({ repName: 'Filip', rules: 'Write in German.', template: { subject: 'Our offer', body: 'Hello {first name}' } });
    expect(s).toContain("The rep's name is Filip.");
    expect(s).toContain('Write in German.');
    expect(s).toContain('<template>\nSubject: Our offer\n\nHello {first name}\n</template>');
    expect(emailSystem({ repName: '', rules: '', template: null })).not.toContain('<template>');
  });

  it('splits the answer into subject and text', () => {
    expect(parseEmailDraft('Subject: Prices for Acme\n\nHi Ana,\n\nAs agreed.\n\nFilip')).toEqual({ subject: 'Prices for Acme', body: 'Hi Ana,\n\nAs agreed.\n\nFilip' });
    expect(parseEmailDraft('Hi Ana,\nAs agreed.')).toEqual({ subject: 'Following up on our call', body: 'Hi Ana,\nAs agreed.' });
  });
});

describe('which pitch works, and the funnel', () => {
  const call = (leadId: string, status: string, script = '', listName = 'Main', daysAgo = 1): ResultRow => row(daysAgo, status, 'Germany', 10, 60, { leadId, script, listName });

  it('counts the calls of each pitch and names the best one only with enough conversations', async () => {
    const { scriptResults, bestScript, SCRIPT_MIN_CONVERSATIONS } = await import('../../src/shared/insights');
    const rows: ResultRow[] = [];
    // "Old": 12 conversations, 3 of them pitched. "New v2": 10 conversations, 5 pitched (one a meeting).
    for (let i = 0; i < 12; i++) rows.push(call('o' + i, i < 3 ? 'Pitched' : 'Not Interested', 'Old'));
    for (let i = 0; i < 4; i++) rows.push(call('n' + i, 'No Answer', 'Old'));
    for (let i = 0; i < 10; i++) rows.push(call('v' + i, i === 0 ? 'Meeting Booked' : i < 5 ? 'Pitched' : 'Callback', 'New v2'));
    rows.push(call('x', 'Pitched', '')); // no pitch was open: not counted
    rows.push(call('y', 'Pitched', 'Tiny'));
    const list = scriptResults(rows);
    expect(list.map((s) => s.script)).toEqual(['Old', 'New v2', 'Tiny']);
    expect(list[0]).toMatchObject({ calls: 16, conversations: 12, pitches: 3, meetings: 0, notInterested: 9, winRate: 0.25 });
    expect(list[1]).toMatchObject({ calls: 10, conversations: 10, pitches: 5, meetings: 1, winRate: 0.5 });
    expect(bestScript(list)?.script).toBe('New v2');
    expect(SCRIPT_MIN_CONVERSATIONS).toBe(10);
    // One pitch alone has nothing to be compared with.
    expect(bestScript(list.slice(0, 1))).toBeNull();
    expect(bestScript([])).toBeNull();
    // Only calls since a moment.
    expect(scriptResults(rows, NOW)).toEqual([]);
  });

  it('counts each person once, at the furthest step they reached', async () => {
    const { funnel, stepRate } = await import('../../src/shared/insights');
    const rows = [
      call('a', 'No Answer'), call('a', 'Callback'), call('a', 'Meeting Booked'),
      call('b', 'Pitched'), call('b', 'No Answer'),
      call('c', 'Not Interested'),
      call('d', 'Voicemail'), call('d', 'No Answer'),
      call('e', 'Wrong Number', '', 'Second'),
      call('f', 'Pitched', '', 'Second'),
    ];
    const f = funnel(rows);
    expect(f.all).toEqual({ name: 'All lists', called: 6, reached: 4, pitched: 3, meetings: 1 });
    expect(f.lists).toEqual([
      { name: 'Main', called: 4, reached: 3, pitched: 2, meetings: 1 },
      { name: 'Second', called: 2, reached: 1, pitched: 1, meetings: 0 },
    ]);
    expect(funnel([]).all).toEqual({ name: 'All lists', called: 0, reached: 0, pitched: 0, meetings: 0 });
    expect(stepRate(1, 4)).toBe('25%');
    expect(stepRate(0, 0)).toBe('');
  });

  it('keeps the pitch of a call in the database, and old data without it still opens', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'auto-dialer-script-')), 'auto-next-dialer.db');
    const store = new Store(file);
    const listId = store.getLists()[0].id;
    const lead = makeLead({ name: 'Elena', mobile: '+359884127730', country: 'Bulgaria' }, listId, 1);
    store.saveLeads([lead]);
    store.addRecord(rec(lead.id, 'Pitched', { id: 's1', listId, script: 'My pitch', note: 'Wants a demo' }));
    store.addRecord(rec(lead.id, 'No Answer', { id: 's2', listId, startedAt: NOW - 2 * DAY }));
    expect(store.loadList(listId).records.map((r) => r.script)).toEqual(['My pitch', undefined]);
    expect(store.resultRows(0).map((r) => [r.script, r.leadId === lead.id, r.listName !== ''])).toEqual([['', true, true], ['My pitch', true, true]]);
    expect(store.scriptNotes('My pitch')).toEqual([{ status: 'Pitched', note: 'Wants a demo' }]);
    expect(store.scriptNotes('Other')).toEqual([]);
    store.close();

    // Data from a version before this one: the column is added when it is opened.
    const raw = new Database(file);
    raw.exec('ALTER TABLE call_records DROP COLUMN script');
    raw.exec('ALTER TABLE leads DROP COLUMN starred'); // the star came later still
    raw.exec('ALTER TABLE call_records DROP COLUMN reason'); // and so did the reason for a no
    raw.exec('ALTER TABLE lists DROP COLUMN practice'); // the practice list and meeting outcomes are from 1.18
    raw.exec('DROP TABLE meeting_outcomes');
    raw.exec('ALTER TABLE leads DROP COLUMN round_start'); // where a round of calls starts is from 1.22
    raw.exec('ALTER TABLE call_records DROP COLUMN number'); // and so is the number each call went to
    raw.pragma('user_version = 7');
    raw.close();
    const again = new Store(file);
    expect(again.loadList(listId).records).toHaveLength(2);
    // A star is kept with the lead.
    expect(again.loadList(listId).leads[0].starred).toBe(false);
    again.saveLeads([{ ...again.loadList(listId).leads[0], starred: true }]);
    expect(again.loadList(listId).leads[0].starred).toBe(true);
    expect(again.resultRows(0)[0].industry).toBe('');
    again.addRecord(rec(lead.id, 'Pitched', { id: 's3', listId, script: 'After the update' }));
    expect(again.resultRows(0).map((r) => r.script)).toContain('After the update');
    again.close();
  });
});

describe('pitch by Claude and the brief before a call', () => {
  it('asks for a pitch from the description only, in the format the reading view shows', async () => {
    const { writePitchSystem, writePitchUser } = await import('../../src/shared/assist');
    const sys = writePitchSystem({ repName: 'Filip', rules: 'Always in English.' });
    expect(sys).toContain('Never invent prices');
    expect(sys).toContain('{first name}');
    expect(sys).toContain('Always in English.');
    expect(sys).toContain("The rep's name is Filip.");
    expect(writePitchUser('  We sell software  ')).toBe('Write the pitch for this offer.\n\n<offer>\nWe sell software\n</offer>');
  });

  it('sends the pitch, its numbers and the notes to improve it, and reads the answer', async () => {
    const { improvePitchUser, improvePitchSystem, parseImproved, IMPROVE_MAX_NOTES } = await import('../../src/shared/assist');
    const notes = Array.from({ length: 50 }, (_, i) => ({ status: 'Not Interested', note: `Already has a supplier ${i}` }));
    const user = improvePitchUser({
      pitch: 'Hi {first name}', repName: '', rules: '', wish: 'Shorter opening',
      stats: { calls: 40, conversations: 20, pitches: 4, meetings: 1, notInterested: 12 }, notes: [{ status: 'Pitched', note: '' }, ...notes],
    });
    expect(user).toContain('<current_pitch>\nHi {first name}\n</current_pitch>');
    expect(user).toContain('Calls: 40');
    expect(user).toContain('Not interested: 12');
    expect(user).toContain('- [Not Interested] Already has a supplier 0');
    expect(user.match(/Already has a supplier/g)).toHaveLength(IMPROVE_MAX_NOTES);
    expect(user).toContain('<rep_asks>\nShorter opening\n</rep_asks>');
    expect(improvePitchUser({ pitch: 'x', repName: '', rules: '', wish: '', stats: { calls: 0, conversations: 0, pitches: 0, meetings: 0, notInterested: 0 }, notes: [] })).toContain('No notes were written on these calls.');
    expect(improvePitchSystem({ repName: '', rules: '' })).toContain('Keep the offer and every fact exactly');

    expect(parseImproved('Changes:\n- Shorter opening, because calls were cut off.\n- Added an answer about suppliers.\n---\nOpening:\nHi {first name}.')).toEqual({
      changes: ['Shorter opening, because calls were cut off.', 'Added an answer about suppliers.'],
      pitch: 'Opening:\nHi {first name}.',
    });
    // No dividing line: everything is the pitch.
    expect(parseImproved('Opening:\nHi.')).toEqual({ changes: [], pitch: 'Opening:\nHi.' });
  });

  it('builds the brief from the history and keeps three clean lines', async () => {
    const { briefUser, briefSystem, cleanBrief } = await import('../../src/shared/assist');
    const now = new Date(2026, 11, 3, 12, 0).getTime();
    const user = briefUser({
      lead: { name: 'Elena Petrova', company: 'Balkan Freight', title: 'CEO', industry: 'Logistics', country: 'Bulgaria', notes: 'Wants prices' },
      history: [{ at: now - DAY, status: 'Callback', note: 'Call  after\nlunch' }, { at: now - 5 * DAY, status: 'No Answer', note: '' }],
      callbackAt: now, now,
    });
    expect(user).toContain('Name: Elena Petrova');
    expect(user).toContain('- 2026-12-02 (yesterday): Callback. Note: Call after lunch');
    expect(user).toContain('- 2026-11-28 (5 days ago): No Answer');
    expect(user).toContain('<all_notes>\nWants prices\n</all_notes>');
    expect(user).toContain('The next call was agreed for 2026-12-03.');
    expect(user).not.toContain('+359');
    expect(briefSystem()).toContain('Open with:');
    expect(cleanBrief('- **Last time:** asked for prices\n\nThey care about: cost\nOpen with: Hi Elena\nextra\nmore')).toBe('Last time: asked for prices\nThey care about: cost\nOpen with: Hi Elena\nextra');
  });
});
