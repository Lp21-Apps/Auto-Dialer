import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeLead } from '../../src/shared/importer';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { DEFAULT_SETTINGS, type CallRecord, type Lead, type Settings } from '../../src/shared/types';

interface Rig {
  engine: SessionEngine;
  dialed: string[];
  toasts: string[];
  settings: Settings;
  /** What storage would hold after every save. */
  db: Map<string, Lead>;
  dbRecords: Map<string, CallRecord>;
  tagged: number;
  failDial: boolean;
  hangups: number;
}

const NUMBERS = ['+359884127730', '+38970123456', '+385915550101', '+381645550199'];
const NAMES = ['Elena', 'Marko', 'Ana', 'Stefan'];

function rig(count = 4, settings: Partial<Settings> = {}): Rig {
  const r = { dialed: [], toasts: [], settings: { ...DEFAULT_SETTINGS, maxAttempts: 2, retrySpread: false, ...settings }, db: new Map(), dbRecords: new Map(), tagged: 0, failDial: false, hangups: 0 } as unknown as Rig;
  const host: EngineHost = {
    settings: () => r.settings,
    dial: async (n) => {
      if (r.failDial) throw new Error('no handler');
      r.dialed.push(n);
    },
    dialSource: () => 'uri',
    hangup: () => { r.hangups++; },
    toast: (m) => r.toasts.push(m),
    saveLeads: (ls) => ls.forEach((l) => r.db.set(l.id, l)),
    deleteLeads: (ids) => ids.forEach((id) => r.db.delete(id)),
    clearList: () => { r.db.clear(); r.dbRecords.clear(); },
    addRecord: (rec) => r.dbRecords.set(rec.id, rec),
    deleteRecords: (ids) => ids.forEach((id) => r.dbRecords.delete(id)),
    deleteRecordsForList: () => r.dbRecords.clear(),
    changed: () => {},
    tagged: () => { r.tagged++; },
  };
  r.engine = new SessionEngine(host);
  const leads = Array.from({ length: count }, (_, i) => makeLead({ name: NAMES[i], mobile: NUMBERS[i] }, 'L', i + 1));
  leads.forEach((l) => r.db.set(l.id, l));
  r.engine.load('L', leads, []);
  return r;
}
const names = (e: SessionEngine) => e.leads.map((l) => l.name);
const byName = (e: SessionEngine, n: string) => e.leads.find((l) => l.name === n)!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 2, 10, 0, 0));
});
afterEach(() => vi.useRealTimers());

describe('full session (handoff section 13)', () => {
  it('dials in order, retries No Answer at the end, undoes, and completes', () => {
    const r = rig();
    const e = r.engine;
    e.start();
    expect(r.dialed).toEqual([NUMBERS[0]]);
    expect(e.current?.name).toBe('Elena');
    expect(e.current?.status).toBe('Calling');

    vi.advanceTimersByTime(30_000);
    e.setNotes('  Wants agenda by email ');
    e.tag('Pitched'); // Elena
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Pitched', attempts: 1, notes: 'Wants agenda by email', totalCallSeconds: 30, pendingRetry: false });
    expect(e.state.notes).toBe('');
    expect(r.tagged).toBe(1);
    expect(e.current?.name).toBe('Marko');

    e.tag('No Answer'); // Marko: moves to the end for a retry
    expect(names(e)).toEqual(['Elena', 'Ana', 'Stefan', 'Marko']);
    expect(byName(e, 'Marko')).toMatchObject({ status: 'No Answer', pendingRetry: true, attempts: 1 });
    expect(r.toasts.at(-1)).toBe('Marko: No Answer (will retry at the end)');
    expect(e.current?.name).toBe('Ana');

    e.tag('Callback'); // Ana
    expect(e.current?.name).toBe('Stefan');
    e.tag('Pitched'); // Stefan, then the retry comes up
    expect(e.current?.name).toBe('Marko');
    expect(e.current?.attempts).toBe(1); // shown as "2nd attempt"

    // Undo Stefan's tag: he is the current call again, Marko is released, the session pauses.
    e.undo();
    expect(e.current?.name).toBe('Stefan');
    expect(e.state).toMatchObject({ running: true, paused: true, dialed: true, sessionCalls: 3 });
    expect(byName(e, 'Stefan')).toMatchObject({ status: 'Calling', attempts: 0 });
    expect(byName(e, 'Marko')).toMatchObject({ status: 'No Answer', pendingRetry: true });
    expect(e.records).toHaveLength(3);
    expect(r.toasts.at(-1)).toBe('Undone. Auto-dial is paused: tag this call again, then Resume.');

    e.tag('Pitched'); // tag Stefan again: paused, so nothing dials
    expect(e.current).toBeNull();
    const before = r.dialed.length;
    e.start(); // Resume
    expect(r.dialed.length).toBe(before + 1);
    expect(e.current?.name).toBe('Marko');

    e.tag('No Answer'); // second No Answer finishes him (max 2 calls)
    expect(byName(e, 'Marko')).toMatchObject({ status: 'No Answer', pendingRetry: false, attempts: 2 });
    expect(e.state.running).toBe(false);
    expect(e.current).toBeNull();
    expect(r.toasts.at(-1)).toBe('List complete.');
    expect(e.pickNext()).toBeNull();

    // Exactly the expected numbers, in order.
    expect(r.dialed).toEqual([NUMBERS[0], NUMBERS[1], NUMBERS[2], NUMBERS[3], NUMBERS[1], NUMBERS[1]]);
    // 5 calls: 2 Pitched, 1 Voicemail, 2 No Answer
    expect(e.records.map((x) => x.status).sort()).toEqual(['Callback', 'No Answer', 'No Answer', 'Pitched', 'Pitched']);
    expect(e.state.sessionCalls).toBe(5);
    // Storage saw every change.
    expect([...r.db.values()].map((l) => [l.name, l.status]).sort()).toEqual([['Ana', 'Callback'], ['Elena', 'Pitched'], ['Marko', 'No Answer'], ['Stefan', 'Pitched']]);
    expect(r.dbRecords.size).toBe(5);
    expect([...r.db.values()].every((l) => l.prevStatus === null)).toBe(true);
  });
});

