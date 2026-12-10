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
  /** The lead's industry. Missing in rows from before 1.16. */
  industry?: string;
  /** Why the person said no, on a Not Interested call. Missing in rows from before 1.17. */
  reason?: string;
  leadId: string;
  listName: string;
  /** The pitch that was showing during the call, or '' when none was. */
  script: string;
}

export interface DayPoint {
  /** Midnight of that day. */
  day: number;
  /** "Mon 3" */
  label: string;
  calls: number;
  conversations: number;
  pitches: number;
  /** Seconds on calls where the rep spoke to the person. */
  talkSec: number;
}

export interface Results {
  days: DayPoint[];
  calls: number;
  conversations: number;
  pitches: number;
  meetings: number;
  talkSec: number;
  /** Seconds on the calls where the rep spoke to the person, their average, and the longest one. */
  convSec: number;
  avgConvSec: number;
  longestSec: number;
  /** Share of calls where the rep spoke to the person, 0..1. */
  pickupRate: number;
  /** Pitches per 100 calls. */
  pitchRate: number;
  /** The same numbers for the period just before, for comparison. */
  prev: { calls: number; conversations: number; pitches: number };
  bestHours: { hour: number; calls: number; rate: number }[];
  countries: { country: string; calls: number; conversations: number; pitches: number; rate: number }[];
  /** Why people said no, most common first. `none` is the Not Interested calls without a reason. */
  reasons: { reason: string; count: number }[];
  noReason: number;
  /** The same per industry, for seeing where the pitch lands. */
  industries: { industry: string; calls: number; conversations: number; pitches: number; meetings: number; rate: number }[];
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
    const p = { day: d.getTime(), label: `${WEEKDAYS[d.getDay()]} ${d.getDate()}`, calls: 0, conversations: 0, pitches: 0, talkSec: 0 };
    points.push(p);
    index.set(p.day, p);
  }
  const from = points[0].day;
  const prevFrom = resultsSince(days, now);
  const r: Results = {
    days: points, calls: 0, conversations: 0, pitches: 0, meetings: 0, talkSec: 0, convSec: 0, avgConvSec: 0, longestSec: 0, pickupRate: 0, pitchRate: 0,
    prev: { calls: 0, conversations: 0, pitches: 0 }, bestHours: [], countries: [], industries: [], reasons: [], noReason: 0, bestDay: null, activeDays: 0,
  };
  const hours = new Map<number, { calls: number; conv: number }>();
  const countries = new Map<string, { country: string; calls: number; conversations: number; pitches: number }>();
  const reasons = new Map<string, { reason: string; count: number }>();
  const industries = new Map<string, { industry: string; calls: number; conversations: number; pitches: number; meetings: number }>();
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
      const sec = Math.max(0, row.durationSec || 0);
      p.talkSec += sec;
      r.convSec += sec;
      if (sec > r.longestSec) r.longestSec = sec;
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
    if (row.status === 'Not Interested') {
      // The same reason typed with other capitals or spaces counts once, under the first spelling seen.
      const why = (row.reason || '').trim().replace(/\s+/g, ' ');
      const k = why.toLowerCase();
      if (why) {
        const seen = reasons.get(k);
        reasons.set(k, { reason: seen?.reason || why, count: (seen?.count || 0) + 1 });
      } else r.noReason++;
    }
    const ik = normKey(row.industry || '') || '-';
    const ind = industries.get(ik) || { industry: (row.industry || '').trim() || 'No industry', calls: 0, conversations: 0, pitches: 0, meetings: 0 };
    ind.calls++;
    if (conv) ind.conversations++;
    if (pitch) ind.pitches++;
    if (row.status === 'Meeting Booked') ind.meetings++;
    industries.set(ik, ind);
  }
  r.avgConvSec = r.conversations ? Math.round(r.convSec / r.conversations) : 0;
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
  r.industries = [...industries.values()]
    .map((c) => ({ ...c, rate: c.conversations / c.calls }))
    .sort((a, b) => b.calls - a.calls || a.industry.localeCompare(b.industry))
    .slice(0, 8);
  r.reasons = [...reasons.values()].sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)).slice(0, 8);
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
    // A star is the rep's own word that this one matters: it counts whatever the notes say.
    if (!l.starred && COLD_WORDS.some((w) => notes.includes(w))) continue;
    let score = 0;
    const reasons: string[] = [];
    if (l.starred) {
      score += WARM_FROM;
      reasons.push('You starred this lead');
    }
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
    roundStart: 0,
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
  // Dates and times are set aside first, so a number written next to one (or with slashes, 070/123/456) is still
  // taken out, while the date itself stays readable.
  const kept: string[] = [];
  const keep = (m: string) => String.fromCharCode(0xe000 + kept.push(m) - 1);
  return String(text ?? '')
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, '[key]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/([A-Za-z]:[\\/]Users[\\/])[^\\/:"'\n]+/g, '$1[user]')
    .replace(/(\/(?:home|Users)\/)[^/\s:"']+/g, '$1[user]')
    .replace(/[\ue000-\ue0ff]/g, '')
    .replace(SCRUB_DATE, (m) => (plausibleDate(m) ? keep(m) : m))
    .replace(SCRUB_TIME, keep)
    .replace(/\+?\d[\d\s()./-]{5,}\d/g, '[number]')
    .replace(/[\ue000-\ue0ff]/g, (c) => kept[c.charCodeAt(0) - 0xe000] ?? '')
    .slice(0, 2000);
}
/** 2026-12-03, 10/12/2026, 10.12.2026 and 10/12/26, not part of a longer run of digits. */
const SCRUB_DATE = /(?<![\d+][./:-]?)(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./](?:\d{4}|\d{2}))(?![./-]?\d)/g;
/** A day and month that can be a date (day first or month first), so 12.34.56 is not kept as one. */
function plausibleDate(m: string): boolean {
  const n = m.split(/[./-]/).map(Number);
  if (m.includes('-')) return n[1] >= 1 && n[1] <= 12 && n[2] >= 1 && n[2] <= 31;
  return n[0] >= 1 && n[1] >= 1 && n[0] <= 31 && n[1] <= 31 && Math.min(n[0], n[1]) <= 12;
}
/** 14:30, 14:30:15 and 14.30.15. */
const SCRUB_TIME = /(?<![\d+][./:-]?)\d{1,2}[.:]\d{2}(?:[.:]\d{2})?(?![./:-]?\d)/g;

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

