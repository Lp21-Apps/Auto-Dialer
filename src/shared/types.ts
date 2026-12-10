import { parseTime } from './format';
import { parseHotkey } from './hotkey';

export type StatusKey =
  | 'Queued'
  | 'Calling'
  | 'No Answer'
  | 'Pitched'
  | 'Voicemail'
  | 'Callback'
  | 'Meeting Booked'
  | 'Not Interested'
  | 'Wrong Number';

export interface Lead {
  id: string;
  listId: string;
  /** Order in the list. "Move to end" means max + 1. */
  position: number;
  name: string;
  company: string;
  title: string;
  country: string;
  /** Time difference to the rep's office, as written in the CRM (e.g. "+1", "-6h"). */
  timezone: string;
  industry: string;
  mobileRaw: string;
  /** Work number as entered. Dialed only when there is no mobile. */
  workRaw: string;
  email: string;
  /** LinkedIn profile, as written in the CRM. */
  linkedin: string;
  /** Calls made before the lead was imported (the CRM's Call 1 to Call 5 dates), oldest first. */
  priorCalls: number[];
  /** The number that is dialed, cleaned E.164-style, e.g. +359884127730. The mobile when there is one, otherwise the work number. */
  number: string;
  numberWarning: string;
  /** Dial the work number although there is a mobile (the mobile was not answered). */
  dialWork?: boolean;
  status: StatusKey;
  /** Status before the lead became "Calling", so it can be restored. */
  prevStatus: StatusKey | null;
  /** No Answer, queued for another attempt. */
  pendingRetry: boolean;
  attempts: number;
  /**
   * The call count when the lead got a new number (a mobile it never had, or the work number after a wrong mobile).
   * The round of 5 calls before a hold counts from here. 0 or missing: from the first call.
   */
  roundStart?: number;
  /** Accumulated notes, joined with " | ". */
  notes: string;
  lastCalledAt: number | null;
  /** After 5 calls without a pitch the lead rests until this time. Null when it is not on hold. */
  holdUntil: number | null;
  /** When to call a Callback lead again. Null when no time was agreed. */
  callbackAt: number | null;
  totalCallSeconds: number;
  createdAt: number;
  /** Marked by the rep as one to keep an eye on. */
  starred?: boolean;
}

/** After this many calls without a pitch, a lead is not called again for HOLD_DAYS. */
export const HOLD_AFTER_CALLS = 5;
export const HOLD_DAYS = 14;
export const HOLD_MS = HOLD_DAYS * 24 * 60 * 60 * 1000;

/** A list holds at most this many leads. */
export const MAX_LEADS_PER_LIST = 9999;

export type DialSource = 'uri' | 'api';

/** One row per tagged call. */
export interface CallRecord {
  id: string;
  leadId: string;
  listId: string;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  status: StatusKey;
  note: string;
  source: DialSource;
  userName?: string;
  /** The name of the pitch that was showing during the call, when the Pitch panel was open. */
  script?: string;
  /** Why the person said no, picked by the rep on a Not Interested result. */
  reason?: string;
  /** The number that was dialed for this call. Missing on calls saved before 1.22. */
  number?: string;
}

export interface CallList {
  id: string;
  name: string;
  createdAt: number;
  archived: boolean;
  /** A list for learning the app: nothing is dialed and its calls do not count. */
  practice?: boolean;
}

export interface ListInfo extends CallList {
  leadCount: number;
}

export type DialMethod = 'tel' | 'callto' | 'sip' | 'yeastar-api';

