import { cleanDial, dialAfterEdit, hasBothNumbers, recleanLead, sameNumber } from './phone';
import { inCallingHours, nextOpening } from './hours';
import { retryTime, retryWaitText } from './retry';
import { isCallbackDue, isOnHold, isOpen, statusDef } from './statuses';
import { HOLD_AFTER_CALLS, HOLD_DAYS, HOLD_MS, NO_REASONS, REASON_MAX, uid, type CallRecord, type DialSource, type Lead, type Settings, type StatusKey } from './types';

export interface SessionState {
  /** Session active */
  running: boolean;
  paused: boolean;
  currentLeadId: string | null;
  /** The number has been sent to the dialer. */
  dialed: boolean;
  callStartedAt: number;
  /** Seconds left before dialing, or null when no countdown is running. */
  countdown: number | null;
  sessionStartedAt: number;
  sessionCalls: number;
  /** Text in the notes box for the current call. */
  notes: string;
  undoDepth: number;
}

/** Everything the engine needs from the outside world. Tests pass fakes. */
export interface EngineHost {
  settings(): Settings;
  /** Hand the number to the active dialer adapter. */
  dial(number: string, lead: Lead): void | Promise<void>;
  dialSource(): DialSource;
  /**
   * The leads the session works through, in calling order: the list as the rep narrowed and sorted it.
   * Without it the whole list is used, in list order.
   */
  callOrder?(leads: Lead[]): Lead[];
  /** A lead the rep wants called before the others (a warm lead), even when it is waiting for a retry. */
  priority?(lead: Lead): boolean;
  /** How likely this lead is to pick up at a moment, from the rep's own results (0 to 1). Aims retries at good hours. */
  pickupChance?(lead: Lead, at: number): number;
  /** Is this lead's number on the do-not-call list? Such a lead is never dialed by the session. */
  isBlocked?(lead: Lead): boolean;
  /** A lead was removed (Not Interested, Wrong Number): put its number on the do-not-call list. */
  block?(lead: Lead, reason: string): void;
  /** That result was undone or changed: take the number off the do-not-call list again. */
  unblock?(lead: Lead): void;
  /** End the call in the phone app, when the dialer can. */
  hangup?(): void | Promise<void>;
  toast(message: string, ms?: number): void;
  saveLeads(leads: Lead[]): void;
  deleteLeads(ids: string[]): void;
  clearList(listId: string): void;
  addRecord(record: CallRecord): void;
  deleteRecords(ids: string[]): void;
  deleteRecordsForList(listId: string): void;
  /** State changed: re-render. */
  changed(): void;
  /** Scroll this lead's row into view. */
  focusLead?(id: string): void;
  /** The name of the pitch the rep has in front of them, or '' when the Pitch panel is closed. */
  scriptName?(): string;
  /** The session ran out of leads to call and stopped by itself. */
  finished?(calls: number): void;
  /** A status was tagged: take focus out of the notes box so 1/2/3 tag the next call. */
  tagged?(): void;
  now?(): number;
}

interface UndoEntry {
  lead: Lead;
  recordId: string;
  callStartedAt: number;
  notes: string;
  sessionCalls: number;
  /** This result switched the lead to its work number. */
  toWork?: boolean;
  /** This result put the lead's wrong mobile on the do-not-call list. */
  blockedMobile?: string;
}

export interface LeadEdit {
  name: string;
  company: string;
  title: string;
  country: string;
  timezone: string;
  industry: string;
  mobileRaw: string;
  workRaw: string;
  email: string;
  linkedin?: string;
  notes: string;
  status: StatusKey;
  pendingRetry: boolean;
  /** Only kept for a Callback lead. */
  callbackAt?: number | null;
}

const fmtWhen = (t: number): string => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** "3 leads are outside calling hours right now. The next one opens at 15:00." */
export function outsideHoursText(h: { count: number; opensAt: number | null }): string {
  const d = h.opensAt ? new Date(h.opensAt) : null;
  const p = (n: number) => String(n).padStart(2, '0');
  const sameDay = d && new Date().toDateString() === d.toDateString();
  const when = d ? ` The next one opens at ${p(d.getHours())}:${p(d.getMinutes())}${sameDay ? '' : ` on ${d.toLocaleDateString(undefined, { weekday: 'long' })}`} (your time).` : '';
  return `${h.count} lead${h.count === 1 ? ' is' : 's are'} outside calling hours right now.${when}`;
}
const MAX_UNDO = 20;
/** Wait after hanging up before the next number is sent, so the phone app is ready for it. */
const numberOf = (l: Lead, defaultCountry: string) => {
  const d = cleanDial(l.mobileRaw, l.workRaw, l.country, defaultCountry);
  return { number: d.number, numberWarning: d.warning };
};

export const HANGUP_WAIT_MS = 800;
const byPosition = (a: Lead, b: Lead) => a.position - b.position || a.createdAt - b.createdAt;
const label = (l: Lead) => l.name || l.number || 'Lead';

export class SessionEngine {
  listId = '';
  /** Leads of the active list, in list order. Lead objects are replaced, never mutated. */
  leads: Lead[] = [];
  records: CallRecord[] = [];
  state: SessionState = {
    running: false,
    paused: false,
    currentLeadId: null,
    dialed: false,
    callStartedAt: 0,
    countdown: null,
    sessionStartedAt: 0,
    sessionCalls: 0,
    notes: '',
    undoDepth: 0,
  };

