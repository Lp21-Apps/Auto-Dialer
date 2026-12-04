import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeLead, mergeDetails } from '../../src/shared/importer';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { DEFAULT_SETTINGS, normalizeSettings, type Lead, type Settings } from '../../src/shared/types';

function rig(leads: Lead[], settings: Partial<Settings> = {}) {
  const dialed: string[] = [];
  const st = { ...DEFAULT_SETTINGS, maxAttempts: 3, retrySpread: false, askReason: false, ...settings };
  const host: EngineHost = {
    settings: () => st,
    dial: async (n) => { dialed.push(n); },
    dialSource: () => 'uri',
    hangup: () => {},
    toast: () => {},
    saveLeads: () => {},
    deleteLeads: () => {},
    clearList: () => {},
    addRecord: () => {},
    deleteRecords: () => {},
    deleteRecordsForList: () => {},
    changed: () => {},
    tagged: () => {},
  };
  const engine = new SessionEngine(host);
  engine.load('L', leads, []);
  return { engine, dialed, host };
}
const list = () => [
  makeLead({ name: 'Office A', work: '02 555 0100', country: 'Bulgaria' }, 'L', 1),
  makeLead({ name: 'Mobile A', mobile: '0884127730', country: 'Bulgaria' }, 'L', 2),
  makeLead({ name: 'Office B', work: '02 555 0200', country: 'Bulgaria' }, 'L', 3),
  makeLead({ name: 'Mobile B', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria' }, 'L', 4),
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 2, 10, 0, 0));
});
afterEach(() => vi.useRealTimers());

describe('mobiles first', () => {
  it('is on by default and survives a settings round trip', () => {
    expect(DEFAULT_SETTINGS.mobileFirst).toBe(true);
    expect(normalizeSettings({}).mobileFirst).toBe(true);
    expect(normalizeSettings({ mobileFirst: false }).mobileFirst).toBe(false);
  });
  it('calls everyone with a mobile who was never called before the work-only leads', () => {
    const { engine } = rig(list());
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      engine.start();
      order.push(engine.current!.name);
      engine.tag('Not Interested');
    }
    expect(order).toEqual(['Mobile A', 'Mobile B', 'Office A', 'Office B']);
  });
  it('a mobile that was never called goes before any retry, and work-only new leads before retries too', () => {
    const { engine } = rig(list());
    engine.start();
    expect(engine.current!.name).toBe('Mobile A');
    engine.tag('No Answer'); // comes back as a retry
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      engine.start();
      order.push(engine.current!.name);
      engine.tag('Not Interested');
    }
    expect(order).toEqual(['Mobile B', 'Office A', 'Office B', 'Mobile A']);
  });
  it('among the retries the mobiles go first as well', () => {
    const { engine } = rig(list());
    for (let i = 0; i < 4; i++) { engine.start(); engine.tag('No Answer'); }
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      engine.start();
      order.push(engine.current!.name);
      engine.tag('Not Interested');
    }
    expect(order).toEqual(['Mobile A', 'Mobile B', 'Office A', 'Office B']);
  });
  it('a lead switched to the work number by hand counts as a work number', () => {
    const leads = list();
    leads[3].dialWork = true;
    const { engine } = rig(leads);
    expect(engine.pickNext()?.name).toBe('Mobile A');
    engine.start();
    engine.tag('Not Interested');
    engine.start();
    expect(engine.current!.name).toBe('Office A');
  });
  it('starred leads and due callbacks still go ahead of it', () => {
    const leads = list();
    const { engine, host } = rig(leads);
    host.priority = (l) => l.name === 'Office B';
    expect(engine.pickNext()?.name).toBe('Office B');
    host.priority = undefined;
    leads[0].status = 'Callback';
    leads[0].callbackAt = Date.now() - 60_000;
    expect(engine.pickNext()?.name).toBe('Office A');
  });
  it('switched off, the list order is followed as before', () => {
    const { engine } = rig(list(), { mobileFirst: false });
    const order: string[] = [];
    for (let i = 0; i < 4; i++) {
      engine.start();
      order.push(engine.current!.name);
      engine.tag('Not Interested');
    }
    expect(order).toEqual(['Office A', 'Mobile A', 'Office B', 'Mobile B']);
  });
});