export interface Settings {
  dialMethod: DialMethod;
  /** Do not dial, show "would dial X". */
  testMode: boolean;
  retryNoAnswer: boolean;
  /** Max calls per lead in total, 2..5 */
  maxAttempts: number;
  extraStatuses: boolean;
  /** 0..5 */
  dialDelaySec: number;
  /** Used when a lead has no country and no + code. */
  defaultCountry: string;
  skipDuplicates: boolean;
  repName: string;
  setupDismissed: boolean;
  /** The Linkus shortcut that ends a call, e.g. "Ctrl+Shift+F". Empty turns End call off. */
  hangupHotkey: string;
  /** Bring Linkus to the front before pressing the shortcut (for when the shortcut only works inside Linkus). */
  hangupFocusLinkus: boolean;
  /** Hang up automatically when a status is tapped, before the next number dials. */
  hangupOnTag: boolean;
  /** Only dial a lead during calling hours in the lead's own time (from the Timezone column). */
  callingHours: boolean;
  /** "HH:MM", lead's local time */
  callFrom: string;
  callTo: string;
  skipWeekends: boolean;
  /** Send each result to the Google Sheet right after it is tapped. */
  sheetAutoSend: boolean;
  /** Call first the leads most likely to pick up at this hour, learned from the rep's own results. */
  smartOrder: boolean;
  /** Read the Google Sheet by itself every this many minutes. 0 turns it off. */
  sheetAutoPullMin: number;
  /** One-tap phrases for the notes box. */
  quickNotes: string[];
  /** The rep's own daily goals. 0 turns one off. */
  goalCalls: number;
  goalPitches: number;
  /** Leads with a mobile are called before leads that only have a work number. */
  mobileFirst: boolean;
  /** The rep's own goals for a week, Monday to Sunday. 0 turns one off. */
  goalWeekCalls: number;
  goalWeekPitches: number;
  /** After two unanswered calls on the mobile, dial the work number on the next try. */
  workFallback: boolean;
  /** Where "Add to my calendar" puts a follow-up, callback or meeting. */
  calendar: 'off' | 'google' | 'outlook';
  /** The rep's standing instructions for tailoring a pitch with Claude. */
  tailorRules: string;
  /** Tailor the pitch by itself for each lead as it comes up (needs an API key). */
  tailorAuto: boolean;
  /** The pitch script panel is showing. */
  pitchOpen: boolean;
  /** Text size in the pitch panel, in pixels. */
  pitchFontSize: number;
  /** The pitch panel takes a big part of the window, for reading from a distance. */
  pitchWide: boolean;
  /** The first-run tour was taken or dismissed. */
  tourDone: boolean;
  /** Hide the advanced tools and show only what a new rep needs. */
  simpleMode: boolean;
  /** Size of everything in the window, in percent. */
  textSize: number;
  /** Stronger colours and borders. */
  highContrast: boolean;
  /** Light or dark colours, or whatever Windows uses. */
  theme: Theme;
  /** A first No Answer calls the same number once more right away, before it is logged. */
  doubleDial: boolean;
  /** Open the Agenda when the app starts and callbacks are overdue. */
  agendaOnStart: boolean;
  /** Show today's recap when a calling session of some length finishes by itself. */
  recapOnDone: boolean;
  /** A lead that did not answer is tried again in the other half of the day, not minutes later. */
  retrySpread: boolean;
  /** Lower rows in the list, so more leads fit on the screen. */
  compactRows: boolean;
  /** Columns of the list the rep chose not to show. The data stays: this only hides it. */
  hiddenColumns: string[];
  /** Column choices made on import, by header row, so the same sheet layout is matched the same way next time. */
  importMaps: Record<string, string[]>;
  /** Ask why, in one click, when a lead is tagged Not Interested. */
  askReason: boolean;
  /** A folder of the rep's own (OneDrive, a network drive) that gets a copy of the daily backup. Empty: none. */
  backupFolder: string;
  /** A starred lead not called for this many days shows in the Agenda. 0 switches the reminder off. */
  starDays: number;
  /** The order the rep dragged the list columns into. Empty: the standard order. */
  columnOrder: string[];
  /** Column widths the rep set by dragging, in pixels. */
  columnWidths: Record<string, number>;
}

