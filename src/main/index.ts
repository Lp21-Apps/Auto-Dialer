import { clipboard } from 'electron';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, session, shell, type IpcMainInvokeEvent } from 'electron';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import JSZip from 'jszip';
import type { BootData, ExportRequest, FileResult, ImportedFile, ImportedText, UpdateStatus } from '../shared/api';
import { googleCalendarUrl, icsText, isCalendarEvent, normalizeObjections, type CalendarEvent } from '../shared/daily';
import { MAILTO_BODY_LIMIT, normalizeTemplates, pickupStats, type DncEntry } from '../shared/extras';
import { docxXmlToText, isEmail, linkedinUrl, normalizePitch, pptxSlideXmlToText, type PitchData } from '../shared/pitch';
import { parseDelimited } from '../shared/importer';
import { isSafeSendKeys } from '../shared/hotkey';
import { isValidDialUri } from '../shared/phone';
import type { RowUpdate } from '../shared/sheetsync';
import { normalizeSettings, TEXT_SIZES, type CallList, type CallRecord, type Lead, type Settings } from '../shared/types';
import { assertDialerDatabase, Store } from './db';
import { briefLead, coach, draftEmail, getClaudeConfig, improvePitch, saveClaudeConfig, tailorPitch, tidyNotes, writeObjections, writePitch, writeVoicemail, type PitchSource } from './claude';
import { COACH_MAX_NOTES, IMPROVE_MAX_NOTES, SOURCE_PDF_MAX_BYTES, SOURCE_TEXT_MAX, type BriefRequest, type SourceDoc, type WriteObjectionsRequest, type WritePitchRequest, type WriteVoicemailRequest } from '../shared/assist';
import { results, resultsSince, scriptResults, scrub } from '../shared/insights';
import type { EmailDraftRequest, TidyRequest } from '../shared/assist';
import { reportText, type LoggedError } from '../shared/insights';
import { release } from 'node:os';
import { inspect } from 'node:util';
import type { TailorRequest } from '../shared/tailor';
import { getSheetsConfig, readSheet, saveSheetsConfig, writeSheet } from './sheets';
import { buildXlsx, readXlsx } from './xlsx';

const DB_NAME = 'auto-next-dialer.db';
const KEEP_AUTO_BACKUPS = 7;

// Tests (and IT, if ever needed) can point the app at a separate profile folder.
if (process.env.AUTO_DIALER_USER_DATA) app.setPath('userData', process.env.AUTO_DIALER_USER_DATA);

let win: BrowserWindow | null = null;
let store: Store;
let callInProgress = false;
let closeConfirmed = false;

/* ---------- Data folder ---------------------------------------------------- */

const configFile = () => join(app.getPath('userData'), 'config.json');

function readConfig(): { dataDir?: string } {
  try {
    return JSON.parse(readFileSync(configFile(), 'utf8'));
  } catch {
    return {};
  }
}

function dataDir(): string {
  const dir = readConfig().dataDir;
  return dir && existsSync(dir) ? dir : app.getPath('userData');
}

const dbFile = () => join(dataDir(), DB_NAME);
const stamp = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The last problems of this run, kept in memory for a problem report. */
const errorLog: LoggedError[] = [];
function logError(where: LoggedError['where'], message: string): void {
  errorLog.push({ at: Date.now(), where, message: String(message).slice(0, 2000) });
  if (errorLog.length > 60) errorLog.shift();
}
const plainConsoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  try {
    const text = args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : inspect(a, { depth: 2, breakLength: Infinity }))).join(' ');
    // Electron logs every refused request from the window here, with a long stack. Those are ordinary messages
    // the rep already saw ("Add your API key first"): one line is enough, so real problems are not pushed out.
    logError('main', text.startsWith('Error occurred in handler for') ? text.split('\n')[0].slice(0, 300) : text);
  } catch {
    /* never let logging break the app */
  }
  plainConsoleError(...args);
};
process.on('uncaughtException', (e) => {
  console.error('Unexpected error:', e);
  // Say so, as Electron itself would: a broken app should not carry on in silence.
  try {
    dialog.showErrorBox('Auto-Next Dialer hit a problem', `${errorText(e)}\n\nIf it keeps happening, restart the app and send a problem report (Help).`);
  } catch {
    /* too early or too late to show a box */
  }
});
process.on('unhandledRejection', (e) => console.error('Unexpected error:', e));

let dictating = false;

const applyZoom = (pct: unknown) => {
  const n = Number(pct);
  if (win && (TEXT_SIZES as readonly number[]).includes(n)) win.webContents.setZoomFactor(n / 100);
};

/**
 * Open Windows voice typing (the Windows key with H) so the rep can dictate into the notes box.
 * Pressing the Windows key needs the keyboard API: SendKeys cannot do it.
 */
async function startDictation(): Promise<void> {
  // A second press while Windows is still opening voice typing would close it again.
  if (dictating) return;
  dictating = true;
  try {
    await openVoiceTyping();
  } finally {
    dictating = false;
  }
}