  private undoStack: UndoEntry[] = [];
  /** Leads already called a second time in a row (double dial), by the day it happened. */
  private doubled = new Map<string, number>();
  /** When each waiting lead may be retried, worked out once per call made to it. */
  private retryCache = new Map<string, { key: string; at: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Short wait between hanging up and dialing the next lead. */
  private advanceTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Due callbacks the rep skipped in this sitting. They wait until the other leads have been called, instead of coming
   * straight back after the next call. Cleared on a new Start and when the list changes.
   */
  private skippedDue = new Set<string>();

  constructor(private host: EngineHost) {}

  private now(): number {
    return this.host.now ? this.host.now() : Date.now();
  }

  /* ---------- Loading ---------------------------------------------------- */

  /** Show a list. Ends any session on the previous list (call unload() first to release its current call). */
  load(listId: string, leads: Lead[], records: CallRecord[]): void {
    this.clearCountdown();
    this.listId = listId;
    const recovered: Lead[] = [];
    // A lead stuck in "Calling" (crash, power cut) goes back to its previous status.
    this.leads = leads
      .map((l) => {
        if (l.status !== 'Calling') return l;
        const fixed: Lead = { ...l, status: l.prevStatus || 'Queued', prevStatus: null };
        recovered.push(fixed);
        return fixed;
      })
      .sort(byPosition);
    if (recovered.length) this.host.saveLeads(recovered);
    this.records = [...records];
    this.releaseExpiredHolds(true);
    this.undoStack = [];
    this.skippedDue.clear();
    Object.assign(this.state, {
      running: false, paused: false, currentLeadId: null, dialed: false, callStartedAt: 0, countdown: null, notes: '', undoDepth: 0,
    });
    this.host.changed();
  }

  /** Stop the session and release the current call, before switching lists. */
  unload(): void {
    this.releaseCurrent();
    this.skippedDue.clear();
    this.state.running = false;
    this.state.paused = false;
    this.state.notes = '';
    this.host.changed();
  }

  /* ---------- Queries ---------------------------------------------------- */

  get current(): Lead | null {
    const id = this.state.currentLeadId;
    return id ? this.leads.find((l) => l.id === id) || null : null;
  }

  /** A call was dialed and has no status yet. */
  get callInProgress(): boolean {
    return !!this.current && this.state.dialed;
  }

  /**
   * 0. A callback whose time has come, unless the rep skipped it in this sitting.
   * 1. First lead in list order with status Queued (with "mobiles first": those with a mobile before work-only leads).
   * 2. Otherwise the first lead waiting for a retry.
   * 3. Otherwise a due callback the rep skipped.
   * Never the lead just tagged or skipped, and never a number on the do-not-call list.
   */
  pickNext(excludeId?: string | null): Lead | null {
    const L = excludeId ? this.leads.filter((l) => l.id !== excludeId) : this.leads;
    // 0. A callback whose agreed time has come goes first, the most overdue one at the front,
    //    whatever the rep is filtering on: that time was agreed with the person.
    const now = this.now();
    const dueAll = L.filter((l) => this.dueNow(l, now)).sort((a, b) => a.callbackAt! - b.callbackAt!);
    const due = dueAll.find((l) => !this.skippedDue.has(l.id));
    if (due) return due;
    // 3. A skipped callback is still due: it comes back once nothing else can be called.
    return this.pickRest(L, now) || dueAll[0] || null;
  }

  /** Steps 1 and 2 of pickNext: Queued leads and retries, in the order and selection the rep sees. */
  private pickRest(L: Lead[], now: number): Lead | null {
    // The rest follows the order and selection the rep sees.
    const pool = this.host.callOrder ? this.host.callOrder(L) : L;
    // 1 and 2. Queued leads, then retries, but only those whose own local time is inside calling hours.
    const s = this.host.settings();
    // Not while a lead is on hold or snoozed, outside its calling hours, or on the do-not-call list.
    // Nor, when retries are spread over the day, a lead that did not answer a short while ago.
    const ok = (l: Lead) => l.holdUntil == null && inCallingHours(l, s, now) && !this.host.isBlocked?.(l) && this.retryAt(l, now) == null;
    const first = this.host.priority ? pool.find((l) => (l.status === 'Queued' || l.pendingRetry) && ok(l) && this.host.priority!(l)) : null;
    if (first) return first;
    // Mobiles first: someone with a mobile who was never called goes before the leads that only have a work number,
    // and the same among the retries. Within each group the order the rep sees is kept.
    const mobile = (l: Lead) => /\d/.test(l.mobileRaw) && !l.dialWork;
    const queued = (l: Lead) => l.status === 'Queued' && ok(l);
    const retry = (l: Lead) => l.pendingRetry && ok(l);
    if (s.mobileFirst) {
      return pool.find((l) => queued(l) && mobile(l)) || pool.find(queued) || pool.find((l) => retry(l) && mobile(l)) || pool.find(retry) || null;
    }
    return pool.find(queued) || pool.find(retry) || null;
  }

  /** Leads still to be called that the current country / industry selection leaves out. */
  waitingOutsideSelection(): number {
    if (!this.host.callOrder) return 0;
    const inside = new Set(this.host.callOrder(this.leads).map((l) => l.id));
    return this.leads.filter((l) => !inside.has(l.id) && (l.status === 'Queued' || l.pendingRetry) && l.holdUntil == null && !this.host.isBlocked?.(l)).length;
  }

  /**
   * Leads that are still to be called but are outside calling hours right now, and when the first of them opens
   * (in the rep's time).
   */
  waitingForHours(excludeId?: string | null): { count: number; opensAt: number | null } {
    const s = this.host.settings();
    if (!s.callingHours) return { count: 0, opensAt: null };
    const now = this.now();
    const inside = this.host.callOrder ? new Set(this.host.callOrder(this.leads).map((l) => l.id)) : null;
    let count = 0;
    let opensAt: number | null = null;
    for (const l of this.leads) {
      if (l.id === excludeId || !(l.status === 'Queued' || l.pendingRetry) || l.holdUntil != null || this.host.isBlocked?.(l)) continue;
      if (inside && !inside.has(l.id)) continue;
      const t = nextOpening(l, s, now);
      if (t == null) continue;
      count++;
      if (opensAt == null || t < opensAt) opensAt = t;
    }
    return { count, opensAt };
  }

  /** When a lead waiting for another try may be called again, or null when that is now. Remembered per lead and call. */
  private retryAt(l: Lead, now: number): number | null {
    const s = this.host.settings();
    if (!s.retrySpread || !l.pendingRetry || !l.lastCalledAt) return null;
    const key = `${l.lastCalledAt}|${l.timezone}|${l.country}|${l.number}|${s.callingHours}|${s.callFrom}|${s.callTo}|${s.skipWeekends}`;
    const hit = this.retryCache.get(l.id);
    let at: number | null;
    if (hit && hit.key === key) at = hit.at;
    else {
      at = retryTime(l, s, this.host.pickupChance ? (t) => this.host.pickupChance!(l, t) : undefined);
      if (at != null) this.retryCache.set(l.id, { key, at });
    }
    return at != null && at > now ? at : null;
  }

  /**
   * Leads that did not answer and are waiting for another time of day, and when the first of them is back
   * (in the rep's time). Only with "another time of day" switched on.
   */
  waitingForRetry(excludeId?: string | null): { count: number; readyAt: number | null } {
    const s = this.host.settings();
    if (!s.retrySpread) return { count: 0, readyAt: null };
    const now = this.now();
    const inside = this.host.callOrder ? new Set(this.host.callOrder(this.leads).map((l) => l.id)) : null;
    let count = 0;
    let readyAt: number | null = null;
    for (const l of this.leads) {
      if (l.id === excludeId || !l.pendingRetry || l.holdUntil != null || this.host.isBlocked?.(l)) continue;
      if (inside && !inside.has(l.id)) continue;
      const t = this.retryAt(l, now);
      if (t == null) continue;
      count++;
      if (readyAt == null || t < readyAt) readyAt = t;
    }
    return { count, readyAt };
  }

  /** Callbacks whose time has come, most overdue first. Not those whose number is on the do-not-call list. */
  dueCallbacks(): Lead[] {
    const now = this.now();
    return this.leads.filter((l) => this.dueNow(l, now)).sort((a, b) => a.callbackAt! - b.callbackAt!);
  }

  /** A callback that is due and may be dialed: its number is not on the do-not-call list. */
  private dueNow(l: Lead, now: number): boolean {
    return isCallbackDue(l, now) && !this.host.isBlocked?.(l);
  }

  nextPosition(): number {
    return this.leads.reduce((m, l) => Math.max(m, l.position), 0) + 1;
  }

  /**
   * Leads whose two weeks are over go back to Queued. Called on load, on Start and once a minute.
   * Returns how many came back.
   */
  releaseExpiredHolds(quiet = false): number {
    const now = this.now();
    const back: Lead[] = [];
    this.leads = this.leads.map((l) => {
      if (l.holdUntil == null || l.holdUntil > now || l.status === 'Calling') return l;
      const n: Lead = { ...l, holdUntil: null, status: 'Queued', pendingRetry: false };
      back.push(n);
      return n;
    });
    if (back.length) {
      this.host.saveLeads(back);
      if (!quiet) this.host.changed();
    }
    return back.length;
  }

  /* ---------- Internals -------------------------------------------------- */

  private patch(id: string, patch: Partial<Lead>): Lead | null {
    const i = this.leads.findIndex((l) => l.id === id);
    if (i < 0) return null;
    const next = { ...this.leads[i], ...patch };
    const copy = this.leads.slice();
    copy[i] = next;
    if (patch.position !== undefined) copy.sort(byPosition);
    this.leads = copy;
    return next;
  }

  private clearCountdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.advanceTimer) clearTimeout(this.advanceTimer);
    this.advanceTimer = null;
    this.state.countdown = null;
  }

  private fire(lead: Lead): void {
    if (!lead.number) {
      this.host.toast('This lead has no number.');
      return;
    }
    let result: void | Promise<void>;
    try {
      result = this.host.dial(lead.number, lead);
    } catch (e) {
      this.dialFailed(lead, e);
      return;
    }
    if (result && typeof result.then === 'function') result.catch((e) => this.dialFailed(lead, e));
  }

  private dialFailed(lead: Lead, e: unknown): void {
    const why = e instanceof Error ? e.message : String(e);
    this.host.toast(`Could not dial ${lead.number}: ${why}`, 6000);
  }

  private beginLead(lead: Lead, delaySec: number): void {
    this.clearCountdown();
    this.state.currentLeadId = lead.id;
    this.state.dialed = false;
    this.state.notes = '';
    if (delaySec > 0) {
      this.state.countdown = delaySec;
      this.timer = setInterval(() => {
        if (this.state.countdown == null) return;
        this.state.countdown--;
        if (this.state.countdown <= 0) {
          this.clearCountdown();
          this.dialCurrent();
        } else this.host.changed();
      }, 1000);
      this.host.changed();
      this.host.focusLead?.(lead.id);
    } else this.dialCurrent();
  }

  private dialCurrent(): void {
    let l = this.current;
    if (!l) return;
    if (l.status !== 'Calling') {
      l = this.patch(l.id, { prevStatus: l.status, status: 'Calling' })!;
      this.host.saveLeads([l]);
    }
    this.state.dialed = true;
    this.state.callStartedAt = this.now();
    this.fire(l);
    this.host.changed();
    this.host.focusLead?.(l.id);
  }

  /** Let go of the current lead and restore its previous status. */
  private releaseCurrent(): void {
    this.clearCountdown();
    const l = this.current;
    if (l && l.status === 'Calling') {
      const r = this.patch(l.id, { status: l.prevStatus || 'Queued', prevStatus: null })!;
      this.host.saveLeads([r]);
    }
    this.state.currentLeadId = null;
    this.state.dialed = false;
  }

  private moveToEnd(id: string): Lead | null {
    return this.patch(id, { position: this.nextPosition() });
  }

  private goNext(excludeId?: string | null): void {
    const n = this.pickNext(excludeId);
    if (!n) {
      this.state.running = false;
      this.state.paused = false;
      if (this.leads.length) {
        const waiting = excludeId ? this.leads.find((l) => l.id === excludeId && isOpen(l, this.now())) : null;
        const hours = this.waitingForHours(excludeId);
        const outside = this.waitingOutsideSelection();
        const later = this.waitingForRetry();
        this.host.toast(
          hours.count
            ? outsideHoursText(hours)
            : later.count
            ? retryWaitText(later)
            : outside
              ? `This selection is done. ${outside} lead${outside === 1 ? '' : 's'} outside it ${outside === 1 ? 'is' : 'are'} still to call: press "Back to the full list" above the list to carry on.`
              : waiting
              ? `No other leads to call. ${label(waiting)} is still waiting: press Start to call again.`
              : 'List complete.',
          hours.count || waiting || outside || later.count ? 6000 : undefined,
        );
        this.host.finished?.(this.state.sessionCalls);
      }
      this.host.changed();
      return;
    }
    this.beginLead(n, Number(this.host.settings().dialDelaySec) || 0);
  }

  /* ---------- Session controls ------------------------------------------ */

  /** Start, or Pause / Resume when a session is already running. */
  start(): void {
    if (!this.leads.length) {
      this.host.toast('Add or paste some leads first.');
      return;
    }
    this.releaseExpiredHolds(true);
    if (this.state.running) {
      this.togglePause();
      return;
    }
    this.state.running = true;
    this.state.paused = false;
    // A new Start: callbacks skipped earlier go first again.
    this.skippedDue.clear();
    if (!this.state.sessionStartedAt) this.state.sessionStartedAt = this.now();
    if (this.current) {
      // a manual call is already in progress: do not dial again
      this.host.changed();
      return;
    }
    if (!this.pickNext()) {
      this.state.running = false;
      const hours = this.waitingForHours();
      const outside = this.waitingOutsideSelection();
      const later = this.waitingForRetry();
      this.host.toast(
        hours.count
          ? outsideHoursText(hours)
          : later.count
          ? retryWaitText(later)
          : outside
            ? `Nothing left to call in this selection. ${outside} lead${outside === 1 ? '' : 's'} outside it ${outside === 1 ? 'is' : 'are'} still to call: press "Back to the full list" above the list.`
            : 'Nothing left to call. Use List options to re-queue leads.',
        hours.count || outside || later.count ? 6000 : undefined,
      );
      this.host.changed();
      return;
    }
    this.goNext();
  }

  togglePause(): void {
    if (!this.state.running) return;
    this.state.paused = !this.state.paused;
    if (this.state.paused) {
      if (this.state.countdown != null) this.releaseCurrent(); // cancel the pending dial
      this.host.toast('Paused. Auto-dial is off until you resume.');
    } else {
      this.host.toast('Resumed.');
      if (!this.current) {
        this.goNext();
        return;
      }
    }
    this.host.changed();
  }

  /** End the session. A dialed call stays current so it can still be tagged. */
  stop(): void {
    this.state.running = false;
    this.state.paused = false;
    if (!this.state.dialed) this.releaseCurrent();
    this.host.changed();
  }

  /** Skip the current lead for now: restore its status, move it to the end, dial the next one. */
  skip(): void {
    const l = this.current;
    if (!l) return;
    this.releaseCurrent();
    // A due callback is not put first again after the next call: it waits until the other leads have been called.
    if (isCallbackDue(this.leads.find((x) => x.id === l.id) || l, this.now())) this.skippedDue.add(l.id);
    const moved = this.moveToEnd(l.id)!;
    this.host.saveLeads([moved]);
    this.state.notes = '';
    this.host.toast(`${label(l)} skipped and moved to the end.`);
    if (this.state.running && !this.state.paused) this.goNext(l.id);
    else this.host.changed();
  }

  /**
   * Leave a lead alone until a date, without logging a call or changing its result. It leaves the list like a lead on
   * hold and comes back as Queued when the date arrives. If it is the current lead, the session moves on.
   */
  snooze(id: string, until: number): void {
    const l = this.leads.find((x) => x.id === id);
    if (!l || until <= this.now()) return;
    const wasCurrent = id === this.state.currentLeadId;
    if (wasCurrent) {
      this.releaseCurrent();
      this.state.notes = '';
    }
    this.skippedDue.delete(id);
    const next = this.patch(id, { holdUntil: until, pendingRetry: false, callbackAt: null })!;
    this.host.saveLeads([next]);
    this.host.toast(`${label(next)} snoozed until ${fmtWhen(until).slice(0, 10)}.`);
    if (wasCurrent && this.state.running && !this.state.paused) this.goNext(id);
    else this.host.changed();
  }

  /** Send the current number again. During a countdown, dial right away. */
  redial(): void {
    const l = this.current;
    if (!l) return;
    if (this.state.countdown != null) {
      this.clearCountdown();
      this.dialCurrent();
      return;
    }
    this.fire(l);
  }

  /**
   * Call a specific lead now, with or without a running session.
   * The UI confirms first when another call is dialed and not tagged.
   */
  callLead(id: string): void {
    const l = this.leads.find((x) => x.id === id);
    if (!l) return;
    const c = this.current;
    this.skippedDue.delete(id);
    if (c && c.id === id) {
      this.redial();
      return;
    }
    this.releaseCurrent();
    this.beginLead(l, 0);
  }

  setNotes(text: string): void {
    this.state.notes = text;
    this.host.changed();
  }

  /** Save the outcome of the current call and move on. Only allowed once the number was dialed. */
  tag(status: StatusKey, opts: { callbackAt?: number | null; reason?: string } = {}): void {
    const l = this.current;
    const def = statusDef(status);
    if (!l) {
      this.host.toast('No call in progress. Press Start or Call on a lead.');
      return;
    }
    if (!this.state.dialed || !def) return;

    const settings = this.host.settings();
    const now = this.now();
    // Double dial: a first No Answer is not logged. The same number is called once more right away, once a day per lead.
    if (this.willDoubleDial(status)) {
      this.doubled.set(l.id, now);
      this.host.toast(`${label(l)}: no answer. Calling once more.`);
      this.host.tagged?.();
      const again = () => {
        this.advanceTimer = null;
        if (this.current?.id !== l.id || !this.state.dialed) return;
        this.state.callStartedAt = this.now();
        this.fire(l);
        this.host.changed();
      };
      if (settings.hangupOnTag && this.host.hangup) {
        this.endCall(true);
        this.advanceTimer = setTimeout(again, HANGUP_WAIT_MS);
      } else again();
      this.host.changed();
      return;
    }
    const durationSec = Math.max(0, Math.round((now - this.state.callStartedAt) / 1000));
    this.skippedDue.delete(l.id);
    const reason = String(opts.reason || '').trim().slice(0, REASON_MAX);
    // The reason is part of the note too, so it shows in the history, the exports and the CRM sheet.
    // One of the fixed reasons reads as part of a sentence; the rep's own words are kept as typed.
    const fixedReason = (NO_REASONS as readonly string[]).includes(reason);
    const note = [this.state.notes.trim(), reason ? 'Reason: ' + (fixedReason ? reason.toLowerCase() : reason) : ''].filter(Boolean).join(' | ');
    const record: CallRecord = {
      id: uid(),
      leadId: l.id,
      listId: l.listId,
      startedAt: this.state.callStartedAt,
      endedAt: now,
      durationSec,
      status,
      note,
      source: this.host.dialSource(),
      userName: settings.repName || undefined,
      script: this.host.scriptName?.() || undefined,
      reason: reason || undefined,
      // The number this call went to. The lead may switch to its work number below, so it is taken now.
      number: l.number || undefined,
    };

    this.undoStack.push({
      lead: l,
      recordId: record.id,
      callStartedAt: this.state.callStartedAt,
      notes: this.state.notes,
      sessionCalls: this.state.sessionCalls,
    });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();

    const attempts = (l.attempts || 0) + 1;
    // Calls are counted in rounds of 5. A round that ends without a pitch puts the lead on hold for two weeks.
    // A round starts again when the lead got a new number (roundStart): the calls on the old number do not count.
    const inRound = Math.max(1, attempts - (l.roundStart || 0)) % HOLD_AFTER_CALLS || HOLD_AFTER_CALLS;
    const hold = inRound === HOLD_AFTER_CALLS && !def.noHold && !def.removes;
    const retry = !hold && !!def.retryable && settings.retryNoAnswer && inRound < settings.maxAttempts;
    // A Pitched lead that does not answer a later call stays Pitched. A scheduled follow-up moves on by a day.
    const kept = def.retryable ? statusDef(l.prevStatus || '') : undefined;
    const sticky = !!kept?.sticky;
    const finalStatus: StatusKey = sticky ? l.prevStatus! : status;
    // The rep is asked for the new follow-up time. Without an answer, a scheduled follow-up moves on by a day.
    const nextCallAt = sticky
      ? opts.callbackAt !== undefined
        ? opts.callbackAt
        : kept?.noAutoCall
          ? l.callbackAt // a booked meeting keeps its time: a missed call does not move it
          : l.callbackAt != null
            ? now + DAY_MS
            : null
      : def.schedules
        ? opts.callbackAt ?? null
        : null;
    // Two unanswered calls on the mobile: the next try goes to the work number, when the rep switched that on.
    const fallback = retry && !sticky && settings.workFallback && !l.dialWork && hasBothNumbers(l) && inRound >= 2;
    // Wrong Number on the mobile of a lead that also has a work number: the lead is not removed, the work number is tried.
    const wrongMobile = status === 'Wrong Number' && !sticky && !l.dialWork && hasBothNumbers(l);
    const toWork = fallback || wrongMobile;
    const maybeWork = toWork ? cleanDial(l.mobileRaw, l.workRaw, l.country, settings.defaultCountry, true) : null;
    // Not when the work number is on the do-not-call list: the lead would never be dialed again.
    // Not when the work number is the same number as the mobile (CRM sheets often copy one number into both columns).
    const work =
      maybeWork && maybeWork.source === 'work' && !sameNumber(maybeWork.number, l.number) && !this.host.isBlocked?.({ ...l, number: maybeWork.number })
        ? maybeWork
        : null;
    if (work?.source === 'work') this.undoStack[this.undoStack.length - 1].toWork = true;
    // The mobile was wrong and the work number can be called: the lead waits in the queue for a call on that number.
    const tryWork = wrongMobile && !!work;
    const wrongNote = tryWork ? 'Mobile was a wrong number' : '';
    const allNotes = [l.notes, note, wrongNote].filter(Boolean).join(' | ');
    const tagged = this.patch(l.id, {
      ...(work && work.source === 'work' ? { dialWork: true, number: work.number, numberWarning: work.warning } : {}),
      // The work number was never called: it gets a full round of its own.
      ...(tryWork ? { roundStart: attempts } : {}),
      attempts,
      status: tryWork ? 'Queued' : finalStatus,
      prevStatus: null,
      lastCalledAt: now,
      totalCallSeconds: (l.totalCallSeconds || 0) + durationSec,
      notes: allNotes,
      pendingRetry: retry && !sticky,
      holdUntil: hold && !sticky ? now + HOLD_MS : null,
      // Any result clears an earlier callback time. A new Callback sets the time that was agreed.
      callbackAt: nextCallAt,
      ...(retry && !sticky ? { position: this.nextPosition() } : {}),
    })!;
    this.records = [...this.records, record];

    this.state.notes = '';
    this.state.currentLeadId = null;
    this.state.dialed = false;
    this.state.sessionCalls++;
    this.state.undoDepth = this.undoStack.length;

    this.host.saveLeads([tagged]);
    this.host.addRecord(record);
    if (def.removes && !sticky && !tryWork) this.host.block?.(tagged, status);
    // The lead moves on to its work number, but the wrong mobile goes on the do-not-call list, so it is never called
    // again: not from this lead, not from another list or import.
    if (tryWork) {
      this.host.block?.({ ...tagged, number: l.number }, status);
      this.undoStack[this.undoStack.length - 1].blockedMobile = l.number;
    }
    this.host.tagged?.();
    const word = statusDef(finalStatus)?.scheduleWord || 'callback';
    const detail = sticky && kept?.noAutoCall
      ? ` (still ${finalStatus}${tagged.callbackAt ? `, ${fmtWhen(tagged.callbackAt)}` : ''})`
      : sticky
      ? ` (still ${finalStatus}${tagged.callbackAt ? `, ${word} moved to ${fmtWhen(tagged.callbackAt)}` : `, no ${word} set`})`
      : tryWork
      ? ' (the mobile was wrong: the work number will be called)'
      : retry
        ? tagged.dialWork && !l.dialWork
          ? settings.retrySpread ? ' (will retry at another time of day, on the work number)' : ' (will retry at the end, on the work number)'
          : settings.retrySpread ? ' (will retry at another time of day)' : ' (will retry at the end)'
        : hold
          ? ` (${HOLD_AFTER_CALLS} calls: on hold for ${HOLD_DAYS} days)`
          : def.removes
            ? ' (removed from the list)'
            : tagged.callbackAt
              ? ` (${word === 'meeting' ? 'meeting' : word === 'follow-up' ? 'follow up' : 'call back'} ${fmtWhen(tagged.callbackAt)})`
              : '';
    // Longer when the app did something other than what was pressed: the work number is called next.
    const toWorkNow = tryWork || (retry && !sticky && tagged.dialWork && !l.dialWork);
    this.host.toast(`${label(tagged)}: ${status}${detail}`, hold || sticky || toWorkNow ? 5000 : undefined);
    const advance = () => {
      this.advanceTimer = null;
      if (this.state.running && !this.state.paused && !this.current) this.goNext(tagged.id);
      else this.host.changed();
    };
    if (settings.hangupOnTag && this.host.hangup) {
      // End the call first, and give the phone app a moment before the next number arrives.
      this.endCall(true);
      this.host.changed();
      this.advanceTimer = setTimeout(advance, HANGUP_WAIT_MS);
    } else advance();
  }

  /** Would tapping this result call the same lead once more (double dial) instead of logging it? */
  willDoubleDial(status: StatusKey): boolean {
    const l = this.current;
    if (!l || !this.state.dialed || status !== 'No Answer' || !this.host.settings().doubleDial) return false;
    const now = this.now();
    return new Date(this.doubled.get(l.id) || 0).toDateString() !== new Date(now).toDateString() && !this.host.isBlocked?.(l);
  }

  /** End the current call in the phone app. The lead still needs a status. */
  endCall(quiet = false): void {
    if (!this.host.hangup) return;
    let result: void | Promise<void>;
    try {
      result = this.host.hangup();
    } catch (e) {
      this.host.toast('Could not end the call: ' + (e instanceof Error ? e.message : String(e)), 6000);
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(
        () => { if (!quiet) this.host.toast('Hang up sent to Linkus. Now tap the result.'); },
        (e) => this.host.toast('Could not end the call: ' + (e instanceof Error ? e.message : String(e)), 6000),
      );
    } else if (!quiet) this.host.toast('Hang up sent to Linkus. Now tap the result.');
  }

  /**
   * Take back the last status. The previous lead becomes the current call again and a running
   * session is paused (the next number may already have been sent to Linkus).
   */
  undo(): void {
    const u = this.undoStack.pop();
    this.state.undoDepth = this.undoStack.length;
    if (!u) {
      this.host.toast('Nothing to undo.');
      return;
    }
    const existing = this.leads.find((l) => l.id === u.lead.id);
    if (!existing) {
      this.host.toast('That lead was removed, so its status cannot be undone.');
      this.host.changed();
      return;
    }
    this.clearCountdown();
    if (this.state.currentLeadId !== u.lead.id) this.releaseCurrent();

    // Restore the call state. Contact details edited since then are kept.
    const restored = this.patch(u.lead.id, {
      status: 'Calling',
      prevStatus: u.lead.status === 'Calling' ? u.lead.prevStatus : u.lead.status,
      pendingRetry: u.lead.pendingRetry,
      attempts: u.lead.attempts,
      notes: u.lead.notes,
      lastCalledAt: u.lead.lastCalledAt,
      holdUntil: u.lead.holdUntil,
      callbackAt: u.lead.callbackAt,
      totalCallSeconds: u.lead.totalCallSeconds,
      position: u.lead.position,
      roundStart: u.lead.roundStart,
      // The result had moved the lead to its work number: back to the mobile.
      ...(u.toWork && existing.dialWork ? { dialWork: false, ...numberOf(existing, this.host.settings().defaultCountry) } : {}),
    })!;
    this.records = this.records.filter((r) => r.id !== u.recordId);
    this.state.currentLeadId = restored.id;
    this.state.dialed = true;
    this.state.callStartedAt = u.callStartedAt;
    this.state.sessionCalls = u.sessionCalls;
    this.state.notes = u.notes;
    if (this.state.running) this.state.paused = true;

    this.host.saveLeads([restored]);
    this.host.deleteRecords([u.recordId]);
    if (statusDef(existing.status)?.removes) this.host.unblock?.(restored);
    if (u.blockedMobile) this.host.unblock?.({ ...restored, number: u.blockedMobile });
    this.host.changed();
    this.host.focusLead?.(restored.id);
    this.host.toast('Undone. Auto-dial is paused: tag this call again, then Resume.', 5000);
  }

  /* ---------- Editing the list ------------------------------------------ */

  addLeads(leads: Lead[]): void {
    if (!leads.length) return;
    this.leads = [...this.leads, ...leads].sort(byPosition);
    this.host.saveLeads(leads);
    this.host.changed();
  }

  /** Replace leads that changed outside the engine (an import that updated their details). */
  replaceLeads(updated: Lead[]): void {
    if (!updated.length) return;
    const byId = new Map(updated.map((l) => [l.id, l]));
    const saved: Lead[] = [];
    this.leads = this.leads.map((l) => {
      const u = byId.get(l.id);
      if (!u) return l;
      // A lead that is being called right now keeps its call state: only the details come from the import.
      const next: Lead = l.status === 'Calling' ? { ...u, status: l.status, prevStatus: l.prevStatus, position: l.position } : { ...u, position: l.position };
      saved.push(next);
      return next;
    });
    this.host.saveLeads(saved);
    this.host.changed();
  }

  updateLead(id: string, edit: LeadEdit): void {
    const l = this.leads.find((x) => x.id === id);
    if (!l) return;
    const country = this.host.settings().defaultCountry;
    // A new mobile is dialed even when the lead was on its work number. The same number written another way is not new.
    const dial = dialAfterEdit(l, edit, country);
    const calling = l.status === 'Calling';
    // A Wrong Number lead comes back only with a new number: when the mobile or the work number was changed.
    const wasWrong = l.status === 'Wrong Number';
    const numbersChanged = dial.workChanged || dial.mobileChanged;
    const { number, warning } = dial;
    const newNumber = wasWrong && numbersChanged && !!number && !sameNumber(number, l.number);
    // A mobile that was never called is dialed now: it was added to someone who only had a work number, or it replaced
    // a mobile the lead had moved away from. An unanswered lead is Queued again, with a fresh round of calls.
    const freshMobile = dial.source === 'mobile' && !!number && number !== l.number && (!/\d/.test(l.mobileRaw) || (!!l.dialWork && dial.mobileChanged));
    const gotMobile = !calling && freshMobile && edit.status === l.status && (!!statusDef(l.status)?.retryable || l.status === 'Queued');
    const status = gotMobile ? 'Queued' : calling ? l.status : wasWrong ? (newNumber ? (edit.status === 'Wrong Number' ? 'Queued' : edit.status) : 'Wrong Number') : edit.status;
    const freshRound = gotMobile || (newNumber && !statusDef(status)?.removes);
    const next = this.patch(id, {
      name: edit.name.trim(),
      company: edit.company.trim(),
      title: edit.title.trim(),
      country: edit.country.trim(),
      timezone: edit.timezone.trim(),
      industry: edit.industry.trim(),
      mobileRaw: edit.mobileRaw.trim(),
      workRaw: edit.workRaw.trim(),
      email: edit.email.trim(),
      linkedin: edit.linkedin === undefined ? l.linkedin : edit.linkedin.trim(),
      notes: edit.notes.trim(),
      number,
      numberWarning: warning,
      // The choice of the work number ends when that number is taken away.
      dialWork: dial.dialWork,
      status,
      // A new number starts a new round of calls: the calls on the old one do not count towards its hold.
      ...(freshRound ? { roundStart: l.attempts || 0 } : {}),
      // Changing the status by hand ends a hold (for example back to Queued, or to Pitched).
      holdUntil: status !== l.status || statusDef(status)?.noHold ? null : l.holdUntil,
      callbackAt: statusDef(status)?.schedules || calling ? (edit.callbackAt === undefined ? l.callbackAt : edit.callbackAt) : null,
      pendingRetry: edit.pendingRetry && (calling || !!statusDef(status)?.retryable),
    })!;
    // A new callback time or status brings a skipped callback back as normal.
    if (next.callbackAt !== l.callbackAt || next.status !== l.status) this.skippedDue.delete(id);
    this.host.saveLeads([next]);
    // Bringing a removed lead back by hand also takes it off the do-not-call list; removing one by hand puts it on.
    const wasRemoved = !!statusDef(l.status)?.removes;
    const nowRemoved = !!statusDef(next.status)?.removes;
    // A wrong number stays on the do-not-call list: the lead comes back on its new number.
    if (wasRemoved && !nowRemoved && !wasWrong) this.host.unblock?.(l);
    else if (!wasRemoved && nowRemoved) this.host.block?.(next, next.status);
    if (wasWrong && newNumber && !nowRemoved) this.host.toast(`${label(next)} has a new number and is back in the queue.`, 5000);
    else if (wasWrong && !newNumber && edit.status !== 'Wrong Number') this.host.toast(`${label(next)} stays Wrong Number until the mobile or work number is changed.`, 6000);
    this.host.changed();
  }

  /** Choose which of the lead's two numbers is dialed. Returns false when the lead does not have that number. */
  setDialWork(id: string, on: boolean): boolean {
    const l = this.leads.find((x) => x.id === id);
    if (!l || !hasBothNumbers(l)) return false;
    const d = cleanDial(l.mobileRaw, l.workRaw, l.country, this.host.settings().defaultCountry, on);
    if (on !== (d.source === 'work')) return false;
    const next = this.patch(id, { dialWork: on, number: d.number, numberWarning: d.warning })!;
    this.host.saveLeads([next]);
    this.host.changed();
    return true;
  }

  /** Add a note to a lead at any time, without tagging a status. */
  /** Star several leads at once, or take their stars off. Returns how many changed. */
  setStars(ids: string[], on: boolean): number {
    const pick = new Set(ids);
    const changed: Lead[] = [];
    this.leads = this.leads.map((l) => {
      if (!pick.has(l.id) || !!l.starred === on) return l;
      const next = { ...l, starred: on };
      changed.push(next);
      return next;
    });
    if (changed.length) {
      this.host.saveLeads(changed);
      this.host.changed();
    }
    return changed.length;
  }

  /** Delete several leads and their call history. The lead on the call is let go first. */
  deleteLeads(ids: string[]): number {
    const pick = new Set(ids);
    if (this.state.currentLeadId && pick.has(this.state.currentLeadId)) this.releaseCurrent();
    const before = this.leads.length;
    this.leads = this.leads.filter((l) => !pick.has(l.id));
    this.records = this.records.filter((r) => !pick.has(r.leadId));
    const gone = before - this.leads.length;
    if (gone) {
      this.host.deleteLeads(ids);
      this.host.changed();
    }
    return gone;
  }

  /** Put a star on a lead, or take it off. */
  setStar(id: string, on: boolean): void {
    const next = this.patch(id, { starred: on });
    if (!next) return;
    this.host.saveLeads([next]);
    this.host.changed();
  }

  addNote(id: string, text: string): boolean {
    const l = this.leads.find((x) => x.id === id);
    const note = text.trim();
    if (!l || !note) return false;
    const next = this.patch(id, { notes: l.notes ? l.notes + ' | ' + note : note })!;
    if (id === this.state.currentLeadId) this.state.notes = '';
    this.host.saveLeads([next]);
    this.host.changed();
    return true;
  }

  deleteLead(id: string): void {
    if (id === this.state.currentLeadId) this.releaseCurrent();
    this.leads = this.leads.filter((l) => l.id !== id);
    this.records = this.records.filter((r) => r.leadId !== id);
    this.host.deleteLeads([id]);
    this.host.changed();
  }

  /** Put finished retryable leads (No Answer, Voicemail) back in the queue. Returns how many. */
  requeueNoAnswer(): number {
    const changed: Lead[] = [];
    this.leads = this.leads.map((l) => {
      if (!statusDef(l.status)?.retryable || l.pendingRetry || l.id === this.state.currentLeadId || isOnHold(l, this.now())) return l;
      const n: Lead = { ...l, status: 'Queued' };
      changed.push(n);
      return n;
    });
    if (changed.length) this.host.saveLeads(changed);
    this.host.changed();
    return changed.length;
  }

  /** Every lead back to Queued. Notes are kept, call counts and history are cleared. */
  resetStatuses(): void {
    this.unload();
    this.undoStack = [];
    this.state.undoDepth = 0;
    // A Wrong Number lead stays out: it comes back only when it gets a new number.
    this.leads = this.leads.map((l) => l.status === 'Wrong Number' ? { ...l, prevStatus: null, pendingRetry: false, holdUntil: null, callbackAt: null } : ({
      ...l, status: 'Queued', prevStatus: null, pendingRetry: false, attempts: 0, roundStart: 0, priorCalls: [], lastCalledAt: null, holdUntil: null, callbackAt: null, totalCallSeconds: 0,
    }));
    this.records = [];
    this.host.saveLeads(this.leads);
    this.host.deleteRecordsForList(this.listId);
    this.host.changed();
  }

  clearLeads(): void {
    this.unload();
    this.undoStack = [];
    this.state.undoDepth = 0;
    this.leads = [];
    this.records = [];
    this.host.clearList(this.listId);
    this.host.changed();
  }

  /** The default country changed: clean every number again (in memory; storage does the same on its side). */
  recleanNumbers(defaultCountry: string): void {
    this.leads = this.leads.map((l) => recleanLead(l, defaultCountry));
    this.host.changed();
  }
}
