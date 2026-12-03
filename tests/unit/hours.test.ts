import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inCallingHours, leadTime, nextOpening, offsetText, parseOffset, zoneOf, type HoursSettings } from '../../src/shared/hours';
import { makeLead } from '../../src/shared/importer';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { DEFAULT_SETTINGS, normalizeSettings, type Settings } from '../../src/shared/types';

const ON: HoursSettings = { callingHours: true, callFrom: '09:00', callTo: '17:00', skipWeekends: true };
// Wednesday 2 December 2026
const at = (h: number, m = 0, day = 2) => new Date(2026, 11, day, h, m).getTime();

describe('reading the Timezone vs Skopje cell', () => {
  it.each([
    ['+1', 60], ['-6', -360], ['1', 60], ['0', 0], ['', 0], ['same', 0], ['+5.5', 330], ['+5:30', 330], ['-3:30', -210],
    ['2h', 120], ['3 hours ahead', 180], ['2h behind', -120], ['UTC+2', 120], ['GMT-5', -300], ['−4', -240], [' +10 ', 600],
  ])('%s -> %i minutes', (text, minutes) => {
    expect(parseOffset(text)).toBe(minutes);
  });
  it('gives up on text it cannot read', () => {
    for (const bad of ['CET', 'Skopje', '+99', '?']) expect(parseOffset(bad)).toBeNull();
  });
});

describe('calling hours', () => {
  it('works out the lead time and whether it is inside the window', () => {
    expect(leadTime('+1', at(10, 30))).toBe('11:30');
    expect(leadTime('-6', at(10, 30))).toBe('04:30');
    expect(inCallingHours('', ON, at(10))).toBe(true);
    expect(inCallingHours('-6', ON, at(10))).toBe(false); // 04:00 there
    expect(inCallingHours('-6', ON, at(15))).toBe(true); // 09:00 there
    expect(inCallingHours('+8', ON, at(10))).toBe(false); // 18:00 there
    expect(inCallingHours('', ON, at(8, 59))).toBe(false);
    expect(inCallingHours('', ON, at(17, 0))).toBe(false); // the end time is not included
    expect(inCallingHours('CET', ON, at(10))).toBe(true); // unreadable: treated as the same time as the rep
  });
  it('skips weekends in the lead time when asked', () => {
    expect(inCallingHours('', ON, at(10, 0, 5))).toBe(false); // Saturday
    expect(inCallingHours('', { ...ON, skipWeekends: false }, at(10, 0, 5))).toBe(true);
    expect(inCallingHours('+10', ON, at(23, 30, 4))).toBe(false); // Friday night here is Saturday morning there
  });
  it('is always open when switched off, and supports a window past midnight', () => {
    expect(inCallingHours('-6', { ...ON, callingHours: false }, at(3))).toBe(true);
    const night = { ...ON, callFrom: '22:00', callTo: '02:00', skipWeekends: false };
    expect([at(21, 59), at(22), at(23, 30), at(1, 59), at(2)].map((t) => inCallingHours('', night, t))).toEqual([false, true, true, true, false]);
  });
  it('says when the hours open next, in the rep time', () => {
    expect(nextOpening('', ON, at(10))).toBeNull();
    expect(nextOpening('-6', ON, at(10))).toBe(at(15)); // 09:00 there is 15:00 here
    expect(nextOpening('', ON, at(18))).toBe(at(9, 0, 3)); // tomorrow morning
    expect(nextOpening('', ON, at(18, 0, 4))).toBe(at(9, 0, 7)); // Friday evening -> Monday morning
  });
  it('normalises the settings', () => {
    expect(normalizeSettings({ callFrom: '8', callTo: '6pm', callingHours: 1 as unknown as boolean })).toMatchObject({ callingHours: true, callFrom: '08:00', callTo: '18:00', skipWeekends: true });
    expect(normalizeSettings({ callFrom: 'x', callTo: '' })).toMatchObject({ callFrom: '09:00', callTo: '17:00', callingHours: false });
  });
});

