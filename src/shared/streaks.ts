import { dayStart } from './daily';

/** Calls and pitches on one calendar day. `day` is that day's midnight. */
export interface DayTotal {
  day: number;
  calls: number;
  pitches: number;
}

export interface Streak {
  /** Working days in a row that counted, up to today (or yesterday while today is still open). */
  days: number;
  /** The streak is measured against the daily goal (true) or just "made calls" (false). */
  atGoal: boolean;
  /** Today already counts. */
  todayCounts: boolean;
  /** The longest run ever. */
  longest: number;
  /** The day with the most calls this calendar month, and ever. Null when there were no calls. */
  bestMonth: DayTotal | null;
  bestEver: DayTotal | null;
  /** Today beat every earlier day. Only said once there is an earlier day of some size to beat. */
  recordToday: boolean;
}

/** A record is only announced against an earlier best of at least this many calls. */
export const RECORD_MIN_CALLS = 10;

const prevDay = (day: number): number => {
  const d = new Date(day);
  d.setDate(d.getDate() - 1);
  return d.getTime();
};
const isWeekend = (day: number): boolean => [0, 6].includes(new Date(day).getDay());

/**
 * Streak and personal bests from the calls per day. A day counts when the daily goal was reached, or, with no goal
 * set, when at least one call was made. A Saturday or Sunday without calls does not break a streak, and neither does
 * today while it is still running.
 */
export function streak(totals: DayTotal[], goals: { calls: number; pitches: number }, now = Date.now()): Streak {
  const by = new Map<number, DayTotal>();
  for (const t of totals) if (t.calls > 0) by.set(dayStart(t.day), { ...t, day: dayStart(t.day) });
  const atGoal = goals.calls > 0 || goals.pitches > 0;
  const counts = (day: number): boolean => {
    const t = by.get(day);
    if (!t) return false;
    return atGoal ? (!goals.calls || t.calls >= goals.calls) && (!goals.pitches || t.pitches >= goals.pitches) : true;
  };
  const today = dayStart(now);
  const todayCounts = counts(today);
  // Walk back from today. Free weekend days are stepped over.
  const run = (from: number, limit: number): number => {
    let n = 0;
    let day = from;
    for (let i = 0; i < limit; i++) {
      if (counts(day)) n++;
      else if (!(isWeekend(day) && !by.has(day))) break;
      day = prevDay(day);
    }
    return n;
  };
  const days = todayCounts ? run(today, 3660) : run(prevDay(today), 3660);
  // The longest run ever, walking forward from the first day with calls.
  let longest = days;
  let cur = 0;
  const firstDay = Math.min(today, ...by.keys());
  const d = new Date(firstDay);
  for (let i = 0; i < 3660 && d.getTime() <= today; i++) {
    const day = d.getTime();
    if (counts(day)) longest = Math.max(longest, ++cur);
    else if (!(isWeekend(day) && !by.has(day)) && day !== today) cur = 0;
    d.setDate(d.getDate() + 1);
  }
  const month = new Date(today);
  month.setDate(1);
  const best = (list: DayTotal[]): DayTotal | null => list.reduce<DayTotal | null>((b, t) => (!b || t.calls > b.calls ? t : b), null);
  const all = [...by.values()];
  const bestEver = best(all);
  const bestBefore = best(all.filter((t) => t.day < today));
  const mine = by.get(today);
  return {
    days, atGoal, todayCounts, longest,
    bestMonth: best(all.filter((t) => t.day >= month.getTime())),
    bestEver,
    recordToday: !!mine && !!bestBefore && bestBefore.calls >= RECORD_MIN_CALLS && mine.calls > bestBefore.calls,
  };
}

/** "4 days in a row at goal", or '' when there is no streak worth a word (under 2 days). */
export function streakText(s: Streak): string {
  return s.days >= 2 ? `${s.days} days in a row${s.atGoal ? ' at goal' : ''}` : '';
}

/* ---------- How a booked meeting went ------------------------------------------------- */

export const MEETING_OUTCOMES = ['held', 'noshow', 'won', 'skip'] as const;
export type MeetingOutcome = (typeof MEETING_OUTCOMES)[number];

export interface MeetingOutcomeRow {
  outcome: MeetingOutcome;
  /** The value of the deal, for a meeting that was won. 0 when none was given. */
  amount: number;
  meetingAt: number;
}

export interface MeetingStats {
  /** Meetings that took place: held or won. */
  held: number;
  noShow: number;
  won: number;
  /** The value of the deals won. */
  value: number;
  /** Share of meetings with an answer where the person turned up, 0..1. */
  showRate: number;
}

/** What became of the meetings that took place since a moment. Skipped ones are left out. */
export function meetingStats(rows: MeetingOutcomeRow[], since = 0, until = Infinity): MeetingStats {
  const m: MeetingStats = { held: 0, noShow: 0, won: 0, value: 0, showRate: 0 };
  for (const r of rows) {
    if (r.meetingAt < since || r.meetingAt >= until) continue;
    if (r.outcome === 'noshow') m.noShow++;
    else if (r.outcome === 'held' || r.outcome === 'won') {
      m.held++;
      if (r.outcome === 'won') {
        m.won++;
        m.value += r.amount || 0;
      }
    }
  }
  m.showRate = m.held + m.noShow ? m.held / (m.held + m.noShow) : 0;
  return m;
}
