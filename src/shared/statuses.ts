import type { Lead, StatusKey } from './types';

export interface StatusDef {
  key: StatusKey;
  hotkey: '1' | '2' | '3' | '4' | '5' | '6' | '7';
  /** CSS color token suffix: na, pi, vm, cb, ni, wn */
  colorToken: string;
  /** Shown by default. Extra statuses are behind one toggle in Settings. */
  core: boolean;
  /** A retryable status puts the lead back at the end of the list until max attempts. */
  retryable?: boolean;
  /** A lead with this status is never put on hold, however many calls it took (Pitched, Callback). */
  noHold?: boolean;
  /** Tagging this status asks when to call again. The lead is dialed again once that time comes. */
  schedules?: boolean;
  /** What the scheduled time is called: "callback", "follow-up" or "meeting". */
  scheduleWord?: string;
  /** The scheduled time is not a call: the dialer never dials the lead by itself (a booked meeting). */
  noAutoCall?: boolean;
  /** The mark stays when a later call is not answered (Pitched): the lead is still Pitched, and its follow-up moves on a day. */
  sticky?: boolean;
  /** Tagging this status takes the lead out of the dialer list. It is kept for exports and can be restored. */
  removes?: boolean;
}

// Statuses are configuration, not code paths.
// To add a status later, add one entry here (and a color token in styles.css). Nothing else changes.
export const STATUSES: StatusDef[] = [
  { key: 'No Answer', hotkey: '1', colorToken: 'na', core: true, retryable: true },
  { key: 'Pitched', hotkey: '2', colorToken: 'pi', core: true, noHold: true, schedules: true, scheduleWord: 'follow-up', sticky: true },
  // No Answer and Voicemail: the lead is called again. Pitched and Callback: marked, kept in the list, and called
  // again only at the follow-up or callback time that was agreed (never, when no time was set).
  // Not Interested and Wrong Number: the lead is removed from the list.
  { key: 'Voicemail', hotkey: '3', colorToken: 'vm', core: true, retryable: true },
  { key: 'Not Interested', hotkey: '4', colorToken: 'ni', core: true, removes: true },
  { key: 'Callback', hotkey: '5', colorToken: 'cb', core: true, noHold: true, schedules: true, scheduleWord: 'callback' },
  { key: 'Wrong Number', hotkey: '6', colorToken: 'wn', core: true, removes: true },
  // A meeting was agreed: kept in the list with the meeting time, counted apart from Pitched, never dialed by itself.
  { key: 'Meeting Booked', hotkey: '7', colorToken: 'mb', core: true, noHold: true, schedules: true, scheduleWord: 'meeting', noAutoCall: true, sticky: true },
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
  if (s) return s.key;
  // "No Answer - try the CEO": a result followed by a comment, as people write it in a Status / comment column.
  const lead = [...STATUSES].sort((a, b) => b.key.length - a.key.length).find((x) => t.startsWith(x.key.toLowerCase()) && /^\s*[-:,;/|(]/.test(t.slice(x.key.length)));
  return lead ? lead.key : null;
}

/** Taken out of the dialer list (Not Interested). Still stored and exported. */
export const isRemoved = (l: Lead): boolean => !!statusDef(l.status)?.removes;

/** Resting after 5 calls without a pitch. Not dialed and not shown in the list until the date passes. */
export const isOnHold = (l: Lead, now = Date.now()): boolean => l.holdUntil != null && l.holdUntil > now;

/** Out of the everyday list view: removed or on hold. */
export const isHidden = (l: Lead): boolean => l.status !== 'Calling' && (isRemoved(l) || l.holdUntil != null);

/** A callback whose agreed time has come. */
export const isCallbackDue = (l: Lead, now = Date.now()): boolean => {
  if (l.callbackAt == null || l.callbackAt > now) return false;
  const d = statusDef(l.status);
  return !!d?.schedules && !d.noAutoCall;
};

/** Still to be called. */
export const isOpen = (l: Lead, now = Date.now()): boolean =>
  ((l.status === 'Queued' || l.pendingRetry) && l.holdUntil == null) || isCallbackDue(l, now);
export const isDone = (l: Lead, now = Date.now()): boolean => !isOpen(l, now) && l.status !== 'Calling';

export const statusLabel = (l: Lead): string => {
  if (l.status === 'Calling') return l.status;
  if (l.holdUntil != null) return `${l.status}, on hold until ${dateOnly(l.holdUntil)}`;
  if (l.callbackAt != null && statusDef(l.status)?.schedules) {
    const sw = statusDef(l.status)?.scheduleWord;
    if (sw === 'meeting') return `${l.status}, ${dateTime(l.callbackAt)}`;
    const word = sw === 'follow-up' ? ', follow-up' : '';
    return isCallbackDue(l) ? `${l.status}${word} due now` : `${l.status}${word} ${dateTime(l.callbackAt)}`;
  }
  return l.pendingRetry ? `${l.status}, retry queued` : l.status;
};

const dateTime = (t: number): string => {
  const d = new Date(t);
  return `${dateOnly(t)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const dateOnly = (t: number): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** The status to show or export for a lead that may be mid-call. */
export const settledStatus = (l: Lead): StatusKey => (l.status === 'Calling' ? l.prevStatus || 'Queued' : l.status);
