import { create } from 'zustand';
import type { BootData, UpdateStatus } from '../../shared/api';
import type { Dialer } from '../../shared/dialer';
import {
  callLogSheet, exportRows, EXPORT_COLS, fileBase, resultsSheet, toCsv, CALL_LOG_COLS, callLogRows, CRM_COLS, crmRows, crmSheet, toTsv,
} from '../../shared/exporter';
import { buildLeads, importSummary, makeLead, SAMPLE_ROWS, type FieldKey, type LeadFields, rememberMapping } from '../../shared/importer';
import { parseHotkey } from '../../shared/hotkey';
import { buildDialUri, cleanDial, cleanNumber, dialAfterEdit, isValidDialUri, recleanLead, type NumbersEdit } from '../../shared/phone';
import { SessionEngine, type LeadEdit } from '../../shared/session';
import { inCallingHours, leadTime } from '../../shared/hours';
import { addPickup, fillTemplate, leadHistory, wrongMobileIds, MAILTO_BODY_LIMIT, smartOrder, type DncEntry, type EmailTemplate, type PickupStats, provenPickup } from '../../shared/extras';
import { sheetMapping } from '../../shared/importer';
import { calendarEvent, dayStart, groupAgenda, type AgendaItem, type Objection, type SearchHit } from '../../shared/daily';
import { isEmail, normalizePitch, type PitchData } from '../../shared/pitch';
import { cleanTailored, DEFAULT_TAILOR_MODEL, tailorClipboardPrompt, tailorLead, type TailorModel } from '../../shared/tailor';
import { SCRIPT_VERSION } from '../../shared/sheetsScript';
import { applyColors, applyUpdates, clockTime, EMPTY_SYNC, planPush, pullBlock, sendRetryDelay, syncError, syncOk, type PullBlock, type PullState, type SheetSync } from '../../shared/sheetsync';
import { arrange, DEFAULT_VIEW, type ListView } from '../../shared/view';
import type { DayTotal, MeetingOutcome } from '../../shared/streaks';
import { isArchiveName, requeued, scriptResults, staleLeads, warmFirst, warmLeads, type Warmth } from '../../shared/insights';
import type { EmailDraft, ImprovedPitch } from '../../shared/assist';
import { DISCARD_MESSAGE, DISCARD_TITLE } from '../../shared/dialogs';
import { isCallbackDue, statusDef } from '../../shared/statuses';
import { MAX_LEADS_PER_LIST, RECAP_MIN_CALLS, normalizeSettings, uid, DEFAULT_SETTINGS, LIST_COLUMNS, type CallRecord, type Lead, type ListColumn, type ListInfo, type Settings, type StatusKey } from '../../shared/types';

/* ---------- UI state --------------------------------------------------------- */

export type ModalState =
  | { type: 'import'; sourceName?: string; rows?: string[][]; fromSheet?: boolean }
  | { type: 'edit'; leadId: string }
  | { type: 'callback'; status: StatusKey; /** The lead stays this (Pitched) and only gets a new follow-up time. */ keeps?: StatusKey }
  | { type: 'settings' }
  | { type: 'sheets' }
  | { type: 'claude' }
  | { type: 'snooze'; leadId: string }
  | { type: 'dnc' }
  | { type: 'emails' }
  | { type: 'agenda' }
  | { type: 'search' }
  | { type: 'recap' }
  | { type: 'objections' }
  | { type: 'help' }
  | { type: 'results' }
  | { type: 'stale' }
  | { type: 'emailDraft'; leadId: string; subject: string; body: string }
  | { type: 'writePitch' }
  | { type: 'claudeWrite'; kind: 'objections' | 'voicemail' }
  | { type: 'keys' }
  | { type: 'reason'; status: StatusKey }
  | { type: 'plan' }
  | { type: 'pipeline' }
  | { type: 'coach' }
  | { type: 'improvePitch'; scriptId: string }
  | null;

export interface AskState {
  kind: 'confirm' | 'prompt';
  title: string;
  message: string;
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  resolve: (value: string | null) => void;
}

interface Toast {
  id: number;
  text: string;
}

interface AppState {
  ready: boolean;
  fatal: string;
  /** Bumped on every engine change so components re-render. */
  v: number;
  boot: BootData | null;
  lists: ListInfo[];
  activeListId: string;
  settings: Settings;
  toasts: Toast[];
  modal: ModalState;
  /** The open dialog holds typed or pasted input that is not saved: closing it by Esc, the cross or a click beside it asks first. */
  modalDirty: boolean;
  ask: AskState | null;
  search: string;
  filter: string;
  /** How the list is sorted and which country / industry it is narrowed to. The dialer calls in this order. */
  view: ListView;
  update: UpdateStatus;
  /** The Google Sheets connection, the list it feeds, and how reading and sending went in this session. */
  sheet: { url: string; tab: string; hasKey: boolean; busy: boolean; listId: string } & SheetSync;
  /** The do-not-call list, shared by every list. */
  dnc: DncEntry[];
  /** How past calls went per country and hour. */
  pickup: PickupStats;
  emailTemplates: EmailTemplate[];
  /** Every call made today, in every list. */
  today: CallRecord[];
  /** Calls and pitches per day, for streaks and personal bests. */
  history: DayTotal[];
  /** Scheduled callbacks, follow-ups and meetings in every list. */
  agenda: AgendaItem[];
  objections: Objection[];
  /** How many calls were logged with each pitch (by name), in every list. */
  scriptCalls: Record<string, number>;
  /** Briefs written by Claude before a call, by lead id. */
  briefs: Record<string, { text: string; busy: boolean }>;
  /** The tab that shows in the Pitch panel. */
  pitchTab: 'pitch' | 'objections' | 'voicemail';
  /** A way back after a bulk action (reset, remove all, delete list). */
  bulkUndo: { text: string; restore: () => Promise<void> } | null;
  /** The row of boxes for adding one lead by hand is open. */
  addLeadOpen: boolean;
  /** The leads ticked in the list, for doing one thing to all of them. */
  selected: string[];
  /** The rep's pitch scripts. Null until loaded. */
  pitch: PitchData | null;
  /** The Claude connection for tailoring. */
  claude: { hasKey: boolean; model: TailorModel };
  /** Tailored pitches by lead id, as far as they have been loaded. `text: ''` means none is saved. */
  tailored: Record<string, { text: string; busy: boolean }>;
  /** The step of the guided tour that is showing. Null when the tour is not running. */
  tour: number | null;
  /** Claude is working on the notes or on an email. */
  assist: '' | 'tidy' | 'email' | 'write' | 'improve' | 'objections' | 'voicemail' | 'coach';
  /** Row to scroll into view. */
  focus: { id: string; n: number } | null;
  /** Bumped when a status was tagged, so the notes box gives up focus. */
  taggedTick: number;
  /** Bumped when a meeting got an outcome, so lists of meetings are read again. */
  meetingTick: number;
}

export const useApp = create<AppState>(() => ({
  ready: false,
  fatal: '',
  v: 0,
  boot: null,
  lists: [],
  activeListId: '',
  settings: { ...DEFAULT_SETTINGS },
  toasts: [],
  modal: null,
  modalDirty: false,
  ask: null,
  search: '',
  filter: 'all',
  view: DEFAULT_VIEW,
  update: { state: 'idle' },
  sheet: { url: '', tab: '', hasKey: false, busy: false, listId: '', ...EMPTY_SYNC },
  dnc: [],
  pickup: {},
  emailTemplates: [],
  today: [],
  history: [],
  agenda: [],
  objections: [],
  pitchTab: 'pitch',
  scriptCalls: {},
  briefs: {},
  bulkUndo: null,
  selected: [],
  addLeadOpen: false,
  pitch: null,
  claude: { hasKey: false, model: DEFAULT_TAILOR_MODEL },
  tailored: {},
  tour: null,
  assist: '',
  focus: null,
  taggedTick: 0,
  meetingTick: 0,
}));

const set = useApp.setState;
const get = useApp.getState;

/* ---------- Toasts and questions ---------------------------------------------- */

let toastId = 0;
export function toast(text: string, ms = 2600): void {
  const id = ++toastId;
  set((s) => ({ toasts: [...s.toasts, { id, text }].slice(-3) }));
  setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}

function askUser(a: Omit<AskState, 'resolve'>): Promise<string | null> {
  return new Promise((resolve) => {
    get().ask?.resolve(null);
    set({ ask: { ...a, resolve: (v) => { set({ ask: null }); resolve(v); } } });
  });
}
/** A question with two named answers. True for the first one; false for the second, or when the dialog is closed. */
const askChoice = async (title: string, message: string, yes: string, no: string): Promise<boolean> =>
  (await askUser({ kind: 'confirm', title, message, confirmLabel: yes, cancelLabel: no })) !== null;

export const confirmBox = async (title: string, message: string, confirmLabel = 'OK', danger = false): Promise<boolean> =>
  (await askUser({ kind: 'confirm', title, message, confirmLabel, danger })) !== null;
export const promptBox = (title: string, message: string, defaultValue = '', confirmLabel = 'OK'): Promise<string | null> =>
  askUser({ kind: 'prompt', title, message, defaultValue, confirmLabel });

export const openModal = (modal: ModalState) => set({ modal, modalDirty: false });
export const closeModal = () => set({ modal: null, modalDirty: false });
/** Set by a dialog while it holds input that is not saved. */
export const setModalDirty = (dirty: boolean) => { if (get().modalDirty !== dirty) set({ modalDirty: dirty }); };
/** Asks whether to throw away what was typed in the open dialog. */
export const askDiscard = (): Promise<boolean> => confirmBox(DISCARD_TITLE, DISCARD_MESSAGE, 'Discard', true);
/**
 * Closing a dialog by Esc or its cross: at once when nothing was typed, otherwise only after the rep agrees.
 * Save, Cancel and dialogs that open another one use closeModal and are not asked.
 */
export async function requestClose(): Promise<void> {
  const { modal, modalDirty } = get();
  if (!modal) return;
  if (!modalDirty) return closeModal();
  if ((await askDiscard()) && get().modal === modal) closeModal();
}

/* ---------- Dialers ------------------------------------------------------------ */

/** Option A: hand a tel:, callto: or sip: link to Windows, which opens Linkus. */
const uriDialer: Dialer = {
  id: 'uri',
  async dial(number) {
    const method = get().settings.dialMethod;
    const uri = buildDialUri(method === 'yeastar-api' ? 'tel' : method, number);
    if (!isValidDialUri(uri)) throw new Error('the number is not valid');
    await window.api.dial(uri);
  },
  // Click-to-call cannot control the call, so hanging up is done by pressing the Linkus shortcut.
  async hangup() {
    const s = get().settings;
    const hk = parseHotkey(s.hangupHotkey);
    if (!hk) throw new Error('set the Linkus hang-up shortcut in Settings first');
    await window.api.hangup(hk.sendKeys, s.hangupFocusLinkus);
  },
  capabilities: { detectsHangup: false, accurateDuration: false },
};

/** Test mode: nothing is dialed. */
const testDialer: Dialer = {
  id: 'test',
  async dial(number) {
    toast('Test mode: would dial ' + number);
  },
  async hangup() {
    /* nothing to hang up in Test mode */
  },
  capabilities: { detectsHangup: false, accurateDuration: false },
};

/** A practice list: nothing is dialed, whatever the settings say. */
const practiceDialer: Dialer = {
  id: 'test',
  async dial(number) {
    toast('Practice: would dial ' + number);
  },
  async hangup() {
    /* nothing to hang up in a practice list */
  },
  capabilities: { detectsHangup: false, accurateDuration: false },
};
/** The open list is the practice list. */
export const inPractice = (): boolean => !!get().lists.find((l) => l.id === get().activeListId)?.practice;

// Option B (Yeastar API) will be a third Dialer here. Nothing else needs to change.
export const activeDialer = (): Dialer => (inPractice() ? practiceDialer : get().settings.testMode ? testDialer : uriDialer);

/* ---------- Engine -------------------------------------------------------------- */

const saved = (p: Promise<unknown>) =>
  p.catch((e) => toast('Could not save: ' + (e instanceof Error ? e.message : String(e)), 6000));

let lastCallInProgress = false;