describe('picking the next lead', () => {
  it('takes Queued leads before retries, even when added after the retry moved to the end', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    e.tag('No Answer'); // Elena -> end, retry
    e.addLeads([makeLead({ name: 'Late', mobile: '+40722555010' }, 'L', e.nextPosition())]);
    expect(names(e)).toEqual(['Marko', 'Elena', 'Late']);
    e.tag('Pitched'); // Marko
    expect(e.current?.name).toBe('Late');
    e.tag('Pitched');
    expect(e.current?.name).toBe('Elena');
  });
  it('never redials the lead just tagged, and says it is still waiting', () => {
    const r = rig(1);
    const e = r.engine;
    e.start();
    e.tag('No Answer');
    expect(e.state.running).toBe(false);
    expect(e.current).toBeNull();
    expect(r.dialed).toHaveLength(1);
    expect(r.toasts.at(-1)).toMatch(/^No other leads to call\. Elena is still waiting/);
    e.start(); // the rep can start again for the retry
    expect(e.current?.name).toBe('Elena');
    expect(r.dialed).toHaveLength(2);
  });
});

describe('retry rules', () => {
  it('does not retry when the option is off', () => {
    const r = rig(2, { retryNoAnswer: false });
    r.engine.start();
    r.engine.tag('No Answer');
    expect(byName(r.engine, 'Elena')).toMatchObject({ pendingRetry: false, position: 1 });
    expect(names(r.engine)).toEqual(['Elena', 'Marko']);
  });
  it('allows up to maxAttempts calls in total', () => {
    const r = rig(1, { maxAttempts: 3 });
    const e = r.engine;
    for (let i = 1; i <= 3; i++) {
      e.start();
      e.tag('No Answer');
      expect(byName(e, 'Elena')).toMatchObject({ attempts: i, pendingRetry: i < 3 });
    }
    e.start();
    expect(r.toasts.at(-1)).toBe('Nothing left to call. Use List options to re-queue leads.');
  });
  it('only retries retryable statuses', () => {
    const r = rig(2);
    r.engine.start();
    r.engine.tag('Callback');
    expect(byName(r.engine, 'Elena')).toMatchObject({ status: 'Callback', pendingRetry: false, position: 1 });
    r.engine.tag('Voicemail'); // Voicemail is called again, like No Answer
    expect(byName(r.engine, 'Marko')).toMatchObject({ status: 'Voicemail', pendingRetry: true });
    expect(r.toasts.at(-2) ?? '').toContain('Marko: Voicemail (will retry at the end)');
  });
  it('re-queues finished No Answer leads on request', () => {
    const r = rig(2, { retryNoAnswer: false });
    const e = r.engine;
    e.start();
    e.tag('No Answer');
    e.tag('Pitched');
    expect(e.requeueNoAnswer()).toBe(1);
    expect(byName(e, 'Elena').status).toBe('Queued');
    expect(byName(e, 'Marko').status).toBe('Pitched');
  });
});

describe('start, pause, stop', () => {
  it('needs leads', () => {
    const r = rig(0);
    r.engine.start();
    expect(r.toasts).toEqual(['Add or paste some leads first.']);
    expect(r.engine.state.running).toBe(false);
  });
  it('ignores tags when nothing was dialed', () => {
    const r = rig(2);
    r.engine.tag('Pitched');
    expect(r.toasts).toEqual(['No call in progress. Press Start or Call on a lead.']);
    expect(r.engine.records).toHaveLength(0);
  });
  it('pause lets the current call be tagged without dialing the next', () => {
    const r = rig(3);
    const e = r.engine;
    e.start();
    e.togglePause();
    e.tag('Pitched');
    expect(r.dialed).toHaveLength(1);
    expect(e.current).toBeNull();
    e.togglePause(); // resume dials the next lead
    expect(e.current?.name).toBe('Marko');
    expect(r.dialed).toHaveLength(2);
  });
  it('resume waits for the tag when a call is in progress', () => {
    const r = rig(3);
    const e = r.engine;
    e.start();
    e.togglePause();
    e.togglePause();
    expect(r.dialed).toHaveLength(1);
    expect(e.current?.name).toBe('Elena');
  });
  it('stop keeps a dialed call current so it can still be tagged', () => {
    const r = rig(3);
    const e = r.engine;
    e.start();
    e.stop();
    expect(e.state.running).toBe(false);
    expect(e.callInProgress).toBe(true);
    e.tag('Pitched');
    expect(byName(e, 'Elena').status).toBe('Pitched');
    expect(r.dialed).toHaveLength(1);
  });
  it('start with a manual call in progress does not dial again', () => {
    const r = rig(3);
    const e = r.engine;
    e.callLead(byName(e, 'Ana').id);
    e.start();
    expect(r.dialed).toEqual([NUMBERS[2]]);
    expect(e.state.running).toBe(true);
    e.tag('Pitched');
    expect(e.current?.name).toBe('Elena');
  });
});

