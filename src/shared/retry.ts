import { inCallingHours, leadClock, type HoursSettings, type ZoneSource } from './hours';

/**
 * Trying again at another time of day.
 *
 * Someone who does not pick up at 10:00 often does not pick up at 10:20 either. With this on, a lead that did not
 * answer waits at least three hours, and comes back in the other half of the day: a morning try is followed by an
 * afternoon try and the other way round, by the lead's own clock.
 */
export const RETRY_GAP_MS = 3 * 60 * 60 * 1000;
/** Noon splits the day in two. */
const NOON = 12;
const STEP_MS = 15 * 60 * 1000;
/** How far ahead to look for a moment in the other half of the day before giving up on it. */
const LOOK_AHEAD_MS = 30 * 60 * 60 * 1000;

export type DayPart = 'morning' | 'afternoon';

export interface RetrySource extends ZoneSource {
  pendingRetry?: boolean;
  lastCalledAt?: number | null;
}

/** Which half of the lead's own day a moment falls in. */
export function dayPart(lead: ZoneSource, at: number): DayPart {
  return leadClock(lead, at).getHours() < NOON ? 'morning' : 'afternoon';
}

/**
 * The moment a lead waiting for another try may be called again (in the rep's time): the first time, three hours or
 * more after the last call, that is inside calling hours and in the other half of the lead's day. If the other half
 * never falls inside calling hours (hours of 9 to 12, say), only the wait counts, so no lead waits forever.
 * It depends only on the last call, so once that moment has passed the lead stays ready.
 *
 * With `chance` (how likely a call at a given moment is to be picked up, from the rep's own results) the retry aims
 * at the best hour inside that other half of the day, not just at its first minute. An hour has to be clearly
 * better to be worth the longer wait.
 */
export function retryTime(lead: RetrySource, s: HoursSettings, chance?: (at: number) => number): number | null {
  const last = lead.lastCalledAt;
  if (!lead.pendingRetry || !last) return null;
  const earliest = last + RETRY_GAP_MS;
  const tried = dayPart(lead, last);
  let anyTime: number | null = null;
  for (let t = earliest; t <= last + LOOK_AHEAD_MS; t += STEP_MS) {
    if (!inCallingHours(lead, s, t)) continue;
    if (anyTime == null) anyTime = t;
    if (dayPart(lead, t) !== tried) return chance ? bestIn(lead, s, t, tried, chance) : t;
  }
  return anyTime ?? earliest;
}

/** A better hour has to beat the first possible one by this much (pickup chance, 0 to 1). */
export const RETRY_BETTER_BY = 0.05;

/** The best moment from `from` to the end of that half of the lead's day, on the hour. */
function bestIn(lead: RetrySource, s: HoursSettings, from: number, tried: DayPart, chance: (at: number) => number): number {
  let best = from;
  let top = chance(from);
  // Whole hours after the first possible moment, at most twelve of them (half a day).
  const firstHour = Math.ceil(from / 3_600_000) * 3_600_000;
  for (let t = firstHour === from ? from + 3_600_000 : firstHour; t < from + 12 * 3_600_000; t += 3_600_000) {
    if (dayPart(lead, t) === tried) break;
    if (!inCallingHours(lead, s, t)) continue;
    // The last hour before closing is no use: the call would start as the lead leaves.
    if (!inCallingHours(lead, s, t + 30 * 60 * 1000)) continue;
    const c = chance(t);
    if (c > top + RETRY_BETTER_BY) {
      top = c;
      best = t;
    }
  }
  return best;
}

/** The same, or null when that moment is now or has passed. */
export function retryReadyAt(lead: RetrySource, s: HoursSettings, now = Date.now()): number | null {
  const t = retryTime(lead, s);
  return t != null && t > now ? t : null;
}

/** "3 leads did not answer and wait for another time of day. The next one is back at 14:00 (your time)." */
export function retryWaitText(w: { count: number; readyAt: number | null }): string {
  const d = w.readyAt ? new Date(w.readyAt) : null;
  const p = (n: number) => String(n).padStart(2, '0');
  const sameDay = d && new Date().toDateString() === d.toDateString();
  const when = d ? ` The next one is back at ${p(d.getHours())}:${p(d.getMinutes())}${sameDay ? '' : ` on ${d.toLocaleDateString(undefined, { weekday: 'long' })}`} (your time).` : '';
  return `${w.count} lead${w.count === 1 ? '' : 's'} did not answer and wait${w.count === 1 ? 's' : ''} for another time of day.${when}`;
}
