import { normKey } from './countries';
import { callDates, fmtCrmDate, groupRecords } from './exporter';
import { FIELD_ALIASES, guessMapping, LeadIndex, makeLead, type FieldKey } from './importer';
import { settledStatus, statusDef, STATUSES } from './statuses';
import type { CallRecord, Lead } from './types';

/** What the connection script returns for "read". */
export interface SheetRead {
  /** Every row of the tab as shown in the sheet, the header first. */
  rows: string[][];
  name: string;
  tab: string;
  version: number;
  /** Background color of each row (taken from column A), as '#rrggbb'. Only from script version 2 on. */
  bg?: string[];
}

/** One cell: column number (1 = A) and its text. */
export interface CellValue {
  col: number;
  value: string;
}

/** Cells to write into one row, and what must still be in that row for the write to go ahead. */
export interface RowUpdate {
  /** Sheet row number (1 = the header row). */
  row: number;
  expect: CellValue[];
  set: CellValue[];
  /** Paint the row: '#rrggbb', or 'none' to take the color away. Needs script version 2. */
  color?: string;
}

/** The row color in the sheet for each result. A status that is not here leaves the row as it is. */
export const SHEET_COLORS: Record<string, string> = {
  'Not Interested': '#ea4335', // red
  'Wrong Number': '#999999', // grey
  Pitched: '#34a853', // green
  'Meeting Booked': '#4285f4', // blue
  Callback: '#fbbc04', // yellow
  'No Answer': '#ff9900', // orange
  Voicemail: '#a479e2', // purple
};
/** The lighter colors of 1.21.0: still known as the dialer's own, so they are replaced or taken away like the current ones. */
const OLD_COLORS = ['#f4cccc', '#d9d9d9', '#d9ead3', '#b6d7a8', '#fff2cc', '#fce5cd', '#d9d2e9'];
const OUR_COLORS = new Set([...Object.values(SHEET_COLORS), ...OLD_COLORS]);
const normColor = (c: string | undefined) => String(c || '').trim().toLowerCase();

export interface SheetWriteResult {
  written: number;
  /** Rows that had changed in the sheet since they were read, so nothing was written to them. */
  skipped: number[];
}

/** Only a Google Apps Script web app address is accepted. */
export const isScriptUrl = (url: unknown): url is string =>
  typeof url === 'string' && /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/.test(url.trim());

/** True when Google answered with its sign-in page: the deployment is not open to "Anyone". */
function isSignInPage(body: string, url: string): boolean {
  return /^https:\/\/accounts\.google\.com\//i.test(url) || /ServiceLogin|accounts\.google\.com\/(v\d\/)?signin|<title>[^<]*sign[ -]?in/i.test(body);
}

/** The readable text of an HTML page (Google's error page names what went wrong), cut short. */
export function pageText(body: string, max = 200): string {
  const text = body
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? text.slice(0, max - 3).trimEnd() + '...' : text;
}

const SIGN_IN = 'Google asked to sign in instead of answering. In the script, use Deploy > Manage deployments and set "Who has access" to Anyone.';

/** What to tell the rep when Google answers with something that is not the script's answer. */
export function explainNonJson(body: string, url = ''): string {
  if (isSignInPage(body, url)) return SIGN_IN;
  const why = pageText(body);
  return why
    ? `The script in the Google Sheet stopped with an error: ${why.replace(/[.\s]+$/, '')}. Try again in a minute.`
    : 'Google Sheets sent an answer the dialer could not read. Try again in a minute.';
}

/** What to tell the rep when Google answers with an error status. */
export function explainHttpError(status: number, body: string, url = ''): string {
  if (status === 401 || status === 403 || isSignInPage(body, url)) return SIGN_IN;
  if (status === 404) return 'Google could not find the script at this Web app URL. Check the Web app URL in Settings > Connections > Google Sheet > Set up. If the deployment was deleted, deploy the script again and paste the new URL.';
  const why = pageText(body);
  return `Google Sheets had a problem (error ${status})${why ? ': ' + why.replace(/[.\s]+$/, '') : ''}. Try again in a minute.`;
}