/** The reasons offered when a lead says no, with the keys 1 to 5. Key 6 is a reason the rep types. */
export const NO_REASONS = ['No budget', 'No need', 'Bad timing', 'Not the right person', 'Unknown Reason'] as const;
/** The longest reason a rep can type in their own words. The box, the call record and the database all keep this many characters. */
export const REASON_MAX = 80;

/** The columns of the list that can be hidden, in the order they show. */
export const LIST_COLUMNS = ['timezone', 'industry', 'country', 'company', 'title', 'name', 'mobile', 'work', 'email', 'notes'] as const;
export type ListColumn = (typeof LIST_COLUMNS)[number];
export const LIST_COLUMN_LABELS: Record<ListColumn, string> = {
  timezone: 'Timezone', industry: 'Industry', country: 'Country', company: 'Company', title: 'Job Title', name: 'Name', mobile: 'Mobile', work: 'Work Number', email: 'Email', notes: 'Notes',
};

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
/** A session with at least this many calls ends with the recap. */
export const RECAP_MIN_CALLS = 5;

export const TEXT_SIZES = [90, 100, 110, 125, 150] as const;

export const DEFAULT_SETTINGS: Settings = {
  dialMethod: 'tel',
  testMode: false,
  retryNoAnswer: true,
  maxAttempts: 5,
  extraStatuses: false,
  dialDelaySec: 0,
  defaultCountry: '',
  skipDuplicates: true,
  repName: '',
  setupDismissed: false,
  hangupHotkey: 'Ctrl+Shift+F',
  hangupFocusLinkus: false,
  hangupOnTag: false,
  callingHours: false,
  callFrom: '09:00',
  callTo: '17:00',
  skipWeekends: true,
  sheetAutoSend: true,
  smartOrder: false,
  sheetAutoPullMin: 5,
  quickNotes: ['Gatekeeper', 'Call after lunch', 'Asked for email', 'On holiday', 'Not the right person', 'Call next week'],
  goalCalls: 0,
  goalPitches: 0,
  mobileFirst: true,
  goalWeekCalls: 0,
  goalWeekPitches: 0,
  workFallback: false,
  calendar: 'off',
  tailorRules: '',
  tailorAuto: false,
  pitchOpen: false,
  pitchFontSize: 17,
  pitchWide: false,
  tourDone: false,
  simpleMode: false,
  textSize: 100,
  highContrast: false,
  theme: 'system',
  doubleDial: false,
  agendaOnStart: true,
  recapOnDone: true,
  retrySpread: true,
  compactRows: false,
  hiddenColumns: [],
  importMaps: {},
  askReason: true,
  backupFolder: '',
  starDays: 7,
  columnOrder: [],
  columnWidths: {},
};