export const engine = new SessionEngine({
  settings: () => get().settings,
  dial: (number, lead) => activeDialer().dial(number, lead),
  dialSource: () => (activeDialer().id === 'yeastar-api' ? 'api' : 'uri'),
  hangup: () => activeDialer().hangup?.(),
  callOrder: (leads) => {
    const { view, settings, pickup } = get();
    const pool = arrange(leads, view);
    // Warm leads first and smart order only when the rep has not chosen a sort of their own.
    if (view.sort) return pool;
    const ordered = settings.smartOrder ? smartOrder(pool, pickup) : pool;
    return view.warmFirst ? warmFirst(ordered, warmToCall()) : ordered;
  },
  // With "Warm first" a warm lead is called before fresh ones, also when it waits for a retry. Once a day: a warm lead
  // that does not answer goes back in line like any other, so the session never circles around the same few people.
  priority: (lead) => {
    const { view } = get();
    if (view.sort || (lead.lastCalledAt || 0) >= dayStart() || skipped.has(lead.id)) return false;
    // A starred lead goes first without asking. The other warm leads do with "Warm first".
    return !!lead.starred || (view.warmFirst && warmNow().has(lead.id));
  },
  // Retries aim at the hour this country picks up best, by the rep's own calls.
  pickupChance: (lead, at) => provenPickup(get().pickup, lead.country, new Date(at).getHours()),
  // The pitch counts for a call only while it is in front of the rep.
  scriptName: () => {
    const { settings, pitch } = get();
    return settings.pitchOpen ? pitch?.scripts.find((x) => x.id === pitch.activeId)?.name || '' : '';
  },
  finished: (calls) => {
    // A real session is over: show the day's numbers, unless something else is already open.
    if (calls >= RECAP_MIN_CALLS && get().settings.recapOnDone && !get().modal && !get().tour) setTimeout(() => { if (!get().modal) openModal({ type: 'recap' }); }, 400);
  },
  isBlocked: (lead) => dncSet.has(lead.number),
  block: (lead, reason) => !inPractice() && void dncAdd([{ number: lead.number, name: lead.name, reason, addedAt: Date.now() }], true),
  unblock: (lead) => void dncRemove([lead.number], true),
  toast,
  saveLeads: (leads) => {
    void saved(window.api.saveLeads(leads));
    refreshDay();
  },
  deleteLeads: (ids) => {
    void saved(window.api.deleteLeads(ids));
    refreshDay();
  },
  clearList: (id) => {
    void saved(window.api.clearList(id));
    refreshDay();
  },
  addRecord: (r) => {
    void saved(window.api.addRecord(r));
    // A practice call teaches the app nothing and counts for nothing.
    if (inPractice()) return;
    // Keep learning which hours get picked up.
    const lead = engine.leads.find((l) => l.id === r.leadId);
    const pickup = { ...get().pickup };
    addPickup(pickup, lead?.country || '', r.startedAt, r.status);
    // Today's numbers move at once; the database is read again right after.
    // A call was logged: an older "Undo" for a bulk change would no longer fit what is in the list.
    if (r.script) set((s) => ({ scriptCalls: { ...s.scriptCalls, [r.script!]: (s.scriptCalls[r.script!] || 0) + 1 } }));
    // A new call changes what a brief would say.
    if (get().briefs[r.leadId]) set((s) => ({ briefs: Object.fromEntries(Object.entries(s.briefs).filter(([id]) => id !== r.leadId)) }));
    set((s) => ({ pickup, bulkUndo: null, today: r.endedAt >= dayStart() ? [...s.today.filter((x) => x.id !== r.id), r] : s.today }));
    refreshDay();
  },
  deleteRecords: (ids) => {
    void saved(window.api.deleteRecords(ids));
    set((s) => ({ today: s.today.filter((x) => !ids.includes(x.id)) }));
    refreshDay();
  },
  deleteRecordsForList: (id) => {
    void saved(window.api.deleteRecordsForList(id));
    refreshDay();
  },
  changed: () => {
    const inCall = engine.callInProgress;
    if (inCall !== lastCallInProgress) {
      lastCallInProgress = inCall;
      window.api.setCallInProgress(inCall);
    }
    setTimeout(autoTailor, 0);
    set((s) => ({
      v: s.v + 1,
      lists: s.lists.map((l) => (l.id === engine.listId && l.leadCount !== engine.leads.length ? { ...l, leadCount: engine.leads.length } : l)),
    }));
  },
  focusLead: (id) => set((s) => ({ focus: { id, n: (s.focus?.n || 0) + 1 } })),
  tagged: () => set((s) => ({ taggedTick: s.taggedTick + 1 })),
});

/* ---------- Today and the agenda, from every list ----------------------------------------- */

let dayTimer: ReturnType<typeof setTimeout> | null = null;
/** Read today's calls and the scheduled calls again, shortly after something changed. */
export function refreshDay(): void {
  if (dayTimer) clearTimeout(dayTimer);
  dayTimer = setTimeout(() => {
    dayTimer = null;
    void Promise.all([window.api.recordsSince(dayStart()), window.api.agenda(), window.api.dayTotals()])
      .then(([today, agenda, history]) => set({ today, agenda, history }))
      .catch(() => {});
  }, 250);
}

/** The agenda as it is this moment: the open list from memory, the other lists as last read. */
export function agendaNow(): AgendaItem[] {
  const { agenda, activeListId, lists } = get();
  const listName = lists.find((l) => l.id === activeListId)?.name || '';
  // What is agreed in the practice list is not a real appointment.
  const here = inPractice() ? [] : engine.leads
    .filter((l) => l.callbackAt != null && !!statusDef(l.status === 'Calling' ? l.prevStatus || '' : l.status)?.schedules)
    .map((l) => ({
      id: l.id, listId: l.listId, listName, name: l.name, company: l.company, number: l.number,
      status: l.status === 'Calling' ? l.prevStatus || 'Queued' : l.status, callbackAt: l.callbackAt!, timezone: l.timezone,
    }));
  return [...agenda.filter((i) => i.listId !== activeListId), ...here];
}

const leadName = (id: string) => {
  const l = engine.leads.find((x) => x.id === id);
  return l ? l.name || l.number || 'this lead' : 'this lead';
};

/* ---------- Start-up -------------------------------------------------------------- */

let started = false;
let announcedUpdate = false;
export async function init(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const boot = await window.api.boot();
    set({ boot, lists: boot.lists, activeListId: boot.activeListId, settings: normalizeSettings(boot.settings) });
    applyLook();
    // Someone who already has leads does not need the newcomer's tour offered. It stays in Help.
    if (!get().settings.tourDone && boot.lists.some((l) => l.leadCount > 0)) void saveSettings({ ...get().settings, tourDone: true }, true);
    // Problems in the window are kept for a problem report.
    window.addEventListener('error', (e) => window.api.logError(`${e.message} (${String(e.filename || '').split('/').pop()}:${e.lineno})`));
    window.addEventListener('unhandledrejection', (e) => window.api.logError('Unhandled: ' + (e.reason instanceof Error ? e.reason.stack || e.reason.message : String(e.reason))));
    const data = await window.api.loadList(boot.activeListId);
    engine.load(boot.activeListId, data.leads, data.records);
    window.api.setCallInProgress(false);
    void window.api.dncList().then(setDnc).catch(() => {});
    void window.api.pickupStats().then((pickup) => set({ pickup })).catch(() => {});
    void refreshScriptCalls();
    void window.api.getEmailTemplates().then((emailTemplates) => set({ emailTemplates })).catch(() => {});
    void window.api.getObjections().then((objections) => set({ objections })).catch(() => {});
    refreshDay();
    setInterval(refreshDay, 60_000);
    startSheetSync();
    void window.api.getPitch().then((d) => set({ pitch: normalizePitch(d) })).catch(() => set({ pitch: normalizePitch(null) }));
    void window.api.claudeGetConfig().then((c) => set({ claude: c })).catch(() => {});
    void window.api.sheetsGetConfig().then((c) => {
      set((s) => ({ sheet: { ...s.sheet, ...c } }));
      resumeSheetSend();
    }).catch(() => {});
    window.api.onUpdateStatus((update) => {
      set({ update });
      if (update.state === 'available' && !announcedUpdate) {
        announcedUpdate = true;
        toast(`You are on an older version. Version ${update.version} is downloading in the background.`, 7000);
      }
      if (update.state === 'none') toast('You have the latest version.');
      else if (update.state === 'unsupported') toast('Updates are only checked in the installed app.');
      else if (update.state === 'error') toast('Could not check for updates: ' + update.message, 6000);
    });
    // Leads whose two weeks on hold are over come back by themselves.
    checkCallbacks(true);
    setInterval(() => checkCallbacks(), 20_000);
    void openAgendaIfOverdue();
    setInterval(() => {
      const n = engine.releaseExpiredHolds();
      if (n) toast(`${n} lead${n === 1 ? ' is' : 's are'} back from the 2-week hold.`, 5000);
    }, 60_000);
    set({ ready: true });
  } catch (e) {
    set({ fatal: e instanceof Error ? e.message : String(e) });
  }
}

/* ---------- Session actions (buttons and hotkeys) --------------------------------- */

export const togglePitch = () => void saveSettings({ ...get().settings, pitchOpen: !get().settings.pitchOpen }, true);
export const setPitchTab = (pitchTab: 'pitch' | 'objections' | 'voicemail') => set({ pitchTab });
/** Show what to say after the beep. Pressing it again while it shows hides the panel. */
export function showVoicemail(): void {
  const { settings, pitchTab } = get();
  if (settings.pitchOpen && pitchTab === 'voicemail') return togglePitch();
  set({ pitchTab: 'voicemail' });
  if (!settings.pitchOpen) togglePitch();
}

/** Open the lead's LinkedIn profile, or a new email to the lead. */
export async function openLink(kind: 'linkedin' | 'email', value: string): Promise<void> {
  try {
    await window.api.openLink(kind, value);
  } catch (e) {
    toast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(e), 5000);
  }
}

/** Change the sort or the country / industry selection. The "next up" lead follows it. */
export function setView(patch: Partial<ListView>): void {
  set((s) => ({ view: { ...s.view, ...patch }, v: s.v + 1 }));
}

export const startOrPause = () => engine.start();
export const stop = () => engine.stop();
/** Leads skipped in this sitting. "Warm first" does not bring them straight back. */
const skipped = new Set<string>();
export const skip = () => {
  const id = engine.current?.id;
  if (id) skipped.add(id);
  engine.skip();
};
export const redial = () => engine.redial();
export const undo = () => engine.undo();
export const endCall = () => {
  if (!engine.callInProgress) return;
  if (!get().settings.hangupHotkey) toast('Set the Linkus hang-up shortcut in Settings first.', 5000);
  else engine.endCall();
};
export const tag = (status: StatusKey) => {
  // Callback asks when to call again before the result is saved.
  const prev = engine.current?.prevStatus;
  if (!engine.callInProgress || engine.willDoubleDial(status)) engine.tag(status);
  else if (statusDef(status)?.schedules) openModal({ type: 'callback', status });
  // A pitched lead did not answer: it stays Pitched, so ask for the new follow-up time.
  else if (statusDef(status)?.retryable && prev && statusDef(prev)?.sticky && !statusDef(prev)?.noAutoCall) openModal({ type: 'callback', status, keeps: prev });
  // Not Interested asks why, in one click.
  else if (status === 'Not Interested' && get().settings.askReason) openModal({ type: 'reason', status });
  else tagAndSend(() => engine.tag(status));
};

/** Save a Not Interested result with the reason the rep picked (or none). */
export function tagReason(status: StatusKey, reason: string): void {
  closeModal();
  tagAndSend(() => engine.tag(status, { reason }));
}

/** Save a Callback or Pitched result with the agreed time (or none). */
export function tagCallback(status: StatusKey, callbackAt: number | null, calendar = false): void {
  const lead = engine.current;
  closeModal();
  tagAndSend(() => engine.tag(status, { callbackAt }));
  // What the entry is called follows what the lead now is: a pitched lead that did not answer still gets a follow-up.
  const now = lead && engine.leads.find((l) => l.id === lead.id);
  if (calendar && now && callbackAt != null) void addToCalendar(now.id, now.status, callbackAt);
}

