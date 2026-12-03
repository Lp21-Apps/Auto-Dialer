import { parseTime } from './format';
import { autoOffset } from './zones';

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
export function parseOffset(text: unknown, now = Date.now()): number | null {
  if (text && typeof text === 'object') return zoneOf(text as ZoneSource, now).minutes;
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

/** What the time difference is read from: the CRM's Timezone cell, or else the lead's country and number. */
export interface ZoneSource {
  timezone?: unknown;
  country?: unknown;
  number?: unknown;
}

export interface Zone {
  /** Minutes ahead of the rep. Null when nothing is known and the cell could not be read. */
  minutes: number | null;
  /** written: from the Timezone cell. auto: worked out from the country or number. none: not known (taken as the rep's own time). */
  from: 'written' | 'auto' | 'none';
  /** The country has several time zones: the time is the main zone's. */
  approx: boolean;
}

/**
 * The lead's time difference to the rep. The Timezone cell wins when it is filled in and readable;
 * otherwise it is worked out from the country, or from the dialing code of the number.
 */
export function zoneOf(src: ZoneSource | null | undefined, now = Date.now()): Zone {
  const cell = String(src?.timezone ?? '').trim();
  const written = parseOffset(cell);
  if (cell && written != null) return { minutes: written, from: 'written', approx: false };
  const auto = autoOffset(src?.country, src?.number, now);
  if (auto) return { minutes: auto.minutes, from: 'auto', approx: auto.approx };
  return { minutes: written, from: 'none', approx: false };
}

/** "+1", "-6", "+5:30": a time difference the way the CRM writes it. */
export function offsetText(minutes: number): string {
  const a = Math.abs(minutes);
  return `${minutes < 0 ? '-' : '+'}${Math.floor(a / 60)}${a % 60 ? ':' + String(a % 60).padStart(2, '0') : ''}`;
}

const minutesOf = (hhmm: string, fallback: number): number => {
  const t = parseTime(hhmm);
  return t ? +t.slice(0, 2) * 60 + +t.slice(3) : fallback;
};

/** The lead's wall clock, as a Date whose local fields (getHours, getDay...) read the lead's time. */
export function leadClock(timezone: unknown, now = Date.now()): Date {
  return new Date(now + (parseOffset(timezone, now) ?? 0) * 60_000);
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
