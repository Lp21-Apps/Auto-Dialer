import { app, net, safeStorage } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isScriptUrl, type RowUpdate, type SheetRead, type SheetWriteResult } from '../shared/sheetsync';

/** The Google Sheets connection: the script address, the tab, and the key (encrypted with Windows' own protection). */
interface Stored {
  url: string;
  tab: string;
  /** base64 of the encrypted key, or of the plain key where the system offers no encryption */
  key: string;
  encrypted: boolean;
}

export interface SheetsConfig {
  url: string;
  tab: string;
  hasKey: boolean;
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
  return { url: s.url, tab: s.tab, hasKey: !!keyOf(s) };
}

/** Save the connection. An empty key keeps the one already stored. */
export function saveSheetsConfig(input: { url: string; tab: string; key?: string }): SheetsConfig {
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
  };
  writeFileSync(file(), JSON.stringify(stored, null, 2));
  return getSheetsConfig();
}

async function call(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const s = load();
  const key = keyOf(s);
  if (!s.url || !key) throw new Error('Google Sheets is not set up yet. Open Sheet > Set up.');
  if (!urlAllowed(s.url)) throw new Error('The saved Google Sheets address is not valid. Open Sheet > Set up.');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 90_000);
  let text: string;
  try {
    // Electron's own network stack: it uses the Windows proxy settings, like the browser does.
    const res = await net.fetch(s.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, key, tab: s.tab }),
      redirect: 'follow',
      signal: ctl.signal,
    });
    text = await res.text();
    if (!res.ok) throw new Error(`Google answered with error ${res.status}. Check the web app address, and that the script is deployed for "Anyone".`);
  } catch (e) {
    if (ctl.signal.aborted) throw new Error('Google Sheets did not answer in time. Try again.');
    if (e instanceof Error && /Google answered/.test(e.message)) throw e;
    throw new Error('Could not reach Google Sheets. Check the internet connection, and that this computer may open script.google.com.');
  } finally {
    clearTimeout(timer);
  }
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text);
  } catch {
    // A sign-in page instead of data: the deployment is not open to "Anyone".
    throw new Error('Google asked to sign in instead of answering. In the script, use Deploy > Manage deployments and set "Who has access" to Anyone.');
  }
  if (!data.ok) {
    const why = String(data.error || 'unknown error');
    throw new Error(why === 'Wrong key' ? 'The key does not match the one in the script. Copy the script again from Set up and paste it over the old one.' : why);
  }
  return data;
}

export async function readSheet(): Promise<SheetRead> {
  const d = await call({ action: 'read' });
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
  // Send in batches so one request never grows too large or runs too long.
  for (let i = 0; i < clean.length; i += 2000) {
    const d = await call({ action: 'write', updates: clean.slice(i, i + 2000) });
    result.written += Number(d.written) || 0;
    if (Array.isArray(d.skipped)) result.skipped.push(...(d.skipped as number[]).map(Number));
  }
  return result;
}
