import { app, net, safeStorage } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { explainHttpError, explainNonJson, isScriptUrl, sheetListAfterSave, type RowUpdate, type SheetRead, type SheetWriteResult } from '../shared/sheetsync';

/** The Google Sheets connection: the script address, the tab, and the key (encrypted with Windows' own protection). */
interface Stored {
  url: string;
  tab: string;
  /** base64 of the encrypted key, or of the plain key where the system offers no encryption */
  key: string;
  encrypted: boolean;
  /** The list the sheet feeds: the automatic check adds the sheet's people only to this list. */
  listId?: string;
}

export interface SheetsConfig {
  url: string;
  tab: string;
  hasKey: boolean;
  listId: string;
}

const file = () => join(app.getPath('userData'), 'google-sheets.json');

// Tests talk to a stand-in server on this computer instead of Google.
const urlAllowed = (url: string) => isScriptUrl(url) || (!!process.env.AUTO_DIALER_SHEETS_TEST && /^http:\/\/127\.0\.0\.1:\d+\//.test(url));

function load(): Stored {
  try {
    if (existsSync(file())) return { url: '', tab: '', key: '', encrypted: false, ...JSON.parse(readFileSync(file(), 'utf8')) };
  } catch {
    /* start over with an empty connection */
  }
  return { url: '', tab: '', key: '', encrypted: false };
}

function keyOf(s: Stored): string {
  if (!s.key) return '';
  try {
    const raw = Buffer.from(s.key, 'base64');
    return s.encrypted ? safeStorage.decryptString(raw) : raw.toString('utf8');
  } catch {
    return '';
  }
}

export function getSheetsConfig(): SheetsConfig {
  const s = load();
  return { url: s.url, tab: s.tab, hasKey: !!keyOf(s), listId: String(s.listId || '') };
}

/** Save the connection. An empty key keeps the one already stored. Without a list id, the same sheet keeps feeding its list. */
export function saveSheetsConfig(input: { url: string; tab: string; key?: string; listId?: string }): SheetsConfig {
  const url = String(input.url || '').trim();
  if (url && !urlAllowed(url)) {
    throw new Error('That is not a Google Apps Script web app address. It looks like https://script.google.com/macros/s/.../exec');
  }
  const prev = load();
  const key = input.key ? String(input.key) : keyOf(prev);
  const encrypted = safeStorage.isEncryptionAvailable();
  const stored: Stored = {
    url,
    tab: String(input.tab || '').trim(),
    key: key ? (encrypted ? safeStorage.encryptString(key) : Buffer.from(key, 'utf8')).toString('base64') : '',
    encrypted,
    listId: sheetListAfterSave(prev.url, String(prev.listId || ''), url, input.listId === undefined ? undefined : String(input.listId)),
  };
  writeFileSync(file(), JSON.stringify(stored, null, 2));
  return getSheetsConfig();
}

async function call(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const s = load();
  const key = keyOf(s);
  if (!s.url || !key) throw new Error('Google Sheets is not set up yet. Open Settings > Connections > Google Sheet > Set up.');
  if (!urlAllowed(s.url)) throw new Error('The saved Google Sheets address is not valid. Open Settings > Connections > Google Sheet > Set up.');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 90_000);
  let text: string;
  let status: number;
  let finalUrl: string;
  try {
    // Electron's own network stack: it uses the Windows proxy settings, like the browser does.
    const res = await net.fetch(s.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, key, tab: s.tab }),
      redirect: 'follow',
      signal: ctl.signal,
    });
    status = res.status;
    finalUrl = res.url || '';
    text = await res.text();
  } catch {
    if (ctl.signal.aborted) throw new Error('Google Sheets did not answer in time. Try again.');
    throw new Error('Could not reach Google Sheets. Check the internet connection, and that this computer may open script.google.com.');
  } finally {
    clearTimeout(timer);
  }
  // Only a sign-in page means the deployment is not open to "Anyone". Any other page is an error inside Google or the script.
  if (status < 200 || status >= 300) throw new Error(explainHttpError(status, text, finalUrl));
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(explainNonJson(text, finalUrl));
  }
  if (!data.ok) {
    const why = String(data.error || 'unknown error');
    throw new Error(why === 'Wrong key' ? 'The key does not match the one in the script. Copy the script again from Set up and paste it over the old one.' : why);
  }
  return data;
}

/** The script version the sheet reported on the last read (0 = not known yet). */
let scriptVersion = 0;

/**
 * Updates per request. Scripts before version 3 write a column in one block when a request has more than 30 rows
 * for it, which rewrites the untouched rows in between from their shown text (formulas lost, "+1" turned into a
 * formula). With at most 30 updates per request they write cell by cell. Version 3 and later always do.
 */
export const batchSize = (version: number): number => (version >= 3 ? 500 : 30);

export async function readSheet(): Promise<SheetRead> {
  const d = await call({ action: 'read' });
  scriptVersion = Number(d.version) || 0;
  const rows = Array.isArray(d.rows) ? (d.rows as unknown[][]).map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : [])) : [];
  const bg = Array.isArray(d.bg) ? (d.bg as unknown[]).map((c) => String(c ?? '')) : undefined;
  return { rows, name: String(d.name || ''), tab: String(d.tab || ''), version: Number(d.version) || 0, ...(bg ? { bg } : {}) };
}

export async function writeSheet(updates: RowUpdate[]): Promise<SheetWriteResult> {
  const clean = (Array.isArray(updates) ? updates : []).map((u) => ({
    row: Math.floor(Number(u.row)),
    expect: (u.expect || []).map((c) => ({ col: Math.floor(Number(c.col)), value: String(c.value ?? '') })),
    set: (u.set || []).map((c) => ({ col: Math.floor(Number(c.col)), value: String(c.value ?? '') })),
    ...(u.color === 'none' || /^#[0-9a-f]{6}$/i.test(String(u.color || '')) ? { color: String(u.color) } : {}),
  })).filter((u) => u.row >= 2 && (u.set.length || 'color' in u) && u.set.every((c) => c.col >= 1 && c.col <= 200));
  const result: SheetWriteResult = { written: 0, skipped: [] };
  // Send in batches so one request never grows too large or runs into Google's time limit for a script.
  const size = batchSize(scriptVersion);
  for (let i = 0; i < clean.length; i += size) {
    const d = await call({ action: 'write', updates: clean.slice(i, i + size) });
    result.written += Number(d.written) || 0;
    if (Array.isArray(d.skipped)) result.skipped.push(...(d.skipped as number[]).map(Number));
  }
  return result;
}
