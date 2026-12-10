import { countryCode, normKey } from './countries';
import { cleanDial, cleanNumber, dialAfterEdit, looksPhone, sameNumber } from './phone';
import { parseStatus, statusDef } from './statuses';
import { HOLD_AFTER_CALLS, HOLD_MS, uid, type Lead } from './types';

export type FieldKey =
  | 'ignore'
  | 'name'
  | 'first'
  | 'last'
  | 'company'
  | 'title'
  | 'country'
  | 'timezone'
  | 'industry'
  | 'mobile'
  | 'work'
  | 'email'
  | 'linkedin'
  | 'callDate'
  | 'dialed'
  | 'status'
  | 'notes'
  | 'attempts'
  | 'retry'
  | 'lastCalled'
  | 'holdUntil'
  | 'nextCall'
  | 'minutes';

export const FIELDS: [FieldKey, string][] = [
  ['ignore', 'Ignore'],
  ['timezone', 'Timezone vs Skopje'],
  ['industry', 'Industry'],
  ['name', 'Name'],
  ['first', 'First name'],
  ['last', 'Last name'],
  ['company', 'Company'],
  ['title', 'Job Title'],
  ['country', 'Country'],
  ['mobile', 'Mobile'],
  ['work', 'Work Number'],
  ['email', 'Email'],
  ['linkedin', 'LinkedIn'],
  ['callDate', 'Call date (Call 1 to 5)'],
  ['dialed', 'Dialed Number'],
  ['status', 'Status'],
  ['notes', 'Notes'],
  ['attempts', 'Calls'],
  ['retry', 'Retry Pending'],
  ['lastCalled', 'Last Called'],
  ['holdUntil', 'On Hold Until'],
  ['nextCall', 'Next Call'],
  ['minutes', 'Time on Calls (min)'],
];

/** The header names each field is known by (lower case, as `normKey` gives them). */
export const FIELD_ALIASES: Record<Exclude<FieldKey, 'ignore'>, string[]> = {
  name: ['name', 'full name', 'fullname', 'contact', 'contact name', 'lead', 'lead name', 'person', 'ime', 'ime i prezime'],
  first: ['first name', 'firstname', 'first', 'given name', 'forename'],
  last: ['last name', 'lastname', 'surname', 'family name', 'last', 'prezime'],
  company: ['company', 'company name', 'organisation', 'organization', 'account', 'account name', 'business', 'firm', 'employer'],
  title: ['job title', 'title', 'position', 'role', 'designation', 'job', 'job position'],
  country: ['country', 'country name', 'nation', 'country region', 'country code'],
  timezone: ['timezone vs skopje', 'timezone', 'time zone', 'tz', 'time difference', 'timezone difference', 'time zone vs skopje'],
  industry: ['industry', 'sector', 'vertical', 'branch'],
  mobile: [
    'mobile', 'mobile number', 'mobile phone', 'phone', 'phone number', 'cell', 'cell phone', 'cellphone', 'telephone', 'tel',
    'number', 'contact number', 'whatsapp', 'mob', 'gsm', 'direct phone', 'phone mobile', 'mobile no', 'phone no',
  ],
  work: ['work number', 'work phone', 'work', 'office phone', 'office number', 'office', 'landline', 'direct line', 'company phone', 'work no'],
  email: ['email', 'e mail', 'email address', 'mail', 'work email'],
  linkedin: ['linkedin', 'linked in', 'linkedin url', 'linkedin profile', 'linkedin link'],
  callDate: ['call date', 'call dates'],
  dialed: ['dialed number', 'dialled number'],
  status: ['status', 'outcome', 'result', 'call status', 'call result', 'status comment'],
  notes: ['notes', 'note', 'comments', 'comment', 'remarks'],
  attempts: ['calls', 'attempts', 'attempt', 'call attempts'],
  retry: ['retry pending', 'retry'],
  lastCalled: ['last called'],
  holdUntil: ['on hold until', 'hold until'],
  nextCall: ['next call', 'callback at', 'call back at', 'callback time'],
  minutes: ['time on calls min', 'time on calls'],
};
const ALIAS_INDEX = new Map<string, FieldKey>();
for (const [f, list] of Object.entries(FIELD_ALIASES)) for (const a of list) ALIAS_INDEX.set(a, f as FieldKey);

