import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  copyToFolder, isDamagedData, latestGoodBackup, moveDatabase, pruneSafetyCopies, realFiles, replaceWithBackup, swapDatabase,
  writeAutoBackup, type FileOps,
} from '../../src/main/backups';
import { assertDialerDatabase, Store } from '../../src/main/db';
import { backupLabel, isListedBackup, isSafetyCopy } from '../../src/shared/backupNames';
import { callLogRows } from '../../src/shared/exporter';
import { makeLead } from '../../src/shared/importer';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { DEFAULT_SETTINGS, type CallRecord, type Lead } from '../../src/shared/types';

const tmpDir = () => mkdtempSync(join(tmpdir(), 'auto-dialer-data-'));
const DB = 'auto-next-dialer.db';

/** A store with one list and one lead in it. */
function storeWithLead(file: string): { store: Store; lead: Lead } {
  const store = new Store(file);
  const list = store.getLists()[0];
  const lead = makeLead({ name: 'Elena Petrova', mobile: '+359884127730', country: 'Bulgaria' }, list.id, 1);
  store.saveLeads([lead]);
  return { store, lead };
}

const call = (lead: Lead, id: string, at: number, extra: Partial<CallRecord> = {}): CallRecord => ({
  id, leadId: lead.id, listId: lead.listId, startedAt: at - 30_000, endedAt: at, durationSec: 30, status: 'No Answer', note: '', source: 'uri', ...extra,
});

/** The ids of the calls saved in a database file. */
function callIds(file: string): string[] {
  const db = new Database(file, { readonly: true });
  try {
    return (db.prepare('SELECT id FROM call_records ORDER BY id').all() as { id: string }[]).map((r) => r.id);
  } finally {
    db.close();
  }
}

/** Turn a database made by this version back into one made by 1.21 (schema version 11). */
function makeV11(file: string, keepNumberColumn = false): void {
  const db = new Database(file);
  db.exec('ALTER TABLE leads DROP COLUMN round_start;');
  if (!keepNumberColumn) db.exec('ALTER TABLE call_records DROP COLUMN number;');
  db.pragma('user_version = 11');
  db.close();
}

const columns = (file: string, table: string): string[] => {
  const db = new Database(file, { readonly: true });
  try {
    return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  } finally {
    db.close();
  }
};
const version = (file: string): number => {
  const db = new Database(file, { readonly: true });
  try {
    return db.pragma('user_version', { simple: true }) as number;
  } finally {
    db.close();
  }
};

describe('1.22: the copy in the rep\'s own folder', () => {
  it('holds the newest backup of the day, not the one from the morning', async () => {
    const dir = tmpDir();
    const { store, lead } = storeWithLead(join(dir, DB));
    const backups = join(dir, 'backups');
    const mine = join(dir, 'onedrive');
    mkdirSync(mine);

    const first = await writeAutoBackup(store, backups, '2026-12-10', 7);
    expect(first).toBe(join(backups, 'auto-2026-12-10.db'));
    await copyToFolder(store, first, mine, '2026-12-10', 7);
    const copy = join(mine, 'Auto-Next Dialer backup 2026-12-10.db');
    expect(callIds(copy)).toEqual([]);

    // A call later in the day, then the next automatic backup three hours on.
    store.addRecord(call(lead, 'r1', 5000));
    const second = await writeAutoBackup(store, backups, '2026-12-10', 7);
    expect(second).toBe(join(backups, 'auto-latest.db'));
    await copyToFolder(store, second, mine, '2026-12-10', 7);

    expect(callIds(copy)).toEqual(['r1']);
    // The start of the day is still kept on the PC, unchanged.
    expect(callIds(first)).toEqual([]);
    // Still one file per day in the rep's folder.
    expect(readdirSync(mine).filter((f) => f.endsWith('.db'))).toEqual(['Auto-Next Dialer backup 2026-12-10.db']);
    store.close();
  });

  it('keeps only the last 7 days, in both places', async () => {
    const dir = tmpDir();
    const { store } = storeWithLead(join(dir, DB));
    const backups = join(dir, 'backups');
    const mine = join(dir, 'onedrive');
    mkdirSync(mine);
    for (let d = 1; d <= 9; d++) {
      const day = `2026-12-0${d}`;
      await copyToFolder(store, await writeAutoBackup(store, backups, day, 7), mine, day, 7);
    }
    expect(readdirSync(backups).filter((f) => f.startsWith('auto-2026')).sort()[0]).toBe('auto-2026-12-03.db');
    expect(readdirSync(mine).sort()[0]).toBe('Auto-Next Dialer backup 2026-12-03.db');
    expect(readdirSync(mine)).toHaveLength(7);
    store.close();
  });
});