describe('countdown', () => {
  it('counts down, keeps tagging disabled, then dials', () => {
    const r = rig(2, { dialDelaySec: 3 });
    const e = r.engine;
    e.start();
    expect(e.state).toMatchObject({ countdown: 3, dialed: false });
    expect(e.current?.status).toBe('Queued');
    e.tag('Pitched'); // not allowed yet
    expect(e.records).toHaveLength(0);
    vi.advanceTimersByTime(2000);
    expect(e.state.countdown).toBe(1);
    expect(r.dialed).toHaveLength(0);
    vi.advanceTimersByTime(1000);
    expect(e.state).toMatchObject({ countdown: null, dialed: true });
    expect(r.dialed).toEqual([NUMBERS[0]]);
  });
  it('pause cancels the pending dial and releases the lead', () => {
    const r = rig(2, { dialDelaySec: 3 });
    const e = r.engine;
    e.start();
    vi.advanceTimersByTime(1000);
    e.togglePause();
    expect(e.current).toBeNull();
    expect(byName(e, 'Elena').status).toBe('Queued');
    vi.advanceTimersByTime(10_000);
    expect(r.dialed).toHaveLength(0);
    e.togglePause();
    expect(e.state.countdown).toBe(3);
  });
  it('redial during a countdown dials right away', () => {
    const r = rig(2, { dialDelaySec: 5 });
    r.engine.start();
    r.engine.redial();
    expect(r.dialed).toEqual([NUMBERS[0]]);
    vi.advanceTimersByTime(10_000);
    expect(r.dialed).toHaveLength(1);
  });
  it('stop during a countdown releases the lead', () => {
    const r = rig(2, { dialDelaySec: 5 });
    r.engine.start();
    r.engine.stop();
    expect(r.engine.current).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(r.dialed).toHaveLength(0);
  });
});

describe('skip, redial, call a specific lead', () => {
  it('skip restores the status, moves the lead to the end and dials the next', () => {
    const r = rig(3);
    const e = r.engine;
    e.start();
    e.skip();
    expect(names(e)).toEqual(['Marko', 'Ana', 'Elena']);
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Queued', attempts: 0 });
    expect(e.current?.name).toBe('Marko');
    expect(e.records).toHaveLength(0);
  });
  it('skip with a single lead left ends the session and keeps the lead waiting', () => {
    const r = rig(1);
    const e = r.engine;
    e.start();
    e.skip();
    expect(e.state.running).toBe(false);
    expect(e.current).toBeNull();
    expect(byName(e, 'Elena').status).toBe('Queued');
    expect(r.dialed).toHaveLength(1);
    expect(r.toasts.at(-1)).toMatch(/Elena is still waiting/);
  });
  it('redial sends the same number again without restarting the call', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    const startedAt = e.state.callStartedAt;
    vi.advanceTimersByTime(5000);
    e.redial();
    expect(r.dialed).toEqual([NUMBERS[0], NUMBERS[0]]);
    expect(e.state.callStartedAt).toBe(startedAt);
  });
  it('calling a specific row mid-session releases the current lead and dials at once', () => {
    const r = rig(4, { dialDelaySec: 2 });
    const e = r.engine;
    e.start();
    vi.advanceTimersByTime(2000);
    e.callLead(byName(e, 'Stefan').id);
    expect(byName(e, 'Elena').status).toBe('Queued');
    expect(e.current?.name).toBe('Stefan');
    expect(e.state.dialed).toBe(true); // no countdown for a manual call
    e.tag('Pitched');
    expect(e.state.countdown).toBe(2);
    expect(e.current?.name).toBe('Elena');
  });
  it('a finished lead can be called again and that counts as another attempt', () => {
    const r = rig(2);
    const e = r.engine;
    e.callLead(byName(e, 'Elena').id);
    e.tag('Voicemail');
    e.callLead(byName(e, 'Elena').id);
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Calling', prevStatus: 'Voicemail' });
    e.tag('Pitched');
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Pitched', attempts: 2 });
    expect(e.state.running).toBe(false);
    expect(r.dialed).toHaveLength(2);
  });
  it('reports a dial failure', async () => {
    const r = rig(1);
    r.failDial = true;
    r.engine.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.toasts.at(-1)).toBe('Could not dial +359884127730: no handler');
  });
});

describe('undo', () => {
  it('restores order, notes box, timer and session count', () => {
    const r = rig(3);
    const e = r.engine;
    e.start();
    const startedAt = e.state.callStartedAt;
    vi.advanceTimersByTime(10_000);
    e.setNotes('typing...');
    e.tag('No Answer');
    expect(names(e)).toEqual(['Marko', 'Ana', 'Elena']);
    e.undo();
    expect(names(e)).toEqual(['Elena', 'Marko', 'Ana']);
    expect(e.state).toMatchObject({ notes: 'typing...', callStartedAt: startedAt, sessionCalls: 0, paused: true, undoDepth: 0 });
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Calling', prevStatus: 'Queued', pendingRetry: false, attempts: 0, notes: '' });
    expect(byName(e, 'Marko').status).toBe('Queued'); // the auto-dialed next lead was released
    expect(r.dbRecords.size).toBe(0);
  });
  it('keeps leads added after the tag, and edits to contact details', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    e.tag('Pitched');
    e.addLeads([makeLead({ name: 'Late', mobile: '+40722555010' }, 'L', e.nextPosition())]);
    const elena = byName(e, 'Elena');
    e.updateLead(elena.id, { name: 'Elena P.', company: 'New Co', title: '', country: '', timezone: '', industry: '', workRaw: '', email: '', mobileRaw: elena.mobileRaw, notes: '', status: 'Pitched', pendingRetry: false });
    e.undo();
    expect(names(e)).toEqual(['Elena P.', 'Marko', 'Late']);
    expect(e.current).toMatchObject({ name: 'Elena P.', company: 'New Co', status: 'Calling' });
  });
  it('keeps at most 20 steps and says when there is nothing left', () => {
    const r = rig(1, { retryNoAnswer: false });
    const e = r.engine;
    for (let i = 0; i < 25; i++) {
      e.callLead(e.leads[0].id);
      e.tag('Voicemail');
    }
    expect(e.state.undoDepth).toBe(20);
    for (let i = 0; i < 20; i++) e.undo();
    expect(e.leads[0].attempts).toBe(5);
    r.toasts.length = 0;
    e.undo();
    expect(r.toasts).toEqual(['Nothing to undo.']);
  });
  it('cannot undo for a lead that was deleted', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    e.tag('Pitched');
    e.deleteLead(byName(e, 'Elena').id);
    e.undo();
    expect(r.toasts.at(-1)).toMatch(/was removed/);
    expect(e.current?.name).toBe('Marko');
  });
});