/** Tab if present, else ";" when there are more ";" than ",", else ",". */
export function detectDelimiter(text: string): string {
  const firstLine = text.split('\n').find((x) => x.trim()) || '';
  const count = (ch: string) => firstLine.split(ch).length - 1;
  return count('\t') ? '\t' : count(';') > count(',') ? ';' : count(',') ? ',' : '\t';
}

/** Parse pasted or file text (CSV, TSV, ";" separated) into trimmed rows, dropping empty rows. */
export function parseDelimited(input: unknown): string[][] {
  const text = String(input ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const delim = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') inQ = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
}

export interface MappingGuess {
  hasHeader: boolean;
  map: FieldKey[];
}

/** Column choices the rep made before, by the header row they were made for. */
export type ImportMaps = Record<string, string[]>;
const IMPORT_MAPS_MAX = 20;

/** What tells one sheet layout from another: its header cells, in order. Empty when there are fewer than two. */
export function headerKey(row: string[]): string {
  const cells = (row || []).map((c) => normKey(String(c ?? '')));
  return cells.filter(Boolean).length >= 2 ? cells.join('|').slice(0, 600) : '';
}

/** The column choices remembered for a sheet with this header row, or null. */
export function recallMapping(maps: ImportMaps | undefined, row: string[]): FieldKey[] | null {
  const saved = maps?.[headerKey(row)];
  if (!saved || saved.length !== row.length) return null;
  const known = new Set(FIELDS.map((f) => f[0]));
  return saved.every((f) => known.has(f as FieldKey)) ? (saved as FieldKey[]) : null;
}

/** Remember the column choices for this header row. The oldest layout goes when there are too many. */
export function rememberMapping(maps: ImportMaps | undefined, row: string[], map: FieldKey[]): ImportMaps {
  const key = headerKey(row);
  if (!key || map.length !== row.length) return maps || {};
  const next: ImportMaps = { ...(maps || {}) };
  delete next[key];
  next[key] = [...map];
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - IMPORT_MAPS_MAX))) delete next[k];
  return next;
}

const isEmailLike = (x: string) => /^\S+@\S+\.\S+$/.test(x.trim());

/** A job title from a list: a cell that is only a phone number or an email address is not one, and is left empty. */
export function cleanTitle(v: string | undefined): string {
  const t = (v || '').trim();
  return looksPhone(t) || isEmailLike(t) ? '' : t;
}