describe('the session respects calling hours', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 2, 10, 0, 0));
  });
  afterEach(() => vi.useRealTimers());

  function rig(zones: string[], settings: Partial<Settings> = {}) {
    const dialed: string[] = [];
    const toasts: string[] = [];
    const s: Settings = { ...DEFAULT_SETTINGS, ...ON, maxAttempts: 2, retrySpread: false, ...settings };
    const host: EngineHost = {
      settings: () => s, dial: async (n) => { dialed.push(n); }, dialSource: () => 'uri', toast: (m) => toasts.push(m),
      saveLeads: () => {}, deleteLeads: () => {}, clearList: () => {}, addRecord: () => {}, deleteRecords: () => {}, deleteRecordsForList: () => {}, changed: () => {},
    };
    const engine = new SessionEngine(host);
    engine.load('L', zones.map((z, i) => makeLead({ name: `Lead ${i}`, mobile: `+35988412773${i}`, timezone: z }, 'L', i + 1)), []);
    return { engine, dialed, toasts };
  }

  it('skips leads outside their hours and picks them up when the hours open', () => {
    const { engine: e, toasts } = rig(['-6', '', '+8']); // 04:00, 10:00, 18:00 there
    e.start();
    expect(e.current?.name).toBe('Lead 1');
    e.tag('Not Interested');
    expect(e.state.running).toBe(false);
    expect(e.current).toBeNull();
    expect(toasts.at(-1)).toBe('2 leads are outside calling hours right now. The next one opens at 15:00 (your time).');
    expect(e.waitingForHours()).toEqual({ count: 2, opensAt: new Date(2026, 11, 2, 15).getTime() });

    vi.setSystemTime(new Date(2026, 11, 2, 15, 0, 0));
    e.start();
    expect(e.current?.name).toBe('Lead 0'); // 09:00 there now
    e.tag('Not Interested');
    expect(toasts.at(-1)).toContain('1 lead is outside calling hours right now. The next one opens at 01:00 on Thursday');
    e.start();
    expect(toasts.at(-1)).toContain('1 lead is outside calling hours right now');
  });
  it('a scheduled callback is dialed at the agreed time even outside calling hours', () => {
    const { engine: e } = rig(['+8', '']);
    e.callLead(e.leads[0].id); // manual call is allowed by the engine (the app asks first)
    e.tag('Callback', { callbackAt: Date.now() + 60_000 });
    vi.advanceTimersByTime(61_000);
    expect(e.pickNext()?.name).toBe('Lead 0');
  });
  it('retries also wait for calling hours, and nothing is skipped when the setting is off', () => {
    const { engine: e } = rig(['', '']);
    e.start();
    e.tag('No Answer'); // Lead 0 will retry
    e.tag('Not Interested');
    vi.setSystemTime(new Date(2026, 11, 2, 19, 0, 0));
    expect(e.pickNext()).toBeNull();
    expect(e.waitingForHours().count).toBe(1);
    const off = rig(['-6', '+8'], { callingHours: false });
    off.engine.start();
    expect(off.engine.current?.name).toBe('Lead 0');
    expect(off.engine.waitingForHours()).toEqual({ count: 0, opensAt: null });
  });
});

describe('lead time worked out from the country', () => {
  it('knows a time zone for every country in the list, and the computer knows each zone', async () => {
    const { ZONE_CODES, zoneName, utcOffsetMin, isoFor } = await import('../../src/shared/zones');
    const { COUNTRIES } = await import('../../src/shared/countries');
    const now = Date.UTC(2026, 11, 3, 12, 0);
    for (const iso of ZONE_CODES) expect(utcOffsetMin(zoneName(iso), now), iso).not.toBeNull();
    for (const c of COUNTRIES) expect(zoneName(isoFor(c[1], '')?.iso || ''), c[1]).not.toBe('');
  });

  it('works out the difference to the rep, summer and winter', async () => {
    const { autoOffset, utcOffsetMin } = await import('../../src/shared/zones');
    const winter = new Date(2026, 11, 3, 12, 0).getTime();
    const summer = new Date(2026, 6, 3, 12, 0).getTime();
    expect(utcOffsetMin('Europe/Skopje', winter)).toBe(60);
    expect(utcOffsetMin('Europe/Skopje', summer)).toBe(120);
    expect(utcOffsetMin('No/Such_Zone', winter)).toBeNull();
    expect(autoOffset('Bulgaria', '', winter)).toEqual({ minutes: 60, approx: false, iso: 'BG' });
    expect(autoOffset('UK', '', winter)?.minutes).toBe(-60);
    expect(autoOffset('india', '', winter)?.minutes).toBe(270);
    // Dubai has no summer time: 3 hours ahead in winter, 2 in summer.
    expect(autoOffset('UAE', '', winter)?.minutes).toBe(180);
    expect(autoOffset('UAE', '', summer)?.minutes).toBe(120);
    // A country with several zones is "about".
    expect(autoOffset('USA', '', winter)).toEqual({ minutes: -360, approx: true, iso: 'US' });
    // No country: the dialing code of the number is used.
    expect(autoOffset('', '+4915112345678', winter)).toEqual({ minutes: 0, approx: false, iso: 'DE' });
    expect(autoOffset('', '+12125550100', winter)?.approx).toBe(true);
    expect(autoOffset('Atlantis', '0884127730', winter)).toBeNull();
  });

  it('prefers what the CRM wrote, and falls back to the country', () => {
    const now = new Date(2026, 11, 3, 12, 0).getTime();
    expect(zoneOf({ timezone: '-6', country: 'Bulgaria' }, now)).toEqual({ minutes: -360, from: 'written', approx: false });
    expect(zoneOf({ timezone: '', country: 'Bulgaria' }, now)).toEqual({ minutes: 60, from: 'auto', approx: false });
    expect(zoneOf({ timezone: 'unknown', country: 'Bulgaria' }, now).from).toBe('auto');
    expect(zoneOf({ timezone: '', country: '' }, now)).toEqual({ minutes: 0, from: 'none', approx: false });
    expect(zoneOf({ timezone: 'unknown' }, now)).toEqual({ minutes: null, from: 'none', approx: false });
    expect(leadTime({ timezone: '', country: 'Bulgaria' }, now)).toBe('13:00');
    expect(offsetText(60)).toBe('+1');
    expect(offsetText(-360)).toBe('-6');
    expect(offsetText(330)).toBe('+5:30');
    // Calling hours follow the worked-out time: 12:00 in Skopje is 18:00 in Singapore.
    const hours = { callingHours: true, callFrom: '09:00', callTo: '17:00', skipWeekends: false };
    expect(inCallingHours({ timezone: '', country: 'Bulgaria' }, hours, now)).toBe(true);
    expect(inCallingHours({ timezone: '', country: 'Singapore' }, hours, now)).toBe(false);
  });
});
