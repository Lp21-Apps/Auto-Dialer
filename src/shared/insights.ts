import { normKey } from './countries';
import { dayStart } from './daily';
import { isRemoved, statusDef } from './statuses';
import type { CallRecord, Lead, Settings } from './types';

/* ---------- My results ------------------------------------------------------------ */

/** One call, with the country of the lead that was called. */
export interface ResultRow {
  startedAt: number;
  durationSec: number;
  status: string;
  country: string;
}

export interface DayPoint {
  /** Midnight of that day. */
  day: number;
  /** "Mon 3" */
  label: string;
  calls: number;
  conversations: number;
  pitches: number;
}

export interface Results {
  days: DayPoint[];
  calls: number;
  conversations: number;
  pitches: number;
  meetings: number;
  talkSec: number;
  /** Share of calls where the rep spoke to the person, 0..1. */
  pickupRate: number;
  /** Pitches per 100 calls. */
  pitchRate: number;
  /** The same numbers for the period just before, for comparison. */
  prev: { calls: number; conversations: number; pitches: number };
  bestHours: { hour: number; calls: number; rate: number }[];
  countries: { country: string; calls: number; conversations: number; pitches: number; rate: number }[];
  /** The day with the most calls, or null when there were none. */
  bestDay: DayPoint | null;
  /** Days with at least one call. */
  activeDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const isPitch = (status: string): boolean => status === 'Pitched' || status === 'Meeting Booked';
/** The rep spoke to the person: not No Answer, Voicemail or Wrong Number. */
export const isConversation = (status: string): boolean => !statusDef(status)?.retryable && status !== 'Wrong Number';

/** How far back the rows must go to fill a results page of this many days (it also compares with the period before). */
export function resultsSince(days: number, now = Date.now()): number {
  const d = new Date(dayStart(now));
  d.setDate(d.getDate() - (days * 2 - 1));
  return d.getTime();
}

/** The rep's own numbers for the last `days` days, today included. */
export function results(rows: ResultRow[], days: number, now = Date.now()): Results {
  const points: DayPoint[] = [];
  const index = new Map<number, DayPoint>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(dayStart(now));
    d.setDate(d.getDate() - i); // by calendar day, so a clock change does not shift a day
    const p = { day: d.getTime(), label: `${WEEKDAYS[d.getDay()]} ${d.getDate()}`, calls: 0, conversations: 0, pitches: 0 };
    points.push(p);
    index.set(p.day, p);
  }
  const from = points[0].day;
  const prevFrom = resultsSince(days, now);
  const r: Results = {
    days: points, calls: 0, conversations: 0, pitches: 0, meetings: 0, talkSec: 0, pickupRate: 0, pitchRate: 0,
    prev: { calls: 0, conversations: 0, pitches: 0 }, bestHours: [], countries: [], bestDay: null, activeDays: 0,
  };
  const hours = new Map<number, { calls: number; conv: number }>();
  const countries = new Map<string, { country: string; calls: number; conversations: number; pitches: number }>();
  for (const row of rows) {
    if (row.startedAt > now + DAY_MS) continue;
    const conv = isConversation(row.status);
    const pitch = isPitch(row.status);
    if (row.startedAt < from) {
      if (row.startedAt >= prevFrom) {
        r.prev.calls++;
        if (conv) r.prev.conversations++;
        if (pitch) r.prev.pitches++;
      }
      continue;
    }
    const p = index.get(dayStart(row.startedAt));
    if (!p) continue;
    p.calls++;
    r.calls++;
    r.talkSec += row.durationSec || 0;
    if (conv) {
      p.conversations++;
      r.conversations++;
    }
    if (pitch) {
      p.pitches++;
      r.pitches++;
    }
    if (row.status === 'Meeting Booked') r.meetings++;
    const h = new Date(row.startedAt).getHours();
    const hc = hours.get(h) || { calls: 0, conv: 0 };
    hc.calls++;
    if (conv) hc.conv++;
    hours.set(h, hc);
    const key = normKey(row.country) || '-';
    const c = countries.get(key) || { country: row.country.trim() || 'No country', calls: 0, conversations: 0, pitches: 0 };
    c.calls++;
    if (conv) c.conversations++;
    if (pitch) c.pitches++;
    countries.set(key, c);
  }
  r.pickupRate = r.calls ? r.conversations / r.calls : 0;
  r.pitchRate = r.calls ? (r.pitches / r.calls) * 100 : 0;
  r.bestHours = [...hours.entries()]
    .filter(([, c]) => c.calls >= 5)
    .map(([hour, c]) => ({ hour, calls: c.calls, rate: c.conv / c.calls }))
    .sort((a, b) => b.rate - a.rate || b.calls - a.calls)
    .slice(0, 3);
  r.countries = [...countries.values()]
    .map((c) => ({ ...c, rate: c.conversations / c.calls }))
    .sort((a, b) => b.calls - a.calls || a.country.localeCompare(b.country))
    .slice(0, 8);
  r.activeDays = points.filter((p) => p.calls > 0).length;
  r.bestDay = points.reduce<DayPoint | null>((best, p) => (p.calls > 0 && (!best || p.calls > best.calls) ? p : best), null);
  return r;
}

