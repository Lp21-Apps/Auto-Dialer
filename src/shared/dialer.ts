import type { Lead } from './types';

export type CallEvent =
  | { type: 'ringing'; number: string }
  | { type: 'answered'; number: string }
  | { type: 'ended'; number: string; durationSec?: number; answered?: boolean };

/**
 * The session logic talks only to this interface.
 * Option A (click-to-call URI) and Test mode are implemented today.
 * Option B (Yeastar API) can be added as another Dialer without touching the UI.
 */
export interface Dialer {
  id: 'uri' | 'yeastar-api' | 'test';
  dial(number: string, lead: Lead): Promise<void>;
  /** Ends the current call. URI dialer: by pressing the Linkus hang-up shortcut. API dialer: through the PBX. */
  hangup?(): Promise<void>;
  /** API only: ringing, answered, ended. Returns an unsubscribe function. */
  onCallEvent?(cb: (e: CallEvent) => void): () => void;
  capabilities: { detectsHangup: boolean; accurateDuration: boolean };
}
