import type { SheetSpec } from './exporter';
import type { AgendaItem, CalendarEvent, Objection, SearchHit } from './daily';
import type { DncEntry, Elsewhere, EmailTemplate, PickupStats } from './extras';
import type { PitchData } from './pitch';
import type { RowUpdate, SheetRead, SheetWriteResult } from './sheetsync';
import type { BriefRequest, EmailDraft, EmailDraftRequest, ImprovedPitch, SourceDoc, TidyRequest, WriteObjectionsRequest, WritePitchRequest, WriteVoicemailRequest } from './assist';
import type { ResultRow } from './insights';
import type { PipelineRow } from './pipeline';
import type { DayTotal, MeetingOutcome, MeetingOutcomeRow } from './streaks';
import type { TailorModel, TailorRequest } from './tailor';
import type { CallList, CallRecord, Lead, ListInfo, Settings } from './types';

export interface BootData {
  settings: Settings;
  lists: ListInfo[];
  activeListId: string;
  appVersion: string;
  dataDir: string;
  isPackaged: boolean;
}

export interface ListData {
  leads: Lead[];
  records: CallRecord[];
}

export type ExportRequest =
  | { kind: 'xlsx'; defaultName: string; sheet: SheetSpec }
  | { kind: 'csv'; defaultName: string; csv: string };

export interface FileResult {
  ok: boolean;
  /** Set when a file was written or chosen. */
  path?: string;
  /** Set when something went wrong (not when the user just cancelled). */
  error?: string;
}

export interface ImportedFile {
  name: string;
  rows: string[][];
  error?: string;
}

export interface ImportedText {
  name: string;
  text: string;
  error?: string;
}

export type UpdateStatus =
  | { state: 'idle' | 'checking' | 'none' | 'unsupported' }
  | { state: 'available' | 'downloading' | 'ready'; version: string; percent?: number }
  /** A newer version exists but could not be downloaded by the app: it has to be fetched by hand. */
  | { state: 'manual'; version: string }
  | { state: 'error'; message: string };

/** The typed bridge exposed to the renderer as window.api. */
export interface Api {
  boot(): Promise<BootData>;
  loadList(listId: string): Promise<ListData>;
  setActiveList(listId: string): Promise<void>;
  saveList(list: CallList): Promise<void>;
  deleteList(listId: string): Promise<void>;
  /** Remove all leads and call records from a list. */
  clearList(listId: string): Promise<void>;
  saveLeads(leads: Lead[]): Promise<void>;
  deleteLeads(ids: string[]): Promise<void>;
  addRecord(record: CallRecord): Promise<void>;
  deleteRecords(ids: string[]): Promise<void>;
  deleteRecordsForList(listId: string): Promise<void>;
  /** Saves settings. Numbers are cleaned again when the default country changed. */
  saveSettings(settings: Settings): Promise<Settings>;