/** Put a scheduled call or meeting in the rep's calendar (Google Calendar or Outlook, as chosen in Settings). */
export async function addToCalendar(leadId: string, status: string, at: number): Promise<void> {
  const kind = get().settings.calendar;
  const lead = engine.leads.find((l) => l.id === leadId);
  if (kind === 'off' || !lead) return;
  try {
    await window.api.openCalendar(kind, calendarEvent(lead, status, at));
    toast(kind === 'google' ? 'Google Calendar opened: press Save there.' : 'Appointment opened in your calendar: press Save there.', 5000);
  } catch (e) {
    toast('Could not open the calendar: ' + errText(e), 7000);
  }
}

/* ---------- Quick notes, work number, objections ------------------------------------------- */

/** Add a one-tap phrase to the notes of the current call. */
export function addQuickNote(text: string): void {
  if (!engine.current) return;
  const cur = engine.state.notes.trim();
  if (cur.split(/\s*[,|]\s*/).includes(text)) return;
  engine.setNotes(cur ? `${cur}, ${text}` : text);
}

/** The lead dials its work number because its mobile was marked a wrong number. */
export function mobileMarkedWrong(id: string): boolean {
  const lead = engine.leads.find((x) => x.id === id);
  return !!lead && wrongMobileIds([lead], engine.records).has(id);
}

/** Dial the lead's work number instead of the mobile (or back). On a live call the new number is dialed at once. */
export async function useWorkNumber(id: string, on: boolean): Promise<void> {
  const lead = engine.leads.find((x) => x.id === id);
  if (!lead) return;
  const target = cleanDial(lead.mobileRaw, lead.workRaw, lead.country, get().settings.defaultCountry, on).number;
  // Back to a mobile that was marked a wrong number: ask first, so it is not redialed by accident.
  if (!on && mobileMarkedWrong(id)) {
    const ok = await confirmBox('Mobile marked wrong', `The mobile ${lead.mobileRaw} was marked as a wrong number. Call ${leadName(id)} on it anyway?`, 'Call anyway', true);
    if (!ok) return;
  } else if (dncSet.has(target) && !(await confirmBox('On the do-not-call list', `${target} is on the do-not-call list. Call ${leadName(id)} on it anyway?`, 'Call anyway', true))) return;
  if (!engine.setDialWork(id, on)) return toast(on ? 'This lead has no work number.' : 'This lead has no mobile number.');
  const l = engine.leads.find((x) => x.id === id);
  if (engine.current?.id === id && engine.state.dialed) engine.redial();
  else toast(`${leadName(id)} will be called on the ${on ? 'work number' : 'mobile'}: ${l?.number}.`, 4000);
}

export async function saveObjections(list: Objection[]): Promise<void> {
  set({ objections: list });
  await saved(window.api.saveObjections(list));
}

/* ---------- Agenda and search: go to a lead in any list ----------------------------------------- */

/** Show a lead in the list, in whichever list it is. Optionally call it. */
export async function goToLead(listId: string, id: string, call = false): Promise<void> {
  if (listId !== get().activeListId) {
    if (!get().lists.some((l) => l.id === listId)) return toast('That list is no longer there.');
    if (!(await confirmLeaveCall('Switch list'))) return;
    set({ bulkUndo: null });
    await showList(listId);
  }
  const l = engine.leads.find((x) => x.id === id);
  if (!l) return toast('That lead is no longer in the list.');
  closeModal();
  // Make sure the row is showing: clear the search and selection, and pick the filter that holds it.
  const filter = l.status === 'Calling' ? 'all' : l.holdUntil != null ? 'hold' : statusDef(l.status)?.removes ? l.status : 'all';
  set((s) => ({ search: '', filter, view: { ...DEFAULT_VIEW, warmFirst: s.view.warmFirst }, focus: { id, n: (s.focus?.n || 0) + 1 }, v: s.v + 1 }));
  if (call) await callLead(id);
}

export async function searchEverywhere(query: string): Promise<SearchHit[]> {
  try {
    return await window.api.searchLeads(query);
  } catch {
    return [];
  }
}

export async function restoreAuto(name: string): Promise<void> {
  if (!(await confirmLeaveCall('Restore'))) return;
  await fileAction(() => window.api.restoreAuto(name), 'Restored from'); // the page reloads on success
}

/** At start-up: when calls that were promised are overdue, show them before anything else. */
async function openAgendaIfOverdue(): Promise<void> {
  const s = get().settings;
  if (!s.agendaOnStart || !s.tourDone) return;
  try {
    const agenda = await window.api.agenda();
    set({ agenda });
  } catch {
    return;
  }
  if (get().modal || get().tour || engine.state.running || engine.callInProgress) return;
  const n = groupAgenda(agendaNow()).overdue.length;
  if (!n) return;
  openModal({ type: 'agenda' });
  toast(`${n} call${n === 1 ? ' you promised is' : 's you promised are'} overdue. Press Start and ${n === 1 ? 'it is' : 'they are'} called first.`, 8000);
}

const announcedCallbacks = new Set<string>();

/** Tell the rep when a callback becomes due: a toast, and a Windows notification if the app is in the background. */
function checkCallbacks(firstRun = false): void {
  // A meeting is not dialed, so the rep is reminded shortly before it starts.
  const now = Date.now();
  for (const m of agendaNow()) {
    if (!statusDef(m.status)?.noAutoCall || m.callbackAt < now || m.callbackAt > now + 15 * 60_000 || announcedCallbacks.has('m:' + m.id + ':' + m.callbackAt)) continue;
    announcedCallbacks.add('m:' + m.id + ':' + m.callbackAt);
    const at = new Date(m.callbackAt);
    const text = `Meeting with ${m.name || m.number}${m.company ? ' at ' + m.company : ''} at ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}.`;
    toast(text, 10000);
    window.api.notify('Meeting soon', text);
  }
  const fresh = engine.dueCallbacks().filter((l) => !announcedCallbacks.has(l.id + ':' + l.callbackAt));
  if (!fresh.length) return;
  for (const l of fresh) announcedCallbacks.add(l.id + ':' + l.callbackAt);
  const who = fresh.length === 1 ? fresh[0].name || fresh[0].number : `${fresh.length} leads`;
  const kind = (l: (typeof fresh)[number]) => (statusDef(l.status)?.scheduleWord === 'follow-up' ? 'Follow-up' : 'Callback');
  const text = fresh.length === 1 ? `${kind(fresh[0])} due: ${who}. It is next in line.` : `${fresh.length} callbacks and follow-ups are due. They are next in line.`;
  toast(text, 8000);
  if (!firstRun || !document.hasFocus()) window.api.notify(fresh.length === 1 ? `${kind(fresh[0])} due` : 'Calls due', fresh.length === 1 ? `${who}${fresh[0].company ? ' at ' + fresh[0].company : ''}` : `${fresh.length} callbacks and follow-ups are due`);
  set((s) => ({ v: s.v + 1 }));
}

export async function callLead(id: string): Promise<void> {
  const target = engine.leads.find((l) => l.id === id);
  const s = get().settings;
  if (target && dncSet.has(target.number) && engine.current?.id !== id) {
    const ok = await confirmBox('On the do-not-call list', `${target.number} is on the do-not-call list. Call ${leadName(id)} anyway?`, 'Call anyway', true);
    if (!ok) return;
  }
  // A manual call outside the lead's calling hours is allowed, but the rep is told what time it is there.
  if (target && !isCallbackDue(target) && !inCallingHours(target, s) && engine.current?.id !== id) {
    const ok = await confirmBox(
      'Outside calling hours',
      `It is ${leadTime(target)} for ${leadName(id)} right now, outside the calling hours (${s.callFrom} to ${s.callTo}${s.skipWeekends ? ', weekdays' : ''}). Call anyway?`,
      'Call anyway',
    );
    if (!ok) return;
  }
  const c = engine.current;
  if (c && c.id !== id && engine.state.dialed) {
    const ok = await confirmBox(
      'Current call has no status',
      `The current call with ${leadName(c.id)} has no status yet. Leave it untagged and call ${leadName(id)}?`,
      'Call ' + leadName(id),
    );
    if (!ok) return;
  }
  engine.callLead(id);
}

export async function copyNumber(): Promise<void> {
  const l = engine.current;
  if (!l?.number) return;
  try {
    await navigator.clipboard.writeText(l.number);
    toast('Number copied.');
  } catch {
    toast('Could not copy the number.');
  }
}

/* ---------- Do-not-call list ----------------------------------------------------------- */

const dncSet = new Set<string>();
function setDnc(entries: DncEntry[]): void {
  dncSet.clear();
  for (const e of entries) dncSet.add(e.number);
  set((s) => ({ dnc: entries, v: s.v + 1 }));
}

export async function dncAdd(entries: DncEntry[], quiet = false): Promise<void> {
  const fresh = entries.filter((e) => e.number && !dncSet.has(e.number));
  if (!fresh.length) return;
  await saved(window.api.dncAdd(fresh));
  setDnc([...fresh, ...get().dnc]);
  if (!quiet) toast(`${fresh.length} number${fresh.length === 1 ? '' : 's'} added to the do-not-call list.`);
}

export async function dncRemove(numbers: string[], quiet = false): Promise<void> {
  const known = numbers.filter((n) => dncSet.has(n));
  if (!known.length) return;
  await saved(window.api.dncRemove(known));
  setDnc(get().dnc.filter((e) => !known.includes(e.number)));
  if (!quiet) toast(`${known.length} number${known.length === 1 ? '' : 's'} taken off the do-not-call list.`);
}

/** Add a number typed by hand. Returns false when it is not a usable number. */
export async function dncAddNumber(raw: string, name: string): Promise<boolean> {
  const { number } = cleanNumber(raw, '', get().settings.defaultCountry);
  // Without a country code it could never match a lead's cleaned number, so it would block nothing.
  if (!number || !number.startsWith('+') || number.replace(/\D/g, '').length < 6) {
    toast('That does not look like a phone number. Write it with the country code, like +359 88 412 7732.');
    return false;
  }
  if (dncSet.has(number)) {
    toast(`${number} is already on the list.`);
    return false;
  }
  await dncAdd([{ number, name: name.trim(), reason: 'Added by hand', addedAt: Date.now() }]);
  return true;
}

export const isOnDnc = (number: string) => dncSet.has(number);

/* ---------- Email templates ------------------------------------------------------------- */

export async function saveEmailTemplates(templates: EmailTemplate[]): Promise<void> {
  set({ emailTemplates: templates });
  await saved(window.api.saveEmailTemplates(templates));
}

/** Open a new email to the lead from a template, with the lead's details filled in. */
export async function emailLead(leadId: string, templateId: string): Promise<void> {
  const lead = engine.leads.find((l) => l.id === leadId);
  const t = get().emailTemplates.find((x) => x.id === templateId);
  if (!lead || !t) return;
  if (!lead.email) return toast(`${leadName(leadId)} has no email address.`);
  if (!isEmail(lead.email)) return toast(`The email of ${leadName(leadId)} is not a plain email address, so no email was opened. Fix it with Edit.`, 7000);
  const m = fillTemplate(t, lead, get().settings.repName);
  try {
    await window.api.openEmail(lead.email, m.subject, m.body);
    toast(m.cut ? 'Email opened. The text was too long for a link and was cut: check the end of it.' : `Email to ${leadName(leadId)} opened.`, m.cut ? 7000 : undefined);
  } catch (e) {
    toast(errText(e), 6000);
  }
}

/* ---------- Look: simple mode and high contrast -------------------------------------------- */

/** Put the look settings on the page, where the style sheet picks them up. */
function applyLook(): void {
  const { simpleMode, highContrast } = get().settings;
  document.documentElement.classList.toggle('simple', simpleMode);
  document.documentElement.classList.toggle('hc', highContrast);
}

export function toggleSimple(): void {
  const on = !get().settings.simpleMode;
  void saveSettings({ ...get().settings, simpleMode: on }, true);
  toast(on ? 'Simple view: only the basics are shown. Switch back any time with "Full view".' : 'Full view: every tool is shown.', 5000);
}

/* ---------- Guided tour ------------------------------------------------------------------------ */

export function startTour(): void {
  set({ modal: null, tour: 0 });
}
export const tourStep = (n: number) => set({ tour: n });
export function endTour(): void {
  set({ tour: null });
  if (!get().settings.tourDone) void saveSettings({ ...get().settings, tourDone: true }, true);
}

/* ---------- Warm leads -------------------------------------------------------------------------- */