/** Guess what each column holds, from a header row when there is one, otherwise from the values. */
export function guessMapping(rows: string[][]): MappingGuess {
  const first = rows[0] || [];
  const ncol = rows.reduce((m, r) => Math.max(m, r.length), 0);
  // "Call 1", "Call 2"... are all call dates: several columns may hold that field.
  const headerHits = first.map((c) => ALIAS_INDEX.get(normKey(c)) || (/^call \d+$/.test(normKey(c)) ? ('callDate' as FieldKey) : null));
  const hasHeader = headerHits.some(Boolean) && !first.some(looksPhone);
  const map: FieldKey[] = new Array(ncol).fill('ignore');
  if (hasHeader) {
    headerHits.forEach((f, i) => { if (f && (f === 'callDate' || !map.includes(f))) map[i] = f; });
    return { hasHeader, map };
  }
  // No header: guess from the values (first 30 rows).
  const sample = rows.slice(0, 30);
  const share = (i: number, test: (v: string) => boolean) => {
    const v = sample.map((r) => r[i]).filter((x) => x);
    return v.length ? v.filter(test).length / v.length : 0;
  };
  for (let i = 0; i < ncol; i++) {
    if (!map.includes('mobile') && share(i, looksPhone) > 0.6) map[i] = 'mobile';
    else if (!map.includes('work') && share(i, looksPhone) > 0.6) map[i] = 'work'; // a second phone column
    else if (!map.includes('email') && share(i, isEmailLike) > 0.6) map[i] = 'email';
    else if (!map.includes('linkedin') && share(i, (x) => /linkedin\.com/i.test(x)) > 0.6) map[i] = 'linkedin';
    else if (!map.includes('country') && share(i, (x) => !!countryCode(x) && !looksPhone(x)) > 0.6) map[i] = 'country';
    else if (!map.includes('status') && share(i, (x) => !!parseStatus(x)) > 0.6) map[i] = 'status';
  }
  const order: FieldKey[] = ['name', 'company', 'title', 'notes'];
  for (let i = 0; i < ncol; i++) {
    if (map[i] !== 'ignore') continue;
    // A third phone column, a second email or LinkedIn column is not a name, company, job title or note:
    // it stays "Ignore" for the rep to set, so it never shows (or goes to Claude) as the job title.
    if (share(i, looksPhone) > 0.6 || share(i, isEmailLike) > 0.6 || share(i, (x) => /linkedin\.com/i.test(x)) > 0.6) continue;
    const f = order.find((o) => !map.includes(o));
    if (f) map[i] = f;
  }
  return { hasHeader, map };
}

/**
 * How to read a sheet that is read without the rep looking (the automatic Google Sheets check, sending results):
 * the column choices the rep made at import for this header row, else the guess. A remembered choice without any
 * number column is not used, since nothing could be imported with it.
 */
export function sheetMapping(maps: ImportMaps | undefined, rows: string[][]): MappingGuess {
  const saved = rows.length ? recallMapping(maps, rows[0]) : null;
  if (saved && (saved.includes('mobile') || saved.includes('work') || saved.includes('dialed'))) return { hasHeader: true, map: saved };
  // A header that gained or lost a column no longer matches what was remembered: that sheet is guessed again.
  return guessMapping(rows);
}

export interface LeadFields {
  name?: string;
  company?: string;
  title?: string;
  country?: string;
  timezone?: string;
  industry?: string;
  mobile?: string;
  work?: string;
  email?: string;
  linkedin?: string;
  /** One or more call dates, separated by spaces (the CRM's Call 1 to Call 5 cells). */
  callDate?: string;
  /** The cleaned number from an earlier export. Used when the raw number alone has no country code. */
  dialed?: string;
  status?: string;
  notes?: string;
  attempts?: string;
  retry?: string;
  lastCalled?: string;
  holdUntil?: string;
  nextCall?: string;
  minutes?: string;
}

/** Reads "2026-12-02 14:30" and the CRM's "12/2/2026" (month/day/year), with or without a time. */
export function parseStamp(text: string | undefined): number | null {
  const s = String(text || '').trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/);
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?/);
  const [y, mo, d, h, mi] = iso ? [+iso[1], +iso[2], +iso[3], +(iso[4] || 0), +(iso[5] || 0)] : us ? [+us[3], +us[1], +us[2], +(us[4] || 0), +(us[5] || 0)] : [0, 0, 0, 0, 0];
  if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const t = new Date(y, mo - 1, d, h, mi).getTime();
  return Number.isFinite(t) ? t : null;
}

/** Every date in a run of text such as "12/1/2026 12/2/2026", oldest first. */
function parseCallDates(text: string | undefined): number[] {
  const out: number[] = [];
  for (const m of String(text || '').matchAll(/\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4}/g)) {
    const t = parseStamp(m[0]);
    if (t != null) out.push(t);
  }
  return out.sort((a, b) => a - b);
}