describe('lists and recovery', () => {
  it('puts a lead stuck in Calling back to its previous status on load', () => {
    const r = rig(0);
    const stuck: Lead = { ...makeLead({ name: 'Stuck', mobile: NUMBERS[0] }, 'L', 1), status: 'Calling', prevStatus: 'No Answer', pendingRetry: true };
    const fresh: Lead = { ...makeLead({ name: 'Fresh', mobile: NUMBERS[1] }, 'L', 2), status: 'Calling', prevStatus: null };
    r.engine.load('L', [fresh, stuck], []);
    expect(r.engine.leads.map((l) => [l.name, l.status, l.prevStatus])).toEqual([['Stuck', 'No Answer', null], ['Fresh', 'Queued', null]]);
    expect(r.db.get(stuck.id)?.status).toBe('No Answer');
  });
  it('switching lists mid-call stops the session and releases the lead', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    const elena = byName(e, 'Elena');
    e.unload();
    expect(r.db.get(elena.id)).toMatchObject({ status: 'Queued', prevStatus: null });
    e.load('M', [], []);
    expect(e.state).toMatchObject({ running: false, currentLeadId: null, dialed: false, undoDepth: 0 });
    expect(e.leads).toEqual([]);
  });
  it('reset keeps notes and clears calls and history', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    e.setNotes('hello');
    e.tag('Pitched');
    e.resetStatuses();
    expect(e.leads.map((l) => [l.status, l.attempts, l.notes, l.lastCalledAt, l.totalCallSeconds])).toEqual([['Queued', 0, 'hello', null, 0], ['Queued', 0, '', null, 0]]);
    expect(e.records).toEqual([]);
    expect(r.dbRecords.size).toBe(0);
    expect(e.state).toMatchObject({ running: false, undoDepth: 0 });
  });
  it('deleting the current lead releases it; editing re-cleans the number', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    const elena = e.current!;
    e.updateLead(elena.id, { name: 'E', company: '', title: '', country: 'Bulgaria', timezone: '+1', industry: 'Logistics', workRaw: '02 555 0100', email: 'e@example.com', mobileRaw: '0884 127 731', notes: 'n', status: 'Pitched', pendingRetry: true });
    expect(e.current).toMatchObject({ name: 'E', number: '+359884127731', status: 'Calling', pendingRetry: true });
    e.deleteLead(elena.id);
    expect(e.current).toBeNull();
    expect(names(e)).toEqual(['Marko']);
    expect(r.db.has(elena.id)).toBe(false);
  });
  it('re-cleans numbers when the default country changes, without losing a country code', () => {
    const r = rig(0);
    const local = makeLead({ name: 'Local', mobile: '070 123 456' }, 'L', 1);
    const kept = { ...makeLead({ name: 'Kept', mobile: '070 123 457' }, 'L', 2), number: '+38970123457', numberWarning: '' };
    r.engine.load('L', [local, kept], []);
    expect(r.engine.leads[0]).toMatchObject({ number: '070123456', numberWarning: 'No country code' });
    r.engine.recleanNumbers('North Macedonia');
    expect(r.engine.leads.map((l) => l.number)).toEqual(['+38970123456', '+38970123457']);
    r.engine.recleanNumbers('');
    expect(r.engine.leads.map((l) => l.number)).toEqual(['+38970123456', '+38970123457']);
  });
});

describe('notes and removal', () => {
  it('adds a note without tagging, and clears the notes box for the current lead', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    e.setNotes('first');
    expect(e.addNote(e.current!.id, e.state.notes)).toBe(true);
    expect(e.state.notes).toBe('');
    expect(e.addNote(byName(e, 'Marko').id, '  later  ')).toBe(true);
    expect(e.addNote(byName(e, 'Marko').id, '   ')).toBe(false);
    e.setNotes('second');
    e.tag('Pitched');
    expect(byName(e, 'Elena').notes).toBe('first | second');
    expect(byName(e, 'Marko')).toMatchObject({ notes: 'later', status: 'Calling' });
    expect(r.db.get(byName(e, 'Elena').id)?.notes).toBe('first | second');
  });
  it('Not Interested finishes the lead and is never picked again', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    e.tag('Not Interested');
    expect(r.toasts.at(-2) ?? r.toasts.at(-1)).toContain('removed from the list');
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Not Interested', pendingRetry: false });
    e.tag('Pitched');
    expect(e.pickNext()).toBeNull();
    expect(e.requeueNoAnswer()).toBe(0);
  });
});