async function openVoiceTyping(): Promise<void> {
  if (process.env.AUTO_DIALER_FAKE_HOTKEYS) {
    const g = globalThis as unknown as { __hotkeys?: string[] };
    (g.__hotkeys ||= []).push('dictate');
    return;
  }
  if (process.platform !== 'win32') throw new Error('Dictation uses Windows voice typing, so it only works on Windows.');
  const ps =
    "$d = '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);'; " +
    '$t = Add-Type -MemberDefinition $d -Name Keys -Namespace AutoDialer -PassThru; $z = [System.UIntPtr]::Zero; ' +
    '$t::keybd_event(0x5B,0,0,$z); $t::keybd_event(0x48,0,0,$z); $t::keybd_event(0x48,0,2,$z); $t::keybd_event(0x5B,0,2,$z)';
  try {
    await new Promise<void>((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true, timeout: 15000 }, (err) => (err ? reject(err) : resolve()));
    });
  } catch {
    throw new Error('Windows did not open voice typing. Click in the notes box and press the Windows key with H.');
  }
}

/** One automatic backup per day, the last 7 are kept. */
async function autoBackup(): Promise<void> {
  try {
    const dir = join(dataDir(), 'backups');
    mkdirSync(dir, { recursive: true });
    // The first copy of the day is never overwritten: it is the way back after a mistake made today.
    const today = join(dir, `auto-${stamp()}.db`);
    const write = async (file: string) => {
      const fresh = file + '.tmp';
      rmSync(fresh, { force: true });
      await store.backupTo(fresh);
      renameSync(fresh, file);
    };
    if (!existsSync(today)) await write(today);
    // One more copy follows the day, so a broken disk or PC never costs more than a few hours.
    else await write(join(dir, 'auto-latest.db'));
    const old = readdirSync(dir).filter((f) => /^auto-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse().slice(KEEP_AUTO_BACKUPS);
    for (const f of old) rmSync(join(dir, f), { force: true });
    await copyToBackupFolder(today);
  } catch (e) {
    console.error('Automatic backup failed:', e);
  }
}

const OWN_BACKUP = /^Auto-Next Dialer backup \d{4}-\d{2}-\d{2}\.db$/;
/**
 * A copy of the daily backup in a folder the rep chose (OneDrive, a network drive), so a lost or broken PC does not
 * cost the lists. One file per day, the last 7 are kept. Returns an error text when it did not work.
 */
async function copyToBackupFolder(source: string, folder = store.getSettings().backupFolder): Promise<string> {
  if (!folder) return '';
  try {
    if (!existsSync(folder) || !statSync(folder).isDirectory()) return 'the folder is not there';
    const target = join(folder, `Auto-Next Dialer backup ${stamp()}.db`);
    if (existsSync(source)) copyFileSync(source, target + '.tmp');
    else await store.backupTo(target + '.tmp');
    renameSync(target + '.tmp', target);
    const old = readdirSync(folder).filter((f) => OWN_BACKUP.test(f)).sort().reverse().slice(KEEP_AUTO_BACKUPS);
    for (const f of old) rmSync(join(folder, f), { force: true });
    return '';
  } catch (e) {
    console.error('Copy to the backup folder failed:', e);
    return errorText(e);
  }
}

const AUTO_BACKUP = /^auto-(\d{4}-\d{2}-\d{2}|latest)\.db$/;

/** Replace all data with a backup file (after asking), keeping a safety copy of the current data. */
async function restoreFrom(source: string): Promise<FileResult> {
  if (!win) return { ok: false };
  try {
    assertDialerDatabase(source);
  } catch (e) {
    return { ok: false, error: errorText(e) };
  }
  const sure = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Cancel', 'Restore'],
    defaultId: 0,
    cancelId: 0,
    title: 'Restore from a backup',
    message: 'Replace all lists and results with this backup?',
    detail: `${basename(source)}\n\nA copy of the current data is saved in the backups folder first.`,
  });
  if (sure.response !== 1) return { ok: false };
  const target = dbFile();
  try {
    const safety = join(dataDir(), 'backups');
    mkdirSync(safety, { recursive: true });
    await store.backupTo(join(safety, `before-restore-${stamp()}-${Date.now()}.db`));
    // Copy the backup aside first: the source may be one of the files the app manages itself.
    const staged = join(safety, `restoring-${Date.now()}.tmp`);
    copyFileSync(source, staged);
    store.close();
    removeDbFiles(target);
    copyFileSync(staged, target);
    rmSync(staged, { force: true });
    store = new Store(target);
  } catch (e) {
    if (!existsSync(target)) store = new Store(target);
    return { ok: false, error: `Restore failed: ${errorText(e)}` };
  }
  callInProgress = false;
  win.webContents.reload();
  return { ok: true, path: source };
}

/** The document attached for the next pitch Claude writes. Kept here, not in the window. */
let pitchSource: PitchSource | null = null;