/** Build a lead from loose text fields (import, paste, Add lead row). */
export function makeLead(f: LeadFields, listId: string, position: number, defaultCountry = ''): Lead {
  // A dialer export of a lead that was switched to its work number (its mobile was wrong, or did not answer):
  // the Dialed Number is the work number, so the lead keeps calling the work number, not the mobile.
  const dialedNum = /\d/.test(f.mobile || '') && /\d/.test(f.work || '') && /\d/.test(f.dialed || '') ? cleanNumber(f.dialed, f.country, defaultCountry).number : '';
  const onWork =
    !!dialedNum &&
    sameNumber(dialedNum, cleanNumber(f.work, f.country, defaultCountry).number) &&
    !sameNumber(dialedNum, cleanNumber(f.mobile, f.country, defaultCountry).number);
  let { number, warning } = cleanDial(f.mobile, f.work, f.country, defaultCountry, onWork);
  if (!number.startsWith('+') && /^\s*\+/.test(f.dialed || '')) ({ number, warning } = cleanNumber(f.dialed));
  const status = parseStatus(f.status) || 'Queued';
  // A dialer export says whether a retry is pending. A CRM sheet does not: there, a lead that did not answer is
  // simply still to be called.
  const wantsRetry = f.retry === undefined ? true : /^(yes|true|1|y)$/i.test(String(f.retry || '').trim());
  const minutes = parseFloat(String(f.minutes || '').replace(',', '.'));
  const priorCalls = parseCallDates(f.callDate);
  const attempts = Math.max(0, parseInt(String(f.attempts || ''), 10) || 0) || priorCalls.length;
  const lastCalledAt = parseStamp(f.lastCalled) ?? priorCalls.at(-1) ?? null;
  const retryable = !!statusDef(status)?.retryable;
  // Five calls without a pitch already in the CRM: the two-week rest applies from the last of them.
  const restUntil =
    f.holdUntil === undefined && retryable && attempts > 0 && attempts % HOLD_AFTER_CALLS === 0 && lastCalledAt && lastCalledAt + HOLD_MS > Date.now()
      ? lastCalledAt + HOLD_MS
      : null;
  return {
    id: uid(),
    listId,
    position,
    name: (f.name || '').trim(),
    company: (f.company || '').trim(),
    title: cleanTitle(f.title),
    country: (f.country || '').trim(),
    timezone: (f.timezone || '').trim(),
    industry: (f.industry || '').trim(),
    mobileRaw: (f.mobile || '').trim(),
    workRaw: (f.work || '').trim(),
    email: (f.email || '').trim(),
    linkedin: (f.linkedin || '').trim(),
    priorCalls,
    number,
    numberWarning: warning,
    ...(onWork ? { dialWork: true } : {}),
    status,
    prevStatus: null,
    // Only a retryable status (No Answer) can be waiting for a retry.
    pendingRetry: wantsRetry && retryable && restUntil == null,
    // The number of calls: the Calls column when there is one, otherwise the number of call dates.
    attempts,
    notes: (f.notes || '').trim(),
    lastCalledAt,
    holdUntil: status === 'Queued' ? null : parseStamp(f.holdUntil) ?? restUntil,
    callbackAt: statusDef(status)?.schedules ? parseStamp(f.nextCall) : null,
    totalCallSeconds: Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60) : 0,
    createdAt: Date.now(),
  };
}

export interface BuildOptions {
  listId: string;
  hasHeader: boolean;
  map: FieldKey[];
  skipDuplicates: boolean;
  /** Cleaned numbers already in the list. */
  existingNumbers: Iterable<string>;
  /** Position for the first new lead. */
  startPosition: number;
  defaultCountry?: string;
  /** How many more leads the list can take. Rows beyond that are left out. */
  room?: number;
  /**
   * The leads already in the list. When given (and skipDuplicates is on), a row whose number is already in the list
   * updates that lead's details instead of being skipped.
   */
  existingLeads?: Lead[];
  /** Numbers on the do-not-call list. New leads with one of these are left out. */
  blocked?: Set<string>;
  /** Leave out new leads whose number looks wrong (too short, too long, no country code). */
  skipWarned?: boolean;
}