describe('1.22: the number each call went to', () => {
  const both = () => makeLead({ name: 'Both', mobile: '0884127731', work: '02 555 0300', country: 'Bulgaria' }, 'L', 1);

  function rig(leads: Lead[]) {
    const records: CallRecord[] = [];
    const host: EngineHost = {
      settings: () => ({ ...DEFAULT_SETTINGS, maxAttempts: 3, retrySpread: false, doubleDial: false, callingHours: false }),
      dial: async () => {},
      dialSource: () => 'uri',
      toast: () => {},
      saveLeads: () => {}, deleteLeads: () => {}, clearList: () => {}, deleteRecords: () => {}, deleteRecordsForList: () => {}, changed: () => {},
      addRecord: (r) => records.push(r),
    };
    const engine = new SessionEngine(host);
    engine.load('L', leads, []);
    return { engine, records };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 2, 10, 0, 0));
  });
  afterEach(() => vi.useRealTimers());

  it('is kept with a Wrong Number on the mobile, after the lead moved to its work number', () => {
    const { engine: e, records } = rig([both()]);
    const mobile = e.leads[0].number;
    e.start();
    e.tag('Wrong Number');
    const lead = e.leads[0];
    expect(lead.dialWork).toBe(true);
    expect(lead.number).not.toBe(mobile);
    expect(records[0].number).toBe(mobile);
    // The call log names the mobile for that call, not the work number the lead has now.
    const row = callLogRows(e.leads, e.records)[0];
    expect(row[6]).toBe(mobile);
    expect(row[7]).toBe('Wrong Number');
  });

  it('the next call on the work number is logged with the work number', () => {
    const { engine: e } = rig([both()]);
    const mobile = e.leads[0].number;
    e.start();
    e.tag('Wrong Number');
    e.start();
    e.tag('Pitched');
    const work = e.leads[0].number;
    expect(callLogRows(e.leads, e.records).map((r) => r[6])).toEqual([mobile, work]);
  });

  it('calls saved before 1.22 show the lead\'s number in the call log', () => {
    const l = makeLead({ name: 'Old', mobile: '+359884127730' }, 'L', 1);
    expect(callLogRows([l], [call(l, 'r1', 5000)])[0][6]).toBe('+359884127730');
    expect(callLogRows([l], [call(l, 'r2', 5000, { number: '+35925550300' })])[0][6]).toBe('+35925550300');
  });

  it('is saved and read back by the database, and calls without it still save', () => {
    const dir = tmpDir();
    const { store, lead } = storeWithLead(join(dir, DB));
    store.addRecord(call(lead, 'r1', 5000, { number: '+35925550300' }));
    store.addRecords([call(lead, 'r2', 6000)]);
    const { records } = store.loadList(lead.listId);
    expect(records.map((r) => [r.id, r.number])).toEqual([['r1', '+35925550300'], ['r2', undefined]]);
    store.close();
  });

  it('a 1.21 database is upgraded and keeps its calls', () => {
    const dir = tmpDir();
    const file = join(dir, DB);
    const { store, lead } = storeWithLead(file);
    store.addRecord(call(lead, 'old', 5000));
    store.close();
    makeV11(file);
    const s2 = new Store(file);
    expect(columns(file, 'call_records')).toContain('number');
    s2.addRecord(call(lead, 'new', 6000, { number: '+359884127730' }));
    expect(s2.loadList(lead.listId).records.map((r) => r.number)).toEqual([undefined, '+359884127730']);
    s2.close();
    expect(version(file)).toBe(13);
  });
});

