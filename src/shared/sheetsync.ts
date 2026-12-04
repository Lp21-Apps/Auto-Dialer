import { normKey } from './countries';
import { callDates, fmtCrmDate, groupRecords } from './exporter';
import { guessMapping, LeadIndex, makeLead, type FieldKey } from './importer';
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

/** Where the columns the dialer writes are in this sheet (0-based, -1 when the sheet does not have one). */
export interface ResultColumns {
  status: number;
  nextCall: number;
  notes: number;
  calls: number[];
}

export function resultColumns(header: string[]): ResultColumns {
  const keys = header.map((h) => normKey(h));
  const find = (...names: string[]) => keys.findIndex((k) => names.includes(k));
  const calls: { n: number; i: number }[] = [];
  keys.forEach((k, i) => {
    const m = k.match(/^call (\d+)$/);
    if (m) calls.push({ n: +m[1], i });
  });
  return {
    status: find('status comment', 'status', 'call status', 'outcome', 'result'),
    nextCall: find('next call', 'callback at', 'call back at'),
    notes: find('notes', 'note', 'comments', 'comment', 'remarks'),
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

/**
 * Work out which cells to write so the sheet shows the dialer's results.
 * Each lead is found in the sheet the same way a repeat import finds it (name with company and country, then
 * email, mobile, work number). Only cells that differ are written, and nothing is written for a lead that has
 * not been called. `only` limits the plan to some leads (sending one result right after it is tapped).
 */
export function planPush(rows: string[][], leads: Lead[], records: CallRecord[], defaultCountry = '', only?: Set<string>, bg?: string[] | null): PushPlan {
  const header = rows[0] || [];
  const cols = resultColumns(header);
  const missingColumns = [cols.status < 0 && 'Status / comment', cols.nextCall < 0 && 'Next Call', !cols.calls.length && 'Call 1 to Call 5']
    .filter(Boolean) as string[];
  const { map } = guessMapping(rows);
  const nameCol = map.indexOf('name');
  const mobileCol = map.indexOf('mobile');
  const emailCol = map.indexOf('email');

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
    found.add(lead.id);

    const worked = (lead.attempts || 0) > 0 || settledStatus(lead) !== 'Queued';
    if (!worked) continue; // nothing to report yet
    const set: CellValue[] = [];
    const put = (col: number, value: string) => {
      if (col >= 0 && (row[col] || '').trim() !== value.trim()) set.push({ col: col + 1, value: plain(value) });
    };
    // "Queued" is the dialer's own word for "not called yet": it is never written over what the sheet says.
    if (settledStatus(lead) !== 'Queued') put(cols.status, mergeStatusComment(row[cols.status] || '', settledStatus(lead)));
    const d = lead.callbackAt ? new Date(lead.callbackAt) : null;
    const p2 = (n: number) => String(n).padStart(2, '0');
    put(cols.nextCall, d && statusDef(lead.status)?.schedules ? `${fmtCrmDate(lead.callbackAt)} ${p2(d.getHours())}:${p2(d.getMinutes())}` : '');
    const dates = callDates(lead, byLead.get(lead.id) || []).slice(-cols.calls.length || undefined).map(fmtCrmDate);
    if (dates.length) cols.calls.forEach((c, i) => put(c, dates[i] || ''));
    // Notes are only written when the dialer's notes already contain what the sheet says, so nothing typed there is lost.
    const sheetNotes = (row[cols.notes] || '').trim();
    if (cols.notes >= 0 && lead.notes && (!sheetNotes || lead.notes.includes(sheetNotes))) put(cols.notes, lead.notes);
    // The row gets the color of its result. A lead that is back to Queued loses a color the dialer gave it.
    const has = bg ? normColor(bg[r]) : null;
    const wantColor = SHEET_COLORS[settledStatus(lead)] || (settledStatus(lead) === 'Queued' && (has == null || OUR_COLORS.has(has)) ? 'none' : '');
    // With the row colors known, paint only what differs. Without them (an older script), send the color along with other changes.
    const paint = !!wantColor && (has == null ? set.length > 0 : wantColor === 'none' ? OUR_COLORS.has(has) : has !== wantColor);
    if (!set.length && !paint) continue;
    // The row must still hold this lead when the write arrives.
    const expect = [nameCol, mobileCol, emailCol].filter((c) => c >= 0).map((c) => ({ col: c + 1, value: (row[c] || '').trim() }));
    updates.push({ row: r + 1, expect, set, ...(paint ? { color: wantColor } : {}) });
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