export interface BuildResult {
  leads: Lead[];
  added: number;
  duplicates: number;
  noNumber: number;
  /** Rows left out because the list is full. */
  overLimit: number;
  /** Leads already in the list whose details changed. Save these. */
  updates: Lead[];
  updated: number;
  /** Rows that matched a lead already in the list and had nothing new. */
  unchanged: number;
  /** New leads left out because their number is on the do-not-call list. */
  blocked: number;
  /** New leads whose number looks wrong. Added anyway, unless skipWarned is on: then they are in leftOut. */
  warned: number;
  leftOut: number;
  /** A few of those, to show the rep. */
  problems: { name: string; number: string; warning: string }[];
}

const DETAIL_KEYS = ['timezone', 'industry', 'country', 'company', 'title', 'name', 'email', 'linkedin', 'mobileRaw', 'workRaw'] as const;

/**
 * Bring a lead that is already in the list up to date with a row from a new import.
 * Only details are taken over (and only non-empty ones): the status, calls, hold and history stay as they are,
 * except that a Wrong Number lead with a new number is queued again.
 * A note from the import is added when the lead does not have it yet. Returns null when nothing changed.
 * `blocked`: numbers on the do-not-call list. A Wrong Number lead is not brought back on one of them.
 */
export function mergeDetails(existing: Lead, incoming: Lead, defaultCountry = '', blocked?: Set<string>): Lead | null {
  const next: Lead = { ...existing };
  let changed = false;
  for (const k of DETAIL_KEYS) {
    if (incoming[k] && incoming[k] !== existing[k]) {
      next[k] = incoming[k];
      changed = true;
    }
  }
  // The sheet's notes are taken as they are when they already hold the lead's notes (a teammate added to the cell the
  // dialer wrote). Otherwise they are added at the end, so nothing typed on either side is lost.
  const inc = incoming.notes, cur = existing.notes;
  if (inc && inc !== cur && !cur.includes(inc)) {
    next.notes = !cur || inc.includes(cur) ? inc : cur + ' | ' + inc;
    changed = true;
  }
  if (!changed) return null;
  // Numbers are compared cleaned: the same number written another way is not a new number.
  const dial = dialAfterEdit(existing, next, defaultCountry, blocked ? (n) => blocked.has(n) : undefined);
  if (dial.number && (dial.number.startsWith('+') || !existing.number.startsWith('+'))) {
    next.number = dial.number;
    next.numberWarning = dial.warning;
    if (dial.dialWork) next.dialWork = true;
    else if (next.dialWork) next.dialWork = false;
  }
  // A mobile that was never called is dialed now: it arrived for someone who only had a work number, or it replaced a
  // mobile the lead had moved away from (it was wrong, or not answered). An unanswered lead is Queued again, with a
  // fresh round of calls. With "mobiles first" it then goes ahead of the work-only leads.
  const freshMobile =
    dial.source === 'mobile' && next.number !== existing.number && (!/\d/.test(existing.mobileRaw) || (!!existing.dialWork && dial.mobileChanged));
  if (freshMobile && (statusDef(existing.status)?.retryable || existing.status === 'Queued')) {
    next.status = 'Queued';
    next.pendingRetry = false;
    next.holdUntil = null;
    next.roundStart = existing.attempts || 0;
  }
  // A lead that was removed as Wrong Number gets a fresh start when the CRM brings a new number for it.
  if (next.number !== existing.number && existing.status === 'Wrong Number' && !sameNumber(next.number, existing.number)) {
    next.status = 'Queued';
    next.pendingRetry = false;
    next.holdUntil = null;
    next.roundStart = existing.attempts || 0;
  }
  return next;
}

/** Words of a name, for telling "the same person" from "a colleague on the same switchboard number". */
const nameWords = (name: string): string[] => normKey(name).split(' ').filter(Boolean);