let warmMemo: { leads: unknown; records: number; v: number; map: Map<string, Warmth> } | null = null;
/** The warm leads of the open list, worked out again only when something changed. */
export function warmNow(): Map<string, Warmth> {
  const v = get().v;
  if (!warmMemo || warmMemo.v !== v || warmMemo.leads !== engine.leads || warmMemo.records !== engine.records.length) {
    warmMemo = { leads: engine.leads, records: engine.records.length, v, map: warmLeads(engine.leads, engine.records) };
  }
  return warmMemo.map;
}
/** The warm leads the session puts in front: not the ones skipped in this sitting. */
function warmToCall(): Map<string, Warmth> {
  const warm = warmNow();
  if (!skipped.size) return warm;
  return new Map([...warm].filter(([id]) => !skipped.has(id)));
}

/* ---------- Several leads at once ---------------------------------------------------------------- */

export function toggleSelect(id: string): void {
  const s = get().selected;
  set({ selected: s.includes(id) ? s.filter((x) => x !== id) : [...s, id] });
}
/** Tick all of these (the rows the list shows), or untick them when they are all ticked already. */
export function selectAll(ids: string[]): void {
  const have = new Set(get().selected);
  const all = ids.length > 0 && ids.every((id) => have.has(id));
  set({ selected: all ? get().selected.filter((id) => !ids.includes(id)) : [...new Set([...get().selected, ...ids])] });
}
export const clearSelection = () => set({ selected: [] });
/** The ticked leads that are still in the list. */
const picked = (): string[] => {
  const here = new Set(engine.leads.map((l) => l.id));
  return get().selected.filter((id) => here.has(id));
};
const nLeads = (n: number) => `${n} lead${n === 1 ? '' : 's'}`;

export function bulkStar(on: boolean): void {
  const n = engine.setStars(picked(), on);
  toast(n ? (on ? `${nLeads(n)} starred. They are called first.` : `Star taken off ${nLeads(n)}.`) : on ? 'They are starred already.' : 'None of them has a star.');
}

export async function bulkRequeue(): Promise<void> {
  const ids = picked();
  if (!ids.length) return;
  await requeueStale(ids, '');
  if (!engine.state.running && !engine.callInProgress) clearSelection();
}

export async function bulkDelete(): Promise<void> {
  const ids = picked();
  if (!ids.length) return;
  if (!(await confirmBox('Delete leads', `Delete ${nLeads(ids.length)} and their call history?`, `Delete ${nLeads(ids.length)}`, true))) return;
  rememberList(`${nLeads(ids.length)} deleted.`);
  engine.deleteLeads(ids);
  clearSelection();
  set({ lists: await window.api.getLists() });
}

/** Move the ticked leads, with their history, to another list. */
export async function bulkMove(toListId: string): Promise<void> {
  const list = activeList();
  const to = get().lists.find((l) => l.id === toListId);
  const ids = picked();
  if (!list || !to || !ids.length || to.id === list.id) return;
  if (engine.state.running || engine.callInProgress) return toast('Stop the session first, then move the leads.', 5000);
  const pick = new Set(ids);
  const places = engine.leads.filter((l) => pick.has(l.id)).map((l) => ({ id: l.id, position: l.position }));
  const listId = list.id;
  try {
    const res = await window.api.moveLeads(ids, listId, to.id);
    const reload = async () => {
      set({ lists: await window.api.getLists() });
      const { search, filter, view } = get();
      await showList(listId);
      set({ search, filter, view });
    };
    await reload();
    set({
      bulkUndo: {
        text: `${nLeads(res.moved)} moved to "${to.name}".`,
        restore: async () => {
          if (!get().lists.some((l) => l.id === listId)) throw new Error('the list they came from is gone');
          await window.api.unarchiveLeads(places, listId);
          set({ bulkUndo: null });
          await reload();
          toast('Brought back.');
        },
      },
    });
    toast(res.moved < ids.length ? `${res.moved} moved. "${to.name}" is full, so ${ids.length - res.moved} stayed here.` : `${nLeads(res.moved)} moved to "${to.name}", with their history.`, 6000);
  } catch (e) {
    toast('Could not move the leads: ' + errText(e), 7000);
  }
}

/* ---------- Old leads: back in the queue, or to the archive ------------------------------------ */

export const staleNow = (days: number) => staleLeads(engine.leads, days);

export async function requeueStale(ids: string[], what = 'old '): Promise<void> {
  const list = activeList();
  const pick = new Set(ids);
  const leads = engine.leads.filter((l) => pick.has(l.id) && l.status !== 'Calling');
  if (!list || !leads.length) return;
  if (engine.state.running || engine.callInProgress) return toast(`Stop the session first, then put the ${what}leads back.`, 5000);
  const listId = list.id;
  set({
    bulkUndo: {
      text: `${leads.length} ${what}lead${leads.length === 1 ? ' was' : 's were'} put back in the queue.`,
      // Only these leads go back to how they were: nothing else in the list is touched.
      restore: async () => {
        if (get().activeListId !== listId) await showList(listId);
        engine.replaceLeads(leads);
        set({ bulkUndo: null });
        toast('Brought back.');
      },
    },
  });
  // Back on the mobile: the number is worked out again.
  engine.replaceLeads(leads.map((l) => recleanLead(requeued(l), get().settings.defaultCountry)));
  closeModal();
  toast(`${leads.length} lead${leads.length === 1 ? ' is' : 's are'} back in the queue with a fresh call count.`, 5000);
}

export async function archiveStale(ids: string[]): Promise<void> {
  const list = activeList();
  if (!list || !ids.length) return;
  if (engine.state.running || engine.callInProgress) return toast('Stop the session first, then move the old leads.', 5000);
  if (isArchiveName(list.name)) return toast('These leads are already in the Archive list.', 5000);
  const pick = new Set(ids);
  const places = engine.leads.filter((l) => pick.has(l.id)).map((l) => ({ id: l.id, position: l.position }));
  const listId = list.id;
  try {
    const res = await window.api.archiveLeads(ids, listId);
    closeModal();
    const reload = async () => {
      set({ lists: await window.api.getLists() });
      const { search, filter, view } = get();
      await showList(listId);
      set({ search, filter, view });
    };
    await reload();
    set({
      bulkUndo: {
        text: `${res.moved} old lead${res.moved === 1 ? ' was' : 's were'} moved to the Archive list.`,
        // Only the moved leads come back, to the places they had, with their history.
        restore: async () => {
          if (!get().lists.some((l) => l.id === listId)) throw new Error('the list they came from is gone');
          await window.api.unarchiveLeads(places, listId);
          set({ bulkUndo: null });
          await reload();
          toast('Brought back.');
        },
      },
    });
    toast(
      res.moved < ids.length
        ? `${res.moved} moved. The Archive list is full, so ${ids.length - res.moved} stayed here.`
        : `${res.moved} lead${res.moved === 1 ? '' : 's'} moved to the "Archive" list, with their history.`,
      6000,
    );
  } catch (e) {
    set({ bulkUndo: null });
    toast('Could not move the leads: ' + errText(e), 7000);
  }
}

/* ---------- Dictation, tidy notes and email drafts ------------------------------------------- */

/** Open Windows voice typing in the notes box. */
let dictateBusy = false;
export async function dictate(): Promise<void> {
  if (dictateBusy) return;
  dictateBusy = true;
  try {
    await window.api.dictate();
  } catch (e) {
    toast(errText(e), 7000);
  } finally {
    dictateBusy = false;
  }
}

/** Let Claude turn what is in the notes box into a short record with a next step. */
export async function tidyNotes(): Promise<void> {
  const l = engine.current;
  const notes = engine.state.notes.trim();
  if (!l) return;
  if (!notes) return toast('Write or dictate a note first.');
  if (!get().claude.hasKey) {
    toast('Add your Claude API key first.', 5000);
    return openModal({ type: 'claude' });
  }
  if (get().assist) return;
  set({ assist: 'tidy' });
  try {
    const text = await window.api.claudeTidy({ lead: { ...tailorLead(l), notes: '' }, notes });
    // Only replace the text if the rep is still on the same lead and has not typed more in the meantime.
    if (engine.current?.id === l.id && engine.state.notes.trim() === notes) {
      engine.setNotes(text);
      toast('Notes tidied. Read them through before you save.', 5000);
    } else toast('The notes changed while Claude was working, so they were left as they are.', 6000);
  } catch (e) {
    toast(errText(e), 8000);
  } finally {
    set({ assist: '' });
  }
}

/** Let Claude draft a follow-up email from the notes about this lead. The rep reads it before it is opened. */
export async function draftEmailFor(leadId: string, templateId = ''): Promise<void> {
  const lead = engine.leads.find((l) => l.id === leadId);
  if (!lead) return;
  if (!lead.email) return toast(`${leadName(leadId)} has no email address.`);
  if (!get().claude.hasKey) {
    toast('Add your Claude API key first.', 5000);
    return openModal({ type: 'claude' });
  }
  if (get().assist) return;
  const fresh = engine.current?.id === leadId ? engine.state.notes.trim() : '';
  const t = get().emailTemplates.find((x) => x.id === templateId);
  set({ assist: 'email' });
  try {
    const draft: EmailDraft = await window.api.claudeEmail({
      lead: { ...tailorLead(lead), notes: [lead.notes, fresh].filter(Boolean).join(' | ') },
      repName: get().settings.repName,
      rules: get().settings.tailorRules,
      template: t ? { subject: t.subject, body: t.body } : null,
    });
    openModal({ type: 'emailDraft', leadId, subject: draft.subject, body: draft.body });
  } catch (e) {
    toast(errText(e), 8000);
  } finally {
    set({ assist: '' });
  }
}

/* ---------- Pitch written and improved by Claude, and the brief before a call --------------------- */

/** Calls are counted per pitch again from the database (after start-up, an undo or a restore). */
export async function refreshScriptCalls(): Promise<void> {
  try {
    const counts: Record<string, number> = {};
    for (const s of scriptResults(await window.api.resultRows(0))) counts[s.script] = s.calls;
    set({ scriptCalls: counts });
  } catch {
    /* the hint just does not show */
  }
}

/** A pitch has this many new calls since it was last looked at: time to offer an improvement. */
export const IMPROVE_EVERY_CALLS = 30;

const needKey = (): boolean => {
  if (get().claude.hasKey) return false;
  toast('Add your Claude API key first.', 5000);
  openModal({ type: 'claude' });
  return true;
};

/** A unique name for a new pitch: "Name", "Name 2", "Name 3"... */
function freshName(base: string): string {
  const names = new Set((get().pitch?.scripts || []).map((s) => s.name.toLowerCase()));
  const root = base.trim().slice(0, 70) || 'Pitch';
  if (!names.has(root.toLowerCase())) return root;
  for (let i = 2; ; i++) if (!names.has(`${root} ${i}`.toLowerCase())) return `${root} ${i}`;
}

/** Have Claude write a first pitch from a description of the offer. It is added as a new pitch for the rep to read. */
export async function writePitchWithClaude(brief: string, useDocument = false): Promise<boolean> {
  const data = get().pitch;
  if (!data || needKey() || get().assist) return false;
  if (!brief.trim() && !useDocument) {
    toast('Say in a few words what you sell and to whom, or attach a document.');
    return false;
  }
  set({ assist: 'write' });
  try {
    const text = await window.api.claudeWritePitch({ brief, repName: get().settings.repName, rules: get().settings.tailorRules, useDocument });
    const id = uid();
    setPitch({ ...(get().pitch || data), scripts: [...(get().pitch || data).scripts, { id, name: freshName('Pitch by Claude'), text }], activeId: id }, true);
    set({ pitchTab: 'pitch' });
    toast('Claude wrote a pitch. Read it through and fill in anything in [brackets].', 7000);
    return true;
  } catch (e) {
    toast(errText(e), 8000);
    return false;
  } finally {
    set({ assist: '' });
  }
}

/** Open the box where Claude is asked for objection answers or voicemails. Without a key it leads to the setup. */
export function openClaudeWrite(kind: 'objections' | 'voicemail'): void {
  if (needKey() || get().assist) return;
  openModal({ type: 'claudeWrite', kind });
}

/**
 * Have Claude write answers to the objections the selected pitch is likely to meet. They are added to the rep's
 * list: answers already there are never changed.
 */
