import type { Lead, StatusKey } from './types';

export interface StatusDef {
  key: StatusKey;
  hotkey: '1' | '2' | '3' | '4' | '5' | '6';
  /** CSS color token suffix: na, pi, vm, cb, ni, wn */
  colorToken: string;
  /** Shown by default. Extra statuses are behind one toggle in Settings. */
  core: boolean;
  /** A retryable status puts the lead back at the end of the list until max attempts. */
  retryable?: boolean;
  /** Tagging this status takes the lead out of the dialer list. It is kept for exports and can be restored. */
  removes?: boolean;
}

// Statuses are configuration, not code paths.
// To add a status later, add one entry here (and a color token in styles.css). Nothing else changes.
export const STATUSES: StatusDef[] = [
  { key: 'No Answer', hotkey: '1', colorToken: 'na', core: true, retryable: true },
  { key: 'Pitched', hotkey: '2', colorToken: 'pi', core: true },
  { key: 'Voicemail', hotkey: '3', colorToken: 'vm', core: true },
  { key: 'Not Interested', hotkey: '4', colorToken: 'ni', core: true, removes: true },
  { key: 'Callback', hotkey: '5', colorToken: 'cb', core: false },
  { key: 'Wrong Number', hotkey: '6', colorToken: 'wn', core: false },
];

export const CORE_STATUSES = STATUSES.filter((s) => s.core);
export const EXTRA_STATUSES = STATUSES.filter((s) => !s.core);

const TOKENS: Record<string, string> = { Queued: 'q', Calling: 'call' };
for (const s of STATUSES) TOKENS[s.key] = s.colorToken;

export const statusToken = (k: StatusKey | string): string => TOKENS[k] || 'q';
export const statusDef = (k: StatusKey | string): StatusDef | undefined => STATUSES.find((s) => s.key === k);
export const activeStatuses = (extra: boolean): StatusDef[] => (extra ? STATUSES : CORE_STATUSES);

/** Order of segments in the progress bar. Retryable statuses go last. */
export const PROGRESS_ORDER: StatusKey[] = [
  ...STATUSES.filter((s) => !s.retryable).map((s) => s.key),
  ...STATUSES.filter((s) => s.retryable).map((s) => s.key),
];

/** Parse a status typed or imported as text. Returns null when it is not a known result status. */
export function parseStatus(text: unknown): StatusKey | null {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  if (t === 'queued') return 'Queued';
  const s = STATUSES.find((x) => x.key.toLowerCase() === t);
  return s ? s.key : null;
}

/** Taken out of the dialer list (Not Interested). Still stored and exported. */
export const isRemoved = (l: Lead): boolean => !!statusDef(l.status)?.removes;

/** Still to be called. */
export const isOpen = (l: Lead): boolean => l.status === 'Queued' || l.pendingRetry;
export const isDone = (l: Lead): boolean => !isOpen(l) && l.status !== 'Calling';

export const statusLabel = (l: Lead): string =>
  l.pendingRetry && l.status !== 'Calling' ? `${l.status}, retry queued` : l.status;

/** The status to show or export for a lead that may be mid-call. */
export const settledStatus = (l: Lead): StatusKey => (l.status === 'Calling' ? l.prevStatus || 'Queued' : l.status);
