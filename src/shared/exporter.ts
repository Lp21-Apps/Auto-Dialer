import { settledStatus } from './statuses';
import type { CallRecord, Lead } from './types';

export type Cell = string | number;

export interface SheetSpec {
  sheetName: string;
  columns: string[];
  widths: number[];
  rows: Cell[][];
}

// Same column order as the team's CRM sheet, followed by the call results.
export const EXPORT_COLS = [
  'Timezone vs Skopje', 'Industry', 'Country', 'Company', 'Job Title', 'Name', 'Mobile', 'Work Number', 'Email', 'Dialed Number',
  'Status', 'Retry Pending', 'Calls', 'Notes', 'Last Called', 'On Hold Until', 'Next Call', 'Time on Calls (min)', 'Call Log',
];
export const EXPORT_WIDTHS = [18, 20, 16, 26, 24, 22, 20, 20, 28, 18, 16, 13, 8, 40, 17, 17, 17, 18, 60];

/** The team's CRM sheet, column for column. */
export const CRM_COLS = [
  'Timezone vs Skopje', 'Industry', 'Country', 'Company', 'Job Title', 'Name', 'Mobile', 'Work Number', 'Email', 'LinkedIn',
  'Notes', 'Status / comment', 'Next Call', 'Call 1', 'Call 2', 'Call 3', 'Call 4', 'Call 5',
];
export const CRM_WIDTHS = [18, 20, 16, 26, 24, 22, 20, 20, 28, 30, 40, 22, 18, 12, 12, 12, 12, 12];

export const CALL_LOG_COLS = [
  'Called At', 'Name', 'Company', 'Job Title', 'Industry', 'Country', 'Dialed Number', 'Status', 'Duration (sec)', 'Note', 'Rep',
];
export const CALL_LOG_WIDTHS = [17, 22, 26, 24, 20, 16, 18, 16, 14, 50, 16];

const p2 = (n: number) => String(n).padStart(2, '0');

/** YYYY-MM-DD HH:mm in local time. Empty for no timestamp. */
export function fmtStamp(t: number | null | undefined): string {
  if (!t) return '';
  const d = new Date(t);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

export function groupRecords(records: CallRecord[]): Map<string, CallRecord[]> {
  const m = new Map<string, CallRecord[]>();
  for (const r of records) {
    const a = m.get(r.leadId);
    if (a) a.push(r);
    else m.set(r.leadId, [r]);
  }
  for (const a of m.values()) a.sort((x, y) => x.endedAt - y.endedAt);
  return m;
}

/** One row per lead, in list order. */
export function exportRows(leads: Lead[], records: CallRecord[]): Cell[][] {
  const byLead = groupRecords(records);
  return leads.map((l) => [
    l.timezone,
    l.industry,
    l.country,
    l.company,
    l.title,
    l.name,
    l.mobileRaw,
    l.workRaw,
    l.email,
    l.number,
    settledStatus(l), // a lead mid-call exports its previous status
    l.pendingRetry ? 'Yes' : 'No',
    l.attempts || 0,
    l.notes,
    fmtStamp(l.lastCalledAt),
    fmtStamp(l.holdUntil),
    fmtStamp(l.callbackAt),
    Math.round((l.totalCallSeconds || 0) / 6) / 10,
    (byLead.get(l.id) || [])
      .map((h) => `${fmtStamp(h.endedAt)} ${h.status}${h.note ? ' (' + h.note + ')' : ''}`)
      .join('; '),
  ]);
}

/** 12/2/2026: month/day/year without leading zeros, the way the CRM sheet writes dates. */
export function fmtCrmDate(t: number | null | undefined): string {
  if (!t) return '';
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
}

/** The dates of a lead's calls, oldest first: those made before the import, then those made in the dialer. */
export function callDates(lead: Lead, leadRecords: CallRecord[]): number[] {
  return [...(lead.priorCalls || []), ...leadRecords.map((r) => r.endedAt)].sort((a, b) => a - b);
}

/** One row per lead in the CRM sheet's own layout, ready to paste back. Call 1 to Call 5 hold the last five call dates. */
export function crmRows(leads: Lead[], records: CallRecord[]): Cell[][] {
  const byLead = groupRecords(records);
  return leads.map((l) => {
    const calls = callDates(l, byLead.get(l.id) || []).slice(-5).map(fmtCrmDate);
    while (calls.length < 5) calls.push('');
    const next = l.callbackAt ? `${fmtCrmDate(l.callbackAt)} ${p2(new Date(l.callbackAt).getHours())}:${p2(new Date(l.callbackAt).getMinutes())}` : '';
    return [
      l.timezone, l.industry, l.country, l.company, l.title, l.name, l.mobileRaw, l.workRaw, l.email, l.linkedin,
      l.notes, settledStatus(l), next, ...calls,
    ];
  });
}

export function crmSheet(listName: string, leads: Lead[], records: CallRecord[]): SheetSpec {
  return { sheetName: safeSheetName(listName), columns: CRM_COLS, widths: CRM_WIDTHS, rows: crmRows(leads, records) };
}

/** Tab-separated text for pasting straight into Google Sheets or Excel. Tabs and line breaks inside a cell become spaces. */
export function toTsv(columns: string[], rows: Cell[][]): string {
  const cell = (v: Cell) => String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ');
  return [columns as Cell[]].concat(rows).map((r) => r.map(cell).join('\t')).join('\n');
}

/** One row per tagged call, oldest first. */
export function callLogRows(leads: Lead[], records: CallRecord[]): Cell[][] {
  const byId = new Map(leads.map((l) => [l.id, l]));
  return [...records]
    .sort((a, b) => a.endedAt - b.endedAt)
    .map((r) => {
      const l = byId.get(r.leadId);
      return [
        fmtStamp(r.startedAt),
        l?.name || '',
        l?.company || '',
        l?.title || '',
        l?.industry || '',
        l?.country || '',
        // The number this call went to. Calls saved before 1.22 did not keep it: those show the lead's number.
        r.number || l?.number || '',
        r.status,
        r.durationSec,
        r.note,
        r.userName || '',
      ];
    });
}

/** CSV text: comma separated, CRLF lines, formula cells neutralised. The UTF-8 BOM is added when writing the file. */
export function toCsv(columns: string[], rows: Cell[][]): string {
  const cell = (v: Cell) => {
    let s = String(v == null ? '' : v);
    if (/^[=@]/.test(s)) s = "'" + s; // stop spreadsheet formulas
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [columns as Cell[]].concat(rows).map((r) => r.map(cell).join(',')).join('\r\n');
}

export const safeFileName = (name: string): string => name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();

/** "<list name> results YYYY-MM-DD" */
export function fileBase(listName: string, kind: 'results' | 'call log' | 'CRM' = 'results', now = new Date()): string {
  const base = safeFileName(listName) || 'call-list';
  return `${base} ${kind} ${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
}

/** Excel sheet names: max 31 characters, none of [ ] : * ? / \ */
export const safeSheetName = (name: string): string =>
  (name.replace(/[\[\]:*?\/\\]/g, ' ').replace(/^'+|'+$/g, '').trim() || 'Calls').slice(0, 31);

export function resultsSheet(listName: string, leads: Lead[], records: CallRecord[]): SheetSpec {
  return { sheetName: safeSheetName(listName), columns: EXPORT_COLS, widths: EXPORT_WIDTHS, rows: exportRows(leads, records) };
}

export function callLogSheet(leads: Lead[], records: CallRecord[]): SheetSpec {
  return { sheetName: 'Call log', columns: CALL_LOG_COLS, widths: CALL_LOG_WIDTHS, rows: callLogRows(leads, records) };
}