/** Clamp and fill a settings object that came from storage or the UI. */
export function normalizeSettings(input: Partial<Settings> | null | undefined): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(input || {}) };
  const clamp = (n: unknown, lo: number, hi: number, dflt: number) => {
    const v = Math.round(Number(n));
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
  };
  return {
    dialMethod: (['tel', 'callto', 'sip', 'yeastar-api'] as const).includes(s.dialMethod) ? s.dialMethod : 'tel',
    testMode: !!s.testMode,
    retryNoAnswer: !!s.retryNoAnswer,
    maxAttempts: clamp(s.maxAttempts, 2, 5, 5),
    extraStatuses: !!s.extraStatuses,
    dialDelaySec: clamp(s.dialDelaySec, 0, 5, 0),
    defaultCountry: String(s.defaultCountry || '').trim(),
    skipDuplicates: !!s.skipDuplicates,
    repName: String(s.repName || '').trim(),
    setupDismissed: !!s.setupDismissed,
    hangupHotkey: String(s.hangupHotkey ?? '').trim() === '' ? '' : parseHotkey(s.hangupHotkey)?.label || DEFAULT_SETTINGS.hangupHotkey,
    hangupFocusLinkus: !!s.hangupFocusLinkus,
    hangupOnTag: !!s.hangupOnTag,
    callingHours: !!s.callingHours,
    callFrom: parseTime(s.callFrom) || DEFAULT_SETTINGS.callFrom,
    callTo: parseTime(s.callTo) || DEFAULT_SETTINGS.callTo,
    skipWeekends: !!s.skipWeekends,
    sheetAutoSend: s.sheetAutoSend !== false,
    smartOrder: !!s.smartOrder,
    sheetAutoPullMin: [0, 5, 15, 30, 60].includes(Number(s.sheetAutoPullMin)) ? Number(s.sheetAutoPullMin) : DEFAULT_SETTINGS.sheetAutoPullMin,
    quickNotes: (Array.isArray(s.quickNotes) ? s.quickNotes : DEFAULT_SETTINGS.quickNotes)
      .map((x) => String(x ?? '').trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 12),
    goalCalls: clamp(s.goalCalls, 0, 999, 0),
    goalPitches: clamp(s.goalPitches, 0, 999, 0),
    mobileFirst: s.mobileFirst !== false,
    goalWeekCalls: clamp(s.goalWeekCalls, 0, 9999, 0),
    goalWeekPitches: clamp(s.goalWeekPitches, 0, 9999, 0),
    workFallback: !!s.workFallback,
    calendar: (['off', 'google', 'outlook'] as const).includes(s.calendar) ? s.calendar : 'off',
    tailorRules: String(s.tailorRules || '').slice(0, 4000),
    tailorAuto: !!s.tailorAuto,
    pitchOpen: !!s.pitchOpen,
    pitchFontSize: clamp(s.pitchFontSize, 12, 36, 17),
    pitchWide: !!s.pitchWide,
    tourDone: !!s.tourDone,
    simpleMode: !!s.simpleMode,
    textSize: (TEXT_SIZES as readonly number[]).includes(Number(s.textSize)) ? Number(s.textSize) : 100,
    highContrast: !!s.highContrast,
    theme: (THEMES as readonly string[]).includes(s.theme) ? s.theme : 'system',
    doubleDial: !!s.doubleDial,
    agendaOnStart: !!s.agendaOnStart,
    recapOnDone: !!s.recapOnDone,
    retrySpread: !!s.retrySpread,
    compactRows: !!s.compactRows,
    importMaps: Object.fromEntries(
      Object.entries(s.importMaps && typeof s.importMaps === 'object' && !Array.isArray(s.importMaps) ? s.importMaps : {})
        .filter(([k, v]) => !!k && Array.isArray(v))
        .slice(-20)
        .map(([k, v]) => [String(k).slice(0, 600), (v as unknown[]).slice(0, 200).map(String)]),
    ),
    askReason: s.askReason !== false,
    backupFolder: typeof s.backupFolder === 'string' ? s.backupFolder.slice(0, 500) : '',
    starDays: Number.isFinite(Number(s.starDays)) ? Math.max(0, Math.min(90, Math.round(Number(s.starDays)))) : 7,
    columnOrder: Array.isArray(s.columnOrder) ? [...new Set(s.columnOrder.map(String))].filter((c) => (LIST_COLUMNS as readonly string[]).includes(c)) : [],
    columnWidths: Object.fromEntries(
      Object.entries(s.columnWidths && typeof s.columnWidths === 'object' && !Array.isArray(s.columnWidths) ? s.columnWidths : {})
        .filter(([k, v]) => (LIST_COLUMNS as readonly string[]).includes(k) && Number.isFinite(Number(v)))
        .map(([k, v]) => [k, Math.max(50, Math.min(600, Math.round(Number(v))))]),
    ),
    hiddenColumns: Array.isArray(s.hiddenColumns) ? [...new Set(s.hiddenColumns.map(String))].filter((c) => (LIST_COLUMNS as readonly string[]).includes(c)) : [],
  };
}

let uidCounter = 0;
export function uid(): string {
  uidCounter = (uidCounter + 1) % 1679616;
  return Date.now().toString(36) + uidCounter.toString(36).padStart(4, '0') + Math.random().toString(36).slice(2, 8);
}