/**
 * Two names can be the same person when one is missing, or when every word of the shorter name is in the longer one
 * ("Elena Petrova" and "Elena Petrova-Georgieva"). Sharing just a first name is not enough.
 */
function namesCompatible(a: string, b: string): boolean {
  const wa = nameWords(a);
  const wb = nameWords(b);
  if (!wa.length || !wb.length) return true;
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  return short.every((w) => long.includes(w));
}

/**
 * Finds the lead a new row belongs to. Tried in this order:
 *   1. the same Name, Company and Country (so a changed number still finds the person)
 *   2. the same Email
 *   3. the same Mobile
 *   4. the same Work Number
 * A mobile is personal, so it always counts. An email or work number can be shared (info@..., a switchboard),
 * so those only count when the names do not clearly belong to different people.
 */
export class LeadIndex {
  private byPerson = new Map<string, Lead>();
  private byEmail = new Map<string, Lead[]>();
  private byMobile = new Map<string, Lead>();
  private byWork = new Map<string, Lead[]>();

  constructor(private defaultCountry: string) {}

  private personKey(l: Lead): string {
    const name = normKey(l.name);
    return name ? `${name}|${normKey(l.company)}|${countryCode(l.country) || normKey(l.country)}` : '';
  }
  private mobile(l: Lead): string {
    return /\d/.test(l.mobileRaw) ? cleanNumber(l.mobileRaw, l.country, this.defaultCountry).number : '';
  }
  private work(l: Lead): string {
    return /\d/.test(l.workRaw) ? cleanNumber(l.workRaw, l.country, this.defaultCountry).number : '';
  }

  add(l: Lead): void {
    const pk = this.personKey(l);
    if (pk && !this.byPerson.has(pk)) this.byPerson.set(pk, l);
    const email = l.email.trim().toLowerCase();
    if (email) this.byEmail.set(email, [...(this.byEmail.get(email) || []), l]);
    const mobile = this.mobile(l);
    if (mobile && !this.byMobile.has(mobile)) this.byMobile.set(mobile, l);
    // A lead without a mobile is dialed on its work number, which is in l.number.
    const work = this.work(l) || (mobile ? '' : l.number);
    if (work) this.byWork.set(work, [...(this.byWork.get(work) || []), l]);
  }

  find(l: Lead): Lead | undefined {
    const pk = this.personKey(l);
    const person = pk ? this.byPerson.get(pk) : undefined;
    if (person) return person;
    const email = l.email.trim().toLowerCase();
    const sameEmail = email ? (this.byEmail.get(email) || []).find((e) => namesCompatible(e.name, l.name)) : undefined;
    if (sameEmail) return sameEmail;
    const mobile = this.mobile(l);
    const sameMobile = mobile ? this.byMobile.get(mobile) : undefined;
    if (sameMobile) return sameMobile;
    const work = this.work(l) || (mobile ? '' : l.number);
    return work ? (this.byWork.get(work) || []).find((e) => namesCompatible(e.name, l.name)) : undefined;
  }
}