export async function writeObjectionsWithClaude(wish = '', useDocument = false): Promise<number> {
  if (needKey() || get().assist) return 0;
  const pitch = activePitchText().trim();
  if (!pitch && !useDocument) {
    toast('Write your pitch first, or attach a document: Claude works out the objections from it.', 6000);
    return 0;
  }
  set({ assist: 'objections' });
  try {
    const have = get().objections;
    const found = await window.api.claudeWriteObjections({ pitch, wish, have: have.map((o) => o.title), repName: get().settings.repName, rules: get().settings.tailorRules, useDocument });
    const known = new Set(have.map((o) => o.title.trim().toLowerCase()));
    const fresh = found.filter((o) => !known.has(o.title.trim().toLowerCase())).slice(0, Math.max(0, 30 - have.length));
    if (!fresh.length) {
      toast(have.length >= 30 ? 'The list is full (30 answers). Delete some first.' : 'Claude had nothing new to add.', 6000);
      return 0;
    }
    await saveObjections([...get().objections, ...fresh.map((o) => ({ id: uid(), title: o.title, answer: o.answer }))]);
    toast(`Claude added ${fresh.length} objection answer${fresh.length === 1 ? '' : 's'}. Read them through and fill in anything in [brackets].`, 7000);
    return fresh.length;
  } catch (e) {
    toast(errText(e), 8000);
    return 0;
  } finally {
    set({ assist: '' });
  }
}

/** Have Claude write voicemail scripts from the selected pitch. They replace what is in the Voicemail tab. */
export async function writeVoicemailWithClaude(wish = '', useDocument = false, sure = false): Promise<boolean> {
  const data = get().pitch;
  if (!data || needKey() || get().assist) return false;
  const pitch = activePitchText().trim();
  if (!pitch && !useDocument) {
    toast('Write your pitch first, or attach a document: Claude writes the voicemails from it.', 6000);
    return false;
  }
  if (!sure && data.voicemail.trim() && !(await confirmBox('Write voicemails with Claude', 'This replaces the voicemail text you have now.', 'Replace it'))) return false;
  set({ assist: 'voicemail' });
  try {
    const text = await window.api.claudeWriteVoicemail({ pitch, wish, repName: get().settings.repName, rules: get().settings.tailorRules, useDocument });
    setPitch({ ...(get().pitch || data), voicemail: text }, true);
    toast('Claude wrote three voicemails. Read them through and fill in anything in [brackets].', 7000);
    return true;
  } catch (e) {
    toast(errText(e), 8000);
    return false;
  } finally {
    set({ assist: '' });
  }
}

/** Ask Claude for three things to change, from the last 7 days of calls and notes. */
export async function coachWithClaude(): Promise<string | null> {
  if (needKey() || get().assist) return null;
  set({ assist: 'coach' });
  try {
    return await window.api.claudeCoach({ repName: get().settings.repName, rules: get().settings.tailorRules });
  } catch (e) {
    toast(errText(e), 8000);
    return null;
  } finally {
    set({ assist: '' });
  }
}

/** Choose a folder (OneDrive, a network drive) that gets a copy of the daily backup. */
export async function pickBackupFolder(): Promise<string | null> {
  const res = await window.api.pickBackupFolder();
  if (res.error) toast(res.error, 8000);
  if (!res.ok || !res.path) return null;
  toast('A first copy is in that folder now. From here on it gets one every day.', 6000);
  return res.path;
}

/** Ask Claude for a better version of a pitch, from the results and notes of the calls made with it. */
export async function improvePitchWithClaude(scriptId: string, wish: string): Promise<ImprovedPitch | null> {
  const script = get().pitch?.scripts.find((s) => s.id === scriptId);
  if (!script || needKey() || get().assist) return null;
  set({ assist: 'improve' });
  try {
    return await window.api.claudeImprovePitch({ script: script.name, pitch: script.text, repName: get().settings.repName, rules: get().settings.tailorRules, wish });
  } catch (e) {
    toast(errText(e), 8000);
    return null;
  } finally {
    set({ assist: '' });
  }
}

/** Keep an improved pitch: as a new version next to the old one (so their results can be compared), or in its place. */
export function keepImprovedPitch(scriptId: string, text: string, asNew: boolean): void {
  const data = get().pitch;
  const script = data?.scripts.find((s) => s.id === scriptId);
  if (!data || !script || !text.trim()) return;
  const calls = get().scriptCalls[script.name] || 0;
  if (asNew) {
    const id = uid();
    const base = script.name.replace(/\s+v\d+$/i, '');
    let n = 2;
    const names = new Set(data.scripts.map((s) => s.name.toLowerCase()));
    while (names.has(`${base} v${n}`.toLowerCase())) n++;
    setPitch({ ...data, scripts: [...data.scripts.map((s) => (s.id === scriptId ? { ...s, reviewedCalls: calls } : s)), { id, name: `${base} v${n}`.slice(0, 80), text }], activeId: id }, true);
    toast(`Saved as "${base} v${n}". Your earlier pitch is kept, and My results will show which one does better.`, 7000);
  } else {
    setPitch({ ...data, scripts: data.scripts.map((s) => (s.id === scriptId ? { ...s, text, reviewedCalls: calls } : s)) }, true);
    toast('Pitch updated.');
  }
  closeModal();
}

/** Not now: stop offering an improvement until this pitch has more calls. */
export function snoozeImprove(scriptId: string): void {
  const data = get().pitch;
  const script = data?.scripts.find((s) => s.id === scriptId);
  if (!data || !script) return;
  setPitch({ ...data, scripts: data.scripts.map((s) => (s.id === scriptId ? { ...s, reviewedCalls: get().scriptCalls[script.name] || 0 } : s)) }, true);
}

/** Three lines from Claude to read before calling someone again. */
export async function briefFor(leadId: string): Promise<void> {
  const lead = engine.leads.find((l) => l.id === leadId);
  if (!lead || get().briefs[leadId]?.busy || needKey()) return;
  const history = leadHistory(lead, engine.records).filter((h) => h.status !== 'Call').map((h) => ({ at: h.at, status: h.status, note: h.note }));
  if (!history.length && !lead.notes.trim()) return toast('There is nothing to brief you on yet: no earlier calls or notes for this lead.', 5000);
  set((s) => ({ briefs: { ...s.briefs, [leadId]: { text: s.briefs[leadId]?.text || '', busy: true } } }));
  try {
    const text = await window.api.claudeBrief({ lead: tailorLead(lead), history, callbackAt: lead.callbackAt, now: Date.now() });
    set((s) => ({ briefs: { ...s.briefs, [leadId]: { text, busy: false } } }));
  } catch (e) {
    set((s) => ({ briefs: { ...s.briefs, [leadId]: { text: s.briefs[leadId]?.text || '', busy: false } } }));
    toast(errText(e), 8000);
  }
}

/** Open the reviewed draft in the rep's email program. */
export async function sendDraft(leadId: string, subject: string, body: string): Promise<void> {
  const lead = engine.leads.find((l) => l.id === leadId);
  if (!lead?.email) return;
  const cut = body.length > MAILTO_BODY_LIMIT;
  try {
    const copied = cut ? await navigator.clipboard.writeText(body).then(() => true, () => false) : false;
    await window.api.openEmail(lead.email, subject, body.slice(0, MAILTO_BODY_LIMIT));
    if (cut && !copied) return toast('Email opened, but it was too long for a link and the end is missing. Press "Copy text" here and paste it into the email.', 10000);
    closeModal();
    toast(cut ? 'Email opened. It was too long for a link, so the full text was copied: paste it over the text in the email.' : `Email to ${leadName(leadId)} opened.`, cut ? 9000 : undefined);
  } catch (e) {
    toast(errText(e), 6000);
  }
}

/* ---------- Problem report ---------------------------------------------------------------------- */

export async function saveReport(): Promise<void> {
  try {
    const res = await window.api.saveReport();
    if (res.ok) toast('Report saved. Send that file to whoever looks after the app.', 6000);
    else if (res.error) toast(res.error, 7000);
  } catch (e) {
    toast(errText(e), 7000);
  }
}

/* ---------- Snooze -------------------------------------------------------------------------- */

export function snoozeLead(id: string, until: number): void {
  closeModal();
  engine.snooze(id, until);
}

export function openSnooze(): void {
  const l = engine.current || engine.pickNext();
  if (l) openModal({ type: 'snooze', leadId: l.id });
}

/* ---------- Undo for bulk actions ------------------------------------------------------------ */

/** Remember a list as it is now, so a bulk action on it can be taken back. */
function rememberList(text: string, alsoList = false): void {
  const list = activeList();
  if (!list) return;
  const leads = engine.leads.map((l) => (l.status === 'Calling' ? { ...l, status: l.prevStatus || ('Queued' as const), prevStatus: null } : l));
  const records = engine.records.slice();
  const { id, name, createdAt, archived } = list;
  set({
    bulkUndo: {
      text,
      restore: async () => {
        if (alsoList) {
          await window.api.saveList({ id, name, createdAt, archived });
          set((s) => ({ lists: s.lists.some((l) => l.id === id) ? s.lists : [...s.lists, { id, name, createdAt, archived, leadCount: leads.length }] }));
        }
        await window.api.saveLeads(leads);
        await window.api.deleteRecordsForList(id);
        await window.api.addRecords(records);
        set({ bulkUndo: null });
        await showList(id);
        toast('Brought back.');
      },
    },
  });
}

export async function undoBulk(): Promise<void> {
  const u = get().bulkUndo;
  if (!u) return;
  if (engine.state.running || engine.callInProgress) return toast('Stop the session first, then press Undo.', 5000);
  try {
    await u.restore();
  } catch (e) {
    toast('Could not bring it back: ' + errText(e), 7000);
  }
}
export const dismissBulkUndo = () => set({ bulkUndo: null });

/* ---------- Pitch scripts and tailoring with Claude --------------------------------------- */

let pitchTimer: ReturnType<typeof setTimeout> | null = null;

/** Change the pitch scripts. Saved a moment after the last keystroke, or at once when `now` is set. */
export function setPitch(next: PitchData, now = false): void {
  set({ pitch: next });
  if (pitchTimer) clearTimeout(pitchTimer);
  const save = () => {
    pitchTimer = null;
    void window.api.savePitch(next).catch(() => toast('Could not save the pitch.', 5000));
  };
  if (now) save();
  else pitchTimer = setTimeout(save, 600);
}

export const activePitchText = () => {
  const p = get().pitch;
  return p?.scripts.find((s) => s.id === p.activeId)?.text || '';
};
const setTailored = (id: string, patch: Partial<{ text: string; busy: boolean }>) =>
  set((s) => ({ tailored: { ...s.tailored, [id]: { ...(s.tailored[id] || { text: '', busy: false }), ...patch } } }));

/** Load the tailored pitch saved for a lead, once. */
export async function loadTailored(id: string): Promise<string> {
  const known = get().tailored[id];
  if (known) return known.text;
  setTailored(id, {});
  try {
    const t = await window.api.getTailored(id);
    setTailored(id, { text: t?.text || '' });
    return t?.text || '';
  } catch {
    return '';
  }
}

const tailorRequest = (id: string) => {
  const lead = engine.leads.find((l) => l.id === id);
  if (!lead) return null;
  const s = get().settings;
  return { pitch: activePitchText(), rules: s.tailorRules, repName: s.repName, lead: tailorLead(lead) };
};

/** With an API key: ask Claude to adapt the pitch to this lead, and keep the result for the lead. */
export async function tailorWithClaude(id: string, quiet = false): Promise<void> {
  if (get().tailored[id]?.busy) return;
  if (!get().claude.hasKey) {
    if (!quiet) openModal({ type: 'claude' });
    return;
  }
  const req = tailorRequest(id);
  if (!req) return;
  if (!req.pitch.trim()) {
    if (!quiet) toast('Write your pitch first: there is nothing to tailor yet.', 5000);
    return;
  }
  setTailored(id, { busy: true });
  try {
    const text = await window.api.claudeTailor(req);
    await window.api.saveTailored(id, text);
    setTailored(id, { text, busy: false });
    if (!quiet) toast(`Pitch tailored for ${leadName(id)}.`);
  } catch (e) {
    setTailored(id, { busy: false });
    // In the background, say it once rather than for every lead.
    if (!quiet || !autoTailorFailed) toast(errText(e), 8000);
    if (quiet) autoTailorFailed = true;
  }
}

