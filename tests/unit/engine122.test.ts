import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wrongMobileIds } from '../../src/shared/extras';
import { makeLead } from '../../src/shared/importer';
import { results, type ResultRow } from '../../src/shared/insights';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { DEFAULT_SETTINGS, REASON_MAX, type CallRecord, type Lead, type Settings } from '../../src/shared/types';

const HOUR = 3600_000;

function rig(leads: Lead[], settings: Partial<Settings> = {}) {
  const blocked = new Set<string>();
  const toasts: { text: string; ms?: number }[] = [];
  const dialed: string[] = [];
  const records: CallRecord[] = [];
  const host: EngineHost = {
    // Calling hours off: these tests must not depend on the time of day or the weekday.
    settings: () => ({ ...DEFAULT_SETTINGS, maxAttempts: 3, retrySpread: false, doubleDial: false, callingHours: false, ...settings }),
    dial: async (n) => { dialed.push(n); },
    dialSource: () => 'uri',
    toast: (text, ms) => toasts.push({ text, ms }),
    saveLeads: () => {}, deleteLeads: () => {}, clearList: () => {}, deleteRecords: () => {}, deleteRecordsForList: () => {}, changed: () => {},
    addRecord: (r) => records.push(r),
    isBlocked: (l) => blocked.has(l.number),
    block: (l) => { blocked.add(l.number); },
    unblock: (l) => { blocked.delete(l.number); },
  };
  const engine = new SessionEngine(host);
  engine.load('L', leads, []);
  return { engine, blocked, toasts, dialed, records };
}

const queued = (name: string, i: number) => makeLead({ name, mobile: `+35988412774${i}` }, 'L', i + 1);
/** A callback whose agreed time was an hour ago. */
const dueCallback = (name: string, i: number): Lead => ({ ...queued(name, i), status: 'Callback', attempts: 1, callbackAt: Date.now() - HOUR });
const names = (e: SessionEngine) => e.current?.name;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 2, 10, 0, 0));
});
afterEach(() => vi.useRealTimers());

describe('1.22: a due callback on the do-not-call list', () => {
  it('is not dialed by the session and is not announced as due', () => {
    const { engine: e, blocked, dialed } = rig([dueCallback('Ana', 0), queued('Boris', 1)]);
    blocked.add('+359884127740'); // Ana said "do not call me" on another list
    expect(e.dueCallbacks()).toEqual([]);
    e.start();
    expect(names(e)).toBe('Boris');
    expect(dialed).toEqual(['+359884127741']);
  });
  it('is picked again once the number is taken off the list', () => {
    const { engine: e, blocked } = rig([dueCallback('Ana', 0), queued('Boris', 1)]);
    blocked.add('+359884127740');
    expect(e.pickNext()?.name).toBe('Boris');
    blocked.delete('+359884127740');
    expect(e.dueCallbacks().map((l) => l.name)).toEqual(['Ana']);
    expect(e.pickNext()?.name).toBe('Ana');
  });
});

describe('1.22: skipping a due callback', () => {
  it('does not bring it straight back after the next call', () => {
    const { engine: e } = rig([dueCallback('Ana', 0), queued('Boris', 1), queued('Cveta', 2)]);
    e.start();
    expect(names(e)).toBe('Ana');
    e.skip();
    expect(names(e)).toBe('Boris');
    e.tag('Pitched');
    expect(names(e)).toBe('Cveta');
    // Nothing else is left: the skipped callback is still due and is called, the session does not end.
    e.tag('Pitched');
    expect(names(e)).toBe('Ana');
    expect(e.state.running).toBe(true);
  });
  it('goes first again after a new Start', () => {
    const { engine: e } = rig([dueCallback('Ana', 0), queued('Boris', 1), queued('Cveta', 2), queued('Dora', 3)]);
    e.start();
    e.skip();
    expect(names(e)).toBe('Boris');
    e.stop();
    e.tag('Pitched'); // Boris, after the session was stopped
    e.start();
    expect(names(e)).toBe('Ana');
  });
  it('a new callback time brings it back as normal', () => {
    const { engine: e } = rig([dueCallback('Ana', 0), queued('Boris', 1), queued('Cveta', 2)]);
    e.start();
    e.skip(); // Boris is being called
    const ana = e.leads.find((l) => l.name === 'Ana')!;
    e.updateLead(ana.id, {
      name: ana.name, company: '', title: '', country: '', timezone: '', industry: '', workRaw: '', email: '', mobileRaw: ana.mobileRaw, notes: '',
      pendingRetry: false, status: 'Callback', callbackAt: Date.now() - 60_000,
    });
    e.tag('Pitched'); // Boris
    expect(names(e)).toBe('Ana');
  });
  it('skipping a queued lead changes nothing for callbacks', () => {
    const { engine: e } = rig([queued('Boris', 1), queued('Cveta', 2)]);
    e.start();
    e.skip();
    expect(names(e)).toBe('Cveta');
    e.tag('Pitched');
    expect(names(e)).toBe('Boris');
  });
});

