/**
 * The file work behind backups, going back to a backup, moving the data folder and opening a backup when the data
 * file is damaged. Kept apart from the Electron main file so it can be tested on its own.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AUTO_BACKUP, BEFORE_RESTORE, DAILY_BACKUP, KEEP_SAFETY_COPIES } from '../shared/backupNames';

/** Anything that can write a consistent copy of the database (the Store). */
export interface Backupable {
  backupTo(file: string): Promise<void>;
}

/** The file operations used here. Tests swap in ones that fail. */
export interface FileOps {
  copy(from: string, to: string): void;
  rename(from: string, to: string): void;
  remove(file: string): void;
  exists(file: string): boolean;
}

export const realFiles: FileOps = {
  copy: (from, to) => copyFileSync(from, to),
  rename: (from, to) => renameSync(from, to),
  remove: (file) => rmSync(file, { force: true }),
  exists: (file) => existsSync(file),
};

const SIDE_FILES = ['-wal', '-shm'];

/** Write a backup through a .tmp file, so a half-written copy never takes the place of a good one. */
async function writeBackup(store: Backupable, file: string): Promise<void> {
  const fresh = file + '.tmp';
  rmSync(fresh, { force: true });
  await store.backupTo(fresh);
  renameSync(fresh, file);
}

/**
 * This run's automatic backup in `dir`. The first copy of a day goes to auto-<day>.db and is never overwritten: it is
 * the way back after a mistake made that day. Later copies go to auto-latest.db, so a broken disk or PC never costs
 * more than a few hours. Only the last `keep` daily copies are kept. Returns the file written, which is always the
 * newest copy of the data.
 */
export async function writeAutoBackup(store: Backupable, dir: string, day: string, keep: number): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const today = join(dir, `auto-${day}.db`);
  const target = existsSync(today) ? join(dir, 'auto-latest.db') : today;
  await writeBackup(store, target);
  const old = readdirSync(dir).filter((f) => DAILY_BACKUP.test(f)).sort().reverse().slice(keep);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return target;
}

export const OWN_BACKUP = /^Auto-Next Dialer backup \d{4}-\d{2}-\d{2}\.db$/;

/**
 * A copy in a folder the rep chose (OneDrive, a network drive). One file per day, replaced through the day by the
 * newest copy, and the last `keep` days are kept. `source` is a backup file just written, or null to copy the
 * database itself. Throws when it did not work.
 */
export async function copyToFolder(store: Backupable, source: string | null, folder: string, day: string, keep: number): Promise<void> {
  const target = join(folder, `Auto-Next Dialer backup ${day}.db`);
  rmSync(target + '.tmp', { force: true });
  if (source && existsSync(source)) copyFileSync(source, target + '.tmp');
  else await store.backupTo(target + '.tmp');
  renameSync(target + '.tmp', target);
  const old = readdirSync(folder).filter((f) => OWN_BACKUP.test(f)).sort().reverse().slice(keep);
  for (const f of old) rmSync(join(folder, f), { force: true });
}

/** Keep only the newest safety copies made before going back to a backup. Never touches any other file. */
export function pruneSafetyCopies(dir: string, keep = KEEP_SAFETY_COPIES, spare = ''): void {
  // The names end in a 13-digit time in milliseconds, so they sort by age as text. `spare` (the file just restored
  // from) is never deleted, even when it is the oldest.
  const old = readdirSync(dir).filter((f) => BEFORE_RESTORE.test(f) && f !== spare).sort().reverse().slice(keep);
  for (const f of old) rmSync(join(dir, f), { force: true });
}

/**
 * Put the backup `source` in place of the database `target`. The backup is copied next to the target first, then
 * the current database is closed (`close`) and the copy renamed over it in one step. This always ends with an open
 * database (`open`):
 * - it worked: the backup;
 * - it failed and the current file is still there and opens: the current data, as it was;
 * - otherwise: the safety copy made just before (`safety`), never a new, empty database.
 * When the backup could not even be copied, nothing is closed and `store` is `current`.
 * Throws only when not even the safety copy opens.
 */