describe('5 calls, then on hold for two weeks', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const callTimes = (e: SessionEngine, id: string, status: 'No Answer' | 'Voicemail' | 'Pitched', n: number) => {
    for (let i = 0; i < n; i++) {
      e.callLead(id);
      e.tag(status);
    }
  };

  it('puts a lead on hold after the 5th call and never picks it while it rests', () => {
    const r = rig(2, { maxAttempts: 5 });
    const e = r.engine;
    const id = byName(e, 'Elena').id;
    callTimes(e, id, 'No Answer', 4);
    expect(byName(e, 'Elena')).toMatchObject({ attempts: 4, pendingRetry: true, holdUntil: null });
    callTimes(e, id, 'No Answer', 1);
    const held = byName(e, 'Elena');
    expect(held).toMatchObject({ attempts: 5, status: 'No Answer', pendingRetry: false });
    expect(held.holdUntil).toBe(held.lastCalledAt! + 14 * DAY);
    expect(r.toasts.at(-1)).toBe('Elena: No Answer (5 calls: on hold for 14 days)');
    expect(r.db.get(id)?.holdUntil).toBe(held.holdUntil);

    e.start();
    expect(e.current?.name).toBe('Marko');
    e.tag('Pitched');
    expect(e.pickNext()).toBeNull();
    expect(e.requeueNoAnswer()).toBe(0); // re-queueing does not break the hold
  });

  it('holds for any outcome except Pitched', () => {
    const r = rig(2, { maxAttempts: 5 });
    const e = r.engine;
    callTimes(e, byName(e, 'Elena').id, 'Voicemail', 5);
    expect(byName(e, 'Elena').holdUntil).not.toBeNull();
    callTimes(e, byName(e, 'Marko').id, 'No Answer', 4);
    callTimes(e, byName(e, 'Marko').id, 'Pitched', 1); // picked up on the 5th call
    expect(byName(e, 'Marko')).toMatchObject({ attempts: 5, status: 'Pitched', holdUntil: null });
    callTimes(e, byName(e, 'Marko').id, 'Pitched', 5); // a pitched lead is never put on hold
    expect(byName(e, 'Marko')).toMatchObject({ attempts: 10, holdUntil: null });
  });

  it('brings the lead back as Queued after two weeks, for another round of 5', () => {
    const r = rig(1, { maxAttempts: 5 });
    const e = r.engine;
    const id = e.leads[0].id;
    callTimes(e, id, 'No Answer', 5);
    vi.advanceTimersByTime(13 * DAY);
    expect(e.releaseExpiredHolds()).toBe(0);
    e.start();
    expect(r.toasts.at(-1)).toBe('Nothing left to call. Use List options to re-queue leads.');
    vi.advanceTimersByTime(1 * DAY + 1000);
    expect(e.releaseExpiredHolds()).toBe(1);
    expect(e.leads[0]).toMatchObject({ status: 'Queued', holdUntil: null, attempts: 5 });
    e.start();
    expect(e.current?.id).toBe(id);
    e.tag('No Answer'); // call 6 is the 1st of the next round: it retries again
    expect(e.leads[0]).toMatchObject({ attempts: 6, pendingRetry: true, holdUntil: null });
    callTimes(e, id, 'No Answer', 4);
    expect(e.leads[0].attempts).toBe(10);
    expect(e.leads[0].holdUntil).not.toBeNull();
  });

  it('releases expired holds when a list is loaded, and undo takes a hold back', () => {
    const r = rig(1, { maxAttempts: 5 });
    const e = r.engine;
    callTimes(e, e.leads[0].id, 'No Answer', 5);
    e.undo();
    expect(e.leads[0]).toMatchObject({ status: 'Calling', attempts: 4, holdUntil: null });
    e.tag('No Answer');
    const saved = e.leads[0];
    vi.advanceTimersByTime(15 * DAY);
    e.load('L', [saved], []);
    expect(e.leads[0]).toMatchObject({ status: 'Queued', holdUntil: null });
  });

  it('editing the status by hand ends the hold', () => {
    const r = rig(1, { maxAttempts: 5 });
    const e = r.engine;
    callTimes(e, e.leads[0].id, 'Voicemail', 5);
    const l = e.leads[0];
    e.updateLead(l.id, { name: l.name, company: '', title: '', country: '', timezone: '', industry: '', workRaw: '', email: '', mobileRaw: l.mobileRaw, notes: '', status: 'Queued', pendingRetry: false });
    expect(e.leads[0]).toMatchObject({ status: 'Queued', holdUntil: null });
  });
});

describe('Wrong Number', () => {
  it('removes the lead for good: no retry, no hold, never picked or re-queued', () => {
    const r = rig(2, { maxAttempts: 5 });
    const e = r.engine;
    e.start();
    e.tag('Wrong Number');
    expect(r.toasts.some((t) => t === 'Elena: Wrong Number (removed from the list)')).toBe(true);
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Wrong Number', pendingRetry: false, holdUntil: null });
    e.tag('Pitched');
    expect(e.pickNext()).toBeNull();
    expect(e.requeueNoAnswer()).toBe(0);
    // Even on what would be the 5th call it is removed, not put on hold to come back later.
    const id = byName(e, 'Marko').id;
    for (let i = 0; i < 3; i++) { e.callLead(id); e.tag('Voicemail'); }
    e.callLead(id);
    e.tag('Wrong Number');
    expect(byName(e, 'Marko')).toMatchObject({ attempts: 5, status: 'Wrong Number', holdUntil: null });
    vi.advanceTimersByTime(30 * 24 * 60 * 60 * 1000);
    expect(e.releaseExpiredHolds()).toBe(0);
    expect(e.pickNext()).toBeNull();
  });
});

describe('what each result does to the lead', () => {
  it('No Answer and Voicemail call again; Pitched and Callback stay without calls; the rest are removed', async () => {
    const { STATUSES, isRemoved, isOpen } = await import('../../src/shared/statuses');
    expect(STATUSES.filter((s) => s.retryable).map((s) => s.key)).toEqual(['No Answer', 'Voicemail']);
    expect(STATUSES.filter((s) => s.removes).map((s) => s.key)).toEqual(['Not Interested', 'Wrong Number']);
    expect(STATUSES.filter((s) => s.noHold).map((s) => s.key)).toEqual(['Pitched', 'Callback', 'Meeting Booked']);
    expect(STATUSES.every((s) => s.core)).toBe(true);

    const r = rig(4, { maxAttempts: 5 });
    const e = r.engine;
    e.start();
    e.tag('Voicemail'); // Elena
    e.tag('Callback'); // Marko
    e.tag('Pitched'); // Ana
    e.tag('Wrong Number'); // Stefan, then Elena comes up again
    expect(e.current?.name).toBe('Elena');
    expect(names(e)).toEqual(['Marko', 'Ana', 'Stefan', 'Elena']);
    expect([isOpen(byName(e, 'Marko')), isOpen(byName(e, 'Ana')), isRemoved(byName(e, 'Stefan'))]).toEqual([false, false, true]);
    e.tag('Pitched');
    expect(e.pickNext()).toBeNull(); // Callback and Pitched leads are never dialed by the session
  });
  it('a Callback lead is not put on hold after 5 calls', () => {
    const r = rig(1, { maxAttempts: 5 });
    const e = r.engine;
    for (let i = 0; i < 5; i++) { e.callLead(e.leads[0].id); e.tag(i < 4 ? 'No Answer' : 'Callback'); }
    expect(e.leads[0]).toMatchObject({ attempts: 5, status: 'Callback', holdUntil: null, pendingRetry: false });
  });
});