/** The text of a Word, PowerPoint or plain text file. Null when the file is not something with text in it. */
async function documentText(file: string): Promise<string | null> {
  const ext = extname(file).toLowerCase();
  const data = await readFile(file);
  if (ext === '.docx') {
    const zip = await JSZip.loadAsync(data);
    const xml = await zip.file('word/document.xml')?.async('string');
    if (!xml) throw new Error('it is not a Word document');
    return docxXmlToText(xml);
  }
  if (ext === '.pptx') {
    const zip = await JSZip.loadAsync(data);
    const slides = Object.keys(zip.files)
      .map((n) => ({ n, i: Number(/^ppt\/slides\/slide(\d+)\.xml$/.exec(n)?.[1] || 0) }))
      .filter((x) => x.i > 0)
      .sort((a, b) => a.i - b.i);
    if (!slides.length) throw new Error('it is not a PowerPoint file');
    const parts: string[] = [];
    for (const sl of slides) {
      const text = pptxSlideXmlToText(await zip.file(sl.n)!.async('string'));
      if (text) parts.push(`Slide ${sl.i}:\n${text}`);
    }
    return parts.join('\n\n');
  }
  if (data.includes(0)) return null;
  return data.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function removeDbFiles(file: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
}

/* ---------- Pressing the Linkus hang-up shortcut -------------------------------- */

const run = (file: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 5000 }, (err) => (err ? reject(err) : resolve()));
  });

/**
 * Press a keyboard shortcut system-wide, the same as if the rep pressed it. Used to hang up in Linkus,
 * which click-to-call cannot do. `keys` is SendKeys text that was already validated (isSafeSendKeys).
 */
async function pressHotkey(keys: string, focusLinkus: boolean): Promise<void> {
  if (process.env.AUTO_DIALER_FAKE_HOTKEYS) {
    // Tests: record instead of pressing keys.
    const g = globalThis as unknown as { __hotkeys?: string[] };
    (g.__hotkeys ||= []).push(keys + (focusLinkus ? ' focus' : ''));
    return;
  }
  if (process.platform !== 'win32') throw new Error('ending calls only works on Windows');
  try {
    // Windows Script Host: starts fast and needs nothing installed.
    const script = join(app.getPath('userData'), 'press-hotkey.js');
    writeFileSync(
      script,
      'var a = WScript.Arguments; var w = new ActiveXObject("WScript.Shell");\r\n' +
        'if (a(1) == "1") { w.AppActivate("Linkus"); WScript.Sleep(200); }\r\n' +
        'w.SendKeys(a(0));\r\n',
    );
    await run('cscript.exe', ['//nologo', '//E:JScript', script, keys, focusLinkus ? '1' : '0']);
  } catch {
    // Some PCs have Windows Script Host turned off: try PowerShell instead.
    const ps =
      "$w = New-Object -ComObject WScript.Shell; " +
      (focusLinkus ? "[void]$w.AppActivate('Linkus'); Start-Sleep -Milliseconds 200; " : '') +
      `$w.SendKeys('${keys}')`;
    try {
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps]);
    } catch {
      throw new Error('Windows blocked the app from pressing the shortcut. Hang up in Linkus instead.');
    }
  }
  // Come back to the dialer so the result keys keep working.
  if (focusLinkus) setTimeout(() => { app.focus({ steal: true }); win?.focus(); }, 250);
}

/* ---------- Window ---------------------------------------------------------- */

function createWindow(): void {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 640,
    minHeight: 520,
    show: false,
    title: 'Auto-Next Dialer',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111418' : '#f3f4f6',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  // The list has many columns: start maximized so as much as possible is visible.
  win.once('ready-to-show', () => {
    if (!process.env.AUTO_DIALER_USER_DATA) win?.maximize();
    win?.show();
  });

  // The app never opens other windows or navigates away from its own page.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) e.preventDefault();
  });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  // The zoom is kept per page by Chromium and can be lost on a reload: set it from the settings each time.
  win.webContents.on('did-finish-load', () => applyZoom(store.getSettings().textSize));
  nativeTheme.themeSource = normalizeSettings(store.getSettings()).theme;
  win.webContents.on('render-process-gone', (_e, d) => console.error('The window stopped:', d.reason));

  // Warn before closing when a call was dialed but has no status yet.
  win.on('close', (e) => {
    if (!callInProgress || closeConfirmed || !win) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Go back', 'Close anyway'],
      defaultId: 0,
      cancelId: 0,
      title: 'Call has no status',
      message: 'The current call has no status yet.',
      detail: 'If you close now, this lead goes back to its previous status and the call is not counted.',
    });
    if (choice === 1) {
      closeConfirmed = true;
      win.close();
    }
  });
  win.on('closed', () => {
    win = null;
  });

  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win?.webContents.toggleDevTools();
    });
  }

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
}

/* ---------- IPC --------------------------------------------------------------- */

/** Only the app's own page may call into the main process. */
function handle<A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Blocked: unexpected caller.');
    }
    return fn(...(args as A));
  });
}

