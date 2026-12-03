import { leadClock, leadTime, parseOffset, zoneOf, type ZoneSource } from './hours';
import { statusDef } from './statuses';
import type { CallRecord, Lead } from './types';

/* ---------- Is this a good moment for the lead? ---------------------------------- */

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * A short warning when the lead's own clock says this is a poor moment to call: very early, lunch, late, the weekend.
 * Empty when the time is fine, or when the lead has no timezone to go by.
 */
export function timeAdvice(timezone: unknown, now = Date.now()): string {
  // Nothing to say when the lead's time is not known: not written in the CRM and not worked out from the country.
  if (timezone && typeof timezone === 'object' ? zoneOf(timezone as ZoneSource, now).from === 'none' : !String(timezone ?? '').trim() || parseOffset(timezone) == null) return '';
  const d = leadClock(timezone, now);
  const t = leadTime(timezone, now);
  if (d.getDay() === 0 || d.getDay() === 6) return `It is ${DAYS[d.getDay()]} there (${t}).`;
  const h = d.getHours();
  if (h < 8) return `Early there: it is ${t} for this lead.`;
  if (h === 12) return `Lunch time there: it is ${t} for this lead.`;
  if (h >= 18) return `Late there: it is ${t} for this lead.`;
  return '';
}

/* ---------- Today: goal and recap ---------------------------------------------------- */