/* ---------- Which pitch works, and the funnel ------------------------------------------------ */

export interface ScriptResult {
  script: string;
  calls: number;
  conversations: number;
  pitches: number;
  meetings: number;
  notInterested: number;
  /** Share of conversations that ended as Pitched or Meeting Booked, 0..1. */
  winRate: number;
  /** Average length of a conversation with this pitch, in seconds. */
  avgConvSec: number;
}

/** A pitch needs this many conversations before its numbers say something. */
export const SCRIPT_MIN_CONVERSATIONS = 10;

/** How each pitch did, from the calls made while it was showing. Most conversations first. */
export function scriptResults(rows: ResultRow[], since = 0): ScriptResult[] {
  const by = new Map<string, ScriptResult>();
  const sec = new Map<string, number>();
  for (const r of rows) {
    const script = (r.script || '').trim();
    if (!script || r.startedAt < since) continue;
    const s = by.get(script) || { script, calls: 0, conversations: 0, pitches: 0, meetings: 0, notInterested: 0, winRate: 0, avgConvSec: 0 };
    s.calls++;
    if (isConversation(r.status)) {
      s.conversations++;
      sec.set(script, (sec.get(script) || 0) + Math.max(0, r.durationSec || 0));
    }
    if (isPitch(r.status)) s.pitches++;
    if (r.status === 'Meeting Booked') s.meetings++;
    if (r.status === 'Not Interested') s.notInterested++;
    by.set(script, s);
  }
  return [...by.values()]
    .map((s) => ({ ...s, winRate: s.conversations ? s.pitches / s.conversations : 0, avgConvSec: s.conversations ? Math.round((sec.get(s.script) || 0) / s.conversations) : 0 }))
    .sort((a, b) => b.conversations - a.conversations || b.calls - a.calls || a.script.localeCompare(b.script));
}

/** The pitch with the best win rate among those with enough conversations, when there are at least two to compare. */
export function bestScript(list: ScriptResult[]): ScriptResult | null {
  const enough = list.filter((s) => s.conversations >= SCRIPT_MIN_CONVERSATIONS);
  if (enough.length < 2) return null;
  return enough.reduce((best, s) => (s.winRate > best.winRate ? s : best));
}

export interface Funnel {
  name: string;
  /** People called at least once. */
  called: number;
  /** People the rep spoke to at least once. */
  reached: number;
  /** People who heard the pitch (Pitched or Meeting Booked). */
  pitched: number;
  /** People with a meeting booked. */
  meetings: number;
}

/** From people called to meetings booked: overall and per list, counting each person once. */
export function funnel(rows: ResultRow[], since = 0): { all: Funnel; lists: Funnel[] } {
  const stage = new Map<string, { list: string; level: number }>();
  for (const r of rows) {
    if (r.startedAt < since) continue;
    const level = r.status === 'Meeting Booked' ? 3 : isPitch(r.status) ? 2 : isConversation(r.status) ? 1 : 0;
    const cur = stage.get(r.leadId);
    if (!cur) stage.set(r.leadId, { list: r.listName || 'List', level });
    else if (level > cur.level) cur.level = level;
  }
  const empty = (name: string): Funnel => ({ name, called: 0, reached: 0, pitched: 0, meetings: 0 });
  const all = empty('All lists');
  const lists = new Map<string, Funnel>();
  for (const { list, level } of stage.values()) {
    const f = lists.get(list) || empty(list);
    lists.set(list, f);
    for (const t of [all, f]) {
      t.called++;
      if (level >= 1) t.reached++;
      if (level >= 2) t.pitched++;
      if (level >= 3) t.meetings++;
    }
  }
  return { all, lists: [...lists.values()].sort((a, b) => b.called - a.called || a.name.localeCompare(b.name)) };
}

/** "34%" of the step before, or '' when the step before is empty. */
export const stepRate = (n: number, of: number): string => (of ? Math.round((n / of) * 100) + '%' : '');