/** Where the columns the dialer writes are in this sheet (0-based, -1 when the sheet does not have one). */
export interface ResultColumns {
  status: number;
  nextCall: number;
  notes: number;
  calls: number[];
}

export function resultColumns(header: string[]): ResultColumns {
  const keys = header.map((h) => normKey(h));
  // The usual names first (the leftmost such column), then any other name the import knows for that field.
  const find = (names: string[], more: string[] = []) => {
    const i = keys.findIndex((k) => names.includes(k));
    return i >= 0 ? i : keys.findIndex((k) => more.includes(k));
  };
  const calls: { n: number; i: number }[] = [];
  keys.forEach((k, i) => {
    const m = k.match(/^call (\d+)$/);
    if (m) calls.push({ n: +m[1], i });
  });
  return {
    status: find(['status comment', 'status', 'call status', 'outcome', 'result'], FIELD_ALIASES.status),
    nextCall: find(['next call', 'callback at', 'call back at'], FIELD_ALIASES.nextCall),
    notes: find(FIELD_ALIASES.notes),
    calls: calls.sort((a, b) => a.n - b.n).map((c) => c.i),
  };
}

const KNOWN = ['Queued', ...STATUSES.map((s) => s.key)].sort((a, b) => b.length - a.length);

/**
 * Put the lead's result into the "Status / comment" cell without losing a comment someone typed there.
 *   ""                     -> "Pitched"
 *   "No Answer"            -> "Pitched"
 *   "No Answer - try CEO"  -> "Pitched - try CEO"
 *   "Warm lead"            -> "Pitched - Warm lead"
 */
export function mergeStatusComment(existing: string, status: string): string {
  const e = existing.trim();
  if (!e) return status;
  const lower = e.toLowerCase();
  for (const k of KNOWN) {
    if (lower === k.toLowerCase()) return status;
    if (lower.startsWith(k.toLowerCase())) {
      const rest = e.slice(k.length);
      if (/^\s*[-:,;/|]/.test(rest)) return status + rest;
    }
  }
  return `${status} - ${e}`;
}

/** Text that Google Sheets would read as a formula is written as plain text instead. */
const plain = (v: string): string => (/^[=+\-@]/.test(v) ? "'" + v : v);

export interface PushPlan {
  updates: RowUpdate[];
  /** Leads found in the sheet. */
  matched: number;
  /** Leads with results that are not in the sheet. */
  unmatched: Lead[];
  /** Result columns the sheet does not have, by their usual name. */
  missingColumns: string[];
}

/** The columns that tell one person from another. The write goes ahead only while these cells are unchanged. */
const IDENTITY: FieldKey[] = ['name', 'first', 'last', 'mobile', 'work', 'email'];

/**
 * Work out which cells to write so the sheet shows the dialer's results.
 * Each lead is found in the sheet the same way a repeat import finds it (name with company and country, then
 * email, mobile, work number). Only cells that differ are written, and nothing is written for a lead that has
 * not been called. `only` limits the plan to some leads (sending one result right after it is tapped).
 * `columns` is what each column holds: the rep's choices from the import (see `sheetMapping`), else the guess.
 */