  /** Hand a tel:, callto: or sip: URI to Windows. Anything else is rejected. */
  dial(uri: string): Promise<void>;
  /** Tell the main process whether a dialed call has no status yet (it warns before closing). */
  setCallInProgress(inProgress: boolean): void;
  openDefaultApps(): Promise<void>;
  /** Open the lead's LinkedIn profile in the browser, or a new email to the lead. Anything else is rejected. */
  openLink(kind: 'linkedin' | 'email', value: string): Promise<void>;
  /** The Google Sheets connection. The key itself is never sent back to the page. */
  sheetsGetConfig(): Promise<{ url: string; tab: string; hasKey: boolean; listId: string }>;
  sheetsSaveConfig(config: { url: string; tab: string; key?: string; listId?: string }): Promise<{ url: string; tab: string; hasKey: boolean; listId: string }>;
  sheetsRead(): Promise<SheetRead>;
  sheetsWrite(updates: RowUpdate[]): Promise<SheetWriteResult>;
  /** The Claude connection for tailoring pitches. The key itself is never sent back to the page. */
  claudeGetConfig(): Promise<{ hasKey: boolean; model: TailorModel }>;
  claudeSaveConfig(config: { key?: string; model?: string }): Promise<{ hasKey: boolean; model: TailorModel }>;
  /** Ask Claude to adapt the pitch to one lead. */
  claudeTailor(request: TailorRequest): Promise<string>;
  /** The tailored pitch saved for a lead, if any. */
  getTailored(leadId: string): Promise<{ text: string; at: number } | null>;
  saveTailored(leadId: string, text: string): Promise<void>;
  deleteTailored(leadId: string): Promise<void>;
  readClipboard(): Promise<string>;
  /** The do-not-call list, shared by every list. */
  dncList(): Promise<DncEntry[]>;
  dncAdd(entries: DncEntry[]): Promise<void>;
  dncRemove(numbers: string[]): Promise<void>;
  /** Which of these numbers are already in another list. */
  findElsewhere(numbers: string[], excludeListId: string): Promise<Elsewhere[]>;
  /** How past calls went per country and hour, from every list. */
  pickupStats(): Promise<PickupStats>;
  addRecords(records: CallRecord[]): Promise<void>;
  getEmailTemplates(): Promise<EmailTemplate[]>;
  saveEmailTemplates(templates: EmailTemplate[]): Promise<void>;
  /** Open a new email to the lead with a subject and body. Only a plain email address is accepted. */
  openEmail(to: string, subject: string, body: string): Promise<void>;
  /** Every call since a moment, in every list (for today's goal and recap). */
  recordsSince(since: number): Promise<CallRecord[]>;
  /** Scheduled callbacks, follow-ups and meetings in every list. */
  agenda(): Promise<AgendaItem[]>;
  /** Starred leads not called since `before`. `callbackAt` is when they were last called. */
  starredIdle(before: number): Promise<AgendaItem[]>;
  /** Calls and pitches per day, for every day with a call (streaks and personal bests). */
  dayTotals(): Promise<DayTotal[]>;
  /** Booked meetings whose time has passed and that have no outcome yet. */
  meetingsToClose(): Promise<AgendaItem[]>;
  setMeetingOutcome(r: { leadId: string; meetingAt: number; outcome: MeetingOutcome; amount?: number | null }): Promise<boolean>;
  meetingOutcomes(since: number): Promise<MeetingOutcomeRow[]>;
  /** Everyone from Pitched to a deal, in every list. */
  pipelineRows(): Promise<PipelineRow[]>;
  searchLeads(query: string): Promise<SearchHit[]>;
  getObjections(): Promise<Objection[]>;
  saveObjections(list: Objection[]): Promise<void>;
  /** Put an appointment in the rep's calendar: a Google Calendar page, or a calendar file opened by Outlook. */
  openCalendar(kind: 'google' | 'outlook', event: CalendarEvent): Promise<void>;
  /** The automatic daily backups, newest first. */
  /** Choose a folder for a daily copy of the backup. A first copy is written at once. `path` is the folder. */
  pickBackupFolder(): Promise<FileResult>;
  /** Three things to change, from the last 7 days of calls. */
  claudeCoach(r: { repName: string; rules: string }): Promise<string>;
  autoBackups(): Promise<{ name: string; at: number; size: number }[]>;
  /** Replaces all data with one of the automatic backups, then restarts the app. */
  restoreAuto(name: string): Promise<FileResult>;
  getPitch(): Promise<PitchData>;
  savePitch(data: PitchData): Promise<void>;
  /** Read a pitch from a .txt, .md or .docx file. */
  importPitchFile(): Promise<ImportedText | null>;
  /** Show a Windows notification (a callback is due). */
  notify(title: string, body: string): void;
  /** Press the Linkus hang-up shortcut (Windows SendKeys notation, e.g. "^+f"). */
  hangup(sendKeys: string, focusLinkus: boolean): Promise<void>;

  exportFile(request: ExportRequest): Promise<FileResult>;
  importFile(): Promise<ImportedFile | null>;

  backup(): Promise<FileResult>;
  /** Replaces all data with a backup file, then restarts the app. */
  restore(): Promise<FileResult>;
  openDataFolder(): Promise<void>;
  /** Moves the database to another folder, then restarts the app. */
  changeDataFolder(): Promise<FileResult>;

  checkForUpdates(): Promise<void>;
  installUpdate(): Promise<void>;
  onUpdateStatus(cb: (status: UpdateStatus) => void): () => void;
  /** Rough call notes rewritten by Claude as a short record with a next step. */
  claudeTidy(req: TidyRequest): Promise<string>;
  /** A first pitch written by Claude from the rep's description of the offer. */
  claudeWritePitch(req: WritePitchRequest): Promise<string>;
  /** Choose a document (PDF, Word, PowerPoint, text) for Claude to read when it writes the next pitch. */
  pickPitchSource(): Promise<SourceDoc | null>;
  clearPitchSource(): Promise<void>;
  claudeWriteObjections(req: WriteObjectionsRequest): Promise<{ title: string; answer: string }[]>;
  claudeWriteVoicemail(req: WriteVoicemailRequest): Promise<string>;
  /** A pitch improved by Claude from the results and notes of the calls made with it (read from the database). */
  claudeImprovePitch(req: { script: string; pitch: string; repName: string; rules: string; wish: string }): Promise<ImprovedPitch>;
  /** Three lines to read before calling someone again. */
  claudeBrief(req: BriefRequest): Promise<string>;
  /** A follow-up email drafted by Claude from the notes. */
  claudeEmail(req: EmailDraftRequest): Promise<EmailDraft>;
  /** Open Windows voice typing for the box that has the cursor. */
  dictate(): Promise<void>;
  /** Every call since a moment, with the lead's country. */
  resultRows(since: number): Promise<ResultRow[]>;
  /** Move leads and their history from a list into the "Archive" list. */
  archiveLeads(ids: string[], listId: string): Promise<{ listId: string; moved: number }>;
  /** Take an archive move back: the leads return to their list at the places they had. */
  /** Move leads and their history to another list. As many as fit there. */
  moveLeads(ids: string[], fromListId: string, toListId: string): Promise<{ moved: number }>;
  unarchiveLeads(items: { id: string; position: number }[], listId: string): Promise<number>;
  getLists(): Promise<ListInfo[]>;
  /** Open the page with the newest installer in the browser. */
  openDownloads(): Promise<void>;
  /** Note a problem that happened in the window, for a problem report. */
  logError(message: string): void;
  /** Save a text file with the app's version, set-up and recent problems. No lead details. */
  saveReport(): Promise<FileResult>;
}