function registerIpc(): void {
  handle('boot', (): BootData => ({
    settings: store.getSettings(),
    lists: store.getLists(),
    activeListId: store.getActiveListId(),
    appVersion: app.getVersion(),
    dataDir: dataDir(),
    isPackaged: app.isPackaged,
  }));
  handle('loadList', (id: string) => store.loadList(String(id)));
  handle('setActiveList', (id: string) => store.setActiveList(String(id)));
  handle('saveList', (list: CallList) => store.saveList(list));
  handle('deleteList', (id: string) => store.deleteList(String(id)));
  handle('clearList', (id: string) => store.clearList(String(id)));
  handle('saveLeads', (leads: Lead[]) => store.saveLeads(leads));
  handle('deleteLeads', (ids: string[]) => store.deleteLeads(ids));
  handle('addRecord', (r: CallRecord) => store.addRecord(r));
  handle('deleteRecords', (ids: string[]) => store.deleteRecords(ids));
  handle('deleteRecordsForList', (id: string) => store.deleteRecordsForList(String(id)));
  handle('saveSettings', (s: Settings) => {
    const saved = store.saveSettings(s);
    applyZoom(saved.textSize);
    nativeTheme.themeSource = saved.theme;
    return saved;
  });

  handle('dial', async (uri: string) => {
    // Only tel:, callto: and sip: with a plain number are ever handed to Windows.
    if (!isValidDialUri(uri)) throw new Error('That is not a phone number the app can dial.');
    await shell.openExternal(uri);
  });
  handle('hangup', async (keys: string, focusLinkus: boolean) => {
    if (!isSafeSendKeys(keys)) throw new Error('that shortcut is not valid');
    await pressHotkey(keys, !!focusLinkus);
  });
  handle('openLink', async (kind: string, value: string) => {
    // Only a LinkedIn address or a new email to a plain address ever leaves the app.
    if (kind === 'linkedin') {
      const url = linkedinUrl(value);
      if (!url) throw new Error('That is not a LinkedIn address.');
      await shell.openExternal(url);
    } else if (kind === 'email') {
      if (!isEmail(value)) throw new Error('That is not an email address.');
      await shell.openExternal('mailto:' + value.trim());
    } else throw new Error('Blocked.');
  });
  handle('sheetsGetConfig', () => getSheetsConfig());
  handle('sheetsSaveConfig', (c: { url: string; tab: string; key?: string; listId?: string }) => saveSheetsConfig(c));
  handle('sheetsRead', () => readSheet());
  handle('sheetsWrite', (updates: RowUpdate[]) => writeSheet(updates));
  handle('claudeGetConfig', () => getClaudeConfig());
  handle('claudeSaveConfig', (c: { key?: string; model?: string }) => saveClaudeConfig(c || {}));
  handle('claudeTailor', (r: TailorRequest) => tailorPitch(r));
  handle('getTailored', (id: string) => store.getTailored(String(id)));
  handle('saveTailored', (id: string, text: string) => store.saveTailored(String(id), String(text).slice(0, 200_000)));
  handle('deleteTailored', (id: string) => store.deleteTailored(String(id)));
  handle('readClipboard', () => clipboard.readText());
  handle('dncList', () => store.dncList());
  handle('dncAdd', (entries: DncEntry[]) => store.dncAdd(Array.isArray(entries) ? entries : []));
  handle('dncRemove', (numbers: string[]) => store.dncRemove(Array.isArray(numbers) ? numbers.map(String) : []));
  handle('findElsewhere', (numbers: string[], listId: string) => store.findElsewhere(Array.isArray(numbers) ? numbers.map(String) : [], String(listId)));
  handle('pickupStats', () => pickupStats(store.callStats()));
  handle('addRecords', (records: CallRecord[]) => store.addRecords(Array.isArray(records) ? records : []));
  handle('getEmailTemplates', () => normalizeTemplates(store.getJson('emailTemplates')));
  handle('saveEmailTemplates', (t: unknown) => store.setJson('emailTemplates', normalizeTemplates(t)));
  handle('openEmail', async (to: string, subject: string, body: string) => {
    if (!isEmail(to)) throw new Error('That is not an email address.');
    const q = `subject=${encodeURIComponent(String(subject || '').slice(0, 300))}&body=${encodeURIComponent(String(body || '').slice(0, MAILTO_BODY_LIMIT))}`;
    await shell.openExternal(`mailto:${to.trim()}?${q}`);
  });
  handle('recordsSince', (since: number) => store.recordsSince(Number(since) || 0));
  handle('agenda', () => store.agenda());
  handle('pipelineRows', () => store.pipelineRows());
  handle('dayTotals', () => store.dayTotals());
  handle('meetingsToClose', () => store.meetingsToClose());
  handle('setMeetingOutcome', (r: { leadId: string; meetingAt: number; outcome: string; amount?: number | null }) =>
    store.setMeetingOutcome(String(r?.leadId || ''), Number(r?.meetingAt) || 0, String(r?.outcome || ''), r?.amount == null ? null : Number(r.amount)));
  handle('meetingOutcomes', (since: number) => store.meetingOutcomes(Number(since) || 0));
  handle('starredIdle', (before: number) => store.starredIdle(Number(before) || 0));
  handle('searchLeads', (q: string) => store.searchLeads(String(q ?? '')));
  handle('getObjections', () => normalizeObjections(store.getJson('objections')));
  handle('saveObjections', (list: unknown) => store.setJson('objections', normalizeObjections(Array.isArray(list) ? list : [])));
  handle('openCalendar', async (kind: string, event: CalendarEvent) => {
    if (!isCalendarEvent(event)) throw new Error('That is not a calendar entry.');
    // The address and the file are built here from plain fields: nothing the page sends is opened as it is.
    if (kind === 'google') await shell.openExternal(googleCalendarUrl(event));
    else if (kind === 'outlook') {
      const dir = join(app.getPath('temp'), 'auto-next-dialer');
      mkdirSync(dir, { recursive: true });
      for (const f of readdirSync(dir)) if (/^appointment-\d+\.ics$/.test(f)) rmSync(join(dir, f), { force: true });
      const file = join(dir, `appointment-${Date.now()}.ics`);
      writeFileSync(file, icsText(event, String(Date.now())), 'utf8');
      const failed = await shell.openPath(file);
      if (failed) throw new Error('No calendar program opened the appointment: ' + failed);
    } else throw new Error('Blocked.');
  });
  handle('getPitch', (): PitchData => normalizePitch(store.getJson('pitch')));
  handle('savePitch', (data: PitchData) => store.setJson('pitch', normalizePitch(data)));
  handle('importPitchFile', async (): Promise<ImportedText | null> => {
    if (!win) return null;
    const pick = await dialog.showOpenDialog(win, {
      title: 'Load a pitch from a document',
      properties: ['openFile'],
      filters: [{ name: 'Documents', extensions: ['docx', 'txt', 'md'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (pick.canceled || !pick.filePaths[0]) return null;
    const file = pick.filePaths[0];
    const name = basename(file, extname(file));
    try {
      const ext = extname(file).toLowerCase();
      if (ext === '.pdf' || ext === '.doc') {
        return { name, text: '', error: `${ext.slice(1).toUpperCase()} files cannot be read. Save the pitch as a Word (.docx) or text file, or copy and paste it in.` };
      }
      const text = await documentText(file);
      if (text == null) return { name, text: '', error: 'That file is not text. Use a Word (.docx) or text file, or copy and paste the pitch in.' };
      return { name, text };
    } catch (e) {
      return { name, text: '', error: `Could not read ${basename(file)}: ${errorText(e)}` };
    }
  });
  // A document for Claude to learn from when it writes a pitch (an agenda, a brochure). It stays in this process:
  // the window only gets its name and size, and the next "write the pitch" request sends it along.
  handle('pickPitchSource', async (): Promise<SourceDoc | null> => {
    if (!win) return null;
    const pick = await dialog.showOpenDialog(win, {
      title: 'Attach a document for Claude to read',
      properties: ['openFile'],
      filters: [{ name: 'Documents', extensions: ['pdf', 'docx', 'pptx', 'txt', 'md'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (pick.canceled || !pick.filePaths[0]) return null;
    const file = pick.filePaths[0];
    const name = basename(file).slice(0, 120);
    const ext = extname(file).toLowerCase();
    pitchSource = null;
    try {
      if (ext === '.doc' || ext === '.ppt') {
        return { name, kind: 'text', size: 0, error: `Old ${ext.slice(1).toUpperCase()} files cannot be read. Save it as PDF or as ${ext === '.doc' ? 'Word (.docx)' : 'PowerPoint (.pptx)'} and attach that.` };
      }
      if (ext === '.pdf') {
        const data = await readFile(file);
        if (data.length > SOURCE_PDF_MAX_BYTES) return { name, kind: 'pdf', size: data.length, error: 'That PDF is larger than 10 MB. Attach a smaller one, or only the pages that matter.' };
        if (data.subarray(0, 5).toString('latin1') !== '%PDF-') return { name, kind: 'pdf', size: data.length, error: 'That file is not a PDF.' };
        pitchSource = { name, pdf: data.toString('base64') };
        return { name, kind: 'pdf', size: data.length };
      }
      const text = (await documentText(file))?.trim();
      if (text == null) return { name, kind: 'text', size: 0, error: 'That file cannot be read. Attach a PDF, Word (.docx), PowerPoint (.pptx) or text file.' };
      if (!text) return { name, kind: 'text', size: 0, error: `${name} has no text in it.` };
      pitchSource = { name, text: text.slice(0, SOURCE_TEXT_MAX) };
      return { name, kind: 'text', size: Math.min(text.length, SOURCE_TEXT_MAX), cut: text.length > SOURCE_TEXT_MAX };
    } catch (e) {
      return { name, kind: 'text', size: 0, error: `Could not read ${name}: ${errorText(e)}` };
    }
  });
  handle('clearPitchSource', () => {
    pitchSource = null;
  });
  handle('openDownloads', async () => {
    await shell.openExternal('https://github.com/Lp21-Apps/Auto-Dialer/releases/latest');
  });
  handle('openDefaultApps', async () => {
    if (process.platform === 'win32') await shell.openExternal('ms-settings:defaultapps');
  });
  ipcMain.on('notify', (event, title, body) => {
    if (!win || event.sender !== win.webContents || !Notification.isSupported()) return;
    const n = new Notification({ title: String(title).slice(0, 80), body: String(body).slice(0, 240) });
    n.on('click', () => {
      if (win?.isMinimized()) win.restore();
      win?.focus();
    });
    n.show();
    if (!win.isFocused()) {
      win.flashFrame(true);
      win.once('focus', () => win?.flashFrame(false));
    }
  });
  ipcMain.on('callInProgress', (event, value) => {
    if (win && event.sender === win.webContents) callInProgress = !!value;
  });

  handle('exportFile', async (req: ExportRequest): Promise<FileResult> => {
    if (!win) return { ok: false };
    const isXlsx = req.kind === 'xlsx';
    const pick = await dialog.showSaveDialog(win, {
      title: 'Export results',
      defaultPath: join(app.getPath('documents'), basename(String(req.defaultName)) + (isXlsx ? '.xlsx' : '.csv')),
      filters: [isXlsx ? { name: 'Excel workbook', extensions: ['xlsx'] } : { name: 'CSV', extensions: ['csv'] }],
    });
    if (pick.canceled || !pick.filePath) return { ok: false };
    try {
      if (req.kind === 'xlsx') await writeFile(pick.filePath, await buildXlsx(req.sheet));
      else await writeFile(pick.filePath, '﻿' + req.csv, 'utf8'); // BOM so Excel reads UTF-8
      return { ok: true, path: pick.filePath };
    } catch (e) {
      const busy = /EBUSY|EPERM|EACCES/.test(errorText(e));
      return { ok: false, error: busy ? 'Could not save: the file is open in another program. Close it and try again.' : `Could not save the file: ${errorText(e)}` };
    }
  });

  handle('importFile', async (): Promise<ImportedFile | null> => {
    if (!win) return null;
    const pick = await dialog.showOpenDialog(win, {
      title: 'Import leads',
      properties: ['openFile'],
      filters: [
        { name: 'Lead lists', extensions: ['xlsx', 'csv', 'tsv', 'txt'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (pick.canceled || !pick.filePaths[0]) return null;
    const file = pick.filePaths[0];
    const name = basename(file);
    try {
      const ext = extname(file).toLowerCase();
      if (ext === '.xls') return { name, rows: [], error: 'Old .xls files are not supported. Save it as .xlsx in Excel, or copy the rows and use Paste list.' };
      const data = await readFile(file);
      const rows = ext === '.xlsx' || ext === '.xlsm' ? await readXlsx(data) : parseDelimited(data.toString('utf8'));
      return { name, rows };
    } catch (e) {
      return { name, rows: [], error: `Could not read ${name}: ${errorText(e)}` };
    }
  });

  handle('backup', async (): Promise<FileResult> => {
    if (!win) return { ok: false };
    const pick = await dialog.showSaveDialog(win, {
      title: 'Back up all lists and results',
      defaultPath: join(app.getPath('documents'), `Auto-Next Dialer backup ${stamp()}.db`),
      filters: [{ name: 'Auto-Next Dialer backup', extensions: ['db'] }],
    });
    if (pick.canceled || !pick.filePath) return { ok: false };
    try {
      rmSync(pick.filePath, { force: true });
      await store.backupTo(pick.filePath);
      return { ok: true, path: pick.filePath };
    } catch (e) {
      return { ok: false, error: `Backup failed: ${errorText(e)}` };
    }
  });

  handle('restore', async (): Promise<FileResult> => {
    if (!win) return { ok: false };
    const pick = await dialog.showOpenDialog(win, {
      title: 'Restore from a backup',
      properties: ['openFile'],
      filters: [{ name: 'Auto-Next Dialer backup', extensions: ['db'] }],
    });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false };
    return restoreFrom(pick.filePaths[0]);
  });

  // The rep picks a folder of their own for a daily copy. A first copy is made at once, to prove the folder works.
  handle('pickBackupFolder', async (): Promise<FileResult> => {
    if (!win) return { ok: false };
    const pick = await dialog.showOpenDialog(win, { title: 'Folder for the daily backup copy', properties: ['openDirectory', 'createDirectory'] });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false };
    const folder = pick.filePaths[0];
    if (folder === dataDir() || folder.startsWith(join(dataDir(), 'backups'))) return { ok: false, error: 'That is the folder the app keeps its own data in. Choose another one, for example a folder in OneDrive.' };
    const tmp = join(dataDir(), 'backups', `copy-${Date.now()}.db`);
    try {
      mkdirSync(join(dataDir(), 'backups'), { recursive: true });
      await store.backupTo(tmp);
      const err = await copyToBackupFolder(tmp, folder);
      if (err) return { ok: false, error: `Could not write to that folder: ${err}` };
      return { ok: true, path: folder };
    } finally {
      rmSync(tmp, { force: true });
    }
  });
  handle('autoBackups', () => {
    const dir = join(dataDir(), 'backups');
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => AUTO_BACKUP.test(f))
      .map((name) => {
        const st = statSync(join(dir, name));
        return { name, at: st.mtimeMs, size: st.size };
      })
      .sort((x, y) => y.at - x.at);
  });
  handle('restoreAuto', async (name: string): Promise<FileResult> => {
    // Only a file the app made itself, by its exact name: never a path.
    if (typeof name !== 'string' || !AUTO_BACKUP.test(name)) return { ok: false, error: 'That is not an automatic backup.' };
    const file = join(dataDir(), 'backups', name);
    if (!existsSync(file)) return { ok: false, error: 'That backup is no longer there.' };
    return restoreFrom(file);
  });

  handle('openDataFolder', async () => {
    await shell.openPath(dataDir());
  });

  handle('changeDataFolder', async (): Promise<FileResult> => {
    if (!win) return { ok: false };
    const pick = await dialog.showOpenDialog(win, {
      title: 'Choose where to keep the data',
      defaultPath: dataDir(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false };
    const dir = pick.filePaths[0];
    const oldFile = dbFile();
    const target = join(dir, DB_NAME);
    if (target === oldFile) return { ok: false };
    if (existsSync(target)) {
      return { ok: false, error: 'That folder already has Auto-Next Dialer data. Choose an empty folder, or use Restore to load a backup.' };
    }
    try {
      await store.backupTo(target);
      assertDialerDatabase(target);
      store.close();
      writeFileSync(configFile(), JSON.stringify({ dataDir: dir }, null, 2));
      store = new Store(target);
      removeDbFiles(oldFile);
    } catch (e) {
      if (!store || !existsSync(dbFile())) store = new Store(oldFile);
      return { ok: false, error: `Could not move the data: ${errorText(e)}` };
    }
    callInProgress = false;
    win.webContents.reload();
    return { ok: true, path: dir };
  });

  handle('claudeWritePitch', (r: WritePitchRequest) => {
    // The attached document stays until the box it was attached in closes (clearPitchSource), so one document can
    // serve the pitch, the objection answers and the voicemails written in one go.
    return writePitch({ brief: String(r?.brief ?? ''), repName: String(r?.repName ?? ''), rules: String(r?.rules ?? '') }, r?.useDocument ? pitchSource : null);
  });
  handle('claudeWriteObjections', (r: WriteObjectionsRequest) =>
    writeObjections({
      pitch: String(r?.pitch ?? ''), wish: String(r?.wish ?? ''), repName: String(r?.repName ?? ''), rules: String(r?.rules ?? ''),
      have: Array.isArray(r?.have) ? r.have.map((t) => String(t)).slice(0, 30) : [],
    }, r?.useDocument ? pitchSource : null));
  handle('claudeWriteVoicemail', (r: WriteVoicemailRequest) =>
    writeVoicemail({ pitch: String(r?.pitch ?? ''), wish: String(r?.wish ?? ''), repName: String(r?.repName ?? ''), rules: String(r?.rules ?? '') }, r?.useDocument ? pitchSource : null));
  // The results and notes for the pitch are read here, from the database, not taken from the page.
  handle('claudeImprovePitch', (r: { script: string; pitch: string; repName: string; rules: string; wish: string }) => {
    const script = String(r?.script ?? '');
    const s = scriptResults(store.resultRows(0)).find((x) => x.script === script);
    return improvePitch({
      pitch: String(r?.pitch ?? ''),
      repName: String(r?.repName ?? ''),
      rules: String(r?.rules ?? ''),
      wish: String(r?.wish ?? ''),
      stats: { calls: s?.calls || 0, conversations: s?.conversations || 0, pitches: s?.pitches || 0, meetings: s?.meetings || 0, notInterested: s?.notInterested || 0 },
      notes: store.scriptNotes(script, IMPROVE_MAX_NOTES),
    });
  });
  // The numbers and notes for the coach are read here, from the database, not taken from the page.
  handle('claudeCoach', (r: { repName: string; rules: string }) => {
    const days = 7;
    const res = results(store.resultRows(resultsSince(days)), days);
    return coach({
      days,
      stats: { calls: res.calls, conversations: res.conversations, pitches: res.pitches, meetings: res.meetings, talkMinutes: Math.round(res.talkSec / 60) },
      prev: res.prev,
      bestHours: res.bestHours,
      countries: res.countries.map((c) => ({ country: c.country, calls: c.calls, rate: c.rate, pitches: c.pitches })),
      industries: res.industries,
      reasons: res.reasons.map((x) => ({ reason: scrub(x.reason), count: x.count })),
      notes: store.notesSince(res.days[0]?.day || 0, COACH_MAX_NOTES).map((n) => ({ status: n.status, note: scrub(n.note) })),
      repName: String(r?.repName ?? ''),
      rules: String(r?.rules ?? ''),
    });
  });
  handle('claudeBrief', (r: BriefRequest) =>
    briefLead({
      lead: r?.lead || ({} as BriefRequest['lead']),
      history: (Array.isArray(r?.history) ? r.history : []).slice(0, 50).map((h) => ({ at: Number(h?.at) || 0, status: String(h?.status ?? ''), note: String(h?.note ?? '') })),
      callbackAt: Number(r?.callbackAt) || null,
      now: Date.now(),
    }));
  handle('claudeTidy', (r: TidyRequest) => tidyNotes({ lead: r?.lead || ({} as TidyRequest['lead']), notes: String(r?.notes ?? '') }));
  handle('claudeEmail', (r: EmailDraftRequest) =>
    draftEmail({
      lead: r?.lead || ({} as EmailDraftRequest['lead']),
      repName: String(r?.repName ?? ''),
      rules: String(r?.rules ?? ''),
      template: r?.template ? { subject: String(r.template.subject ?? ''), body: String(r.template.body ?? '') } : null,
    }));
  handle('dictate', () => startDictation());
  handle('resultRows', (since: number) => store.resultRows(Number(since) || 0));
  handle('archiveLeads', (ids: string[], listId: string) => store.archiveLeads(Array.isArray(ids) ? ids.map(String) : [], String(listId)));
  handle('moveLeads', (ids: string[], from: string, to: string) => store.moveLeads(Array.isArray(ids) ? ids.map(String).slice(0, 10_000) : [], String(from), String(to)));
  handle('unarchiveLeads', (items: { id: string; position: number }[], listId: string) =>
    store.unarchiveLeads((Array.isArray(items) ? items : []).map((i) => ({ id: String(i?.id), position: Number(i?.position) || 0 })), String(listId)));
  handle('getLists', () => store.getLists());
  ipcMain.on('logError', (event, message) => {
    if (win && event.sender === win.webContents) logError('window', String(message ?? ''));
  });
  handle('saveReport', async (): Promise<FileResult> => {
    if (!win) return { ok: false };
    const pick = await dialog.showSaveDialog(win, {
      title: 'Save a problem report',
      defaultPath: join(app.getPath('documents'), `Auto-Next-Dialer-report-${stamp()}.txt`),
      filters: [{ name: 'Text file', extensions: ['txt'] }],
    });
    if (pick.canceled || !pick.filePath) return { ok: false };
    try {
      const text = reportText({
        version: app.getVersion(),
        os: `${process.platform} ${release()} (${process.arch}), Electron ${process.versions.electron}`,
        now: Date.now(),
        settings: { ...store.getSettings(), repName: '', tailorRules: '', quickNotes: [] },
        ...store.counts(),
        sheetConnected: !!getSheetsConfig().url,
        claudeConnected: getClaudeConfig().hasKey,
        errors: errorLog,
      });
      await writeFile(pick.filePath, text, 'utf8');
      return { ok: true, path: pick.filePath };
    } catch (e) {
      return { ok: false, error: `Could not save the report: ${errorText(e)}` };
    }
  });
  handle('checkForUpdates', () => checkForUpdates(true));
  handle('installUpdate', async () => {
    if (!updaterReady) return;
    closeConfirmed = true;
    (await loadUpdater()).quitAndInstall();
  });
}

/* ---------- Auto-update --------------------------------------------------- */

let updaterReady = false;
let updaterWired = false;
/** The newer version the last check found. Empty when this is the latest. */
let newerVersion = '';
/** The check that is running was started by the rep, so its outcome is always reported. */
let manualCheck = false;

const sendUpdate = (status: UpdateStatus) => win?.webContents.send('updateStatus', status);

async function loadUpdater() {
  const mod = await import('electron-updater');
  return (mod.default ?? mod).autoUpdater;
}

async function checkForUpdates(manual: boolean): Promise<void> {
  manualCheck = manual;
  if (!app.isPackaged) {
    if (manual) sendUpdate({ state: 'unsupported' });
    return;
  }
  try {
    const autoUpdater = await loadUpdater();
    if (!updaterWired) {
      updaterWired = true;
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true; // never restarts in the middle of a calling session
      autoUpdater.on('checking-for-update', () => sendUpdate({ state: 'checking' }));
      autoUpdater.on('update-not-available', () => {
        newerVersion = '';
        sendUpdate({ state: 'none' });
      });
      autoUpdater.on('update-available', (i) => {
        newerVersion = i.version;
        sendUpdate({ state: 'available', version: i.version });
      });
      autoUpdater.on('download-progress', (p) => sendUpdate({ state: 'downloading', version: newerVersion, percent: Math.round(p.percent) }));
      autoUpdater.on('update-downloaded', (i) => {
        updaterReady = true;
        sendUpdate({ state: 'ready', version: i.version });
      });
      autoUpdater.on('error', (e) => {
        console.error('Update check failed:', e);
        // A newer version is known but would not download: say so, with a way to get it by hand.
        if (newerVersion && !updaterReady) sendUpdate({ state: 'manual', version: newerVersion });
        else if (manualCheck) sendUpdate({ state: 'error', message: errorText(e) });
      });
    }
    await autoUpdater.checkForUpdates();
  } catch (e) {
    console.error('Update check failed:', e);
    if (manual) sendUpdate({ state: 'error', message: errorText(e) });
  }
}

/* ---------- App life cycle -------------------------------------------------- */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.lp21apps.autonextdialer');
    nativeTheme.themeSource = 'system'; // follow the Windows light / dark setting until the rep's own choice is read
    if (app.isPackaged) Menu.setApplicationMenu(null);

    // The page needs no camera, microphone, location or notifications. Copying the number is allowed.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));

    try {
      store = new Store(dbFile());
    } catch (e) {
      dialog.showErrorBox('Auto-Next Dialer could not open its data', `${errorText(e)}\n\nData file: ${dbFile()}`);
      app.exit(1);
      return;
    }
    registerIpc();
    createWindow();
    void autoBackup();
    setInterval(() => void autoBackup(), 3 * 60 * 60 * 1000); // an app left open overnight still gets its daily backup
    setTimeout(() => void checkForUpdates(false), 8000);
    setInterval(() => void checkForUpdates(false), 4 * 60 * 60 * 1000);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    try {
      store?.close();
    } catch {
      /* quitting anyway */
    }
  });
}