export function planPush(
  rows: string[][], leads: Lead[], records: CallRecord[], defaultCountry = '', only?: Set<string>, bg?: string[] | null, columns?: FieldKey[] | null,
): PushPlan {
  const header = rows[0] || [];
  const cols = resultColumns(header);
  const missingColumns = [cols.status < 0 && 'Status / comment', cols.nextCall < 0 && 'Next Call', !cols.calls.length && 'Call 1 to Call 5']
    .filter(Boolean) as string[];
  const map = columns || guessMapping(rows).map;
  // Every column that identifies the lead is checked before writing: name (or first and last name), mobile, work
  // number and email. The company only when the sheet has no name column at all.
  const idCols = map.flatMap((m, i) => (IDENTITY.includes(m) ? [i] : []));
  if (!map.some((m) => m === 'name' || m === 'first' || m === 'last')) map.forEach((m, i) => { if (m === 'company') idCols.push(i); });
  idCols.sort((a, b) => a - b);

  const index = new LeadIndex(defaultCountry);
  const wanted = leads.filter((l) => (!only || only.has(l.id)) && l.status !== 'Calling');
  for (const l of leads) index.add(l);
  const want = new Set(wanted.map((l) => l.id));
  const byLead = groupRecords(records);
  const found = new Set<string>();
  const updates: RowUpdate[] = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const f: Record<string, string> = {};
    map.forEach((m: FieldKey, i) => {
      const v = (row[i] || '').trim();
      if (m !== 'ignore' && m !== 'callDate' && v) f[m] = f[m] ? f[m] + ' ' + v : v;
    });
    if (!f.name && (f.first || f.last)) f.name = [f.first, f.last].filter(Boolean).join(' ');
    if (!f.name && !f.mobile && !f.work && !f.email) continue;
    const lead = index.find(makeLead(f, '', 0, defaultCountry));
    if (!lead || !want.has(lead.id) || found.has(lead.id)) continue;
    // The row must still hold this lead when the write arrives. A row with nothing to check could be anyone's
    // after a teammate sorts the sheet, so nothing is written to it: the lead is reported as not in the sheet.
    const expect = idCols.map((c) => ({ col: c + 1, value: (row[c] || '').trim() }));
    if (!expect.some((x) => x.value)) continue;
    found.add(lead.id);

    const worked = (lead.attempts || 0) > 0 || settledStatus(lead) !== 'Queued';
    if (!worked) continue; // nothing to report yet
    const set: CellValue[] = [];
    // Cells a teammate may type in (Status / comment, Notes): the new text is built from what this copy of the sheet
    // says, so the write only goes ahead if the cell still says that. Otherwise the row is skipped and read again.
    const guard: CellValue[] = [];
    const put = (col: number, value: string, typed = false) => {
      if (col < 0 || (row[col] || '').trim() === value.trim()) return;
      set.push({ col: col + 1, value: plain(value) });
      if (typed) guard.push({ col: col + 1, value: (row[col] || '').trim() });
    };
    // "Queued" is the dialer's own word for "not called yet": it is never written over what the sheet says.
    if (settledStatus(lead) !== 'Queued') put(cols.status, mergeStatusComment(row[cols.status] || '', settledStatus(lead)), true);
    const d = lead.callbackAt ? new Date(lead.callbackAt) : null;
    const p2 = (n: number) => String(n).padStart(2, '0');
    put(cols.nextCall, d && statusDef(lead.status)?.schedules ? `${fmtCrmDate(lead.callbackAt)} ${p2(d.getHours())}:${p2(d.getMinutes())}` : '');
    const dates = callDates(lead, byLead.get(lead.id) || []).slice(-cols.calls.length || undefined).map(fmtCrmDate);
    if (dates.length) cols.calls.forEach((c, i) => put(c, dates[i] || ''));
    // Notes are only written when the dialer's notes already contain what the sheet says, so nothing typed there is lost.
    const sheetNotes = (row[cols.notes] || '').trim();
    if (cols.notes >= 0 && lead.notes && (!sheetNotes || lead.notes.includes(sheetNotes))) put(cols.notes, lead.notes, true);
    // The row gets the color of its result. A lead that is back to Queued loses a color the dialer gave it.
    const has = bg ? normColor(bg[r]) : null;
    const wantColor = SHEET_COLORS[settledStatus(lead)] || (settledStatus(lead) === 'Queued' && (has == null || OUR_COLORS.has(has)) ? 'none' : '');
    // With the row colors known, paint only what differs. Without them (an older script), send the color along with other changes.
    const paint = !!wantColor && (has == null ? set.length > 0 : wantColor === 'none' ? OUR_COLORS.has(has) : has !== wantColor);
    if (!set.length && !paint) continue;
    updates.push({ row: r + 1, expect: [...expect, ...guard], set, ...(paint ? { color: wantColor } : {}) });
  }
  const unmatched = wanted.filter((l) => !found.has(l.id) && ((l.attempts || 0) > 0 || settledStatus(l) !== 'Queued'));
  return { updates, matched: found.size, unmatched, missingColumns };
}

