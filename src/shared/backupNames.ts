/** The names of the backup files the app makes itself, and how they are shown in Settings > Backup. */

/** The copy from the start of a day. */
export const DAILY_BACKUP = /^auto-\d{4}-\d{2}-\d{2}\.db$/;
/** A daily copy or the latest copy, made every few hours. */
export const AUTO_BACKUP = /^auto-(\d{4}-\d{2}-\d{2}|latest)\.db$/;
/** The copy of the data made just before going back to a backup: before-restore-<date>-<milliseconds>.db */
export const BEFORE_RESTORE = /^before-restore-\d{4}-\d{2}-\d{2}-\d{13}\.db$/;
/** How many of those safety copies are kept. Going back to one makes a new one, so the rep can go back and forth. */
export const KEEP_SAFETY_COPIES = 3;

/** A file in the backups folder that the Backup list shows and that one click can go back to. Exact names only, never a path. */
export const isListedBackup = (name: unknown): name is string =>
  typeof name === 'string' && (AUTO_BACKUP.test(name) || BEFORE_RESTORE.test(name));

export const isSafetyCopy = (name: string): boolean => BEFORE_RESTORE.test(name);

/** The words in the Backup list for one file, without the time it was saved. */
export function backupLabel(name: string): string {
  if (name === 'auto-latest.db') return 'Latest';
  if (BEFORE_RESTORE.test(name)) return `Before going back, ${name.slice(15, 25)}`;
  return `${name.slice(5, 15)}, start of the day`;
}