describe('1.22: going back to a backup that fails halfway', () => {
  /** The current data (call "now") and a backup (no calls), plus the safety copy of the current data. */
  async function setup() {
    const dir = tmpDir();
    const target = join(dir, DB);
    const { store, lead } = storeWithLead(target);
    const source = join(dir, 'backups', 'auto-2026-12-09.db');
    mkdirSync(join(dir, 'backups'));
    await store.backupTo(source);
    store.addRecord(call(lead, 'now', 5000));
    const safety = join(dir, 'backups', 'before-restore-2026-12-10-1765360800000.db');
    await store.backupTo(safety);
    return { dir, target, source, safety, store };
  }
  const swap = (s: Awaited<ReturnType<typeof setup>>, files?: FileOps) =>
    swapDatabase({ current: s.store, source: s.source, target: s.target, safety: s.safety, close: () => s.store.close(), open: (f) => new Store(f), files });
  const callsIn = (st: Store) => st.loadList(st.getLists()[0].id).records.map((r) => r.id);

  it('works: the backup is open', async () => {
    const s = await setup();
    const r = swap(s);
    expect(r.error).toBeUndefined();
    expect(r.store.isOpen).toBe(true);
    expect(callsIn(r.store)).toEqual([]);
    expect(existsSync(s.target + '.new')).toBe(false);
    r.store.close();
  });

  it('a file that cannot be removed or replaced: the current data stays open and keeps saving', async () => {
    const s = await setup();
    const locked: FileOps = { ...realFiles, rename: () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); } };
    const r = swap(s, locked);
    expect(r.error).toBeTruthy();
    expect(s.store.isOpen).toBe(false);
    expect(r.store.isOpen).toBe(true);
    expect(callsIn(r.store)).toEqual(['now']);
    expect(existsSync(s.target + '.new')).toBe(false);
    r.store.close();
  });

  it('the data file is gone and the backup cannot be put in place: the safety copy opens, never an empty database', async () => {
    const s = await setup();
    const full: FileOps = {
      ...realFiles,
      rename: (from, to) => {
        realFiles.remove(to); // the old file was removed ...
        throw new Error('ENOSPC: no space left on device'); // ... and the new one did not get there
      },
    };
    const r = swap(s, full);
    expect(r.error).toBeTruthy();
    expect(callsIn(r.store)).toEqual(['now']);
    r.store.close();
  });

  it('a backup that does not open after all: the safety copy opens', async () => {
    const s = await setup();
    writeFileSync(s.source, 'not a database at all, just some text that is long enough to be read');
    const r = swap(s);
    expect(r.error).toBeTruthy();
    expect(callsIn(r.store)).toEqual(['now']);
    r.store.close();
  });

  it('the backup cannot even be copied: nothing is closed', async () => {
    const s = await setup();
    const r = swapDatabase({ current: s.store, source: join(s.dir, 'missing.db'), target: s.target, safety: s.safety, close: () => s.store.close(), open: (f) => new Store(f) });
    expect(r.error).toBeTruthy();
    expect(r.store).toBe(s.store);
    expect(s.store.isOpen).toBe(true);
    s.store.close();
  });
});

describe('1.22: moving the data folder', () => {
  async function setup() {
    const dir = tmpDir();
    const oldFile = join(dir, 'old', DB);
    mkdirSync(join(dir, 'old'));
    mkdirSync(join(dir, 'new'));
    const { store, lead } = storeWithLead(oldFile);
    store.addRecord(call(lead, 'kept', 5000));
    return { dir, oldFile, target: join(dir, 'new', DB), store };
  }
  const callsIn = (st: Store) => st.loadList(st.getLists()[0].id).records.map((r) => r.id);

  it('the new folder cannot be saved as the place of the data: the old file is open again and the new folder is left empty', async () => {
    const s = await setup();
    const r = await moveDatabase({
      current: s.store, oldFile: s.oldFile, target: s.target, open: (f) => new Store(f), check: assertDialerDatabase,
      saveConfig: () => { throw new Error('EPERM: operation not permitted'); },
    });
    expect(r.error).toBeTruthy();
    expect(r.store.file).toBe(s.oldFile);
    expect(r.store.isOpen).toBe(true);
    expect(callsIn(r.store)).toEqual(['kept']);
    expect(existsSync(s.target)).toBe(false);
    r.store.close();
  });

  it('the old file cannot be removed: the move still counts, on the new file', async () => {
    const s = await setup();
    let saved = false;
    const r = await moveDatabase({
      current: s.store, oldFile: s.oldFile, target: s.target, open: (f) => new Store(f), check: assertDialerDatabase,
      saveConfig: () => { saved = true; },
      files: { ...realFiles, remove: () => { throw new Error('EBUSY'); } },
    });
    expect(r.error).toBeUndefined();
    expect(r.leftBehind).toBeTruthy();
    expect(saved).toBe(true);
    expect(r.store.file).toBe(s.target);
    expect(callsIn(r.store)).toEqual(['kept']);
    r.store.close();
  });

  it('works', async () => {
    const s = await setup();
    const r = await moveDatabase({ current: s.store, oldFile: s.oldFile, target: s.target, open: (f) => new Store(f), check: assertDialerDatabase, saveConfig: () => {} });
    expect(r.error).toBeUndefined();
    expect(existsSync(s.oldFile)).toBe(false);
    expect(callsIn(r.store)).toEqual(['kept']);
    r.store.close();
  });
});