export function swapDatabase<S>(o: {
  current: S;
  source: string;
  target: string;
  safety: string;
  close: () => void;
  open: (file: string) => S;
  files?: FileOps;
}): { store: S; error?: unknown } {
  const f = o.files || realFiles;
  const fresh = o.target + '.new';
  const forget = (file: string) => {
    try {
      f.remove(file);
    } catch {
      /* left for next time */
    }
  };
  try {
    f.remove(fresh);
    f.copy(o.source, fresh);
  } catch (error) {
    forget(fresh);
    return { store: o.current, error };
  }
  o.close();
  try {
    // close() wrote everything into the main file, so the -wal and -shm files hold nothing that is needed.
    for (const s of SIDE_FILES) f.remove(o.target + s);
    f.rename(fresh, o.target);
    return { store: o.open(o.target) };
  } catch (error) {
    forget(fresh);
    if (f.exists(o.target)) {
      try {
        return { store: o.open(o.target), error };
      } catch {
        /* it will not open: the safety copy below */
      }
    }
    for (const s of ['', ...SIDE_FILES]) forget(o.target + s);
    f.copy(o.safety, o.target);
    return { store: o.open(o.target), error };
  }
}

/**
 * Move the database to `target` in another folder. The data is copied there and opened before the app is told to use
 * the new folder (`saveConfig`), so a failure at any step leaves the app on the old file, open. Removing the old file
 * comes last: when only that fails, the move still counts as done (`leftBehind`).
 */
export async function moveDatabase<S extends Backupable & { close(): void }>(o: {
  current: S;
  oldFile: string;
  target: string;
  open: (file: string) => S;
  check: (file: string) => void;
  saveConfig: () => void;
  files?: FileOps;
}): Promise<{ store: S; error?: unknown; leftBehind?: unknown }> {
  const f = o.files || realFiles;
  // The target folder had no data (checked before): whatever is there now is a half-done copy of ours.
  const clearTarget = () => {
    for (const s of ['', ...SIDE_FILES]) {
      try {
        f.remove(o.target + s);
      } catch {
        /* left behind */
      }
    }
  };
  try {
    await o.current.backupTo(o.target);
    o.check(o.target);
  } catch (error) {
    clearTarget();
    return { store: o.current, error };
  }
  o.current.close();
  let moved: S | null = null;
  try {
    moved = o.open(o.target);
    o.saveConfig();
  } catch (error) {
    try {
      moved?.close();
    } catch {
      /* closing anyway */
    }
    clearTarget();
    return { store: o.open(o.oldFile), error };
  }
  try {
    for (const s of ['', ...SIDE_FILES]) f.remove(o.oldFile + s);
  } catch (leftBehind) {
    return { store: moved, leftBehind };
  }
  return { store: moved };
}

/* ---------- A data file that will not open ------------------------------------------------- */

/**
 * True when the data file itself is damaged (SQLite says it is corrupt or not a database), also when that is why an
 * upgrade failed. Not for a file that is locked, a folder that is not reachable, data from a newer version, or an
 * upgrade that failed for another reason: the upgrade runs in one transaction, so the file is still good and at its
 * old version, and an older backup would only fail the same way while hiding the newest calls.
 */
export function isDamagedData(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return false;
  if (code === 'DIALER_UPGRADE_FAILED') {
    // An upgrade stopped by a full disk, a lock or a read-only folder can work next time: that is not damage.
    const cause = (e as { cause?: { code?: unknown } }).cause?.code;
    return typeof cause === 'string' && /^SQLITE_(CORRUPT|NOTADB)/.test(cause);
  }
  return code.startsWith('SQLITE_CORRUPT') || code.startsWith('SQLITE_NOTADB');
}

/** The newest automatic backup in `dir` that `check` accepts as an Auto-Next Dialer database, or null. */
export function latestGoodBackup(dir: string, check: (file: string) => void): { file: string; at: number } | null {
  let names: string[];
  try {
    names = readdirSync(dir).filter((f) => AUTO_BACKUP.test(f));
  } catch {
    return null;
  }
  const found = names
    .map((name) => {
      const file = join(dir, name);
      try {
        return { file, at: statSync(file).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((x): x is { file: string; at: number } => !!x)
    .sort((a, b) => b.at - a.at);
  for (const b of found) {
    try {
      check(b.file);
      return b;
    } catch {
      /* try an older one */
    }
  }
  return null;
}

/**
 * Move a damaged data file (with its -wal and -shm files) aside as broken-<day>-<ms>.db in the same folder, and put a
 * copy of `backup` in its place. Nothing is deleted. Returns where the damaged file went.
 */
export function replaceWithBackup(target: string, backup: string, day: string, now = Date.now(), files: FileOps = realFiles): string {
  const aside = join(dirname(target), `broken-${day}-${now}.db`);
  for (const s of ['', ...SIDE_FILES]) if (files.exists(target + s)) files.rename(target + s, aside + s);
  const fresh = target + '.new';
  files.remove(fresh);
  files.copy(backup, fresh);
  files.rename(fresh, target);
  return aside;
}