/** Without an API key, step 1: put a ready-made prompt on the clipboard to paste into a Claude chat. */
export async function copyTailorPrompt(id: string): Promise<void> {
  const req = tailorRequest(id);
  if (!req) return;
  if (!req.pitch.trim()) return toast('Write your pitch first: there is nothing to tailor yet.', 5000);
  try {
    lastCopiedPrompt = tailorClipboardPrompt(req);
    await navigator.clipboard.writeText(lastCopiedPrompt);
    toast('Prompt copied. Paste it into Claude, copy the answer, then press "Paste result" here.', 8000);
  } catch {
    toast('Could not copy the prompt.', 5000);
  }
}

/** Without an API key, step 2: take the answer from the clipboard and keep it as this lead's tailored pitch. */
export async function pasteTailored(id: string): Promise<void> {
  let text = '';
  try {
    text = cleanTailored(await window.api.readClipboard());
  } catch {
    /* handled below */
  }
  if (!text) return toast('The clipboard is empty. Copy Claude\'s answer first.', 5000);
  if (lastCopiedPrompt && text === cleanTailored(lastCopiedPrompt)) {
    return toast('The clipboard still holds the prompt. Copy Claude\'s answer, then press "Paste result" again.', 7000);
  }
  await saved(window.api.saveTailored(id, text));
  setTailored(id, { text });
  toast(`Tailored pitch saved for ${leadName(id)}.`);
}

export async function clearTailored(id: string): Promise<void> {
  await saved(window.api.deleteTailored(id));
  setTailored(id, { text: '' });
}

export async function saveClaudeConfig(config: { key?: string; model?: string }): Promise<boolean> {
  try {
    set({ claude: await window.api.claudeSaveConfig(config) });
    autoTailorFailed = false;
    return true;
  } catch (e) {
    toast(errText(e), 7000);
    return false;
  }
}

let lastCopiedPrompt = '';
let autoTailorFailed = false;
let lastAutoFor = '';

/** Automatic tailoring: prepare the pitch for the lead on the call and for the one after, so there is no waiting. */
function autoTailor(): void {
  const s = get();
  if (!s.settings.tailorAuto || !s.claude.hasKey || !activePitchText().trim()) return;
  const ids = [engine.current?.id, engine.pickNext(engine.current?.id)?.id].filter(Boolean) as string[];
  const key = ids.join(',');
  if (!key || key === lastAutoFor) return;
  lastAutoFor = key;
  for (const id of ids) {
    void loadTailored(id).then((text) => {
      if (!text) void tailorWithClaude(id, true);
    });
  }
}

/* ---------- Google Sheets ------------------------------------------------------------- */

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': Error: /, '');
export const sheetReady = () => !!get().sheet.url && get().sheet.hasKey;
const busy = (b: boolean) => set((s) => ({ sheet: { ...s.sheet, busy: b } }));
/** Note how reading or sending went, for the sign in the top bar and the Google Sheets setup. */
const sync = (f: (s: SheetSync) => SheetSync) => set((st) => ({ sheet: { ...st.sheet, ...f(st.sheet) } }));

/** The sheet as last read, so a single result can be sent without reading thousands of rows again. */
let sheetRows: string[][] | null = null;
/** The row colors as last read (script version 2 and later), so only rows that differ are painted. */
let sheetBg: string[] | null = null;
/** A read or send of the sheet runs in the background (the automatic check, or sending a result). */
let sheetWork = false;

export async function saveSheetConfig(config: { url: string; tab: string; key?: string }): Promise<boolean> {
  try {
    const c = await window.api.sheetsSaveConfig(config);
    sheetRows = null;
    sheetBg = null;
    set((s) => ({ sheet: { ...s.sheet, ...c } }));
    return true;
  } catch (e) {
    toast(errText(e), 7000);
    return false;
  }
}

/** Make the sheet feed this list: the automatic check adds the sheet's people only to it. Never the practice list. */
export async function bindSheetList(listId = engine.listId): Promise<void> {
  const st = get();
  if (!st.sheet.url || !listId || st.sheet.listId === listId || st.lists.find((l) => l.id === listId)?.practice) return;
  try {
    const c = await window.api.sheetsSaveConfig({ url: st.sheet.url, tab: st.sheet.tab, listId });
    set((s) => ({ sheet: { ...s.sheet, ...c } }));
  } catch {
    /* the list is remembered next time the sheet is read */
  }
}

/** Try the connection. Returns a line to show, or throws with the reason. */
export async function testSheet(): Promise<string> {
  const r = await window.api.sheetsRead();
  sheetRows = r.rows;
  sheetBg = r.bg || null;
  sync((s) => syncOk(s, 'read', Date.now()));
  const n = Math.max(0, r.rows.length - 1);
  return `Connected to "${r.name}", tab "${r.tab}": ${n} row${n === 1 ? '' : 's'}.` + (r.version < SCRIPT_VERSION ? ` The script in the sheet is an older version. ${oldScriptWhy(r.version)} Press Make a new script and key, copy the script again from here, paste it over the old one, then Deploy > Manage deployments > Edit > Version: New version > Deploy.` : '');
}

/** Read the sheet and open the import preview. People already in the list are updated, new ones are added. */
export async function sheetPull(): Promise<void> {
  if (!sheetReady()) return openModal({ type: 'sheets' });
  busy(true);
  try {
    const r = await window.api.sheetsRead();
    sheetRows = r.rows;
    sheetBg = r.bg || null;
    sync((s) => syncOk(s, 'read', Date.now()));
    if (r.rows.length < 2) toast(`The tab "${r.tab}" has no rows under the header.`, 5000);
    else openModal({ type: 'import', sourceName: `Google Sheet "${r.name}"`, rows: r.rows, fromSheet: true });
  } catch (e) {
    sync((s) => syncError(s, 'read', errText(e), Date.now()));
    toast(errText(e), 8000);
  } finally {
    busy(false);
  }
}

/** What the rep gains by pasting the newest script over an older one. */
function oldScriptWhy(version: number): string {
  return version < 2
    ? 'The new script colors the rows by result and never touches rows the dialer did not change.'
    : 'The new script is safer: it never touches rows the dialer did not change, even when you send many results at once.';
}

let oldScriptTold = false;
/** Say once per session that the script in the sheet is from an older version. */
function noteOldScript(version: number): void {
  if (oldScriptTold || version >= SCRIPT_VERSION) return;
  oldScriptTold = true;
  toast(`The script in your Google Sheet needs an update. ${oldScriptWhy(version)} Open Settings > Connections > Google Sheet > Set up: the steps are under "How to use it".`, 12000);
}

/** What each column of the sheet holds: the rep's choices from the import of this sheet, else the guess. */
const sheetColumns = (rows: string[][]) => sheetMapping(get().settings.importMaps, rows);

/** Write the results of every lead in this list into its row in the sheet. */
export async function sheetPush(): Promise<void> {
  if (!sheetReady()) return openModal({ type: 'sheets' });
  busy(true);
  try {
    const r = await window.api.sheetsRead();
    noteOldScript(r.version);
    sheetBg = r.bg || null;
    const plan = planPush(r.rows, engine.leads, engine.records, get().settings.defaultCountry, undefined, sheetBg, sheetColumns(r.rows).map);
    if (plan.missingColumns.length === 3) {
      toast('The sheet has no Status / comment, Next Call or Call 1 to Call 5 columns to write results into.', 8000);
      sheetRows = r.rows;
      return;
    }
    const w = plan.updates.length ? await window.api.sheetsWrite(plan.updates) : { written: 0, skipped: [] };
    sheetRows = applyUpdates(r.rows, plan.updates, w.skipped);
    sheetBg = applyColors(sheetBg, plan.updates, w.skipped);
    // Every result of this list went out, so none of them waits any more.
    for (const [id, list] of pendingSend) if (list === engine.listId) pendingSend.delete(id);
    if (!pendingSend.size) sendFailures = 0;
    savePending();
    sync((s) => ({ ...syncOk(syncOk(s, 'read', Date.now()), 'send', Date.now()), retryAt: pendingSend.size ? s.retryAt : 0 }));
    toast(
      (w.written ? `Sent results for ${w.written} lead${w.written === 1 ? '' : 's'} to the sheet.` : 'The sheet is already up to date.') +
        (plan.unmatched.length ? ` ${plan.unmatched.length} called lead${plan.unmatched.length === 1 ? ' is' : 's are'} not in the sheet.` : '') +
        (w.skipped.length ? ` ${w.skipped.length} row${w.skipped.length === 1 ? '' : 's'} changed in the sheet meanwhile and ${w.skipped.length === 1 ? 'was' : 'were'} left alone: send again.` : '') +
        (plan.missingColumns.length ? ` The sheet has no ${plan.missingColumns.join(', ')} column.` : ''),
      8000,
    );
  } catch (e) {
    sync((s) => syncError(s, 'send', errText(e), Date.now()));
    toast(errText(e), 8000);
  } finally {
    busy(false);
  }
}

let lastPull = Date.now();
let pullFailed = false;

/** Everything that decides whether the sheet may be read into the open list now. */
function pullState(manual: boolean): PullState {
  const st = get();
  return {
    manual,
    every: st.settings.sheetAutoPullMin,
    ready: sheetReady(),
    busy: st.sheet.busy || sheetWork,
    dialog: !!(st.modal || st.ask),
    inCall: engine.callInProgress,
    practice: inPractice(),
    activeList: engine.listId,
    sheetList: st.sheet.listId,
    sheetListExists: st.lists.some((l) => l.id === st.sheet.listId),
    lastPull,
    now: Date.now(),
  };
}

/** Why Check now did not read the sheet, in a sentence. */
function pullBlockText(block: PullBlock): string {
  if (block === 'not-set-up') return 'Press Save and test first, then Check now.';
  if (block === 'busy') return 'The dialer is busy with the sheet right now. Try again in a moment.';
  if (block === 'practice') return 'The practice list is open. The sheet is never read into it: open your own list first.';
  if (block === 'other-list') {
    const name = get().lists.find((l) => l.id === get().sheet.listId)?.name || 'another list';
    return `This sheet feeds the list "${name}". Open that list to check the sheet, or press Use this list.`;
  }
  return '';
}

/** Read the sheet into the open list: new people are added, known ones updated. Returns what happened, in a sentence. */
async function readSheetOnce(manual: boolean): Promise<string> {
  const r = await window.api.sheetsRead();
  sheetRows = r.rows;
  sheetBg = r.bg || null;
  sync((s) => syncOk(s, 'read', Date.now()));
  noteOldScript(r.version);
  const at = `Checked at ${clockTime(Date.now())}`;
  if (r.rows.length < 2) return `${at}: the tab "${r.tab}" has no rows under the header.`;
  // The columns are read the way the rep chose at import for this sheet (else guessed), so a column set to Work
  // Number or Ignore stays that way.
  const g = sheetColumns(r.rows);
  // Without a header row the columns cannot be matched safely without the rep looking.
  if (!g.hasHeader) return `${at}: the tab "${r.tab}" has no header row, so nothing was added. Use Add leads > Get leads from Google Sheets and choose the columns.`;
  // The rep may have opened another list while the sheet was read.
  const block = pullBlock({ ...pullState(true), busy: false });
  if (block) return `${at}. ${pullBlockText(block)}`;
  // The first list the sheet is read into is the one it feeds from now on.
  if (!get().lists.some((l) => l.id === get().sheet.listId)) await bindSheetList(engine.listId);
  const out = await importRows(r.rows, g.map, true, true, manual ? 'silent' : true);
  if (!out) return `${at}: the sheet has no Mobile or Work Number column the dialer recognizes. Use Add leads > Get leads from Google Sheets and choose the columns.`;
  return out.added + (out.updated || 0) ? `${at}. ${importSummary(out)}` : `${at}: nothing new in the sheet.`;
}

/** Read the Google Sheet by itself every so often, when that is switched on: new people are added, known ones updated. */
async function autoPull(): Promise<void> {
  if (pullBlock(pullState(false))) return;
  lastPull = Date.now();
  sheetWork = true;
  try {
    await readSheetOnce(false);
    pullFailed = false;
  } catch (e) {
    sync((s) => syncError(s, 'read', errText(e), Date.now()));
    if (!pullFailed) toast('Automatic Google Sheets check failed: ' + errText(e) + ' The dialer tries again by itself.', 8000);
    pullFailed = true;
  } finally {
    sheetWork = false;
  }
}

