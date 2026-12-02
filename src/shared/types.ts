export type StatusKey =
  | 'Queued'
  | 'Calling'
  | 'No Answer'
  | 'Pitched'
  | 'Voicemail'
  | 'Callback'
  | 'Not Interested'
  | 'Wrong Number';

export interface Lead {
  id: string;
  listId: string;
  /** Order in the list. "Move to end" means max + 1. */
  position: number;
  name: string;
  company: string;
  title: string;
  country: string;
  mobileRaw: string;
  /** Cleaned E.164-style number, e.g. +359884127730 */
  number: string;
  numberWarning: string;
  status: StatusKey;
  /** Status before the lead became "Calling", so it can be restored. */
  prevStatus: StatusKey | null;
  /** No Answer, queued for another attempt. */
  pendingRetry: boolean;
  attempts: number;
  /** Accumulated notes, joined with " | ". */
  notes: string;
  lastCalledAt: number | null;
  totalCallSeconds: number;
  createdAt: number;
}

export type DialSource = 'uri' | 'api';

/** One row per tagged call. */
export interface CallRecord {
  id: string;
  leadId: string;
  listId: string;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  status: StatusKey;
  note: string;
  source: DialSource;
  userName?: string;
}

export interface CallList {
  id: string;
  name: string;
  createdAt: number;
  archived: boolean;
}

export interface ListInfo extends CallList {
  leadCount: number;
}

export type DialMethod = 'tel' | 'callto' | 'sip' | 'yeastar-api';

export interface Settings {
  dialMethod: DialMethod;
  /** Do not dial, show "would dial X". */
  testMode: boolean;
  retryNoAnswer: boolean;
  /** Max calls per lead in total, 2..5 */
  maxAttempts: number;
  extraStatuses: boolean;
  /** 0..5 */
  dialDelaySec: number;
  /** Used when a lead has no country and no + code. */
  defaultCountry: string;
  skipDuplicates: boolean;
  repName: string;
  setupDismissed: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  dialMethod: 'tel',
  testMode: false,
  retryNoAnswer: true,
  maxAttempts: 2,
  extraStatuses: false,
  dialDelaySec: 0,
  defaultCountry: '',
  skipDuplicates: true,
  repName: '',
  setupDismissed: false,
};

/** Clamp and fill a settings object that came from storage or the UI. */
export function normalizeSettings(input: Partial<Settings> | null | undefined): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(input || {}) };
  const clamp = (n: unknown, lo: number, hi: number, dflt: number) => {
    const v = Math.round(Number(n));
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
  };
  return {
    dialMethod: (['tel', 'callto', 'sip', 'yeastar-api'] as const).includes(s.dialMethod) ? s.dialMethod : 'tel',
    testMode: !!s.testMode,
    retryNoAnswer: !!s.retryNoAnswer,
    maxAttempts: clamp(s.maxAttempts, 2, 5, 2),
    extraStatuses: !!s.extraStatuses,
    dialDelaySec: clamp(s.dialDelaySec, 0, 5, 0),
    defaultCountry: String(s.defaultCountry || '').trim(),
    skipDuplicates: !!s.skipDuplicates,
    repName: String(s.repName || '').trim(),
    setupDismissed: !!s.setupDismissed,
  };
}

let uidCounter = 0;
export function uid(): string {
  uidCounter = (uidCounter + 1) % 1679616;
  return Date.now().toString(36) + uidCounter.toString(36).padStart(4, '0') + Math.random().toString(36).slice(2, 8);
}
