import { isDone, PROGRESS_ORDER, STATUSES } from './statuses';
import type { CallRecord, Lead, StatusKey } from './types';

export interface ListStats {
  total: number;
  /** Calls made to leads in this list. */
  calls: number;
  /** Calls by outcome. */
  byStatus: Partial<Record<StatusKey, number>>;
  done: number;
  pct: number;
  retry: number;
  /** Progress bar segments: finished leads by final status. */
  segments: { status: StatusKey; count: number; pct: number }[];
}

export function listStats(leads: Lead[], records: CallRecord[]): ListStats {
  const total = leads.length;
  const byStatus: Partial<Record<StatusKey, number>> = {};
  for (const r of records) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  // Leads imported with progress have a call count but no call records: count their final status once per call.
  const recorded = new Map<string, number>();
  for (const r of records) recorded.set(r.leadId, (recorded.get(r.leadId) || 0) + 1);
  let calls = 0;
  const seg: Partial<Record<StatusKey, number>> = {};
  let done = 0;
  let retry = 0;
  for (const l of leads) {
    const have = recorded.get(l.id) || 0;
    calls += Math.max(l.attempts || 0, have);
    const missing = (l.attempts || 0) - have;
    if (missing > 0 && STATUSES.some((s) => s.key === l.status)) byStatus[l.status] = (byStatus[l.status] || 0) + missing;
    if (l.pendingRetry) retry++;
    if (isDone(l)) {
      done++;
      seg[l.status] = (seg[l.status] || 0) + 1;
    }
  }
  return {
    total,
    calls,
    byStatus,
    done,
    pct: total ? Math.round((done / total) * 100) : 0,
    retry,
    segments: PROGRESS_ORDER.filter((k) => seg[k]).map((k) => ({ status: k, count: seg[k]!, pct: (seg[k]! / total) * 100 })),
  };
}

/** "This session: 12 calls, about 40 per hour" */
export function sessionRate(sessionStartedAt: number, sessionCalls: number, now: number): string {
  if (!sessionStartedAt || !sessionCalls) return '';
  const hrs = (now - sessionStartedAt) / 3600000;
  return (
    `This session: ${sessionCalls} call${sessionCalls === 1 ? '' : 's'}` +
    (hrs > 0.05 ? `, about ${Math.round(sessionCalls / hrs)} per hour` : '')
  );
}
