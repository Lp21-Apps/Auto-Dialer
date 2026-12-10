import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLeads, guessMapping, makeLead, mergeDetails, parseDelimited } from '../../src/shared/importer';
import { exportRows, EXPORT_COLS } from '../../src/shared/exporter';
import { requeued } from '../../src/shared/insights';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { DEFAULT_SETTINGS, normalizeSettings, type Lead, type Settings } from '../../src/shared/types';

function rig(leads: Lead[], settings: Partial<Settings> = {}) {
  const dialed: string[] = [];
  const toasts: string[] = [];
  const st = { ...DEFAULT_SETTINGS, maxAttempts: 3, retrySpread: false, askReason: false, ...settings };
  const host: EngineHost = {
    settings: () => st,
    dial: async (n) => { dialed.push(n); },
    dialSource: () => 'uri',
    hangup: () => {},
    toast: (t) => { toasts.push(t); },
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
  return { engine, dialed, host, toasts };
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
    // 1.22: the wrong mobile goes on the do-not-call list, the work number does not.
    expect(blocked).toEqual(['+359884127731']);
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

/* ---------- 1.22 ------------------------------------------------------------------------------ */

const editOf = (l: Lead, change: Partial<Lead> = {}) => ({ ...l, ...change, callbackAt: undefined });

describe('1.22: a new mobile on a lead that was moved to its work number', () => {
  const both = () => makeLead({ name: 'Both', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria' }, 'L', 1);
  /** Wrong Number on the mobile, then on the work number too: the lead is removed. */
  const bothWrong = () => {
    const r = rig([both()]);
    r.engine.start();
    r.engine.tag('Wrong Number');
    r.engine.start();
    r.engine.tag('Wrong Number');
    expect(r.engine.leads[0]).toMatchObject({ status: 'Wrong Number', number: '+35925550300', dialWork: true });
    return r;
  };
  it('by Edit: both numbers were wrong, a new mobile brings the lead back on that mobile', () => {
    const { engine, toasts } = bothWrong();
    const l = engine.leads[0];
    engine.updateLead(l.id, editOf(l, { mobileRaw: '0884 999 999' }));
    expect(engine.leads[0]).toMatchObject({ status: 'Queued', number: '+359884999999', dialWork: false });
    expect(toasts.at(-1)).toContain('has a new number and is back in the queue');
  });
  it('by Edit with Queued picked in the dialog: the same', () => {
    const { engine } = bothWrong();
    const l = engine.leads[0];
    engine.updateLead(l.id, editOf(l, { mobileRaw: '0884999999', status: 'Queued' }));
    expect(engine.leads[0]).toMatchObject({ status: 'Queued', number: '+359884999999', dialWork: false });
  });
  it('from the sheet or an import: both numbers were wrong, a new mobile brings the lead back on that mobile', () => {
    const { engine } = bothWrong();
    const next = mergeDetails(engine.leads[0], makeLead({ name: 'Both', mobile: '0884999999', work: '02 555 0300', country: 'Bulgaria' }, 'L', 9), 'Bulgaria')!;
    expect(next).toMatchObject({ status: 'Queued', number: '+359884999999', dialWork: false, pendingRetry: false, holdUntil: null });
  });
  it('still Queued on the work number: a corrected mobile in Edit is the one dialed next', () => {
    const { engine, dialed } = rig([both()]);
    engine.start();
    engine.tag('Wrong Number');
    const l = engine.leads[0];
    engine.updateLead(l.id, editOf(l, { mobileRaw: '0888 999 000' }));
    expect(engine.leads[0]).toMatchObject({ status: 'Queued', number: '+359888999000', dialWork: false });
    engine.start();
    expect(dialed.at(-1)).toBe('+359888999000');
  });
  it('from the sheet after Wrong Number on the mobile: the corrected mobile is dialed', () => {
    const { engine } = rig([both()]);
    engine.start();
    engine.tag('Wrong Number');
    const next = mergeDetails(engine.leads[0], makeLead({ name: 'Both', mobile: '0888999000', work: '02 555 0300', country: 'Bulgaria' }, 'L', 9), 'Bulgaria')!;
    expect(next).toMatchObject({ status: 'Queued', number: '+359888999000', dialWork: false, mobileRaw: '0888999000' });
  });
  it('an unanswered lead on its work number is Queued again when a new mobile arrives', () => {
    const l = { ...both(), dialWork: true, number: '+35925550300', status: 'No Answer' as const, pendingRetry: true, attempts: 3 };
    const next = mergeDetails(l, makeLead({ name: 'Both', mobile: '0888999000', country: 'Bulgaria' }, 'L', 9), 'Bulgaria')!;
    expect(next).toMatchObject({ status: 'Queued', number: '+359888999000', dialWork: false, pendingRetry: false, attempts: 3, roundStart: 3 });
  });
  it('the same mobile written another way does not count as new: the lead stays on its work number', () => {
    const { engine } = rig([both()]);
    engine.start();
    engine.tag('Wrong Number');
    const onWork = engine.leads[0];
    const merged = mergeDetails(onWork, makeLead({ name: 'Both', mobile: '+359 884 127 731', work: '02 555 0300', country: 'Bulgaria', title: 'CEO' }, 'L', 9), 'Bulgaria')!;
    expect(merged).toMatchObject({ number: '+35925550300', dialWork: true, status: 'Queued', title: 'CEO' });
    engine.updateLead(onWork.id, editOf(onWork, { mobileRaw: '+359 884 127 731' }));
    expect(engine.leads[0]).toMatchObject({ number: '+35925550300', dialWork: true });
    // Both numbers wrong: a reformatted mobile does not bring the lead back.
    const removed = { ...engine.leads[0], status: 'Wrong Number' as const };
    const again = mergeDetails(removed, makeLead({ name: 'Both', mobile: '00359884127731', work: '02 555 0300', country: 'Bulgaria', title: 'CTO' }, 'L', 9), 'Bulgaria')!;
    expect(again).toMatchObject({ status: 'Wrong Number', number: '+35925550300', dialWork: true });
  });
  it('a lead switched to the work number by hand keeps it while the mobile does not change', () => {
    const { engine } = rig([both()]);
    const l = engine.leads[0];
    expect(engine.setDialWork(l.id, true)).toBe(true);
    engine.updateLead(l.id, editOf(engine.leads[0], { name: 'Both Renamed' }));
    expect(engine.leads[0]).toMatchObject({ name: 'Both Renamed', number: '+35925550300', dialWork: true });
    const merged = mergeDetails(engine.leads[0], makeLead({ name: 'Both Renamed', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria', title: 'Owner' }, 'L', 9), 'Bulgaria')!;
    expect(merged).toMatchObject({ number: '+35925550300', dialWork: true });
  });
});

describe('1.22: the same number in the Mobile and Work Number columns', () => {
  const twin = (mobile = '0884 127 731', work = '+359 884 127 731', country = 'Bulgaria') => makeLead({ name: 'Twin', mobile, work, country }, 'L', 1);
  it('Wrong Number removes the lead and puts the number on the do-not-call list', () => {
    const blocked: string[] = [];
    const { engine, dialed, toasts, host } = rig([twin()]);
    host.block = (l) => { blocked.push(l.number); };
    engine.start();
    engine.tag('Wrong Number');
    expect(engine.leads[0]).toMatchObject({ status: 'Wrong Number', number: '+359884127731' });
    expect(engine.leads[0].dialWork).toBeFalsy();
    expect(engine.leads[0].notes).not.toContain('Mobile was a wrong number');
    expect(blocked).toEqual(['+359884127731']);
    expect(toasts.some((t) => t.includes('work number will be called'))).toBe(false);
    engine.start();
    expect(dialed).toEqual(['+359884127731']);
    expect(engine.current).toBeNull();
  });
  it('also when one of the two has no country code', () => {
    const blocked: string[] = [];
    const { engine, host } = rig([twin('0884127731', '+359 884 127 731', '')]);
    host.block = (l) => { blocked.push(l.number); };
    engine.start();
    engine.tag('Wrong Number');
    expect(engine.leads[0].status).toBe('Wrong Number');
    expect(blocked).toHaveLength(1);
  });
  it('two unanswered calls do not move the lead to the "work number" when it is the same number', () => {
    const { engine, toasts } = rig([twin()], { workFallback: true, maxAttempts: 5 });
    for (let i = 0; i < 3; i++) { engine.start(); engine.tag('No Answer'); }
    expect(engine.leads[0].dialWork).toBeFalsy();
    expect(toasts.some((t) => t.includes('on the work number'))).toBe(false);
  });
});

describe('1.22: a work number from the sheet for a lead whose mobile was a Wrong Number', () => {
  const HEAD = 'Name,Country,Mobile,Work Number\n';
  const merge = (existing: Lead, row: string, blocked?: Set<string>) => {
    const rows = parseDelimited(HEAD + row);
    return buildLeads(rows, { listId: 'L', hasHeader: true, map: ['name', 'country', 'mobile', 'work'], skipDuplicates: true, existingNumbers: [existing.number], existingLeads: [existing], startPosition: 9, defaultCountry: '', blocked });
  };
  const wrong = () => ({ ...makeLead({ name: 'Elena', mobile: '0884127730', country: 'Bulgaria' }, 'L', 1), status: 'Wrong Number' as const, attempts: 1 });
  it('brings the lead back on the work number', () => {
    const r = merge(wrong(), 'Elena,Bulgaria,0884127730,02 555 0100');
    expect(r.updates[0]).toMatchObject({ status: 'Queued', number: '+35925550100', dialWork: true, workRaw: '02 555 0100', pendingRetry: false, holdUntil: null, roundStart: 1 });
  });
  it('the same work number written another way does not bring it back', () => {
    const had = { ...wrong(), workRaw: '02 555 0100' };
    const r = merge(had, 'Elena,Bulgaria,0884127730,+359 2 555 0100');
    expect(r.updates[0]).toMatchObject({ status: 'Wrong Number', number: '+359884127730' });
    expect(r.updates[0].dialWork).toBeFalsy();
  });
  it('a work number on the do-not-call list does not bring it back', () => {
    const r = merge(wrong(), 'Elena,Bulgaria,0884127730,02 555 0100', new Set(['+35925550100']));
    expect(r.updates[0]).toMatchObject({ status: 'Wrong Number', number: '+359884127730' });
  });
  it('a lead that already went to its work number and got Wrong Number there comes back on a new work number', () => {
    const l = { ...makeLead({ name: 'Elena', mobile: '0884127730', work: '02 555 0100', country: 'Bulgaria' }, 'L', 1), status: 'Wrong Number' as const, dialWork: true, number: '+35925550100' };
    const r = merge(l, 'Elena,Bulgaria,0884127730,02 555 0999');
    expect(r.updates[0]).toMatchObject({ status: 'Queued', number: '+35925550999', dialWork: true });
  });
});

describe('1.22: the wrong mobile goes on the do-not-call list', () => {
  const both = () => makeLead({ name: 'Both', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria' }, 'L', 1);
  it('is blocked when the lead moves to its work number, and undo takes it off again', () => {
    const blocked: string[] = [];
    const unblocked: string[] = [];
    const { engine, host } = rig([both()]);
    host.block = (l, reason) => { blocked.push(`${l.number} ${reason}`); };
    host.unblock = (l) => { unblocked.push(l.number); };
    engine.start();
    engine.tag('Wrong Number');
    expect(blocked).toEqual(['+359884127731 Wrong Number']);
    expect(engine.leads[0].number).toBe('+35925550300');
    engine.undo();
    expect(unblocked).toEqual(['+359884127731']);
    expect(engine.leads[0]).toMatchObject({ status: 'Calling', number: '+359884127731' });
  });
  it('a mobile that only did not answer is not blocked', () => {
    const blocked: string[] = [];
    const { engine, host } = rig([both()], { workFallback: true, maxAttempts: 5 });
    host.block = (l) => { blocked.push(l.number); };
    engine.start(); engine.tag('No Answer');
    engine.start(); engine.tag('No Answer');
    expect(engine.leads[0].dialWork).toBe(true);
    expect(blocked).toEqual([]);
  });
});

describe('1.22: an exported list imported again keeps the work number choice', () => {
  const both = { name: 'Both', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria' };
  it('a Dialed Number equal to the work number switches the lead to its work number', () => {
    expect(makeLead({ ...both, dialed: '+35925550300' }, 'L', 1)).toMatchObject({ number: '+35925550300', dialWork: true });
    expect(makeLead({ ...both, dialed: '+359884127731' }, 'L', 1).dialWork).toBeFalsy();
    expect(makeLead({ ...both, dialed: '+359884127731' }, 'L', 1).number).toBe('+359884127731');
    expect(makeLead(both, 'L', 1).dialWork).toBeFalsy();
    // The same number in both columns: nothing to switch to.
    expect(makeLead({ ...both, work: '+359 884 127 731', dialed: '+359884127731' }, 'L', 1).dialWork).toBeFalsy();
    // Only a work number: it is dialed anyway, no switch needed.
    expect(makeLead({ name: 'W', work: '02 555 0300', country: 'Bulgaria', dialed: '+35925550300' }, 'L', 1).dialWork).toBeFalsy();
  });
  it('round trip: export after Wrong Number on the mobile, import into a new list', () => {
    const { engine } = rig([makeLead(both, 'L', 1)]);
    engine.start();
    engine.tag('Wrong Number');
    const rows = [EXPORT_COLS, ...exportRows(engine.leads, engine.records)].map((r) => r.map(String));
    const g = guessMapping(rows);
    const r = buildLeads(rows, {
      listId: 'N', hasHeader: g.hasHeader, skipDuplicates: true, existingNumbers: [], startPosition: 1, defaultCountry: '',
      // The wrong mobile is on the do-not-call list: the lead still comes in, on its work number.
      blocked: new Set(['+359884127731']),
      map: g.map,
    });
    expect(r.added).toBe(1);
    expect(r.leads[0]).toMatchObject({ number: '+35925550300', dialWork: true, status: 'Queued' });
  });
});

describe('1.22: a new number gets a full round of calls', () => {
  const office = () => makeLead({ name: 'Office A', work: '02 555 0100', country: 'Bulgaria' }, 'L', 1);
  it('a mobile added after 4 unanswered work calls is tried 5 times before the hold', () => {
    const { engine, dialed } = rig([office()], { maxAttempts: 5 });
    for (let i = 0; i < 4; i++) { engine.start(); engine.tag('No Answer'); }
    expect(engine.leads[0]).toMatchObject({ attempts: 4, pendingRetry: true, holdUntil: null });
    const l = engine.leads[0];
    engine.updateLead(l.id, editOf(l, { mobileRaw: '0884127735' }));
    expect(engine.leads[0]).toMatchObject({ status: 'Queued', number: '+359884127735', roundStart: 4, attempts: 4 });
    for (let i = 0; i < 4; i++) {
      engine.start();
      engine.tag('No Answer');
      expect(engine.leads[0]).toMatchObject({ pendingRetry: true, holdUntil: null });
    }
    engine.start();
    engine.tag('No Answer');
    expect(engine.leads[0].attempts).toBe(9);
    expect(engine.leads[0].holdUntil).not.toBeNull();
    expect(dialed.filter((n) => n === '+359884127735')).toHaveLength(5);
  });
  it('from the sheet as well', () => {
    const had = { ...office(), status: 'No Answer' as const, pendingRetry: true, attempts: 4 };
    const next = mergeDetails(had, makeLead({ name: 'Office A', mobile: '0884127735', work: '02 555 0100', country: 'Bulgaria' }, 'L', 1), 'Bulgaria')!;
    expect(next).toMatchObject({ status: 'Queued', roundStart: 4 });
    const { engine } = rig([next], { maxAttempts: 5 });
    engine.start();
    engine.tag('No Answer');
    expect(engine.leads[0]).toMatchObject({ attempts: 5, pendingRetry: true, holdUntil: null });
  });
  it('with the work number fallback on, the first unanswered call on the new mobile stays on the mobile', () => {
    const had = { ...office(), status: 'No Answer' as const, pendingRetry: true, attempts: 2 };
    const next = mergeDetails(had, makeLead({ name: 'Office A', mobile: '0884127735', work: '02 555 0100', country: 'Bulgaria' }, 'L', 1), 'Bulgaria')!;
    const { engine } = rig([next], { maxAttempts: 5, workFallback: true });
    engine.start();
    engine.tag('No Answer');
    expect(engine.leads[0].dialWork).toBeFalsy();
    expect(engine.leads[0].number).toBe('+359884127735');
  });
  it('the work number after a wrong mobile starts a round, and undo takes it back', () => {
    const { engine } = rig([makeLead({ name: 'Both', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria' }, 'L', 1)]);
    engine.start();
    engine.tag('Wrong Number');
    expect(engine.leads[0].roundStart).toBe(1);
    engine.undo();
    expect(engine.leads[0].roundStart || 0).toBe(0);
  });
  it('a reset clears it with the call count', () => {
    const l = { ...office(), attempts: 7, roundStart: 4 };
    expect(requeued(l).roundStart).toBe(0);
    const { engine } = rig([l]);
    engine.resetStatuses();
    expect(engine.leads[0]).toMatchObject({ attempts: 0, roundStart: 0 });
  });
});