describe('ending the call from the dialer', () => {
  it('End call presses the hang-up shortcut and leaves the lead waiting for a result', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    e.endCall();
    expect(r.hangups).toBe(1);
    expect(r.toasts.at(-1)).toBe('Hang up sent to Linkus. Now tap the result.');
    expect(e.callInProgress).toBe(true);
    expect(e.current?.name).toBe('Elena');
  });
  it('can hang up by itself on every result, then dials the next lead after a short wait', () => {
    const r = rig(3, { hangupOnTag: true });
    const e = r.engine;
    e.start();
    e.tag('Pitched');
    expect(r.hangups).toBe(1);
    expect(e.current).toBeNull(); // waiting for Linkus to end the call
    expect(r.dialed).toHaveLength(1);
    vi.advanceTimersByTime(800);
    expect(e.current?.name).toBe('Marko');
    expect(r.dialed).toHaveLength(2);
  });
  it('does not dial the next lead if the session is paused, stopped or undone during that wait', () => {
    for (const act of ['pause', 'stop', 'undo'] as const) {
      const r = rig(3, { hangupOnTag: true });
      const e = r.engine;
      e.start();
      e.tag('Pitched');
      if (act === 'pause') e.togglePause();
      else if (act === 'stop') e.stop();
      else e.undo();
      vi.advanceTimersByTime(5000);
      expect(r.dialed).toHaveLength(1);
      expect(e.current?.name ?? null).toBe(act === 'undo' ? 'Elena' : null);
    }
  });
  it('calling another lead during the wait dials only that lead', () => {
    const r = rig(3, { hangupOnTag: true });
    const e = r.engine;
    e.start();
    e.tag('Pitched');
    e.callLead(byName(e, 'Ana').id);
    vi.advanceTimersByTime(5000);
    expect(r.dialed).toEqual([NUMBERS[0], NUMBERS[2]]);
    expect(e.current?.name).toBe('Ana');
  });
});

describe('callback scheduling', () => {
  const HOUR = 3600_000;
  it('saves the agreed time, does not call before it, and puts the lead first when it is due', () => {
    const r = rig(3);
    const e = r.engine;
    e.start();
    const due = Date.now() + 2 * HOUR;
    e.tag('Callback', { callbackAt: due }); // Elena
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Callback', callbackAt: due, pendingRetry: false });
    expect(r.toasts.some((t) => t === 'Elena: Callback (call back 2026-12-02 12:00)')).toBe(true);
    expect(r.db.get(byName(e, 'Elena').id)?.callbackAt).toBe(due);
    expect(e.current?.name).toBe('Marko');
    expect(e.dueCallbacks()).toEqual([]);
    e.stop();
    e.tag('Pitched'); // Marko: one Queued lead (Ana) is left

    vi.advanceTimersByTime(2 * HOUR + 1000);
    expect(e.dueCallbacks().map((l) => l.name)).toEqual(['Elena']);
    expect(e.pickNext()?.name).toBe('Elena'); // before the Queued lead
    e.start();
    expect(e.current).toMatchObject({ name: 'Elena', status: 'Calling', prevStatus: 'Callback' });
    e.tag('Pitched');
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Pitched', callbackAt: null, attempts: 2 });
    expect(e.current?.name).toBe('Ana');
  });
  it('a callback without a time is never dialed by the session', () => {
    const r = rig(1);
    const e = r.engine;
    e.start();
    e.tag('Callback');
    expect(e.leads[0]).toMatchObject({ status: 'Callback', callbackAt: null });
    vi.advanceTimersByTime(30 * 24 * HOUR);
    expect(e.pickNext()).toBeNull();
  });
  it('calls the most overdue callback first, and a new Callback sets a new time', () => {
    const r = rig(3);
    const e = r.engine;
    const now = Date.now();
    e.start();
    e.tag('Callback', { callbackAt: now + 3 * HOUR }); // Elena
    e.tag('Callback', { callbackAt: now + 1 * HOUR }); // Marko
    e.stop();
    e.tag('Pitched'); // Ana
    vi.advanceTimersByTime(4 * HOUR);
    e.start();
    expect(e.current?.name).toBe('Marko');
    const later = Date.now() + 24 * HOUR;
    e.tag('Callback', { callbackAt: later });
    expect(byName(e, 'Marko')).toMatchObject({ status: 'Callback', callbackAt: later, attempts: 2 });
    expect(e.current?.name).toBe('Elena');
    e.tag('No Answer'); // a due callback that is not answered goes back into the normal retry flow
    expect(byName(e, 'Elena')).toMatchObject({ status: 'No Answer', callbackAt: null, pendingRetry: false });
  });
  it('undo brings the callback time back, and editing can change or clear it', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    const due = Date.now() + HOUR;
    e.tag('Callback', { callbackAt: due });
    e.undo();
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Calling', callbackAt: null });
    e.tag('Callback', { callbackAt: due });
    const l = byName(e, 'Elena');
    const edit = { name: l.name, company: '', title: '', country: '', timezone: '', industry: '', workRaw: '', email: '', mobileRaw: l.mobileRaw, notes: '', pendingRetry: false };
    e.updateLead(l.id, { ...edit, status: 'Callback', callbackAt: due + HOUR });
    expect(byName(e, 'Elena').callbackAt).toBe(due + HOUR);
    e.updateLead(l.id, { ...edit, status: 'Callback', callbackAt: null });
    expect(byName(e, 'Elena').callbackAt).toBeNull();
    e.updateLead(l.id, { ...edit, status: 'Callback', callbackAt: due });
    e.updateLead(l.id, { ...edit, status: 'Pitched', callbackAt: due }); // a Pitched lead keeps it as its follow-up time
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Pitched', callbackAt: due });
    e.updateLead(l.id, { ...edit, status: 'Voicemail', callbackAt: due }); // other statuses have no scheduled call
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Voicemail', callbackAt: null });
  });
});

