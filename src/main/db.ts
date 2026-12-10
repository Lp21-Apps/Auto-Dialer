import Database from 'better-sqlite3';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgendaItem, SearchHit } from '../shared/daily';
import type { DncEntry, Elsewhere } from '../shared/extras';
import { ARCHIVE_LIST_NAME, isArchiveName, type ResultRow } from '../shared/insights';
import { STATUSES } from '../shared/statuses';
import type { PipelineRow } from '../shared/pipeline';
import { MEETING_OUTCOMES, type DayTotal, type MeetingOutcome, type MeetingOutcomeRow } from '../shared/streaks';
import { recleanLead } from '../shared/phone';
import {
  DEFAULT_SETTINGS, MAX_LEADS_PER_LIST, normalizeSettings, REASON_MAX, uid,
  type CallList, type CallRecord, type Lead, type ListInfo, type Settings, type StatusKey,
} from '../shared/types';

const SCHEMA_VERSION = 13;
/** Calls made in a practice list never count. */
const NOT_PRACTICE = 'list_id NOT IN (SELECT id FROM lists WHERE practice = 1)';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS lists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  practice INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  position REAL NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT '',
  industry TEXT NOT NULL DEFAULT '',
  mobile_raw TEXT NOT NULL DEFAULT '',
  work_raw TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  linkedin TEXT NOT NULL DEFAULT '',
  starred INTEGER NOT NULL DEFAULT 0,
  prior_calls TEXT NOT NULL DEFAULT '[]',
  number TEXT NOT NULL DEFAULT '',
  number_warning TEXT NOT NULL DEFAULT '',
  dial_work INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'Queued',
  prev_status TEXT,
  pending_retry INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  round_start INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  last_called_at INTEGER,
  hold_until INTEGER,
  callback_at INTEGER,
  total_call_seconds INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS leads_list ON leads(list_id, position);
CREATE TABLE IF NOT EXISTS call_records (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  duration_sec INTEGER NOT NULL,
  status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'uri',
  user_name TEXT,
  script TEXT,
  reason TEXT,
  number TEXT
);
CREATE INDEX IF NOT EXISTS records_list ON call_records(list_id, ended_at);
CREATE INDEX IF NOT EXISTS records_lead ON call_records(lead_id);
CREATE TABLE IF NOT EXISTS dnc (
  number TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  added_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lead_pitch (
  lead_id TEXT PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meeting_outcomes (
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  meeting_at INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  amount REAL,
  at INTEGER NOT NULL,
  PRIMARY KEY (lead_id, meeting_at)
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

interface LeadRow {
  id: string; list_id: string; position: number; name: string; company: string; title: string; country: string;
  timezone: string; industry: string; work_raw: string; email: string; linkedin: string; prior_calls: string;
  mobile_raw: string; number: string; number_warning: string; dial_work?: number; starred?: number; status: string; prev_status: string | null;
  pending_retry: number; attempts: number; round_start?: number; notes: string; last_called_at: number | null; hold_until: number | null; callback_at: number | null; total_call_seconds: number; created_at: number;
}
interface RecordRow {
  id: string; lead_id: string; list_id: string; started_at: number; ended_at: number; duration_sec: number;
  status: string; note: string; source: string; user_name: string | null; script?: string | null; reason?: string | null;
  number?: string | null;
}

const parseStamps = (json: string | null): number[] => {
  try {
    const a = JSON.parse(json || '[]');
    return Array.isArray(a) ? a.filter((n) => typeof n === 'number') : [];
  } catch {
    return [];
  }
};

const toLead = (r: LeadRow): Lead => ({
  id: r.id, listId: r.list_id, position: r.position, name: r.name, company: r.company, title: r.title, country: r.country,
  timezone: r.timezone || '', industry: r.industry || '', workRaw: r.work_raw || '', email: r.email || '', linkedin: r.linkedin || '', priorCalls: parseStamps(r.prior_calls),
  mobileRaw: r.mobile_raw, number: r.number, numberWarning: r.number_warning, dialWork: !!r.dial_work, status: r.status as StatusKey,
  prevStatus: (r.prev_status as StatusKey | null) || null, pendingRetry: !!r.pending_retry, attempts: r.attempts, roundStart: r.round_start || 0, notes: r.notes,
  lastCalledAt: r.last_called_at || null, holdUntil: r.hold_until || null, callbackAt: r.callback_at || null, totalCallSeconds: r.total_call_seconds, createdAt: r.created_at, starred: !!r.starred,
});
const fromLead = (l: Lead) => ({
  id: l.id, list_id: l.listId, position: l.position, name: l.name, company: l.company, title: l.title, country: l.country,
  timezone: l.timezone || '', industry: l.industry || '', work_raw: l.workRaw || '', email: l.email || '', linkedin: l.linkedin || '', prior_calls: JSON.stringify(l.priorCalls || []),
  mobile_raw: l.mobileRaw, number: l.number, number_warning: l.numberWarning, dial_work: l.dialWork ? 1 : 0, status: l.status, prev_status: l.prevStatus,
  pending_retry: l.pendingRetry ? 1 : 0, attempts: l.attempts, round_start: Math.max(0, l.roundStart || 0), notes: l.notes, last_called_at: l.lastCalledAt, hold_until: l.holdUntil ?? null, callback_at: l.callbackAt ?? null,
  total_call_seconds: l.totalCallSeconds, created_at: l.createdAt, starred: l.starred ? 1 : 0,
});
const toRecord = (r: RecordRow): CallRecord => ({
  id: r.id, leadId: r.lead_id, listId: r.list_id, startedAt: r.started_at, endedAt: r.ended_at, durationSec: r.duration_sec,
  status: r.status as StatusKey, note: r.note, source: r.source === 'api' ? 'api' : 'uri', userName: r.user_name || undefined,
  ...(r.script ? { script: r.script } : {}),
  ...(r.reason ? { reason: r.reason } : {}),
  ...(r.number ? { number: r.number } : {}),
});

/** Why the data file could not be opened. Set on the errors Store throws itself, next to SQLite's own codes. */
export type StoreErrorCode = 'DIALER_NEWER' | 'DIALER_UPGRADE_FAILED';
const storeError = (message: string, code: StoreErrorCode, cause?: unknown): Error =>
  Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code });

/** Throws when the file is not an Auto-Next Dialer database. */
export function assertDialerDatabase(file: string): void {
  let db: Database.Database | null = null;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    for (const t of ['lists', 'leads', 'call_records', 'settings']) {
      if (!tables.includes(t)) throw new Error('This file is not an Auto-Next Dialer backup.');
    }
    const v = db.pragma('user_version', { simple: true }) as number;
    if (v > SCHEMA_VERSION) throw new Error('This backup was made by a newer version of the app. Update the app first.');
  } catch (e) {
    if (e instanceof Error && /Auto-Next Dialer|newer version/.test(e.message)) throw e;
    throw new Error('This file is not an Auto-Next Dialer backup.');
  } finally {
    db?.close();
  }
}

