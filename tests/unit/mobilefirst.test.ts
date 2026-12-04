import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeLead } from '../../src/shared/importer';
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
