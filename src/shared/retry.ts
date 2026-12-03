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
 */
export function retryTime(lead: RetrySource, s: HoursSettings): number | null {
  const last = lead.lastCalledAt;
  if (!lead.pendingRetry || !last) return null;
  const earliest = last + RETRY_GAP_MS;
  const tried = dayPart(lead, last);
  let anyTime: number | null = null;
  for (let t = earliest; t <= last + LOOK_AHEAD_MS; t += STEP_MS) {
    if (!inCallingHours(lead, s, t)) continue;
    if (anyTime == null) anyTime = t;
    if (dayPart(lead, t) !== tried) return t;
  }
  return anyTime ?? earliest;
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