/** "+12%" against the period before, or '' when there is nothing to compare with. */
export function trend(now: number, before: number): string {
  if (!before) return '';
  const pct = Math.round(((now - before) / before) * 100);
  return pct === 0 ? 'same as before' : `${pct > 0 ? '+' : ''}${pct}% vs the period before`;
}

/* ---------- Warm leads ---------------------------------------------------------------- */

export interface Warmth {
  score: number;
  reasons: string[];
}

/** Words in the notes that hint at interest. */
const WARM_WORDS = ['interested', 'send info', 'send me', 'send email', 'send an email', 'asked for email', 'call back', 'call me', 'call next', 'call after', 'next week', 'next month', 'budget', 'demo', 'proposal', 'quote', 'pricing', 'offer', 'meeting'];
const COLD_WORDS = ['not interested', 'no interest', 'do not call', "don't call", 'stop calling'];
export const WARM_FROM = 2;
const LONG_CALL_SEC = 60;

/**
 * Which leads look worth calling first, with the reasons, from what is already known about them:
 * an earlier conversation, a long call, a promising note, a pitched colleague. Only leads still to be worked are marked.
 */
export function warmLeads(leads: Lead[], records: CallRecord[]): Map<string, Warmth> {
  const byLead = new Map<string, CallRecord[]>();
  for (const r of records) {
    const a = byLead.get(r.leadId);
    if (a) a.push(r);
    else byLead.set(r.leadId, [r]);
  }
  const pitchedCompanies = new Map<string, string>();
  for (const l of leads) {
    const k = normKey(l.company);
    if (k && isPitch(l.status)) pitchedCompanies.set(k, l.id);
  }
  const out = new Map<string, Warmth>();
  for (const l of leads) {
    // A lead on the phone right now is judged by what it was before the call.
    const status = l.status === 'Calling' ? l.prevStatus || 'Queued' : l.status;
    if (statusDef(status)?.removes || isPitch(status) || status === 'Wrong Number') continue;
    const notes = l.notes.toLowerCase();
    if (COLD_WORDS.some((w) => notes.includes(w))) continue;
    let score = 0;
    const reasons: string[] = [];
    const own = byLead.get(l.id) || [];
    if (status === 'Callback') {
      score += 2;
      reasons.push('Asked for a callback');
    } else if (own.some((r) => isConversation(r.status))) {
      score += 2;
      reasons.push('You spoke before');
    }
    const longest = own.reduce((m, r) => Math.max(m, r.durationSec || 0), 0);
    if (longest >= LONG_CALL_SEC) {
      score += 1;
      reasons.push(`A call of ${Math.round(longest / 60)} min`);
    }
    // "no budget" or "not interested" is the opposite of a hint.
    const word = WARM_WORDS.find((w) => {
      for (let i = notes.indexOf(w); i >= 0; i = notes.indexOf(w, i + 1)) {
        if (!/\b(no|not|never|without)\s+(a |an |the |any )?$/.test(notes.slice(Math.max(0, i - 14), i))) return true;
      }
      return false;
    });
    if (word) {
      score += 1;
      reasons.push(`Notes mention "${word}"`);
    }
    const k = normKey(l.company);
    if (k && pitchedCompanies.has(k) && pitchedCompanies.get(k) !== l.id) {
      score += 1;
      reasons.push('A colleague at the company was pitched');
    }
    if (score >= WARM_FROM) out.set(l.id, { score, reasons });
  }
  return out;
}

