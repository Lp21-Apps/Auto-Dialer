import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeLead } from '../../src/shared/importer';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { DEFAULT_SETTINGS, type Lead } from '../../src/shared/types';
import { arrange, DEFAULT_VIEW, describeView, distinct, nextSort, type ListView } from '../../src/shared/view';

const ROWS: [string, string, string, string, string][] = [
  // name, company, country, industry, timezone
  ['Elena', 'Balkan Freight', 'Bulgaria', 'Logistics', '+1'],
  ['John', 'Acme Stores', 'USA', 'Retail', '-6'],
  ['Marko', 'Vardar', 'North Macedonia', 'Logistics', '0'],
  ['Ana', '', 'bulgaria', '', ''],
  ['Wei', 'Lion Freight', 'Singapore', 'logistics', '+7'],
];
const leads = (): Lead[] =>
  ROWS.map(([name, company, country, industry, timezone], i) => makeLead({ name, company, country, industry, timezone, mobile: `+35988412773${i}` }, 'L', i + 1));
const names = (ls: Lead[]) => ls.map((l) => l.name);

describe('arranging the list', () => {
  it('keeps the list order when nothing is chosen', () => {
    expect(names(arrange(leads(), DEFAULT_VIEW))).toEqual(['Elena', 'John', 'Marko', 'Ana', 'Wei']);
  });
  it('narrows to a country and an industry, ignoring upper and lower case', () => {
    expect(names(arrange(leads(), { ...DEFAULT_VIEW, country: 'Bulgaria' }))).toEqual(['Elena', 'Ana']);
    expect(names(arrange(leads(), { ...DEFAULT_VIEW, industry: 'Logistics' }))).toEqual(['Elena', 'Marko', 'Wei']);
    expect(names(arrange(leads(), { ...DEFAULT_VIEW, industry: 'Logistics', country: 'Bulgaria' }))).toEqual(['Elena']);
    expect(names(arrange(leads(), { ...DEFAULT_VIEW, industry: '(blank)' }))).toEqual(['Ana']);
  });
  it('sorts by text, number and timezone, with empty cells last and ties in list order', () => {
    const by = (key: NonNullable<ListView['sort']>['key'], dir: 'asc' | 'desc' = 'asc') => names(arrange(leads(), { ...DEFAULT_VIEW, sort: { key, dir } }));
    expect(by('name')).toEqual(['Ana', 'Elena', 'John', 'Marko', 'Wei']);
    expect(by('name', 'desc')).toEqual(['Wei', 'Marko', 'John', 'Elena', 'Ana']);
    expect(by('company')).toEqual(['John', 'Elena', 'Wei', 'Marko', 'Ana']); // Ana has no company: last
    expect(by('company', 'desc')).toEqual(['Marko', 'Wei', 'Elena', 'John', 'Ana']); // still last
    expect(by('country')).toEqual(['Elena', 'Ana', 'Marko', 'Wei', 'John']); // the two Bulgarians keep their list order
    // -6, 0, +1, +1 (Ana: no cell, worked out from Bulgaria), +7
    expect(by('timezone')).toEqual(['John', 'Marko', 'Elena', 'Ana', 'Wei']);
    expect(by('timezone', 'desc')).toEqual(['Wei', 'Elena', 'Ana', 'Marko', 'John']);
  });
  it('sorts by number of calls', () => {
    const ls = leads();
    ls[2].attempts = 3;
    ls[4].attempts = 1;
    expect(names(arrange(ls, { ...DEFAULT_VIEW, sort: { key: 'calls', dir: 'desc' } }))).toEqual(['Marko', 'Wei', 'Elena', 'John', 'Ana']);
  });
  it('lists the countries and industries with their counts', () => {
    expect(distinct(leads(), 'country')).toEqual([{ value: 'Bulgaria', count: 2 }, { value: 'North Macedonia', count: 1 }, { value: 'Singapore', count: 1 }, { value: 'USA', count: 1 }]);
    expect(distinct(leads(), 'industry')).toEqual([{ value: 'Logistics', count: 3 }, { value: '(blank)', count: 1 }, { value: 'Retail', count: 1 }]);
  });
  it('cycles a header click through ascending, descending and off', () => {
    expect(nextSort(null, 'name')).toEqual({ key: 'name', dir: 'asc' });
    expect(nextSort({ key: 'name', dir: 'asc' }, 'name')).toEqual({ key: 'name', dir: 'desc' });
    expect(nextSort({ key: 'name', dir: 'desc' }, 'name')).toBeNull();
    expect(nextSort({ key: 'name', dir: 'desc' }, 'country')).toEqual({ key: 'country', dir: 'asc' });
    expect(describeView({ ...DEFAULT_VIEW, country: 'Germany', industry: 'Logistics' })).toBe('Logistics in Germany');
  });
});

describe('the dialer follows the view', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 2, 10, 0, 0));
  });
  afterEach(() => vi.useRealTimers());

  function rig(view: ListView) {
    const toasts: string[] = [];
    const state = { view };
    const host: EngineHost = {
      settings: () => ({ ...DEFAULT_SETTINGS, maxAttempts: 2, retrySpread: false }), dial: async () => {}, dialSource: () => 'uri', toast: (m) => toasts.push(m),
      saveLeads: () => {}, deleteLeads: () => {}, clearList: () => {}, addRecord: () => {}, deleteRecords: () => {}, deleteRecordsForList: () => {}, changed: () => {},
      callOrder: (ls) => arrange(ls, state.view),
    };
    const engine = new SessionEngine(host);
    engine.load('L', leads(), []);
    return { engine, toasts, state };
  }

  it('calls in the sorted order', () => {
    const { engine: e } = rig({ ...DEFAULT_VIEW, sort: { key: 'name', dir: 'asc' } });
    const order: string[] = [];
    e.start();
    while (e.current) {
      order.push(e.current.name);
      e.tag('Not Interested');
    }
    expect(order).toEqual(['Ana', 'Elena', 'John', 'Marko', 'Wei']);
  });
  it('only calls the chosen country, then says what is left outside it', () => {
    const { engine: e, toasts, state } = rig({ ...DEFAULT_VIEW, country: 'Bulgaria' });
    e.start();
    expect(e.current?.name).toBe('Elena');
    e.tag('No Answer'); // will retry
    expect(e.current?.name).toBe('Ana');
    e.tag('Not Interested');
    expect(e.current?.name).toBe('Elena'); // the retry, still inside the selection
    e.tag('No Answer');
    expect(e.current).toBeNull();
    expect(e.state.running).toBe(false);
    expect(toasts.at(-1)).toBe('This selection is done. 3 leads outside it are still to call: press "Back to the full list" above the list to carry on.');
    expect(e.waitingOutsideSelection()).toBe(3);
    e.start();
    expect(toasts.at(-1)).toContain('Nothing left to call in this selection. 3 leads outside it are still to call');

    state.view = DEFAULT_VIEW; // back to the full list
    expect(e.waitingOutsideSelection()).toBe(0);
    e.start();
    expect(e.current?.name).toBe('John');
  });
  it('a callback that is due is called first even when it is outside the selection', () => {
    const { engine: e, state } = rig(DEFAULT_VIEW);
    e.start();
    e.tag('Callback', { callbackAt: Date.now() + 60_000 }); // Elena (Bulgaria)
    e.stop();
    e.tag('Not Interested'); // John
    state.view = { ...DEFAULT_VIEW, country: 'Singapore' };
    expect(e.pickNext()?.name).toBe('Wei');
    vi.advanceTimersByTime(61_000);
    expect(e.pickNext()?.name).toBe('Elena');
  });
});