describe('Wrong Number on the mobile tries the work number', () => {
  const both = () => makeLead({ name: 'Both', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria' }, 'L', 1);
  const other = () => makeLead({ name: 'Mobile A', mobile: '0884127730', country: 'Bulgaria' }, 'L', 2);
  it('keeps the lead, switches it to the work number and calls it after the mobiles', () => {
    const blocked: string[] = [];
    const { engine, dialed, host } = rig([both(), other()]);
    host.block = (l) => { blocked.push(l.number); };
    engine.start();
    engine.tag('Wrong Number');
    const l = engine.leads.find((x) => x.name === 'Both')!;
    expect(l).toMatchObject({ status: 'Queued', dialWork: true, number: '+35925550300', pendingRetry: false, attempts: 1 });
    expect(l.notes).toContain('Mobile was a wrong number');
    expect(blocked).toEqual([]);
    engine.start();
    expect(engine.current!.name).toBe('Mobile A');
    engine.tag('Not Interested');
    engine.start();
    expect(engine.current!.name).toBe('Both');
    expect(dialed).toEqual(['+359884127731', '+359884127730', '+35925550300']);
    // Wrong Number on the work number too: now the lead is removed.
    engine.tag('Wrong Number');
    expect(engine.leads.find((x) => x.name === 'Both')!.status).toBe('Wrong Number');
    expect(blocked).toContain('+35925550300');
  });
  it('undo puts the lead back on its mobile', () => {
    const { engine } = rig([both()]);
    engine.start();
    engine.tag('Wrong Number');
    engine.undo();
    expect(engine.leads[0]).toMatchObject({ status: 'Calling', number: '+359884127731' });
    expect(engine.leads[0].dialWork).toBeFalsy();
    expect(engine.leads[0].notes).not.toContain('wrong number');
  });
  it('a lead with only a mobile, or with a blocked work number, is removed as before', () => {
    const one = rig([other()]);
    one.engine.start();
    one.engine.tag('Wrong Number');
    expect(one.engine.leads[0].status).toBe('Wrong Number');
    const two = rig([both()]);
    two.host.isBlocked = (l) => l.number === '+35925550300';
    two.engine.start();
    two.engine.tag('Wrong Number');
    expect(two.engine.leads[0].status).toBe('Wrong Number');
    expect(two.engine.leads[0].dialWork).toBeFalsy();
  });
  it('an unanswered mobile is retried on the mobile', () => {
    const { engine, dialed } = rig([both()]);
    for (let i = 0; i < 3; i++) { engine.start(); engine.tag('No Answer'); }
    expect(new Set(dialed)).toEqual(new Set(['+359884127731']));
  });
});

describe('a mobile added to a lead that only had a work number', () => {
  const office = () => makeLead({ name: 'Office A', work: '02 555 0100', country: 'Bulgaria' }, 'L', 1);
  const withMobile = () => makeLead({ name: 'Office A', mobile: '0884127735', work: '02 555 0100', country: 'Bulgaria' }, 'L', 1);
  it('from the sheet: an unanswered lead is Queued again on the mobile', () => {
    const had = { ...office(), status: 'No Answer' as const, pendingRetry: true, attempts: 2, holdUntil: 123 };
    const next = mergeDetails(had, withMobile(), 'Bulgaria')!;
    expect(next).toMatchObject({ status: 'Queued', pendingRetry: false, holdUntil: null, number: '+359884127735', attempts: 2 });
    // A lead that was pitched keeps its status.
    const pitched = mergeDetails({ ...office(), status: 'Pitched' as const }, withMobile(), 'Bulgaria')!;
    expect(pitched).toMatchObject({ status: 'Pitched', number: '+359884127735' });
  });
  it('from the sheet: the lead is then called before the other work-only leads', () => {
    const leads = [
      makeLead({ name: 'Office B', work: '02 555 0200', country: 'Bulgaria' }, 'L', 1),
      mergeDetails({ ...office(), position: 2 }, withMobile(), 'Bulgaria')!,
    ];
    expect(rig(leads).engine.pickNext()?.name).toBe('Office A');
  });
  it('by Edit: an unanswered lead is Queued again on the mobile', () => {
    const { engine } = rig([office()]);
    engine.start();
    engine.tag('No Answer');
    const l = engine.leads[0];
    engine.updateLead(l.id, { ...l, mobileRaw: '0884 127 735', callbackAt: undefined });
    expect(engine.leads[0]).toMatchObject({ status: 'Queued', pendingRetry: false, number: '+359884127735' });
  });
});