/** Warm leads first, warmest at the top. The others keep their order. */
export function warmFirst(leads: Lead[], warm: Map<string, Warmth>): Lead[] {
  if (!warm.size) return leads;
  return leads
    .map((l, i) => ({ l, i, s: warm.get(l.id)?.score || 0 }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.l);
}

/* ---------- Stale leads ------------------------------------------------------------------ */

export const STALE_DAYS = [30, 60, 90] as const;

/** When the lead was last worked: the last call, a call before the import, or the day it was added. */
export function lastTouch(l: Lead): number {
  return Math.max(l.lastCalledAt || 0, ...(l.priorCalls || []), l.createdAt || 0);
}

/** Leads still in the dialer's list that nobody touched for this many days. Scheduled callbacks and meetings ahead are left alone. */
export function staleLeads(leads: Lead[], days: number, now = Date.now()): Lead[] {
  const before = now - days * DAY_MS;
  return leads.filter((l) => {
    if (l.status === 'Calling' || isRemoved(l) || isPitch(l.status) || l.status === 'Wrong Number') return false;
    if (l.callbackAt != null && l.callbackAt > now) return false;
    // Snoozed until a day ahead: the rep already decided when this lead comes back.
    if (l.holdUntil != null && l.holdUntil > now) return false;
    return lastTouch(l) < before;
  });
}

/**
 * A fresh start for a stale lead: back in the queue with a clean call count. Notes and history stay.
 * The caller cleans the number again, because the lead goes back to its mobile.
 */
export function requeued(l: Lead, now = Date.now()): Lead {
  const stamp = new Date(now).toISOString().slice(0, 10);
  const note = l.attempts ? `Back in the queue on ${stamp} after ${l.attempts} call${l.attempts === 1 ? '' : 's'}` : '';
  return {
    ...l,
    status: 'Queued',
    prevStatus: null,
    pendingRetry: false,
    attempts: 0,
    holdUntil: null,
    callbackAt: null,
    dialWork: false,
    notes: [l.notes, note].filter(Boolean).join(' | '),
  };
}

export const ARCHIVE_LIST_NAME = 'Archive';
export const isArchiveName = (name: string): boolean => name.trim().toLowerCase() === ARCHIVE_LIST_NAME.toLowerCase();

/* ---------- Note tags ---------------------------------------------------------------------- */

/** The quick-note phrases found in the leads' notes, with how many leads carry each, most used first. */
export function noteTags(leads: Lead[], phrases: string[]): { tag: string; count: number }[] {
  const keys = phrases.map((p) => ({ tag: p, key: normKey(p) })).filter((p) => p.key);
  const counts = new Map<string, number>();
  for (const l of leads) {
    if (!l.notes) continue;
    const n = normKey(l.notes);
    for (const p of keys) if (n.includes(p.key)) counts.set(p.tag, (counts.get(p.tag) || 0) + 1);
  }
  return keys
    .filter((p) => counts.has(p.tag))
    .map((p) => ({ tag: p.tag, count: counts.get(p.tag)! }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export const hasTag = (l: Lead, tag: string): boolean => !!normKey(tag) && normKey(l.notes).includes(normKey(tag));

/* ---------- Error report ---------------------------------------------------------------------- */

export interface LoggedError {
  at: number;
  where: 'main' | 'window';
  message: string;
}

/**
 * Take anything that looks like a phone number, an email address, a secret key or the name of the Windows user
 * out of a line before it is written to a report. Dates and times stay readable.
 */
export function scrub(text: string): string {
  return String(text ?? '')
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, '[key]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/([A-Za-z]:[\\/]Users[\\/])[^\\/:"'\n]+/g, '$1[user]')
    .replace(/(\/(?:home|Users)\/)[^/\s:"']+/g, '$1[user]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, (m) => (/^\d{4}-\d{2}-\d{2}/.test(m) || /^\d{1,2}[.:]\d{2}[.:]\d{2}/.test(m) ? m : '[number]'))
    .slice(0, 2000);
}

export interface ReportInput {
  version: string;
  os: string;
  now: number;
  settings: Settings;
  lists: number;
  leads: number;
  calls: number;
  sheetConnected: boolean;
  claudeConnected: boolean;
  errors: LoggedError[];
}

/** The text of a problem report: what the app is, how it is set up and what went wrong. No leads, numbers, notes or keys. */
export function reportText(r: ReportInput): string {
  const s = r.settings;
  const lines = [
    'Auto-Next Dialer problem report',
    `Made: ${new Date(r.now).toISOString()}`,
    `Version: ${r.version}`,
    `Computer: ${r.os}`,
    '',
    'Data (counts only, no lead details)',
    `Lists: ${r.lists}, leads: ${r.leads}, calls logged: ${r.calls}`,
    `Google Sheet connected: ${r.sheetConnected ? 'yes' : 'no'}, Claude connected: ${r.claudeConnected ? 'yes' : 'no'}`,
    '',
    'Settings',
    `Dial method: ${s.dialMethod}, test mode: ${s.testMode}, delay: ${s.dialDelaySec}s, max calls: ${s.maxAttempts}`,
    `End call shortcut: ${s.hangupHotkey || 'off'}, focus Linkus: ${s.hangupFocusLinkus}, hang up on tag: ${s.hangupOnTag}`,
    `Calling hours: ${s.callingHours ? `${s.callFrom} to ${s.callTo}` : 'off'}, skip weekends: ${s.skipWeekends}`,
    `Smart order: ${s.smartOrder}, work number fallback: ${s.workFallback}, extra statuses: ${s.extraStatuses}`,
    `Sheet auto send: ${s.sheetAutoSend}, auto read: ${s.sheetAutoPullMin} min, calendar: ${s.calendar}`,
    `Simple mode: ${s.simpleMode}, text size: ${s.textSize}%, high contrast: ${s.highContrast}`,
    '',
    `Recent problems (${r.errors.length})`,
    ...(r.errors.length ? r.errors.map((e) => `${new Date(e.at).toISOString()} [${e.where}] ${scrub(e.message)}`) : ['None recorded since the app was started.']),
    '',
  ];
  return lines.join('\r\n');
}