/** Turn parsed rows into leads using the chosen column mapping. */
export function buildLeads(rows: string[][], o: BuildOptions): BuildResult {
  const data = o.hasHeader ? rows.slice(1) : rows;
  // Numbers already in the list, for callers that only know the numbers.
  const knownNumbers = new Set<string>(o.existingLeads ? [] : [...o.existingNumbers].filter(Boolean));
  const index = new LeadIndex(o.defaultCountry || '');
  const existingIds = new Set<string>();
  if (o.skipDuplicates) {
    for (const e of o.existingLeads || []) {
      index.add(e);
      existingIds.add(e.id);
    }
  }
  const updatedById = new Map<string, Lead>();
  const seenExisting = new Set<string>();
  let unchanged = 0;
  const leads: Lead[] = [];
  let duplicates = 0;
  let noNumber = 0;
  let overLimit = 0;
  let blocked = 0;
  let warned = 0;
  let leftOut = 0;
  const problems: BuildResult['problems'] = [];
  const room = o.room ?? Infinity;
  let pos = o.startPosition;
  for (const r of data) {
    const f: Record<string, string> = {};
    o.map.forEach((m, i) => {
      const v = r[i];
      if (m !== 'ignore' && v != null && v !== '') f[m] = f[m] ? f[m] + ' ' + v : v;
    });
    if (!f.name && (f.first || f.last)) f.name = [f.first, f.last].filter(Boolean).join(' ');
    if (!f.mobile && !f.work && f.dialed) f.mobile = f.dialed;
    if (!f.mobile && !f.work) { noNumber++; continue; }
    const l = makeLead(f, o.listId, pos, o.defaultCountry);
    if (!l.number) { noNumber++; continue; }
    if (o.skipDuplicates) {
      const match = index.find(l);
      if (match && existingIds.has(match.id)) {
        // Already in the list: bring its details up to date. A second row for the same lead is a duplicate.
        if (seenExisting.has(match.id)) { duplicates++; continue; }
        seenExisting.add(match.id);
        const merged = mergeDetails(match, l, o.defaultCountry, o.blocked);
        if (merged) updatedById.set(match.id, merged);
        else unchanged++;
        continue;
      }
      if (match || knownNumbers.has(l.number)) { duplicates++; continue; } // same person twice in this import
    }
    if (o.blocked?.has(l.number)) { blocked++; continue; }
    if (l.numberWarning) {
      if (problems.length < 5) problems.push({ name: l.name, number: l.number, warning: l.numberWarning });
      if (o.skipWarned) { leftOut++; continue; }
      warned++;
    }
    if (leads.length >= room) { overLimit++; continue; }
    if (o.skipDuplicates) index.add(l);
    leads.push(l);
    pos++;
  }
  const updates = [...updatedById.values()];
  return { leads, added: leads.length, duplicates, noNumber, overLimit, updates, updated: updates.length, unchanged, blocked, warned, leftOut, problems };
}

/** "Added 4 leads, skipped 1 duplicate, 1 without a number." */
export function importSummary(
  r: Pick<BuildResult, 'added' | 'duplicates' | 'noNumber'> & { overLimit?: number; updated?: number; unchanged?: number; blocked?: number; elsewhere?: number; leftOut?: number },
): string {
  return (
    `Added ${r.added} lead${r.added === 1 ? '' : 's'}` +
    (r.updated ? `, updated ${r.updated} already in the list` : '') +
    (r.unchanged ? `, ${r.unchanged} already up to date` : '') +
    (r.duplicates ? `, skipped ${r.duplicates} duplicate${r.duplicates === 1 ? '' : 's'}` : '') +
    (r.noNumber ? `, ${r.noNumber} without a number` : '') +
    (r.blocked ? `, ${r.blocked} on the do-not-call list` : '') +
    (r.leftOut ? `, ${r.leftOut} left out because the number looks wrong` : '') +
    (r.elsewhere ? `, ${r.elsewhere} already in another list` : '') +
    '.' +
    (r.overLimit ? ` ${r.overLimit} left out: a list holds up to 9,999 leads. Put the rest in a new list.` : '')
  );
}

export const SAMPLE_ROWS: string[][] = [
  ['Elena Petrova', 'Balkan Freight Group', 'Head of Procurement', 'Bulgaria', '+359 88 412 7730'],
  ['Marko Jovanovski', 'Vardar Logistics', 'Operations Director', 'North Macedonia', '070 123 456'],
  ['Ana Kovač', 'Adria Cargo d.o.o.', 'Purchasing Manager', 'Croatia', '091 555 0101'],
  ['Stefan Nikolić', 'Danube Trade', 'CEO', 'Serbia', '(064) 555-0199'],
  ['Ioana Popescu', 'Carpathia Supply', 'Supply Chain Lead', 'Romania', '0040 722 555 010'],
  ['Nikos Papadakis', 'Aegean Shipping', 'Fleet Manager', 'Greece', '69 4555 0123'],
];