/** For the setup screen: read the sheet now, even with the dialog open, and say what happened. */
export async function pullNow(): Promise<{ ok: boolean; text: string }> {
  const block = pullBlock(pullState(true));
  if (block) return { ok: false, text: pullBlockText(block) };
  busy(true);
  try {
    const text = await readSheetOnce(true);
    lastPull = Date.now(); // the automatic check counts from here
    pullFailed = false;
    return { ok: true, text };
  } catch (e) {
    sync((s) => syncError(s, 'read', errText(e), Date.now()));
    return { ok: false, text: errText(e) };
  } finally {
    busy(false);
  }
}

/** Results waiting to be sent: lead id to its list. */
const pendingSend = new Map<string, string>();
/** Kept on this computer too, so results tapped just before the dialer closed are sent at the next start. */
const PENDING_KEY = 'sheetPendingSend';
let sendTimer: ReturnType<typeof setTimeout> | null = null;
/** Sends in a row that went wrong. Each one waits longer before the next try, up to 10 minutes. */
let sendFailures = 0;

function planSend(ms: number): void {
  if (sendTimer) clearTimeout(sendTimer);
  sendTimer = setTimeout(() => void flushSheetSend(), ms);
}

function savePending(): void {
  try {
    if (pendingSend.size) localStorage.setItem(PENDING_KEY, JSON.stringify([...pendingSend]));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    /* kept in memory only */
  }
  sync((s) => ({ ...s, pending: pendingSend.size, retryAt: pendingSend.size ? s.retryAt : 0 }));
}

/** At start: send the results that were still waiting when the dialer closed. */
function resumeSheetSend(): void {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
    if (Array.isArray(saved)) for (const p of saved) if (Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string') pendingSend.set(p[0], p[1]);
  } catch {
    /* nothing saved */
  }
  if (!pendingSend.size) return;
  savePending();
  planSend(5000);
}

/** The automatic check every minute, and sending at once when the computer is back online. */
function startSheetSync(): void {
  setInterval(() => void autoPull(), 60_000);
  window.addEventListener('online', () => {
    if (pendingSend.size) planSend(1000);
  });
}

/** Run a tagging action, then (when switched on) send that lead's result to the sheet in the background. */
function tagAndSend(run: () => void): void {
  const id = engine.current?.id;
  run();
  if (!id || !get().settings.sheetAutoSend || !sheetReady() || inPractice()) return;
  pendingSend.set(id, engine.listId);
  savePending();
  planSend(1200);
}

async function flushSheetSend(): Promise<void> {
  sendTimer = null;
  if (!pendingSend.size) return;
  if (!get().settings.sheetAutoSend || !sheetReady()) {
    // Sending by itself was switched off: Export > Send results to Google Sheets sends everything when wanted.
    pendingSend.clear();
    sendFailures = 0;
    savePending();
    return;
  }
  // Never two reads or writes of the sheet at once: wait for the other one.
  if (get().sheet.busy || sheetWork) return planSend(3000);
  sheetWork = true;
  const batch = new Map(pendingSend);
  pendingSend.clear();
  const failedBefore = sendFailures > 0;
  let skipped = 0;
  try {
    const country = get().settings.defaultCountry;
    for (const listId of new Set(batch.values())) {
      const ids = new Set([...batch].filter(([, l]) => l === listId).map(([id]) => id));
      // A result from a list that is no longer open is sent from that list's saved leads.
      const data = listId === engine.listId ? { leads: engine.leads, records: engine.records } : await window.api.loadList(listId).catch(() => null);
      if (!data) continue; // the list was deleted
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!sheetRows || attempt === 1) { // fresh rows on the second try
          const r = await window.api.sheetsRead();
          sheetRows = r.rows;
          sheetBg = r.bg || null;
        }
        const plan = planPush(sheetRows, data.leads, data.records, country, ids, sheetBg, sheetColumns(sheetRows).map);
        const w = plan.updates.length ? await window.api.sheetsWrite(plan.updates) : { written: 0, skipped: [] };
        sheetRows = applyUpdates(sheetRows, plan.updates, w.skipped);
        sheetBg = applyColors(sheetBg, plan.updates, w.skipped);
        // A row that moved, or a lead not found in the remembered rows: read the sheet again once and retry.
        // A lead that is still not found is simply not in the sheet, and is not tried again.
        if (attempt === 1) skipped += w.skipped.length;
        if (!w.skipped.length && !plan.unmatched.length) break;
      }
    }
    sendFailures = 0;
    sync((s) => ({ ...syncOk(s, 'send', Date.now()), retryAt: 0 }));
    if (failedBefore) toast('Google Sheets works again: the waiting results were sent.', 6000);
    if (skipped) {
      toast(
        `${skipped} row${skipped === 1 ? '' : 's'} changed in the sheet while the dialer was writing, so ${skipped === 1 ? 'it was' : 'they were'} left alone. ` +
          'Use Export > Send results to Google Sheets to send again.',
        9000,
      );
    }
  } catch (e) {
    // Keep them, and try again by itself: after 1, 2, 5, then every 10 minutes. Only the first failure shows a message.
    for (const [id, list] of batch) if (!pendingSend.has(id)) pendingSend.set(id, list);
    sendFailures++;
    const wait = sendRetryDelay(sendFailures);
    if (!sendTimer) planSend(wait); // a result tapped meanwhile has already asked for a try
    sync((s) => ({ ...syncError(s, 'send', errText(e), Date.now()), retryAt: Date.now() + wait }));
    if (sendFailures === 1) toast('Could not send to Google Sheets: ' + errText(e) + ' The results are safe in the dialer, and it tries again by itself.', 9000);
  } finally {
    sheetWork = false;
    savePending();
  }
}

/* ---------- Lists -------------------------------------------------------------------- */

const activeList = () => get().lists.find((l) => l.id === get().activeListId);

async function confirmLeaveCall(action: string): Promise<boolean> {
  if (!engine.callInProgress) return true;
  return confirmBox('Current call has no status', `The current call with ${leadName(engine.current!.id)} has no status yet. ${action} anyway? The call will not be counted.`, action);
}

async function showList(id: string): Promise<void> {
  skipped.clear();
  engine.unload();
  const data = await window.api.loadList(id);
  set({ activeListId: id, search: '', filter: 'all', view: DEFAULT_VIEW, selected: [] });
  engine.load(id, data.leads, data.records);
  checkCallbacks(true);
  refreshDay();
  void saved(window.api.setActiveList(id));
}

export async function switchList(id: string): Promise<void> {
  if (id === get().activeListId) return;
  if (!(await confirmLeaveCall('Switch list'))) {
    set((s) => ({ v: s.v + 1 })); // put the selector back
    return;
  }
  set({ bulkUndo: null });
  await showList(id);
}

export async function newList(): Promise<void> {
  const name = (await promptBox('New list', 'Name for the new list (for example a campaign or event):', 'New call list', 'Create'))?.trim();
  if (!name) return;
  if (!(await confirmLeaveCall('Switch list'))) return;
  const list = { id: uid(), name, createdAt: Date.now(), archived: false };
  await saved(window.api.saveList(list));
  set((s) => ({ lists: [...s.lists, { ...list, leadCount: 0 }] }));
  await showList(list.id);
}

export async function renameList(): Promise<void> {
  const list = activeList();
  if (!list) return;
  const name = (await promptBox('Rename list', 'New name for this list:', list.name, 'Rename'))?.trim();
  if (!name || name === list.name) return;
  await saved(window.api.saveList({ ...list, name }));
  set((s) => ({ lists: s.lists.map((l) => (l.id === list.id ? { ...l, name } : l)) }));
}

export async function duplicateList(): Promise<void> {
  const list = activeList();
  if (!list) return;
  if (!(await confirmLeaveCall('Switch list'))) return;
  const copy = { id: uid(), name: list.name + ' (copy)', createdAt: Date.now(), archived: false };
  const leads = engine.leads.map((l, i) => ({
    ...makeLead({}, copy.id, i + 1),
    name: l.name, company: l.company, title: l.title, country: l.country, timezone: l.timezone, industry: l.industry, mobileRaw: l.mobileRaw, workRaw: l.workRaw, email: l.email, linkedin: l.linkedin, number: l.number, numberWarning: l.numberWarning, dialWork: !!l.dialWork,
  }));
  await saved(window.api.saveList(copy));
  await saved(window.api.saveLeads(leads));
  set((s) => ({ lists: [...s.lists, { ...copy, leadCount: leads.length }] }));
  await showList(copy.id);
  toast(`Copied ${leads.length} lead${leads.length === 1 ? '' : 's'} with statuses reset.`);
}

export function requeueNoAnswer(): void {
  const n = engine.requeueNoAnswer();
  toast(`Re-queued ${n} lead${n === 1 ? '' : 's'}.`);
}

export async function resetStatuses(): Promise<void> {
  const list = activeList();
  if (!list) return;
  if (!(await confirmBox('Reset all statuses', `Set every lead in "${list.name}" back to Queued? Notes are kept, call counts and history are cleared. Wrong Number leads stay out until they get a new number.`, 'Reset statuses', true))) return;
  rememberList(`All statuses in "${list.name}" were reset.`);
  engine.resetStatuses();
  toast('All leads are Queued again.');
}

export async function clearLeads(): Promise<void> {
  const list = activeList();
  if (!list) return;
  if (!(await confirmBox('Remove all leads', `Remove all ${engine.leads.length} leads from "${list.name}"? Export first if you need the results.`, 'Remove all leads', true))) return;
  rememberList(`All ${engine.leads.length} leads were removed from "${list.name}".`);
  engine.clearLeads();
}

export async function deleteList(): Promise<void> {
  const list = activeList();
  if (!list) return;
  if (!(await confirmBox('Delete list', `Delete the list "${list.name}" and all its results? Export first if you need them.`, 'Delete list', true))) return;
  engine.unload();
  rememberList(`The list "${list.name}" was deleted.`, true);
  await saved(window.api.deleteList(list.id));
  const boot = await window.api.boot(); // storage always keeps at least one list
  set({ lists: boot.lists });
  const next = boot.lists.find((l) => l.id !== list.id) || boot.lists[0];
  await showList(next.id);
}

/* ---------- Leads ---------------------------------------------------------------------- */

export async function addLead(fields: LeadFields): Promise<boolean> {
  const s = get().settings;
  if (engine.leads.length >= MAX_LEADS_PER_LIST) {
    toast('This list is full: a list holds up to 9,999 leads. Start a new list for more.', 6000);
    return false;
  }
  const lead = makeLead(fields, engine.listId, engine.nextPosition(), s.defaultCountry);
  if (!lead.number) {
    toast('Enter a mobile or work number.');
    return false;
  }
  if (dncSet.has(lead.number)) {
    toast(`${lead.number} is on the do-not-call list, so it was not added. Take it off the list first (List options > Do-not-call list).`, 7000);
    return false;
  }
  if (s.skipDuplicates && engine.leads.some((x) => x.number === lead.number)) {
    if (!(await confirmBox('Number already in this list', `${lead.number} is already in this list. Add it anyway?`, 'Add anyway'))) return false;
  }
  engine.addLeads([lead]);
  toast(`Added ${lead.name || lead.number}${lead.numberWarning ? '. Check the number: ' + lead.numberWarning.toLowerCase() : ''}.`);
  return true;
}

/** What an import did: the counts of added, updated and left-out rows. */
export type ImportOutcome = ReturnType<typeof buildLeads> & { elsewhere: number };

/**
 * Bring rows into the list: new people are added, known people updated. Numbers on the do-not-call list are left out,
 * and the rep is asked about people who are already in another list. `quiet` is for the automatic Google Sheets pull:
 * no questions, and a message only when something changed ('silent': no message, the caller says what happened).
 * Returns the counts, or false when nothing could be imported.
 */
