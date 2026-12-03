import { describe, expect, it } from 'vitest';
import { dayPart, RETRY_GAP_MS, retryReadyAt, retryTime, retryWaitText } from '../../src/shared/retry';
import type { HoursSettings } from '../../src/shared/hours';
import { normalizeSettings } from '../../src/shared/types';

const OFF: HoursSettings = { callingHours: false, callFrom: '09:00', callTo: '17:00', skipWeekends: true };
const NINE_TO_FIVE: HoursSettings = { ...OFF, callingHours: true, skipWeekends: false };
const at = (h: number, m = 0, day = 2) => new Date(2026, 11, day, h, m).getTime(); // Wednesday 2 December 2026
const lead = (lastCalledAt: number | null, timezone = '0') => ({ timezone, country: '', number: '', pendingRetry: true, lastCalledAt });
const hm = (t: number | null) => (t == null ? null : `${new Date(t).getDate()} ${String(new Date(t).getHours()).padStart(2, '0')}:${String(new Date(t).getMinutes()).padStart(2, '0')}`);

describe('trying again at another time of day', () => {
  it('splits the day at noon, by the lead\'s own clock', () => {
    expect(dayPart({ timezone: '0' }, at(11, 59))).toBe('morning');
    expect(dayPart({ timezone: '0' }, at(12, 0))).toBe('afternoon');
    expect(dayPart({ timezone: '+2' }, at(10, 30))).toBe('afternoon'); // 12:30 for the lead
    expect(dayPart({ timezone: '-6' }, at(15, 0))).toBe('morning'); // 09:00 for the lead
  });

  it('a morning try comes back in the afternoon, three hours later at the earliest', () => {
    expect(hm(retryTime(lead(at(10, 0)), OFF))).toBe('2 13:00');
    expect(hm(retryTime(lead(at(8, 0)), OFF))).toBe('2 12:00'); // three hours later is still morning: wait for noon
    expect(hm(retryTime(lead(at(11, 40)), OFF))).toBe('2 14:40');
  });

  it('an afternoon try comes back the next morning, inside calling hours', () => {
    expect(hm(retryTime(lead(at(15, 0)), NINE_TO_FIVE))).toBe('3 09:00');
    expect(hm(retryTime(lead(at(12, 30)), NINE_TO_FIVE))).toBe('3 09:00');
  });

  it('goes by the lead\'s clock, not the rep\'s', () => {
    // 10:00 here is 12:00 for a lead two hours ahead: an afternoon try. Their next morning starts at 22:00 here,
    // and their calling hours open at 07:00 here.
    expect(hm(retryTime(lead(at(10, 0), '+2'), NINE_TO_FIVE))).toBe('3 07:00');
  });

  it('never waits forever when the other half of the day is outside calling hours', () => {
    const mornings: HoursSettings = { ...NINE_TO_FIVE, callTo: '12:00' };
    expect(hm(retryTime(lead(at(10, 0)), mornings))).toBe('3 09:00'); // the next time it may be called at all
  });

  it('is ready once that moment has come, and stays ready', () => {
    const l = lead(at(10, 0));
    expect(hm(retryReadyAt(l, OFF, at(10, 5)))).toBe('2 13:00');
    expect(retryReadyAt(l, OFF, at(13, 0))).toBeNull();
    expect(retryReadyAt(l, OFF, at(9, 0, 3))).toBeNull(); // the next morning it is still ready
    expect(retryReadyAt({ ...l, pendingRetry: false }, OFF, at(10, 5))).toBeNull();
    expect(retryReadyAt(lead(null), OFF, at(10, 5))).toBeNull();
    expect(RETRY_GAP_MS).toBe(3 * 3600_000);
  });

  it('is switched on unless someone switched it off', () => {
    expect(normalizeSettings({}).retrySpread).toBe(true); // also for settings saved by an older version
    expect(normalizeSettings({ retrySpread: false }).retrySpread).toBe(false);
  });

  it('says how many wait and when the first is back', () => {
    expect(retryWaitText({ count: 1, readyAt: null })).toBe('1 lead did not answer and waits for another time of day.');
    const today = new Date();
    today.setHours(14, 5, 0, 0);
    expect(retryWaitText({ count: 3, readyAt: today.getTime() })).toBe('3 leads did not answer and wait for another time of day. The next one is back at 14:05 (your time).');
  });
});