export class Store {
  private db: Database.Database;
  readonly file: string;

  constructor(file: string) {
    this.file = file;
    if (file !== ':memory:' && !existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
    this.db = new Database(file);
    try {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('synchronous = NORMAL');
      this.db.pragma('foreign_keys = ON');
      // SQLite only folds case for A to Z. Names here are also Cyrillic or have accents.
      this.db.function('ulower', { deterministic: true }, (s: unknown) => String(s ?? '').toLowerCase());
      this.migrate();
      this.recoverCallingLeads();
      this.ensureList();
    } catch (e) {
      // Let go of the file: on Windows an open handle would stop it being moved aside or replaced.
      try {
        this.db.close();
      } catch {
        /* already closed */
      }
      throw e;
    }
  }

  /** False once the database was closed (before a restore or a move of the data folder). */
  get isOpen(): boolean {
    return this.db.open;
  }

  private migrate(): void {
    const v = this.db.pragma('user_version', { simple: true }) as number;
    if (v > SCHEMA_VERSION) throw storeError('This data was created by a newer version of Auto-Next Dialer. Please update the app.', 'DIALER_NEWER');
    if (v === SCHEMA_VERSION) return;
    if (v >= 1) this.copyBeforeUpgrade(v);
    try {
      // All steps and the new version number go in together, or none of them: a step that fails halfway
      // must not leave columns behind that the next start would try to add again.
      this.db.transaction(() => this.upgrade(v))();
    } catch (e) {
      throw storeError(`The data could not be upgraded to this version of the app: ${e instanceof Error ? e.message : String(e)}`, 'DIALER_UPGRADE_FAILED', e);
    }
  }

  /**
   * A copy of the data as it was before an upgrade, in the backups folder. VACUUM INTO gives a consistent copy that
   * includes changes still in the -wal file. Not being able to make it does not stop the upgrade, which goes in
   * one transaction anyway.
   */
  private copyBeforeUpgrade(v: number): void {
    if (this.file === ':memory:' || !this.file) return;
    try {
      const dir = join(dirname(this.file), 'backups');
      mkdirSync(dir, { recursive: true });
      const target = join(dir, `before-upgrade-v${v}.db`);
      rmSync(target, { force: true });
      this.db.prepare('VACUUM INTO ?').run(target);
    } catch (e) {
      console.error('Copy before the upgrade failed:', e);
    }
  }

  private upgrade(v: number): void {
    if (v < 1) {
      this.db.exec(SCHEMA); // a new database gets the latest schema in one go
    } else {
      if (v < 2) {
        // 1.1: Timezone, Industry, Work Number and Email columns from the CRM sheet, and the 2-week hold.
        this.db.exec(`ALTER TABLE leads ADD COLUMN timezone TEXT NOT NULL DEFAULT '';
                      ALTER TABLE leads ADD COLUMN industry TEXT NOT NULL DEFAULT '';
                      ALTER TABLE leads ADD COLUMN work_raw TEXT NOT NULL DEFAULT '';
                      ALTER TABLE leads ADD COLUMN email TEXT NOT NULL DEFAULT '';
                      ALTER TABLE leads ADD COLUMN hold_until INTEGER;`);
      }
      if (v < 3) {
        // 1.3: the time agreed for a callback.
        this.db.exec('ALTER TABLE leads ADD COLUMN callback_at INTEGER;');
      }
      if (v < 4) {
        // 1.5: LinkedIn, and the call dates a lead had before it was imported.
        this.db.exec(`ALTER TABLE leads ADD COLUMN linkedin TEXT NOT NULL DEFAULT '';
                      ALTER TABLE leads ADD COLUMN prior_calls TEXT NOT NULL DEFAULT '[]';`);
      }
      if (v < 5) {
        // 1.7: the pitch tailored for a lead.
        this.db.exec(`CREATE TABLE IF NOT EXISTS lead_pitch (
          lead_id TEXT PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE, text TEXT NOT NULL, created_at INTEGER NOT NULL);`);
      }
      if (v < 6) {
        // 1.8: the do-not-call list, shared by every list.
        this.db.exec(`CREATE TABLE IF NOT EXISTS dnc (
          number TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', added_at INTEGER NOT NULL);`);
      }
      if (v < 7) {
        // 1.9: dial the work number instead of the mobile.
        this.db.exec('ALTER TABLE leads ADD COLUMN dial_work INTEGER NOT NULL DEFAULT 0;');
      }
      if (v < 8) {
        // 1.12: which pitch was showing during a call.
        this.db.exec('ALTER TABLE call_records ADD COLUMN script TEXT;');
      }
      if (v < 9) {
        // 1.16: a star on a lead.
        this.db.exec('ALTER TABLE leads ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;');
      }
      if (v < 10) {
        // 1.17: why a lead said no.
        this.db.exec('ALTER TABLE call_records ADD COLUMN reason TEXT;');
      }
      if (v < 11) {
        // 1.18: a practice list that never dials or counts, and how a booked meeting went.
        this.db.exec(`ALTER TABLE lists ADD COLUMN practice INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS meeting_outcomes (
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  meeting_at INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  amount REAL,
  at INTEGER NOT NULL,
  PRIMARY KEY (lead_id, meeting_at)
);
`);
      }
      if (v < 12) {
        // 1.22: where the current round of calls started (a new number starts a new round).
        this.db.exec('ALTER TABLE leads ADD COLUMN round_start INTEGER NOT NULL DEFAULT 0;');
      }
      if (v < 13) {
        // 1.22: the number each call went to, which can differ from the lead's number today (mobile, then work).
        this.db.exec('ALTER TABLE call_records ADD COLUMN number TEXT;');
      }
      // Future schema changes: add "if (v < 14) { ... }" steps here.
    }
    this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }

  /** After a crash or power cut, a lead stuck in "Calling" goes back to its previous status. */
  private recoverCallingLeads(): void {
    this.db.prepare("UPDATE leads SET status = COALESCE(prev_status, 'Queued'), prev_status = NULL WHERE status = 'Calling'").run();
  }

  private ensureList(): void {
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM lists').get() as { n: number }).n;
    if (!n) this.saveList({ id: uid(), name: 'My call list', createdAt: Date.now(), archived: false });
  }

  /* ---------- Settings ---------- */

  private getValue(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r ? r.value : null;
  }
  private setValue(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  /** Small JSON documents kept next to the settings (the pitch scripts). */
  getJson(key: string): unknown {
    try {
      return JSON.parse(this.getValue(key) || 'null');
    } catch {
      return null;
    }
  }
  setJson(key: string, value: unknown): void {
    this.setValue(key, JSON.stringify(value));
  }

  getSettings(): Settings {
    try {
      // The automated tests start a fresh profile with a few settings of their own (AUTO_DIALER_TEST_SETTINGS).
      const saved = this.getValue('settings');
      const s = normalizeSettings(JSON.parse(saved || process.env.AUTO_DIALER_TEST_SETTINGS || 'null'));
      // 1.21: the sheet and the list are linked by default: results are sent as they are tapped and the sheet is checked
      // every 5 minutes. Settings saved before that had both off: moved over once.
      if (saved && !this.getValue('autoPull5')) {
        this.setValue('autoPull5', '1');
        if (!s.sheetAutoPullMin) s.sheetAutoPullMin = 5;
        s.sheetAutoSend = true;
        this.setValue('settings', JSON.stringify(s));
      }
      return s;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  saveSettings(input: Settings): Settings {
    const before = this.getSettings();
    const next = normalizeSettings(input);
    this.setValue('settings', JSON.stringify(next));
    this.setValue('autoPull5', '1');
    if (before.defaultCountry !== next.defaultCountry) this.recleanNumbers(next.defaultCountry);
    return next;
  }

  /** The default country changed: clean every stored number again. */
  private recleanNumbers(defaultCountry: string): void {
    const rows = this.db.prepare('SELECT id, mobile_raw, work_raw, country, number, number_warning, dial_work FROM leads').all() as LeadRow[];
    const upd = this.db.prepare('UPDATE leads SET number = ?, number_warning = ? WHERE id = ?');
    this.db.transaction(() => {
      for (const r of rows) {
        const before = { mobileRaw: r.mobile_raw, workRaw: r.work_raw || '', country: r.country, number: r.number, numberWarning: r.number_warning, dialWork: !!r.dial_work };
        const after = recleanLead(before, defaultCountry);
        if (after !== before) upd.run(after.number, after.numberWarning, r.id);
      }
    })();
  }

  /* ---------- Lists ---------- */

  getLists(): ListInfo[] {
    const rows = this.db
      .prepare(
        `SELECT l.id, l.name, l.created_at, l.archived, l.practice, (SELECT COUNT(*) FROM leads WHERE list_id = l.id) AS lead_count
         FROM lists l ORDER BY l.created_at, l.rowid`,
      )
      .all() as { id: string; name: string; created_at: number; archived: number; practice: number; lead_count: number }[];
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, archived: !!r.archived, leadCount: r.lead_count, ...(r.practice ? { practice: true } : {}) }));
  }

  getActiveListId(): string {
    const lists = this.getLists();
    const id = this.getValue('activeListId');
    return lists.some((l) => l.id === id) ? id! : lists[0].id;
  }

  setActiveList(id: string): void {
    this.setValue('activeListId', id);
  }

  saveList(list: CallList): void {
    this.db
      .prepare(
        `INSERT INTO lists (id, name, created_at, archived, practice) VALUES (@id, @name, @createdAt, @archived, @practice)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, archived = excluded.archived`,
      )
      .run({ id: list.id, name: list.name, createdAt: list.createdAt, archived: list.archived ? 1 : 0, practice: list.practice ? 1 : 0 });
  }

  deleteList(id: string): void {
    this.db.prepare('DELETE FROM lists WHERE id = ?').run(id);
    this.ensureList();
  }

  clearList(id: string): void {
    this.db.prepare('DELETE FROM leads WHERE list_id = ?').run(id); // call records go with their leads
  }

  loadList(id: string): { leads: Lead[]; records: CallRecord[] } {
    const leads = (this.db.prepare('SELECT * FROM leads WHERE list_id = ? ORDER BY position, created_at').all(id) as LeadRow[]).map(toLead);
    const records = (this.db.prepare('SELECT * FROM call_records WHERE list_id = ? ORDER BY ended_at').all(id) as RecordRow[]).map(toRecord);
    return { leads, records };
  }

  /* ---------- Leads and call records ---------- */

  saveLeads(leads: Lead[]): void {
    if (!leads.length) return;
    const stmt = this.db.prepare(
      `INSERT INTO leads (id, list_id, position, name, company, title, country, timezone, industry, mobile_raw, work_raw, email, linkedin, prior_calls, number, number_warning, dial_work, status,
         prev_status, pending_retry, attempts, round_start, notes, last_called_at, hold_until, callback_at, total_call_seconds, created_at, starred)
       VALUES (@id, @list_id, @position, @name, @company, @title, @country, @timezone, @industry, @mobile_raw, @work_raw, @email, @linkedin, @prior_calls, @number, @number_warning, @dial_work, @status,
         @prev_status, @pending_retry, @attempts, @round_start, @notes, @last_called_at, @hold_until, @callback_at, @total_call_seconds, @created_at, @starred)
       ON CONFLICT(id) DO UPDATE SET
         list_id = excluded.list_id, position = excluded.position, name = excluded.name, company = excluded.company,
         title = excluded.title, country = excluded.country, timezone = excluded.timezone, industry = excluded.industry, mobile_raw = excluded.mobile_raw, work_raw = excluded.work_raw, email = excluded.email, linkedin = excluded.linkedin, prior_calls = excluded.prior_calls, number = excluded.number,
         number_warning = excluded.number_warning, dial_work = excluded.dial_work, status = excluded.status, prev_status = excluded.prev_status,
         pending_retry = excluded.pending_retry, attempts = excluded.attempts, round_start = excluded.round_start, notes = excluded.notes,
         last_called_at = excluded.last_called_at, hold_until = excluded.hold_until, callback_at = excluded.callback_at, total_call_seconds = excluded.total_call_seconds, starred = excluded.starred`,
    );
    this.db.transaction(() => {
      for (const l of leads) stmt.run(fromLead(l));
    })();
  }

  deleteLeads(ids: string[]): void {
    const stmt = this.db.prepare('DELETE FROM leads WHERE id = ?');
    this.db.transaction(() => {
      for (const id of ids) stmt.run(id);
    })();
  }

  addRecord(r: CallRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO call_records (id, lead_id, list_id, started_at, ended_at, duration_sec, status, note, source, user_name, script, reason, number)
         VALUES (@id, @leadId, @listId, @startedAt, @endedAt, @durationSec, @status, @note, @source, @userName, @script, @reason, @number)`,
      )
      .run({
        ...r,
        userName: r.userName || null,
        script: r.script ? String(r.script).slice(0, 80) : null,
        reason: r.reason ? String(r.reason).slice(0, REASON_MAX) : null,
        // Records from an older window, or brought back by an undo, may not have it.
        number: r.number ? String(r.number).slice(0, 32) : null,
      });
  }

  deleteRecords(ids: string[]): void {
    const stmt = this.db.prepare('DELETE FROM call_records WHERE id = ?');
    this.db.transaction(() => {
      for (const id of ids) stmt.run(id);
    })();
  }

  deleteRecordsForList(listId: string): void {
    this.db.prepare('DELETE FROM call_records WHERE list_id = ?').run(listId);
  }

  /* ---------- Do-not-call list, other lists, call statistics ---------- */

  dncList(): DncEntry[] {
    return (this.db.prepare('SELECT number, name, reason, added_at FROM dnc ORDER BY added_at DESC').all() as { number: string; name: string; reason: string; added_at: number }[])
      .map((r) => ({ number: r.number, name: r.name, reason: r.reason, addedAt: r.added_at }));
  }

  dncAdd(entries: DncEntry[]): void {
    const stmt = this.db.prepare('INSERT INTO dnc (number, name, reason, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(number) DO NOTHING');
    this.db.transaction(() => {
      for (const e of entries) if (e.number) stmt.run(e.number, e.name || '', e.reason || '', e.addedAt || Date.now());
    })();
  }

  dncRemove(numbers: string[]): void {
    const stmt = this.db.prepare('DELETE FROM dnc WHERE number = ?');
    this.db.transaction(() => {
      for (const n of numbers) stmt.run(n);
    })();
  }

  /** Which of these numbers are already in another list, and with what result there. */
  findElsewhere(numbers: string[], excludeListId: string): Elsewhere[] {
    const out: Elsewhere[] = [];
    const stmt = this.db.prepare(
      `SELECT l.number, l.name, l.status, l.prev_status, s.name AS list_name FROM leads l JOIN lists s ON s.id = l.list_id
       WHERE l.number = ? AND l.list_id <> ? LIMIT 1`,
    );
    for (const n of new Set(numbers.filter(Boolean))) {
      const r = stmt.get(n, excludeListId) as { number: string; name: string; status: string; prev_status: string | null; list_name: string } | undefined;
      if (r) out.push({ number: r.number, name: r.name, listName: r.list_name, status: r.status === 'Calling' ? r.prev_status || 'Queued' : r.status });
    }
    return out;
  }

  /** Every recorded call with the lead's country, for learning the best hours to call. */
  callStats(): { country: string; startedAt: number; status: string }[] {
    return (this.db.prepare('SELECT l.country AS country, r.started_at AS started_at, r.status AS status FROM call_records r JOIN leads l ON l.id = r.lead_id WHERE r.list_id NOT IN (SELECT id FROM lists WHERE practice = 1)').all() as
      { country: string; started_at: number; status: string }[]).map((r) => ({ country: r.country, startedAt: r.started_at, status: r.status }));
  }

  addRecords(records: CallRecord[]): void {
    this.db.transaction(() => {
      for (const r of records) this.addRecord(r);
    })();
  }

  /* ---------- Results, archive and counts ---------- */
  /** Every call since a moment with the country of its lead, for the rep's results page. */
  resultRows(since: number): ResultRow[] {
    return (this.db
      .prepare(
        `SELECT r.started_at AS started_at, r.duration_sec AS duration_sec, r.status AS status, l.country AS country, l.industry AS industry,
                r.lead_id AS lead_id, s.name AS list_name, r.script AS script, r.reason AS reason
         FROM call_records r JOIN leads l ON l.id = r.lead_id JOIN lists s ON s.id = r.list_id
         WHERE r.started_at >= ? AND s.practice = 0 ORDER BY r.started_at`,
      )
      .all(Number(since) || 0) as { started_at: number; duration_sec: number; status: string; country: string; industry: string; lead_id: string; list_name: string; script: string | null; reason: string | null }[])
      .map((r) => ({ startedAt: r.started_at, durationSec: r.duration_sec, status: r.status, country: r.country, industry: r.industry || '', leadId: r.lead_id, listName: r.list_name, script: r.script || '', reason: r.reason || '' }));
  }

  /** The notes written on calls made with one pitch, newest first, for improving that pitch. */
  scriptNotes(script: string, limit = 40): { status: string; note: string }[] {
    return this.db
      .prepare("SELECT status, note FROM call_records WHERE script = ? AND list_id NOT IN (SELECT id FROM lists WHERE practice = 1) AND TRIM(note) <> '' ORDER BY started_at DESC LIMIT ?")
      .all(String(script), Math.max(1, Math.min(200, Number(limit) || 40))) as { status: string; note: string }[];
  }

  /** Notes written on calls since a moment, newest first, with the result of the call. For the coach. */
  notesSince(since: number, limit = 50): { status: string; note: string }[] {
    return this.db
      .prepare("SELECT status, note FROM call_records WHERE started_at >= ? AND list_id NOT IN (SELECT id FROM lists WHERE practice = 1) AND TRIM(note) <> '' ORDER BY started_at DESC LIMIT ?")
      .all(Number(since) || 0, Math.max(1, Math.min(200, Number(limit) || 50))) as { status: string; note: string }[];
  }

  /**
   * Move leads, with their call history, from one list into the list named "Archive" (made when it does not exist yet).
   * Returns the archive list's id and how many leads moved.
   */
  archiveLeads(ids: string[], fromListId: string, now = Date.now()): { listId: string; moved: number } {
    let moved = 0;
    let listId = '';
    // The archive is not archived into itself (or into a second list of the same name).
    const from = this.db.prepare('SELECT name FROM lists WHERE id = ?').get(fromListId) as { name: string } | undefined;
    if (!from || isArchiveName(from.name)) return { listId: fromListId, moved: 0 };
    this.db.transaction(() => {
      const found = this.db.prepare('SELECT id FROM lists WHERE lower(trim(name)) = ? ORDER BY created_at LIMIT 1').get(ARCHIVE_LIST_NAME.toLowerCase()) as { id: string } | undefined;
      listId = found?.id || uid();
      if (!found) this.db.prepare('INSERT INTO lists (id, name, created_at, archived) VALUES (?, ?, ?, 0)').run(listId, ARCHIVE_LIST_NAME, now);
      let pos = ((this.db.prepare('SELECT MAX(position) AS m FROM leads WHERE list_id = ?').get(listId) as { m: number | null }).m || 0) + 1;
      const room = MAX_LEADS_PER_LIST - (this.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE list_id = ?').get(listId) as { n: number }).n;
      const move = this.db.prepare("UPDATE leads SET list_id = ?, position = ?, status = CASE WHEN status = 'Calling' THEN COALESCE(prev_status, 'Queued') ELSE status END WHERE id = ? AND list_id = ?");
      const moveRecords = this.db.prepare('UPDATE call_records SET list_id = ? WHERE lead_id = ?');
      for (const id of ids.slice(0, Math.max(0, room))) {
        if (move.run(listId, pos++, String(id), fromListId).changes) {
          moveRecords.run(listId, String(id));
          moved++;
        }
      }
    })();
    return { listId, moved };
  }

  /** Move leads, with their call history, to another list, after the leads already there. As many as fit. */
  moveLeads(ids: string[], fromListId: string, toListId: string): { moved: number } {
    let moved = 0;
    if (fromListId === toListId) return { moved };
    this.db.transaction(() => {
      if (!this.db.prepare('SELECT 1 FROM lists WHERE id = ?').get(toListId)) return;
      let pos = ((this.db.prepare('SELECT MAX(position) AS m FROM leads WHERE list_id = ?').get(toListId) as { m: number | null }).m || 0) + 1;
      const room = MAX_LEADS_PER_LIST - (this.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE list_id = ?').get(toListId) as { n: number }).n;
      const move = this.db.prepare("UPDATE leads SET list_id = ?, position = ?, status = CASE WHEN status = 'Calling' THEN COALESCE(prev_status, 'Queued') ELSE status END WHERE id = ? AND list_id = ?");
      const moveRecords = this.db.prepare('UPDATE call_records SET list_id = ? WHERE lead_id = ?');
      for (const id of ids.slice(0, Math.max(0, room))) {
        if (move.run(toListId, pos++, String(id), fromListId).changes) {
          moveRecords.run(toListId, String(id));
          moved++;
        }
      }
    })();
    return { moved };
  }

  /** Take an archive move back: the leads return to their list, at the places they had, with their call history. */
  unarchiveLeads(items: { id: string; position: number }[], toListId: string): number {
    let moved = 0;
    this.db.transaction(() => {
      if (!this.db.prepare('SELECT 1 FROM lists WHERE id = ?').get(toListId)) return;
      const move = this.db.prepare('UPDATE leads SET list_id = ?, position = ? WHERE id = ? AND list_id <> ?');
      const moveRecords = this.db.prepare('UPDATE call_records SET list_id = ? WHERE lead_id = ?');
      for (const it of items) {
        if (move.run(toListId, Number(it.position) || 0, String(it.id), toListId).changes) {
          moveRecords.run(toListId, String(it.id));
          moved++;
        }
      }
    })();
    return moved;
  }

  /** How much is stored, for a problem report. No lead details. */
  counts(): { lists: number; leads: number; calls: number } {
    const n = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return { lists: n('SELECT COUNT(*) AS n FROM lists'), leads: n('SELECT COUNT(*) AS n FROM leads'), calls: n('SELECT COUNT(*) AS n FROM call_records') };
  }

  /* ---------- Today, agenda and search, across every list ---------- */
  /** Every call made since a moment, in every list. */
  recordsSince(since: number): CallRecord[] {
    return (this.db.prepare('SELECT * FROM call_records WHERE ended_at >= ? AND list_id NOT IN (SELECT id FROM lists WHERE practice = 1) ORDER BY ended_at').all(Number(since) || 0) as RecordRow[]).map(toRecord);
  }
  /** Every lead with a callback, follow-up or meeting time, in every list. */
  agenda(): AgendaItem[] {
    const keys = STATUSES.filter((s) => s.schedules).map((s) => s.key);
    const rows = this.db
      .prepare(
        `SELECT l.id, l.list_id, s.name AS list_name, l.name, l.company, l.number, l.status, l.callback_at, l.timezone
         FROM leads l JOIN lists s ON s.id = l.list_id
         WHERE l.callback_at IS NOT NULL AND s.practice = 0 AND lower(trim(s.name)) <> 'archive' AND l.status IN (${keys.map(() => '?').join(',')}) ORDER BY l.callback_at LIMIT 2000`,
      )
      .all(...keys) as { id: string; list_id: string; list_name: string; name: string; company: string; number: string; status: string; callback_at: number; timezone: string }[];
    return rows.map((r) => ({ id: r.id, listId: r.list_id, listName: r.list_name, name: r.name, company: r.company, number: r.number, status: r.status, callbackAt: r.callback_at, timezone: r.timezone || '' }));
  }
  /**
   * Starred leads nobody called since `before`: still to be worked, with no call agreed. `callbackAt` holds the
   * time of the last call (or when the lead was added, if it was never called).
   */
  starredIdle(before: number): AgendaItem[] {
    const gone = STATUSES.filter((s) => s.removes || s.noAutoCall).map((s) => s.key);
    const rows = this.db
      .prepare(
        `SELECT l.id, l.list_id, s.name AS list_name, l.name, l.company, l.number, l.status, COALESCE(l.last_called_at, l.created_at) AS touched, l.timezone
         FROM leads l JOIN lists s ON s.id = l.list_id
         WHERE l.starred = 1 AND s.practice = 0 AND l.callback_at IS NULL AND l.hold_until IS NULL AND lower(trim(s.name)) <> 'archive'
           AND l.status NOT IN (${gone.map(() => '?').join(',')}) AND COALESCE(l.last_called_at, l.created_at) < ?
         ORDER BY touched LIMIT 200`,
      )
      .all(...gone, Number(before) || 0) as { id: string; list_id: string; list_name: string; name: string; company: string; number: string; status: string; touched: number; timezone: string }[];
    return rows.map((r) => ({ id: r.id, listId: r.list_id, listName: r.list_name, name: r.name, company: r.company, number: r.number, status: r.status, callbackAt: r.touched, timezone: r.timezone || '' }));
  }
  /** Find people by name, company, email, number or note, in every list. */
  searchLeads(query: string): SearchHit[] {
    const q = String(query || '').trim().slice(0, 80);
    if (q.length < 2) return [];
    const like = '%' + q.toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    // A number is found however it was typed: "088 412" matches +359884127730.
    const num = digits.length >= 3 && /^[\d\s+().\/-]+$/.test(q) ? '%' + digits + '%' : null;
    const rows = this.db
      .prepare(
        `SELECT l.*, s.name AS list_name FROM leads l JOIN lists s ON s.id = l.list_id
         WHERE ulower(l.name) LIKE @like ESCAPE '\\' OR ulower(l.company) LIKE @like ESCAPE '\\' OR ulower(l.email) LIKE @like ESCAPE '\\'
            OR ulower(l.notes) LIKE @like ESCAPE '\\' OR l.mobile_raw LIKE @like ESCAPE '\\' OR l.work_raw LIKE @like ESCAPE '\\'
            OR (@num IS NOT NULL AND l.number LIKE @num)
         ORDER BY l.name COLLATE NOCASE LIMIT 60`,
      )
      .all({ like, num }) as (LeadRow & { list_name: string })[];
    return rows.map((r) => ({
      id: r.id, listId: r.list_id, listName: r.list_name, name: r.name, company: r.company, title: r.title, number: r.number, email: r.email || '',
      status: r.status === 'Calling' ? r.prev_status || 'Queued' : r.status, attempts: r.attempts, lastCalledAt: r.last_called_at || null,
      holdUntil: r.hold_until || null, notes: r.notes,
    }));
  }
  /* ---------- Streaks and meetings ---------- */
  /** Calls and pitches per calendar day (the computer's own time), for every day with a call. Practice calls are left out. */
  dayTotals(): DayTotal[] {
    const rows = this.db
      .prepare(
        `SELECT date(started_at / 1000, 'unixepoch', 'localtime') AS d, COUNT(*) AS calls,
                SUM(CASE WHEN status IN ('Pitched', 'Meeting Booked') THEN 1 ELSE 0 END) AS pitches
         FROM call_records WHERE ${NOT_PRACTICE} GROUP BY d ORDER BY d`,
      )
      .all() as { d: string; calls: number; pitches: number }[];
    return rows.map((r) => {
      const [y, m, day] = r.d.split('-').map(Number);
      return { day: new Date(y, m - 1, day).getTime(), calls: r.calls, pitches: r.pitches || 0 };
    });
  }

  /** Booked meetings whose time has passed (in the last `days` days) and that have no outcome yet. */
  meetingsToClose(now = Date.now(), days = 30): AgendaItem[] {
    const rows = this.db
      .prepare(
        `SELECT l.id, l.list_id, s.name AS list_name, l.name, l.company, l.number, l.status, l.callback_at, l.timezone
         FROM leads l JOIN lists s ON s.id = l.list_id
         WHERE l.status = 'Meeting Booked' AND l.callback_at IS NOT NULL AND l.callback_at < ? AND l.callback_at >= ?
           AND s.practice = 0 AND lower(trim(s.name)) <> 'archive'
           AND NOT EXISTS (SELECT 1 FROM meeting_outcomes o WHERE o.lead_id = l.id AND o.meeting_at = l.callback_at)
         ORDER BY l.callback_at DESC LIMIT 100`,
      )
      .all(Number(now) || 0, (Number(now) || 0) - days * 86_400_000) as { id: string; list_id: string; list_name: string; name: string; company: string; number: string; status: string; callback_at: number; timezone: string }[];
    return rows.map((r) => ({ id: r.id, listId: r.list_id, listName: r.list_name, name: r.name, company: r.company, number: r.number, status: r.status, callbackAt: r.callback_at, timezone: r.timezone || '' }));
  }

  /** Note how a meeting went. One outcome per meeting: saving again replaces it. */
  setMeetingOutcome(leadId: string, meetingAt: number, outcome: string, amount: number | null, now = Date.now()): boolean {
    if (!(MEETING_OUTCOMES as readonly string[]).includes(outcome)) return false;
    if (!this.db.prepare('SELECT 1 FROM leads WHERE id = ?').get(String(leadId))) return false;
    const sum = outcome === 'won' && Number.isFinite(Number(amount)) && Number(amount) > 0 ? Math.min(1e12, Number(amount)) : null;
    this.db
      .prepare(
        `INSERT INTO meeting_outcomes (lead_id, meeting_at, outcome, amount, at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(lead_id, meeting_at) DO UPDATE SET outcome = excluded.outcome, amount = excluded.amount, at = excluded.at`,
      )
      .run(String(leadId), Number(meetingAt) || 0, outcome, sum, now);
    return true;
  }

  /** Everyone who heard the pitch and is still in play: Pitched or Meeting Booked, with how the meeting went. */
  pipelineRows(): PipelineRow[] {
    const rows = this.db
      .prepare(
        `SELECT l.id, l.list_id, s.name AS list_name, l.name, l.company, l.number, l.status, l.callback_at, l.last_called_at, o.outcome, o.amount
         FROM leads l JOIN lists s ON s.id = l.list_id
         LEFT JOIN meeting_outcomes o ON o.lead_id = l.id AND o.meeting_at = l.callback_at
         WHERE l.status IN ('Pitched', 'Meeting Booked') AND s.practice = 0 AND lower(trim(s.name)) <> 'archive'
         ORDER BY l.last_called_at DESC LIMIT 2000`,
      )
      .all() as { id: string; list_id: string; list_name: string; name: string; company: string; number: string; status: string; callback_at: number | null; last_called_at: number | null; outcome: string | null; amount: number | null }[];
    return rows.map((r) => ({
      id: r.id, listId: r.list_id, listName: r.list_name, name: r.name, company: r.company, number: r.number, status: r.status,
      callbackAt: r.callback_at || null, lastCalledAt: r.last_called_at || null, outcome: r.outcome || '', amount: r.amount || 0,
    }));
  }

  /** How meetings went, for those that took place since a moment. */
  meetingOutcomes(since: number): MeetingOutcomeRow[] {
    return (this.db
      .prepare('SELECT outcome, amount, meeting_at FROM meeting_outcomes WHERE meeting_at >= ? ORDER BY meeting_at')
      .all(Number(since) || 0) as { outcome: string; amount: number | null; meeting_at: number }[])
      .map((r) => ({ outcome: r.outcome as MeetingOutcome, amount: r.amount || 0, meetingAt: r.meeting_at }));
  }
  /* ---------- Tailored pitches ---------- */

  getTailored(leadId: string): { text: string; at: number } | null {
    const r = this.db.prepare('SELECT text, created_at FROM lead_pitch WHERE lead_id = ?').get(leadId) as { text: string; created_at: number } | undefined;
    return r ? { text: r.text, at: r.created_at } : null;
  }

  saveTailored(leadId: string, text: string): void {
    this.db
      .prepare('INSERT INTO lead_pitch (lead_id, text, created_at) VALUES (?, ?, ?) ON CONFLICT(lead_id) DO UPDATE SET text = excluded.text, created_at = excluded.created_at')
      .run(leadId, text, Date.now());
  }

  deleteTailored(leadId: string): void {
    this.db.prepare('DELETE FROM lead_pitch WHERE lead_id = ?').run(leadId);
  }

  /* ---------- Backup ---------- */

  /** Write a consistent copy of the whole database to a file. */
  async backupTo(file: string): Promise<void> {
    await this.db.backup(file);
  }

  close(): void {
    if (!this.db.open) return;
    try {
      this.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* closing anyway */
    }
    this.db.close();
  }
}