/** Apply written cells to the rows the app remembers, so the next plan starts from what the sheet now holds. */
export function applyUpdates(rows: string[][], updates: RowUpdate[], skipped: number[] = []): string[][] {
  const skip = new Set(skipped);
  const next = rows.map((r) => r.slice());
  for (const u of updates) {
    if (skip.has(u.row) || !next[u.row - 1]) continue;
    for (const c of u.set) {
      while (next[u.row - 1].length < c.col) next[u.row - 1].push('');
      next[u.row - 1][c.col - 1] = c.value.replace(/^'/, '');
    }
  }
  return next;
}

/** Apply painted rows to the colors the app remembers. */
export function applyColors(bg: string[] | null | undefined, updates: RowUpdate[], skipped: number[] = []): string[] | null {
  if (!bg) return null;
  const skip = new Set(skipped);
  const next = bg.slice();
  for (const u of updates) {
    if (skip.has(u.row) || !u.color) continue;
    while (next.length < u.row) next.push('#ffffff');
    next[u.row - 1] = u.color === 'none' ? '#ffffff' : u.color;
  }
  return next;
}

/* ---------- Sync state: when the sheet is checked, retries, and what the rep sees ---------- */

/** Why the sheet is not read now. */
export type PullBlock = 'not-set-up' | 'busy' | 'practice' | 'other-list' | 'off' | 'dialog' | 'call' | 'not-yet';

export interface PullState {
  /** The rep pressed Check now: the interval, an open dialog and a call do not hold it back. */
  manual: boolean;
  /** Minutes between automatic checks, 0 = never. */
  every: number;
  /** A Web app URL and key are saved. */
  ready: boolean;
  /** Another read or write of the sheet is running. */
  busy: boolean;
  /** A dialog or question is open. */
  dialog: boolean;
  /** A call is going on now. */
  inCall: boolean;
  /** The open list is the practice list. */
  practice: boolean;
  /** The open list, and the list the sheet feeds ('' before the first import from the sheet). */
  activeList: string;
  sheetList: string;
  /** The list the sheet feeds still exists. When it was deleted, the sheet feeds the next list it is read into. */
  sheetListExists: boolean;
  lastPull: number;
  now: number;
}

/** Whether the sheet may be read into the open list now: null when it may, else the reason it waits. */
export function pullBlock(s: PullState): PullBlock | null {
  if (!s.ready) return 'not-set-up';
  if (s.busy) return 'busy';
  // The sheet's people never go into the practice list, nor into another campaign than the one the sheet feeds.
  if (s.practice) return 'practice';
  if (s.sheetList && s.sheetListExists && s.activeList !== s.sheetList) return 'other-list';
  if (s.manual) return null;
  if (!s.every) return 'off';
  if (s.dialog) return 'dialog';
  // Nothing changes on screen during a call. The next minute's tick after the call reads the sheet.
  if (s.inCall) return 'call';
  if (s.now - s.lastPull < s.every * 60_000 - 5000) return 'not-yet';
  return null;
}

/** Minutes to wait before sending again after 1, 2, 3, 4 or more failures in a row. */
export const SEND_RETRY_MINUTES = [1, 2, 5, 10];

/** How long to wait before trying again after `failures` sends in a row went wrong. */
export function sendRetryDelay(failures: number): number {
  const i = Math.min(Math.max(failures, 1), SEND_RETRY_MINUTES.length) - 1;
  return SEND_RETRY_MINUTES[i] * 60_000;
}

/** The list a saved connection feeds. A new Web app URL is a new sheet, so it starts unbound. */
export function sheetListAfterSave(prevUrl: string, prevList: string, url: string, listId?: string): string {
  if (listId !== undefined) return listId;
  return url && url === prevUrl ? prevList : '';
}

/** What the dialer knows about the sheet in this session. */
export interface SheetSync {
  /** When the sheet was last read, and when results were last sent (0 = not in this session). */
  lastReadAt: number;
  lastSentAt: number;
  /** Results waiting to be sent, and when the next try is (0 = none planned). */
  pending: number;
  retryAt: number;
  /** The last problem, '' when the last try worked. */
  error: string;
  errorKind: '' | 'read' | 'send';
  errorSince: number;
}

export const EMPTY_SYNC: SheetSync = { lastReadAt: 0, lastSentAt: 0, pending: 0, retryAt: 0, error: '', errorKind: '', errorSince: 0 };

/** 14:05 */
export const clockTime = (t: number): string => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const results = (n: number) => `${n} result${n === 1 ? '' : 's'}`;

/** Record a problem. The time it started is kept while the same kind of problem goes on. */
export function syncError(s: SheetSync, kind: 'read' | 'send', error: string, now: number): SheetSync {
  return { ...s, error, errorKind: kind, errorSince: s.error && s.errorKind === kind ? s.errorSince : now };
}

/** Record a read or send that worked. It clears a problem of the same kind. */
export function syncOk(s: SheetSync, kind: 'read' | 'send', now: number): SheetSync {
  const clear = s.errorKind === kind;
  return {
    ...s,
    ...(kind === 'read' ? { lastReadAt: now } : { lastSentAt: now }),
    ...(clear ? { error: '', errorKind: '' as const, errorSince: 0 } : {}),
  };
}

/** The small sign in the top bar: nothing until there is something to say, red when results are not getting through. */
export function syncChip(s: SheetSync): { tone: 'ok' | 'err'; text: string; title: string } | null {
  const lines = syncLines(s).join(' ');
  const title = `Google Sheet. ${lines} Click to open the Google Sheets setup.`;
  if (s.error) return { tone: 'err', text: s.pending ? `Sheet: ${s.pending} not sent` : s.errorKind === 'send' ? 'Sheet: not sent' : 'Sheet: not read', title };
  if (s.pending && s.retryAt) return { tone: 'err', text: `Sheet: ${s.pending} not sent`, title };
  if (!s.lastReadAt && !s.lastSentAt) return null;
  const text = s.lastSentAt >= s.lastReadAt ? `Sheet: sent ${clockTime(s.lastSentAt)}` : `Sheet: read ${clockTime(s.lastReadAt)}`;
  return { tone: 'ok', text, title };
}

/** The same in full sentences, for the Google Sheets setup. */
export function syncLines(s: SheetSync): string[] {
  const out: string[] = [];
  out.push(s.lastReadAt ? `Last read from the sheet at ${clockTime(s.lastReadAt)}.` : 'Not read from the sheet since the dialer started.');
  out.push(s.lastSentAt ? `Last results sent at ${clockTime(s.lastSentAt)}.` : 'No results sent since the dialer started.');
  if (s.pending) {
    out.push(
      `${results(s.pending)} waiting to be sent` +
        (s.retryAt ? `: the dialer tries again by itself at ${clockTime(s.retryAt)}.` : '.') +
        ' They are safe in the dialer.',
    );
  }
  if (s.error) out.push(`${s.errorKind === 'send' ? 'Sending' : 'Reading'} has not worked since ${clockTime(s.errorSince)}: ${s.error.replace(/[.\s]+$/, '')}.`);
  return out;
}
