import { dayStart } from './daily';
import type { DayTotal } from './streaks';

/* ---------- Pipeline: from pitched to a deal -------------------------------------------- */

export const PIPELINE_STAGES = ['pitched', 'booked', 'held', 'won'] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];
export const PIPELINE_LABELS: Record<PipelineStage, string> = { pitched: 'Pitched', booked: 'Meeting booked', held: 'Meeting held', won: 'Deal won' };

/** One person who heard the pitch, as read from the database. */
export interface PipelineRow {
  id: string;
  listId: string;
  listName: string;
  name: string;
  company: string;
  number: string;
  /** 'Pitched' or 'Meeting Booked'. */
  status: string;
  /** The follow-up or meeting time. Null when none was set. */
  callbackAt: number | null;
  lastCalledAt: number | null;
  /** How the meeting at `callbackAt` went, when the rep said so in the Agenda. '' when not. */
  outcome: string;
  amount: number;
}

export interface PipelineItem extends PipelineRow {
  stage: PipelineStage;
  /** The person did not turn up: the meeting needs a new time. */
  noShow: boolean;
}

export interface Pipeline {
  stages: Record<PipelineStage, PipelineItem[]>;
  /** The value of the deals won. */
  value: number;
  total: number;
}

export function pipelineStage(r: Pick<PipelineRow, 'status' | 'outcome'>): PipelineStage {
  if (r.status !== 'Meeting Booked') return 'pitched';
  return r.outcome === 'won' ? 'won' : r.outcome === 'held' ? 'held' : 'booked';
}

/** Everyone from Pitched to a deal, by stage. In a stage, what comes up soonest is first; deals by value. */
export function pipeline(rows: PipelineRow[]): Pipeline {
  const p: Pipeline = { stages: { pitched: [], booked: [], held: [], won: [] }, value: 0, total: rows.length };
  for (const r of rows) {
    const stage = pipelineStage(r);
    p.stages[stage].push({ ...r, stage, noShow: stage === 'booked' && r.outcome === 'noshow' });
    if (stage === 'won') p.value += r.amount || 0;
  }
  const when = (i: PipelineItem) => i.callbackAt ?? Infinity;
  const last = (i: PipelineItem) => i.lastCalledAt || 0;
  p.stages.pitched.sort((a, b) => when(a) - when(b) || last(b) - last(a));
  p.stages.booked.sort((a, b) => when(a) - when(b) || last(b) - last(a));
  p.stages.held.sort((a, b) => when(b) - when(a));
  p.stages.won.sort((a, b) => (b.amount || 0) - (a.amount || 0) || when(b) - when(a));
  return p;
}

/* ---------- A goal for the week --------------------------------------------------------- */

/** Monday 00:00 of the week `now` is in. */
export function weekStart(now = Date.now()): number {
  const d = new Date(dayStart(now));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

export interface WeekProgress {
  calls: number;
  pitches: number;
  /** Working days left in the week, today included (Monday to Friday). 0 at the weekend. */
  daysLeft: number;
  /** Calls a day needed on the working days left to reach the goal. 0 when reached, or when there is no call goal. */
  perDay: number;
}

/** This week's calls and pitches (Monday to Sunday) against the weekly goal. */
export function weekProgress(totals: DayTotal[], goalCalls: number, now = Date.now()): WeekProgress {
  const from = weekStart(now);
  const w: WeekProgress = { calls: 0, pitches: 0, daysLeft: 0, perDay: 0 };
  for (const t of totals) {
    if (t.day < from || t.day > now) continue;
    w.calls += t.calls;
    w.pitches += t.pitches;
  }
  const dow = (new Date(now).getDay() + 6) % 7; // Monday 0 .. Sunday 6
  w.daysLeft = Math.max(0, 5 - dow);
  const missing = Math.max(0, (goalCalls || 0) - w.calls);
  w.perDay = missing ? Math.ceil(missing / Math.max(1, w.daysLeft)) : 0;
  return w;
}
