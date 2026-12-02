import { parseTime } from './format';

/** The part of the settings that describes calling hours. */
export interface HoursSettings {
  callingHours: boolean;
  /** "HH:MM" in the lead's local time */
  callFrom: string;
  callTo: string;
  skipWeekends: boolean;
}

/**
 * Read the "Timezone vs Skopje" cell: how many hours the lead is ahead of (+) or behind (-) the rep.
 * Understands "+1", "-6", "1", "+5.5", "+5:30", "2h", "3 hours ahead", "2h behind", "UTC+2", "GMT-5".
 * Returns minutes. An empty cell or "same" is 0. Null when it cannot be read.
 */
export function parseOffset(text: unknown): number | null {
  const raw = String(text ?? '').trim().toLowerCase();
  if (!raw || /^(same|0+|none|-)$/.test(raw)) return 0;
  const behind = /behind|earlier|minus/.test(raw);
  const m = raw.match(/([+\-−–])?\s*(\d{1,2})(?:\s*[:.,]\s*(\d{1,2}))?/);
  if (!m) return null;
  const hours = +m[2];
  let minutes = 0;
  if (m[3] != null) {
    // "5:30" is hours and minutes, "5.5" is a decimal number of hours.
    minutes = raw.includes(':') ? +m[3] : Math.round(parseFloat('0.' + m[3]) * 60);
  }
  if (hours > 14 || minutes > 59) return null;
  const negative = behind || (m[1] != null && m[1] !== '+');
  return (negative ? -1 : 1) * (hours * 60 + minutes);
}

const minutesOf = (hhmm: string, fallback: number): number => {
  const t = parseTime(hhmm);
  return t ? +t.slice(0, 2) * 60 + +t.slice(3) : fallback;
};

/** The lead's wall clock, as a Date whose local fields (getHours, getDay...) read the lead's time. */
export function leadClock(timezone: unknown, now = Date.now()): Date {
  return new Date(now + (parseOffset(timezone) ?? 0) * 60_000);
}

/** "14:32" in the lead's local time. */
export function leadTime(timezone: unknown, now = Date.now()): string {
  const d = leadClock(timezone, now);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function insideWindow(d: Date, s: HoursSettings): boolean {
  if (s.skipWeekends && (d.getDay() === 0 || d.getDay() === 6)) return false;
  const from = minutesOf(s.callFrom, 9 * 60);
  const to = minutesOf(s.callTo, 17 * 60);
  const t = d.getHours() * 60 + d.getMinutes();
  if (from === to) return true; // the whole day
  return from < to ? t >= from && t < to : t >= from || t < to; // a window can run past midnight
}

/** Is it a good time to call this lead right now? Always true when calling hours are switched off. */
export function inCallingHours(timezone: unknown, s: HoursSettings, now = Date.now()): boolean {
  return !s.callingHours || insideWindow(leadClock(timezone, now), s);
}

/** When this lead's calling hours open next, in the rep's own time. Null when they are open now or switched off. */
export function nextOpening(timezone: unknown, s: HoursSettings, now = Date.now()): number | null {
  if (inCallingHours(timezone, s, now)) return null;
  const step = 5 * 60_000;
  let t = Math.ceil(now / step) * step;
  for (let i = 0; i < (8 * 24 * 60) / 5; i++, t += step) {
    if (insideWindow(leadClock(timezone, t), s)) return t;
  }
  return null;
}