export async function importRows(
  rows: string[][], map: FieldKey[], hasHeader: boolean, skipDuplicates: boolean, quiet: boolean | 'silent' = false, skipWarned = false,
): Promise<ImportOutcome | false> {
  const data = hasHeader ? rows.slice(1) : rows;
  if (!data.length) {
    if (!quiet) toast('Nothing to import yet. Paste some rows first.');
    return false;
  }
  if (!map.includes('mobile') && !map.includes('work') && !map.includes('dialed')) {
    if (!quiet) toast('Choose which column holds the Mobile or Work number.');
    return false;
  }
  const s = get().settings;
  if (!quiet) {
    // The column choices are remembered for this header row, so the same sheet is matched the same way next time.
    const importMaps = hasHeader ? rememberMapping(s.importMaps, rows[0], map) : s.importMaps;
    if (s.skipDuplicates !== skipDuplicates || importMaps !== s.importMaps) void saveSettings({ ...s, skipDuplicates, importMaps }, true);
  }
  const listId = engine.listId;
  const result = buildLeads(rows, {
    listId,
    hasHeader,
    map,
    skipDuplicates,
    existingNumbers: engine.leads.map((l) => l.number),
    existingLeads: engine.leads,
    startPosition: engine.nextPosition(),
    defaultCountry: s.defaultCountry,
    room: Math.max(0, MAX_LEADS_PER_LIST - engine.leads.length),
    blocked: dncSet,
    skipWarned,
  });
  let leads = result.leads;
  let elsewhere = 0;
  if (leads.length && !quiet) {
    // People who are already in another list: show where and with what result, and let the rep decide.
    let found: Awaited<ReturnType<typeof window.api.findElsewhere>> = [];
    try {
      found = await window.api.findElsewhere(leads.map((l) => l.number), listId);
    } catch {
      /* the check is a convenience: import as usual without it */
    }
    if (found.length) {
      const sample = found.slice(0, 3).map((f) => `${f.name || f.number} (${f.status} in "${f.listName}")`).join(', ');
      const skip = await askChoice(
        'Already in another list',
        `${found.length} of these lead${found.length === 1 ? ' is' : 's are'} already in another list: ${sample}${found.length > 3 ? ', and more' : ''}. Leave ${found.length === 1 ? 'it' : 'them'} out?`,
        found.length === 1 ? 'Leave it out' : 'Leave them out',
        found.length === 1 ? 'Import it too' : 'Import them too',
      );
      if (skip) {
        const there = new Set(found.map((f) => f.number));
        elsewhere = leads.filter((l) => there.has(l.number)).length;
        leads = leads.filter((l) => !there.has(l.number));
      }
    }
  }
  if (engine.listId !== listId) return false; // the rep switched lists while being asked
  engine.replaceLeads(result.updates);
  engine.addLeads(leads);
  const changed = leads.length + result.updated;
  const outcome: ImportOutcome = { ...result, added: leads.length, elsewhere };
  if (!quiet) toast(importSummary(outcome), result.overLimit ? 9000 : 5500);
  else if (changed && quiet !== 'silent') toast(`Google Sheets: ${importSummary(outcome).replace(/^Added/, 'added')}`, 6000);
  return outcome;
}

export async function importFile(): Promise<void> {
  const file = await window.api.importFile();
  if (!file) return;
  if (file.error) {
    toast(file.error, 6000);
    return;
  }
  if (!file.rows.length) {
    toast(`${file.name} has no rows.`);
    return;
  }
  openModal({ type: 'import', sourceName: file.name, rows: file.rows });
}

export const PRACTICE_LIST_NAME = 'Practice list';
const sampleLeads = (listId: string, from: number) =>
  SAMPLE_ROWS.map((r, i) => makeLead({ name: r[0], company: r[1], title: r[2], country: r[3], mobile: r[4] }, listId, from + i));

/**
 * Open the practice list, made the first time with a few invented leads. Nothing is dialed in it and its calls do not
 * count in today's numbers, the results or the streak.
 */
export async function startPractice(): Promise<void> {
  if (!(await confirmLeaveCall('Switch list'))) return;
  let list = get().lists.find((l) => l.practice);
  if (!list) {
    const made = { id: uid(), name: PRACTICE_LIST_NAME, createdAt: Date.now(), archived: false, practice: true };
    await saved(window.api.saveList(made));
    list = { ...made, leadCount: 0 };
    set((s) => ({ lists: [...s.lists, list!] }));
  }
  set({ bulkUndo: null });
  if (list.id !== get().activeListId) await showList(list.id);
  if (!engine.leads.length) engine.addLeads(sampleLeads(list.id, engine.nextPosition()));
  toast('Practice list: press Start and try everything. Nothing is really dialed and nothing counts.', 6000);
}

/** Put the practice list back as it was at the start. */
export async function restartPractice(): Promise<void> {
  const list = activeList();
  if (!list?.practice) return;
  if (!(await confirmLeaveCall('Start over'))) return;
  engine.unload();
  await saved(window.api.clearList(list.id));
  await showList(list.id);
  engine.addLeads(sampleLeads(list.id, 1));
  toast('The practice list is fresh again.');
}

/** Note how a booked meeting went, then read the agenda again. */
export async function setMeetingOutcome(item: AgendaItem, outcome: MeetingOutcome, amount: number | null = null): Promise<void> {
  await saved(window.api.setMeetingOutcome({ leadId: item.id, meetingAt: item.callbackAt, outcome, amount }));
  set((s) => ({ meetingTick: s.meetingTick + 1 }));
}

/** Save what is in the notes box to the current lead now, without tagging a status. */
export function saveCallNote(): void {
  const l = engine.current;
  if (l && engine.addNote(l.id, engine.state.notes)) toast('Note saved for ' + leadName(l.id) + '.');
}

/** Put a star on a lead, or take it off. Starred leads are called first. */
export function toggleStar(id: string): void {
  const l = engine.leads.find((x) => x.id === id);
  if (l) engine.setStar(id, !l.starred);
}

/** Show or hide a column of the list. Hiding never touches the data. */
export function toggleColumn(col: ListColumn): void {
  const s = get().settings;
  const hidden = s.hiddenColumns.includes(col) ? s.hiddenColumns.filter((c) => c !== col) : [...s.hiddenColumns, col];
  void saveSettings({ ...s, hiddenColumns: hidden }, true);
}
/** Every column back, in the standard order and width. */
export const resetColumns = () => void saveSettings({ ...get().settings, hiddenColumns: [], columnOrder: [], columnWidths: {} }, true);
/** Put a column in the place of another one (dragged onto it). */
export function moveColumn(col: ListColumn, onto: ListColumn): void {
  const s = get().settings;
  // The full order as it is now, hidden columns included, so they keep their place when shown again.
  const now = [...LIST_COLUMNS.filter((c) => s.columnOrder.includes(c)).sort((a, b) => s.columnOrder.indexOf(a) - s.columnOrder.indexOf(b)), ...LIST_COLUMNS.filter((c) => !s.columnOrder.includes(c))];
  const from = now.indexOf(col);
  const to = now.indexOf(onto);
  if (from < 0 || to < 0 || from === to) return;
  now.splice(from, 1);
  now.splice(to, 0, col);
  void saveSettings({ ...s, columnOrder: now }, true);
}
export const setColumnWidth = (col: ListColumn, width: number) => void saveSettings({ ...get().settings, columnWidths: { ...get().settings.columnWidths, [col]: width } }, true);

/** Add a note to any lead from its row. */
export async function addNoteTo(id: string): Promise<void> {
  const text = await promptBox('Add a note', `Note for ${leadName(id)}:`, '', 'Save note');
  if (text && engine.addNote(id, text)) toast('Note saved for ' + leadName(id) + '.');
}

export function saveLead(id: string, edit: LeadEdit): void {
  engine.updateLead(id, edit);
}

export async function deleteLead(id: string): Promise<boolean> {
  if (!(await confirmBox('Delete lead', `Delete ${leadName(id)}?`, 'Delete lead', true))) return false;
  engine.deleteLead(id);
  return true;
}

/** The number a lead will dial once the Edit dialog is saved with these numbers. */
export const previewNumber = (lead: Lead, edit: NumbersEdit) => dialAfterEdit(lead, edit, get().settings.defaultCountry);

/* ---------- Settings ----------------------------------------------------------------------- */

export async function saveSettings(next: Settings, quiet = false): Promise<void> {
  const before = get().settings;
  const savedSettings = normalizeSettings(await window.api.saveSettings(normalizeSettings(next)));
  set({ settings: savedSettings });
  applyLook();
  if (before.defaultCountry !== savedSettings.defaultCountry) engine.recleanNumbers(savedSettings.defaultCountry);
  set((s) => ({ v: s.v + 1 }));
  if (!quiet) toast('Settings saved.');
}

export const dismissSetup = () => void saveSettings({ ...get().settings, setupDismissed: true }, true);

/** Setup check: send one number to Linkus, even when Test mode is on. */
export async function testDial(): Promise<void> {
  const raw = await promptBox(
    'Test dial',
    'Type a number to test with, for example your own mobile. Linkus should open and start calling it. Hang up once you see it works.',
    '',
    'Dial',
  );
  if (raw === null) return;
  const { number } = cleanNumber(raw, '', get().settings.defaultCountry);
  const method = get().settings.dialMethod;
  const uri = buildDialUri(method === 'yeastar-api' ? 'tel' : method, number);
  if (!number || !isValidDialUri(uri)) {
    toast('That does not look like a phone number.');
    return;
  }
  try {
    await window.api.dial(uri);
    toast(`Sent ${number} to Windows. If Linkus did not open, set it as the TEL app in Default apps.`, 7000);
  } catch (e) {
    toast('Could not dial: ' + (e instanceof Error ? e.message : String(e)), 6000);
  }
}

/* ---------- Export, backup ------------------------------------------------------------------- */

export async function exportList(kind: 'xlsx' | 'csv' | 'log-xlsx' | 'log-csv' | 'crm-xlsx' | 'crm-copy'): Promise<void> {
  const list = activeList();
  if (!list || !engine.leads.length) {
    toast('This list is empty.');
    return;
  }
  if (kind === 'crm-copy') {
    // Tab-separated rows on the clipboard paste straight into Google Sheets, one cell per value.
    try {
      await navigator.clipboard.writeText(toTsv(CRM_COLS, crmRows(engine.leads, engine.records)));
      toast(`Copied ${engine.leads.length} leads in the CRM layout. Paste them into your sheet with Ctrl+V.`, 6000);
    } catch {
      toast('Could not copy. Use the Excel file in CRM layout instead.', 6000);
    }
    return;
  }
  if (kind === 'crm-xlsx') {
    const r = await window.api.exportFile({ kind: 'xlsx', defaultName: fileBase(list.name, 'CRM'), sheet: crmSheet(list.name, engine.leads, engine.records) });
    if (r.ok) toast('Saved ' + (r.path || 'the file') + '.', 4500);
    else if (r.error) toast(r.error, 6000);
    return;
  }
  const log = kind.startsWith('log');
  if (log && !engine.records.length) {
    toast('No calls have been logged in this list yet.');
    return;
  }
  const defaultName = fileBase(list.name, log ? 'call log' : 'results');
  const { leads, records } = engine;
  const result = await window.api.exportFile(
    kind.endsWith('xlsx')
      ? { kind: 'xlsx', defaultName, sheet: log ? callLogSheet(leads, records) : resultsSheet(list.name, leads, records) }
      : { kind: 'csv', defaultName, csv: log ? toCsv(CALL_LOG_COLS, callLogRows(leads, records)) : toCsv(EXPORT_COLS, exportRows(leads, records)) },
  );
  if (result.ok) toast('Saved ' + (result.path || 'the file') + '.', 4500);
  else if (result.error) toast(result.error, 6000);
}

async function fileAction(run: () => Promise<{ ok: boolean; path?: string; error?: string }>, done: string): Promise<void> {
  const r = await run();
  if (r.ok) toast(done + (r.path ? ' ' + r.path : ''), 5000);
  else if (r.error) toast(r.error, 7000);
}

export const backup = () => fileAction(window.api.backup, 'Backup saved:');

export async function restore(): Promise<void> {
  if (!(await confirmLeaveCall('Restore'))) return;
  await fileAction(window.api.restore, 'Restored from'); // the page reloads on success
}

export async function changeDataFolder(): Promise<void> {
  if (!(await confirmLeaveCall('Move data'))) return;
  await fileAction(window.api.changeDataFolder, 'Data moved to'); // the page reloads on success
}

/** Look for a newer version now. The answer comes back as a message and, when there is one, as the bar at the top. */
export async function checkUpdates(): Promise<void> {
  toast('Checking for a newer version...');
  try {
    await window.api.checkForUpdates();
  } catch (e) {
    toast('Could not check for updates: ' + errText(e), 6000);
  }
}

export async function installUpdate(): Promise<void> {
  if (!(await confirmLeaveCall('Restart'))) return;
  await window.api.installUpdate();
}