describe('Pitched with a follow-up time', () => {
  const HOUR = 3600_000;
  it('keeps the lead Pitched, calls it at the follow-up time, and a new Pitched sets a new time', () => {
    const r = rig(2);
    const e = r.engine;
    e.start();
    const due = Date.now() + 2 * HOUR;
    e.tag('Pitched', { callbackAt: due }); // Elena
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Pitched', callbackAt: due });
    expect(r.toasts.some((t) => t === 'Elena: Pitched (follow up 2026-12-02 12:00)')).toBe(true);
    e.stop();
    e.tag('Not Interested'); // Marko
    expect(e.pickNext()).toBeNull();
    vi.advanceTimersByTime(2 * HOUR + 1000);
    e.start();
    expect(e.current).toMatchObject({ name: 'Elena', prevStatus: 'Pitched' });
    e.tag('Pitched'); // followed up, no further time
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Pitched', callbackAt: null, attempts: 2 });
    expect(e.pickNext()).toBeNull();
  });
  it('a pitched lead that does not answer the follow-up stays Pitched and the follow-up moves a day', () => {
    const r = rig(1, { maxAttempts: 5 });
    const e = r.engine;
    e.start();
    e.tag('Pitched', { callbackAt: Date.now() + HOUR });
    vi.advanceTimersByTime(HOUR + 1000);
    for (let i = 0; i < 6; i++) {
      e.start();
      expect(e.current?.name).toBe('Elena');
      const before = Date.now();
      e.tag(i % 2 ? 'Voicemail' : 'No Answer');
      const l = e.leads[0];
      expect(l).toMatchObject({ status: 'Pitched', pendingRetry: false, holdUntil: null, position: 1 }); // never on hold, never moved
      expect(l.callbackAt).toBe(before + 24 * HOUR);
      expect(e.pickNext()).toBeNull(); // not hammered: the next try is tomorrow
      vi.advanceTimersByTime(24 * HOUR + 1000);
    }
    expect(e.leads[0].attempts).toBe(7);
    expect(e.records.map((x) => x.status).slice(1, 3)).toEqual(['No Answer', 'Voicemail']); // the call log keeps what happened
    expect(r.toasts.some((t) => /^Elena: No Answer \(still Pitched, follow-up moved to /.test(t))).toBe(true);
  });
  it('a pitched lead without a follow-up, called by hand and not answered, stays Pitched with no follow-up', () => {
    const r = rig(1);
    const e = r.engine;
    e.start();
    e.tag('Pitched');
    e.callLead(e.leads[0].id);
    e.tag('No Answer');
    expect(e.leads[0]).toMatchObject({ status: 'Pitched', callbackAt: null, attempts: 2, pendingRetry: false });
  });
  it('other results on a follow-up call replace Pitched as usual', () => {
    const r = rig(1);
    const e = r.engine;
    e.start();
    e.tag('Pitched', { callbackAt: Date.now() - 1000 });
    e.start();
    e.tag('Not Interested');
    expect(e.leads[0]).toMatchObject({ status: 'Not Interested', callbackAt: null });
  });
});

describe('a pitched lead does not answer: new follow-up time', () => {
  it('uses the time the rep picked, or none', () => {
    const r = rig(1);
    const e = r.engine;
    e.start();
    e.tag('Pitched', { callbackAt: Date.now() - 1000 });
    e.start();
    const picked = Date.now() + 3 * 24 * 3600_000;
    e.tag('Voicemail', { callbackAt: picked });
    expect(e.leads[0]).toMatchObject({ status: 'Pitched', callbackAt: picked, pendingRetry: false, holdUntil: null });
    expect(r.toasts.some((t) => t === 'Elena: Voicemail (still Pitched, follow-up moved to 2026-12-05 10:00)')).toBe(true);
    e.callLead(e.leads[0].id);
    e.tag('No Answer', { callbackAt: null });
    expect(e.leads[0]).toMatchObject({ status: 'Pitched', callbackAt: null, attempts: 3 });
    expect(r.toasts.at(-1)).toBe('Elena: No Answer (still Pitched, no follow-up set)');
  });
});

describe('double dial and the end of a session', () => {
  it('calls the same number once more on a first No Answer, and logs only the second result', () => {
    const r = rig(2, { doubleDial: true });
    const e = r.engine;
    e.start();
    expect(e.willDoubleDial('Pitched')).toBe(false);
    expect(e.willDoubleDial('No Answer')).toBe(true);
    vi.advanceTimersByTime(20_000);
    e.tag('No Answer');
    // Still on Elena, nothing logged, the number went out again and the call clock started over.
    expect(r.dialed).toEqual([NUMBERS[0], NUMBERS[0]]);
    expect(e.current?.name).toBe('Elena');
    expect(e.records).toHaveLength(0);
    expect(byName(e, 'Elena').attempts).toBe(0);
    expect(r.toasts.at(-1)).toBe('Elena: no answer. Calling once more.');
    expect(e.willDoubleDial('No Answer')).toBe(false);
    vi.advanceTimersByTime(15_000);
    e.tag('No Answer');
    expect(e.records).toHaveLength(1);
    expect(e.records[0].durationSec).toBe(15);
    expect(byName(e, 'Elena')).toMatchObject({ status: 'No Answer', attempts: 1, pendingRetry: true });
    expect(e.current?.name).toBe('Marko');
    e.tag('Pitched');
    // Elena comes round again the same day: no second double dial.
    expect(e.current?.name).toBe('Elena');
    e.tag('No Answer');
    expect(r.dialed).toEqual([NUMBERS[0], NUMBERS[0], NUMBERS[1], NUMBERS[0]]);
    expect(e.records).toHaveLength(3);
  });

  it('hangs up before the second call when that is switched on, and stays off by default', () => {
    const r = rig(2, { doubleDial: true, hangupOnTag: true });
    r.engine.start();
    r.engine.tag('No Answer');
    expect(r.hangups).toBe(1);
    expect(r.dialed).toEqual([NUMBERS[0]]);
    vi.advanceTimersByTime(1000);
    expect(r.dialed).toEqual([NUMBERS[0], NUMBERS[0]]);

    const off = rig(2);
    off.engine.start();
    off.engine.tag('No Answer');
    expect(off.dialed).toEqual([NUMBERS[0], NUMBERS[1]]);
  });

  it('tells the host when the list is finished, with the number of calls', () => {
    const r = rig(2);
    const done: number[] = [];
    (r.engine as unknown as { host: EngineHost }).host.finished = (n) => done.push(n);
    r.engine.start();
    r.engine.tag('Pitched');
    expect(done).toEqual([]);
    r.engine.tag('Pitched');
    expect(done).toEqual([2]);
  });
});

describe('a Wrong Number lead comes back only with a new number', () => {
  const edit = (l: Lead, over: Partial<Parameters<SessionEngine['updateLead']>[1]> = {}) => ({
    name: l.name, company: l.company, title: l.title, country: l.country, timezone: l.timezone, industry: l.industry,
    mobileRaw: l.mobileRaw, workRaw: l.workRaw, email: l.email, notes: l.notes, status: l.status, pendingRetry: l.pendingRetry, ...over,
  });
  const wrong = () => {
    const r = rig(2);
    const blocked: string[] = [];
    const unblocked: string[] = [];
    const host = (r.engine as unknown as { host: EngineHost }).host;
    host.block = (l) => void blocked.push(l.number);
    host.unblock = (l) => void unblocked.push(l.number);
    r.engine.start();
    r.engine.tag('Wrong Number');
    r.engine.stop();
    return { r, e: r.engine, blocked, unblocked };
  };

  it('stays Wrong Number when the numbers are not changed, whatever status is picked', () => {
    const { r, e, unblocked } = wrong();
    e.updateLead(byName(e, 'Elena').id, edit(byName(e, 'Elena'), { status: 'Queued', company: 'New Co' }));
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Wrong Number', company: 'New Co' });
    expect(r.toasts.at(-1)).toBe('Elena stays Wrong Number until the mobile or work number is changed.');
    expect(unblocked).toEqual([]);
    // The same number written another way is not a new number.
    e.updateLead(byName(e, 'Elena').id, edit(byName(e, 'Elena'), { mobileRaw: '+359 88 412 7730' }));
    expect(byName(e, 'Elena').status).toBe('Wrong Number');
  });

  it('is queued again when the mobile is changed, and the old number stays blocked', () => {
    const { r, e, blocked, unblocked } = wrong();
    e.updateLead(byName(e, 'Elena').id, edit(byName(e, 'Elena'), { mobileRaw: '+359884127799' }));
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Queued', number: '+359884127799', pendingRetry: false, holdUntil: null });
    expect(r.toasts.at(-1)).toBe('Elena has a new number and is back in the queue.');
    expect(blocked).toEqual([NUMBERS[0]]);
    expect(unblocked).toEqual([]);
    // She is called again, on the new number.
    expect(e.pickNext()?.name).toBe('Elena');
    expect(r.db.get(byName(e, 'Elena').id)?.status).toBe('Queued');
  });

  it('dials the work number when that is the one that was added', () => {
    const { e } = wrong();
    e.updateLead(byName(e, 'Elena').id, edit(byName(e, 'Elena'), { workRaw: '+35924445566' }));
    expect(byName(e, 'Elena')).toMatchObject({ status: 'Queued', number: '+35924445566', dialWork: true });
  });

  it('is left out when all statuses are reset', () => {
    const { e } = wrong();
    e.resetStatuses();
    expect(e.leads.map((l) => l.status)).toEqual(['Wrong Number', 'Queued']);
  });
});

describe('the pitch that was showing', () => {
  it('is kept with the call record, and left out when no pitch was open', () => {
    const r = rig(2);
    let open = 'Cold pitch v2';
    (r.engine as unknown as { host: EngineHost }).host.scriptName = () => open;
    r.engine.start();
    r.engine.tag('Pitched');
    open = '';
    r.engine.tag('Pitched');
    expect(r.engine.records.map((x) => x.script)).toEqual(['Cold pitch v2', undefined]);
  });
});

describe('retry at another time of day', () => {
  it('a lead that did not answer waits for the other half of the day instead of the end of the list', () => {
    const r = rig(2, { retrySpread: true });
    const e = r.engine;
    e.start(); // 10:00
    e.tag('No Answer'); // Elena
    expect(r.toasts.at(-1)).toBe('Elena: No Answer (will retry at another time of day)');
    vi.advanceTimersByTime(2000);
    expect(e.current?.name).toBe('Marko');
    e.tag('Not Interested');
    vi.advanceTimersByTime(2000);
    // Nothing else to call now: the session stops and says when Elena is back.
    expect(e.current).toBeNull();
    expect(e.state.running).toBe(false);
    expect(r.dialed).toEqual([NUMBERS[0], NUMBERS[1]]);
    expect(e.pickNext()).toBeNull();
    expect(e.waitingForRetry().count).toBe(1);
    expect(r.toasts.some((t) => t.startsWith('1 lead did not answer and waits for another time of day. The next one is back at'))).toBe(true);
    // Start in the meantime does not dial her.
    e.start();
    expect(r.dialed).toHaveLength(2);

    // Four hours later it is afternoon for her: she is called again.
    vi.setSystemTime(new Date(2026, 11, 2, 14, 0, 0));
    expect(e.waitingForRetry().count).toBe(0);
    expect(e.pickNext()?.name).toBe('Elena');
    e.start();
    expect(r.dialed).toEqual([NUMBERS[0], NUMBERS[1], NUMBERS[0]]);
  });

  it('a row can still be called by hand, and switched off it retries at the end as before', () => {
    const r = rig(1, { retrySpread: true });
    const e = r.engine;
    e.start();
    e.tag('Voicemail');
    vi.advanceTimersByTime(2000);
    expect(e.pickNext()).toBeNull();
    r.settings = { ...r.settings, retrySpread: false };
    expect(e.pickNext()?.name).toBe('Elena');
    expect(e.waitingForRetry().count).toBe(0);
  });
});