export function dayStart(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export interface DayRecap {
  calls: number;
  talkSec: number;
  byStatus: Record<string, number>;
  /** Pitched plus Meeting Booked. */
  pitches: number;
  /** Calls where the rep spoke to the person (not No Answer, Voicemail or Wrong Number). */
  conversations: number;
  /** Lists the rep worked in. */
  lists: number;
}

export function dayRecap(records: CallRecord[], since: number, until = Infinity): DayRecap {
  const r: DayRecap = { calls: 0, talkSec: 0, byStatus: {}, pitches: 0, conversations: 0, lists: 0 };
  const lists = new Set<string>();
  for (const c of records) {
    if (c.endedAt < since || c.endedAt >= until) continue;
    r.calls++;
    r.talkSec += c.durationSec || 0;
    r.byStatus[c.status] = (r.byStatus[c.status] || 0) + 1;
    if (c.status === 'Pitched' || c.status === 'Meeting Booked') r.pitches++;
    if (!statusDef(c.status)?.retryable && c.status !== 'Wrong Number') r.conversations++;
    lists.add(c.listId);
  }
  r.lists = lists.size;
  return r;
}

const hm = (sec: number): string => {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};

/** The recap as plain text, to paste into a chat or an email. */
export function recapText(r: DayRecap, repName: string, now = Date.now(), dueTomorrow = 0): string {
  const d = new Date(now);
  const date = `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
  const n = (k: string) => r.byStatus[k] || 0;
  const lines = [
    `Calling recap${repName ? ' for ' + repName : ''}, ${date}`,
    `Calls: ${r.calls}`,
    `Conversations: ${r.conversations}`,
    `Pitched: ${n('Pitched')}`,
    `Meetings booked: ${n('Meeting Booked')}`,
    `Callbacks agreed: ${n('Callback')}`,
    `No Answer: ${n('No Answer')}, Voicemail: ${n('Voicemail')}`,
    `Not Interested: ${n('Not Interested')}, Wrong Number: ${n('Wrong Number')}`,
    `Time on calls: ${hm(r.talkSec)}`,
  ];
  if (dueTomorrow) lines.push(`Due tomorrow: ${dueTomorrow} callback${dueTomorrow === 1 ? '' : 's'}, follow-up${dueTomorrow === 1 ? '' : 's'} or meeting${dueTomorrow === 1 ? '' : 's'}`);
  return lines.join('\n');
}

/* ---------- Agenda and search, across every list -------------------------------------- */

export interface AgendaItem {
  id: string;
  listId: string;
  listName: string;
  name: string;
  company: string;
  number: string;
  status: string;
  callbackAt: number;
  timezone: string;
}

export interface Agenda {
  overdue: AgendaItem[];
  today: AgendaItem[];
  tomorrow: AgendaItem[];
  later: AgendaItem[];
}

/** Scheduled callbacks, follow-ups and meetings by when they are due. A meeting is never "overdue": once its day has passed it drops out. */
export function groupAgenda(items: AgendaItem[], now = Date.now()): Agenda {
  const start = dayStart(now);
  const DAY = 86_400_000;
  // The start of tomorrow and the day after, by the calendar (a day can be 23 or 25 hours long).
  const t1 = dayStart(start + DAY + DAY / 4);
  const t2 = dayStart(t1 + DAY + DAY / 4);
  const a: Agenda = { overdue: [], today: [], tomorrow: [], later: [] };
  for (const i of [...items].sort((x, y) => x.callbackAt - y.callbackAt)) {
    const meeting = !!statusDef(i.status)?.noAutoCall;
    if (meeting && i.callbackAt < start) continue;
    if (!meeting && i.callbackAt <= now) a.overdue.push(i);
    else if (i.callbackAt < t1) a.today.push(i);
    else if (i.callbackAt < t2) a.tomorrow.push(i);
    else a.later.push(i);
  }
  return a;
}

export interface SearchHit {
  id: string;
  listId: string;
  listName: string;
  name: string;
  company: string;
  title: string;
  number: string;
  email: string;
  status: string;
  attempts: number;
  lastCalledAt: number | null;
  holdUntil: number | null;
  notes: string;
}

/* ---------- Objection cheat sheet -------------------------------------------------------- */

export interface Objection {
  id: string;
  title: string;
  answer: string;
}

export const DEFAULT_OBJECTIONS: Objection[] = [
  { id: 'price', title: 'Too expensive', answer: 'I understand, {first name}. Most of our clients said the same before they saw the numbers. What are you comparing the price with today?' },
  { id: 'email', title: 'Send me an email', answer: 'Happy to. So I send the right thing and not a brochure: what is the one point you would want to see in it?' },
  { id: 'supplier', title: 'We already have a supplier', answer: 'That makes sense for {company}. I am not asking you to change. Many clients keep us as a second option to compare. What would have to be better for you to look at one?' },
  { id: 'time', title: 'No time right now', answer: 'Of course. When is a better moment, later today or tomorrow morning? I only need two minutes.' },
];

export function normalizeObjections(input: unknown): Objection[] {
  if (!Array.isArray(input)) return DEFAULT_OBJECTIONS.map((o) => ({ ...o }));
  return input
    .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object')
    .map((o, i) => ({ id: String(o.id || 'o' + i).slice(0, 40), title: String(o.title || '').trim().slice(0, 80), answer: String(o.answer || '').slice(0, 2000) }))
    .filter((o) => o.title)
    .slice(0, 30);
}

/* ---------- Calendar entries --------------------------------------------------------------- */

export interface CalendarEvent {
  title: string;
  start: number;
  end: number;
  details: string;
}

export function calendarEvent(lead: Pick<Lead, 'name' | 'company' | 'title' | 'number' | 'email' | 'notes'>, status: string, at: number): CalendarEvent {
  const word = statusDef(status)?.scheduleWord;
  const who = (lead.name || lead.number || 'lead') + (lead.company ? ` (${lead.company})` : '');
  const kind = word === 'meeting' ? 'Meeting' : word === 'follow-up' ? 'Follow-up call' : 'Call back';
  const details = [
    lead.title && `Job title: ${lead.title}`,
    lead.number && `Phone: ${lead.number}`,
    lead.email && `Email: ${lead.email}`,
    lead.notes && `Notes: ${lead.notes}`,
  ].filter(Boolean).join('\n');
  return { title: `${kind}: ${who}`.slice(0, 200), start: at, end: at + (word === 'meeting' ? 30 : 15) * 60_000, details: details.slice(0, 1500) };
}

export const isCalendarEvent = (e: unknown): e is CalendarEvent => {
  const x = e as CalendarEvent | null;
  return !!x && typeof x.title === 'string' && typeof x.details === 'string' && Number.isFinite(x.start) && Number.isFinite(x.end) && x.end >= x.start && x.start > 0;
};

const utcStamp = (t: number): string => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

/** A Google Calendar "new event" page with the fields filled in. */
export function googleCalendarUrl(e: CalendarEvent): string {
  const q = `text=${encodeURIComponent(e.title.slice(0, 200))}&dates=${utcStamp(e.start)}/${utcStamp(e.end)}&details=${encodeURIComponent(e.details.slice(0, 1500))}`;
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&${q}`;
}

const icsEscape = (s: string): string => s.replace(/[\\;,]/g, (c) => '\\' + c).replace(/\r\n|\r|\n/g, '\\n');

/** A calendar file (.ics) that Outlook and other calendar programs open as a new appointment. */
export function icsText(e: CalendarEvent, id: string, now = Date.now()): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Auto-Next Dialer//EN',
    'BEGIN:VEVENT',
    `UID:${id.replace(/[^\w.-]/g, '')}@auto-next-dialer`,
    `DTSTAMP:${utcStamp(now)}`,
    `DTSTART:${utcStamp(e.start)}`,
    `DTEND:${utcStamp(e.end)}`,
    `SUMMARY:${icsEscape(e.title.slice(0, 200))}`,
    `DESCRIPTION:${icsEscape(e.details.slice(0, 1500))}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT10M',
    'ACTION:DISPLAY',
    'DESCRIPTION:Reminder',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