describe('1.22: upgrades and a data file that will not open', () => {
  it('an upgrade step that fails changes nothing: no columns half added, the version stays', () => {
    const dir = tmpDir();
    const file = join(dir, DB);
    storeWithLead(file).store.close();
    // As if an earlier, broken upgrade had added the call number column already: that step now fails.
    makeV11(file, true);
    let error: unknown;
    try {
      new Store(file);
    } catch (e) {
      error = e;
    }
    expect((error as { code?: string }).code).toBe('DIALER_UPGRADE_FAILED');
    // The file is intact at its old version: not offered as damaged, an older backup would fail the same way.
    expect(isDamagedData(error)).toBe(false);
    expect(version(file)).toBe(11);
    expect(columns(file, 'leads')).not.toContain('round_start'); // the step before it was taken back too
  });

  it('a copy of the data is kept before an upgrade', () => {
    const dir = tmpDir();
    const file = join(dir, DB);
    const { store, lead } = storeWithLead(file);
    store.addRecord(call(lead, 'r1', 5000));
    store.close();
    makeV11(file);
    new Store(file).close();
    const copy = join(dir, 'backups', 'before-upgrade-v11.db');
    expect(version(copy)).toBe(11);
    expect(callIds(copy)).toEqual(['r1']);
    // Not offered in the Backup list: it is only a way back for support.
    expect(isListedBackup('before-upgrade-v11.db')).toBe(false);
  });

  it('a damaged file is told apart from a newer version or a locked file', () => {
    const dir = tmpDir();
    const file = join(dir, DB);
    writeFileSync(file, 'x'.repeat(4096));
    let error: unknown;
    try {
      new Store(file);
    } catch (e) {
      error = e;
    }
    expect(isDamagedData(error)).toBe(true);
    expect(isDamagedData(Object.assign(new Error('newer'), { code: 'DIALER_NEWER' }))).toBe(false);
    expect(isDamagedData(Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' }))).toBe(false);
    expect(isDamagedData(Object.assign(new Error('gone'), { code: 'ENOENT' }))).toBe(false);
    expect(isDamagedData(Object.assign(new Error('corrupt'), { code: 'SQLITE_CORRUPT' }))).toBe(true);
    // An upgrade stopped by a full disk can work next time: the app offers to try again instead.
    expect(isDamagedData(Object.assign(new Error('upgrade'), { code: 'DIALER_UPGRADE_FAILED', cause: { code: 'SQLITE_FULL' } }))).toBe(false);
    expect(isDamagedData(Object.assign(new Error('upgrade'), { code: 'DIALER_UPGRADE_FAILED', cause: { code: 'SQLITE_CONSTRAINT' } }))).toBe(false);
    expect(isDamagedData(Object.assign(new Error('upgrade'), { code: 'DIALER_UPGRADE_FAILED', cause: { code: 'SQLITE_CORRUPT' } }))).toBe(true);
  });

  it('a database from a newer version is not called damaged', () => {
    const dir = tmpDir();
    const file = join(dir, DB);
    new Store(file).close();
    const db = new Database(file);
    db.pragma('user_version = 99');
    db.close();
    let error: unknown;
    try {
      new Store(file);
    } catch (e) {
      error = e;
    }
    expect((error as { code?: string }).code).toBe('DIALER_NEWER');
    expect(isDamagedData(error)).toBe(false);
  });

  it('the newest good automatic backup is opened in place of a damaged file, which is kept', async () => {
    const dir = tmpDir();
    const file = join(dir, DB);
    const backups = join(dir, 'backups');
    mkdirSync(backups);
    const { store, lead } = storeWithLead(file);
    await store.backupTo(join(backups, 'auto-2026-12-09.db'));
    store.addRecord(call(lead, 'r1', 5000));
    await store.backupTo(join(backups, 'auto-2026-12-10.db'));
    store.close();
    writeFileSync(join(backups, 'auto-latest.db'), 'damaged too');
    utimesSync(join(backups, 'auto-2026-12-09.db'), 1000, 1000);
    utimesSync(join(backups, 'auto-2026-12-10.db'), 2000, 2000);
    // auto-latest.db is the newest file, but it is not a good database: the next one is taken.
    expect(latestGoodBackup(backups, assertDialerDatabase)?.file).toBe(join(backups, 'auto-2026-12-10.db'));
    expect(latestGoodBackup(join(dir, 'nowhere'), assertDialerDatabase)).toBeNull();

    writeFileSync(file, 'x'.repeat(4096));
    writeFileSync(file + '-wal', 'old wal');
    const aside = replaceWithBackup(file, join(backups, 'auto-2026-12-10.db'), '2026-12-10', 1765360800000);
    expect(aside).toBe(join(dir, 'broken-2026-12-10-1765360800000.db'));
    expect(existsSync(aside)).toBe(true);
    expect(existsSync(aside + '-wal')).toBe(true);
    expect(existsSync(file + '-wal')).toBe(false);
    const reopened = new Store(file);
    expect(reopened.loadList(lead.listId).records.map((r) => r.id)).toEqual(['r1']);
    reopened.close();
  });
});

describe('1.22: the safety copy made before going back to a backup', () => {
  it('is listed by its exact name only', () => {
    expect(isListedBackup('before-restore-2026-12-10-1765360800000.db')).toBe(true);
    expect(isListedBackup('auto-2026-12-10.db')).toBe(true);
    expect(isListedBackup('auto-latest.db')).toBe(true);
    expect(isListedBackup('before-restore-../x.db')).toBe(false);
    expect(isListedBackup('../before-restore-2026-12-10-1765360800000.db')).toBe(false);
    expect(isListedBackup('before-restore-2026-12-10-1765360800000.db/../../auto-next-dialer.db')).toBe(false);
    expect(isListedBackup('before-upgrade-v11.db')).toBe(false);
    expect(isListedBackup(42)).toBe(false);
  });

  it('has its own words in the list', () => {
    expect(backupLabel('before-restore-2026-12-10-1765360800000.db')).toBe('Before going back, 2026-12-10');
    expect(backupLabel('auto-2026-12-09.db')).toBe('2026-12-09, start of the day');
    expect(backupLabel('auto-latest.db')).toBe('Latest');
    expect(isSafetyCopy('before-restore-2026-12-10-1765360800000.db')).toBe(true);
    expect(isSafetyCopy('auto-latest.db')).toBe(false);
  });

  it('only the newest 3 are kept, and no other file is touched', () => {
    const dir = tmpDir();
    const names = [1, 2, 3, 4, 5].map((i) => `before-restore-2026-12-1${i}-176536080000${i}.db`);
    for (const n of [...names, 'auto-2026-12-01.db', 'auto-latest.db', 'before-upgrade-v11.db']) writeFileSync(join(dir, n), '');
    pruneSafetyCopies(dir);
    expect(readdirSync(dir).sort()).toEqual(['auto-2026-12-01.db', 'auto-latest.db', 'before-restore-2026-12-13-1765360800003.db', 'before-restore-2026-12-14-1765360800004.db', 'before-restore-2026-12-15-1765360800005.db', 'before-upgrade-v11.db']);
  });

  it('the copy just restored from is never deleted, even when it is the oldest', () => {
    const dir = tmpDir();
    const names = [1, 2, 3, 4].map((i) => `before-restore-2026-12-1${i}-176536080000${i}.db`);
    for (const n of names) writeFileSync(join(dir, n), '');
    pruneSafetyCopies(dir, undefined, names[0]);
    expect(readdirSync(dir).sort()).toEqual([names[0], names[1], names[2], names[3]]);
    pruneSafetyCopies(dir);
    expect(readdirSync(dir).sort()).toEqual([names[1], names[2], names[3]]);
  });
});