describe('1.22: results that change where a lead goes stay on screen longer', () => {
  const both = () => makeLead({ name: 'Both', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria' }, 'L', 1);
  it('Wrong Number on a mobile with a work number shows for 5 seconds', () => {
    const { engine: e, toasts } = rig([both()]);
    e.start();
    e.tag('Wrong Number');
    const t = toasts.find((x) => x.text.includes('the work number will be called'))!;
    expect(t.ms).toBe(5000);
  });
  it('a retry that moves to the work number shows for 5 seconds', () => {
    const { engine: e, toasts } = rig([both()], { workFallback: true, maxAttempts: 4 });
    const results = () => toasts.filter((x) => x.text.startsWith('Both: No Answer'));
    e.start();
    e.tag('No Answer');
    expect(results()[0].ms).toBeUndefined(); // still on the mobile
    e.start();
    e.tag('No Answer');
    const t = results()[1];
    expect(t.text).toContain('on the work number');
    expect(t.ms).toBe(5000);
  });
  it('a plain No Answer and a plain Not Interested keep the short time', () => {
    const { engine: e, toasts } = rig([queued('Ana', 0), queued('Boris', 1)]);
    e.start();
    e.tag('No Answer');
    expect(toasts.at(-1)!.text).toContain('will retry');
    expect(toasts.at(-1)!.ms).toBeUndefined();
    e.tag('Not Interested');
    expect(toasts.at(-1)!.text).toContain('removed from the list');
    expect(toasts.at(-1)!.ms).toBeUndefined();
  });
});

describe('1.22: a reason in the rep\'s own words', () => {
  it('keeps all 80 characters and the rep\'s capitals', () => {
    const { engine: e, records } = rig([queued('Ana', 0)]);
    const own = 'Uses SAP Business One already and the contract runs until 2028, ask in Q3 then';
    const long = (own + ' '.repeat(80)).slice(0, REASON_MAX - 1) + 'X';
    expect(long).toHaveLength(80);
    e.start();
    e.tag('Not Interested', { reason: long + ' and more words' });
    expect(records[0].reason).toBe(long);
    expect(records[0].note).toBe('Reason: ' + long);
    expect(e.leads[0].notes).toContain('Uses SAP Business One');
  });
  it('a fixed reason still reads in lower case in the note', () => {
    const { engine: e, records } = rig([queued('Ana', 0)]);
    e.start();
    e.tag('Not Interested', { reason: 'No budget' });
    expect(records[0].reason).toBe('No budget');
    expect(records[0].note).toBe('Reason: no budget');
  });
  it('My results counts the same reason with other capitals once', () => {
    const row = (reason: string): ResultRow => ({ startedAt: Date.now() - HOUR, durationSec: 30, status: 'Not Interested', country: 'Germany', leadId: 'x', listName: 'Main', script: '', reason });
    const r = results([row('Too expensive'), row('too  expensive '), row('No budget')], 7, Date.now());
    expect(r.reasons).toEqual([{ reason: 'Too expensive', count: 2 }, { reason: 'No budget', count: 1 }]);
  });
});

describe('1.22: a mobile marked as a wrong number', () => {
  const both = () => makeLead({ name: 'Both', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria' }, 'L', 1);
  it('is found from the call history once the lead moved to its work number', () => {
    const { engine: e } = rig([both(), queued('Ana', 0)]);
    e.start();
    expect([...wrongMobileIds(e.leads, e.records)]).toEqual([]);
    e.tag('Wrong Number');
    const b = e.leads.find((l) => l.name === 'Both')!;
    expect(b.dialWork).toBe(true);
    expect([...wrongMobileIds(e.leads, e.records)]).toEqual([b.id]);
  });
  it('is not flagged when the lead moved to its work number after unanswered calls', () => {
    const { engine: e } = rig([both()], { workFallback: true, maxAttempts: 4 });
    e.start();
    e.tag('No Answer');
    e.start();
    e.tag('No Answer');
    expect(e.leads[0].dialWork).toBe(true);
    expect(wrongMobileIds(e.leads, e.records).size).toBe(0);
  });
});
