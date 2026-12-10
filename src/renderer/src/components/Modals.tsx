import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { backupLabel, isSafetyCopy } from '../../../shared/backupNames';
import { COUNTRY_NAMES } from '../../../shared/countries';
import { fmtDur, parseTime } from '../../../shared/format';
import { parseHotkey } from '../../../shared/hotkey';
import { buildLeads, FIELDS, guessMapping, parseDelimited, type FieldKey, recallMapping } from '../../../shared/importer';
import { dayRecap, dayStart, groupAgenda, recapText, type AgendaItem, type Objection, type SearchHit } from '../../../shared/daily';
import { fmtStamp } from '../../../shared/exporter';
import { streak, streakText } from '../../../shared/streaks';
import { weekProgress } from '../../../shared/pipeline';
import { leadTime, zoneOf } from '../../../shared/hours';
import { statusDef, statusToken } from '../../../shared/statuses';
import { bestHours, type EmailTemplate } from '../../../shared/extras';
import { MAX_LEADS_PER_LIST, TEXT_SIZES, uid } from '../../../shared/types';
import { EmailDraftModal, ImprovePitchModal, ResultsModal, StaleModal, ClaudeWriteModal, CoachModal, KeysModal, PipelineModal, PlanModal, ReasonModal } from './Extras';
import { TAILOR_MODELS } from '../../../shared/tailor';
import { sheetsScript } from '../../../shared/sheetsScript';
import { isEmail } from '../../../shared/pitch';
import { isScriptUrl, syncLines } from '../../../shared/sheetsync';
import { STATUSES } from '../../../shared/statuses';
import type { Settings, StatusKey } from '../../../shared/types';
import { setMeetingOutcome } from '../store';
import {
  backup, changeDataFolder, closeModal, deleteLead, engine, importRows, previewNumber, restore, saveLead, saveSettings,
  bindSheetList, dncAddNumber, dncRemove, emailLead, pullNow, saveClaudeConfig, saveEmailTemplates, saveSheetConfig, snoozeLead, tagCallback, testDial,
  testSheet, toast, useApp, agendaNow, goToLead, isOnDnc, restoreAuto, saveObjections, searchEverywhere,
  checkUpdates, openModal, saveReport, startTour, type ModalState, pickBackupFolder, askDiscard, setModalDirty,
} from '../store';
import { backdropCloses, unsaved } from '../../../shared/dialogs';

/* ---------- Building blocks ---------------------------------------------------- */

export function Modal({ title, size, onClose, footer, children, testId, dirty }: {
  title: string; size?: 'narrow' | 'wide'; onClose: () => void; footer: ReactNode; children: ReactNode; testId?: string;
  /** The dialog holds typed or pasted input that is not saved. A click beside it then does nothing, and the cross or Esc ask first. */
  dirty?: boolean;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  // Put the cursor in the first field as soon as the dialog opens. This must not be delayed with a timer:
  // a late timer would pull the cursor out of whatever field is being typed in by then.
  useEffect(() => {
    const first = bodyRef.current?.querySelector<HTMLElement>('[data-autofocus], textarea, input, select');
    first?.focus();
    if (first instanceof HTMLInputElement && first.type === 'text') first.select();
  }, []);
  // Tell the store, so Esc (handled for the whole window in App) asks too. Dialogs that never pass `dirty`
  // (the question dialog among them) leave the flag alone.
  useEffect(() => {
    if (dirty === undefined) return;
    setModalDirty(dirty);
    return () => setModalDirty(false);
  }, [dirty]);
  const close = () => {
    if (dirty) void askDiscard().then((ok) => ok && onClose());
    else onClose();
  };
  return (
    <div
      className="modalBack"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        const back = e.currentTarget;
        if (backdropCloses({ dirty: !!dirty, x: e.clientX - r.left, y: e.clientY - r.top, width: back.clientWidth, height: back.clientHeight })) onClose();
      }}
    >
      <div className={'modal ' + (size || '')} role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
        <header>
          <h3>{title}</h3>
          <button className="ghost" aria-label="Close" data-testid="modal-close" onClick={close}>✕</button>
        </header>
        <div className="body" ref={bodyRef}>{children}</div>
        <footer>{footer}</footer>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div id="toasts" role="status" aria-live="polite" data-testid="toasts">
      {toasts.map((t) => (
        <div key={t.id} className="toast">{t.text}</div>
      ))}
    </div>
  );
}

/** Confirm and prompt dialogs (Electron has no window.prompt). */
export function AskDialog() {
  const ask = useApp((s) => s.ask);
  const [value, setValue] = useState('');
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => setValue(ask?.defaultValue || ''), [ask]);
  // A question takes the cursor out of whatever field was being typed in behind it. For a question that throws
  // something away (Discard, Delete) the cursor goes to the safe button, and Enter does not mean yes.
  useEffect(() => {
    if (!ask || ask.kind !== 'confirm') return;
    (ask.danger ? cancelRef : okRef).current?.focus();
  }, [ask]);
  useEffect(() => {
    if (!ask) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') ask.resolve(null);
      else if (e.key === 'Enter' && ask.kind === 'confirm' && !ask.danger) { e.preventDefault(); ask.resolve(''); }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [ask]);
  if (!ask) return null;
  const ok = () => ask.resolve(ask.kind === 'prompt' ? value : '');
  return (
    <Modal
      title={ask.title}
      size="narrow"
      testId="ask-dialog"
      onClose={() => ask.resolve(null)}
      footer={
        <>
          <button ref={cancelRef} data-testid="ask-cancel" onClick={() => ask.resolve(null)}>{ask.cancelLabel || 'Cancel'}</button>
          <button ref={okRef} className={ask.danger ? 'danger' : 'primary'} data-testid="ask-ok" onClick={ok}>{ask.confirmLabel || 'OK'}</button>
        </>
      }
    >
      <p>{ask.message}</p>
      {ask.kind === 'prompt' && (
        <input
          type="text"
          data-testid="ask-input"
          style={{ width: '100%' }}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && ok()}
        />
      )}
    </Modal>
  );
}

/* ---------- Paste / import -------------------------------------------------------- */

function ImportModal({ sourceName, rows: fileRows, fromSheet }: { sourceName?: string; rows?: string[][]; fromSheet?: boolean }) {
  const defaultSkip = useApp((s) => s.settings.skipDuplicates);
  const [text, setText] = useState('');
  const [hasHeader, setHasHeader] = useState(false);
  const [map, setMap] = useState<FieldKey[]>([]);
  // The columns as the app matched them, to tell whether the rep changed any.
  const [autoMap, setAutoMap] = useState<FieldKey[]>([]);
  const [skipDup, setSkipDup] = useState(defaultSkip);
  const [remembered, setRemembered] = useState(false);

  const parsed = useMemo(() => fileRows || parseDelimited(text), [fileRows, text]);
  // Guess the columns again whenever the rows change. Manual choices are kept until then.
  useEffect(() => {
    const g = guessMapping(parsed);
    // A sheet with the same header row as one imported before: the columns are matched the way the rep chose then.
    const known = parsed.length > 1 ? recallMapping(useApp.getState().settings.importMaps, parsed[0]) : null;
    setRemembered(!!known && known.join() !== g.map.join());
    setMap(known || g.map);
    setAutoMap(known || g.map);
    setHasHeader(known ? true : g.hasHeader);
  }, [parsed]);

  const ncol = parsed.reduce((m, r) => Math.max(m, r.length), 0);
  const mapping = Array.from({ length: ncol }, (_, i) => map[i] || 'ignore');
  const data = hasHeader ? parsed.slice(1) : parsed;
  const noMobile = !mapping.includes('mobile') && !mapping.includes('work') && !mapping.includes('dialed');
  const [skipWarned, setSkipWarned] = useState(false);
  const defaultCountry = useApp((s) => s.settings.defaultCountry);
  const dncCount = useApp((s) => s.dnc.length);
  const mapKey = mapping.join(',');
  // A dry run of the import, so problems show before anything is added.
  const checkRows = useDeferredValue(parsed);
  const check = useMemo(() => {
    if (!data.length || noMobile) return null;
    return buildLeads(checkRows, {
      listId: engine.listId, hasHeader, map: mapping, skipDuplicates: skipDup, existingNumbers: engine.leads.map((l) => l.number), existingLeads: engine.leads,
      startPosition: 0, defaultCountry, room: Math.max(0, MAX_LEADS_PER_LIST - engine.leads.length),
      blocked: { has: (n: string) => isOnDnc(n) } as Set<string>, skipWarned,
    });
  }, [checkRows, mapKey, hasHeader, skipDup, skipWarned, defaultCountry, dncCount]); // eslint-disable-line react-hooks/exhaustive-deps
  const doImport = () => {
    void importRows(parsed, mapping, hasHeader, skipDup, false, skipWarned).then((ok) => {
      if (!ok) return;
      // Leads got from the Google Sheet: the automatic check keeps feeding this list.
      if (fromSheet) void bindSheetList();
      closeModal();
    });
  };

  return (
    <Modal
      title={sourceName ? 'Import ' + sourceName : 'Paste a list'}
      size="wide"
      testId="import-modal"
      onClose={closeModal}
      dirty={!!text.trim() || unsaved(autoMap, map)}
      footer={
        <>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="import-go" disabled={!data.length || noMobile} onClick={doImport}>Import</button>
        </>
      }
    >
      {fileRows ? (
        <p className="fileNote">Check the column matching below before importing <b>{sourceName}</b>.</p>
      ) : (
        <>
          <p className="muted">
            Copy the rows in Excel or Google Sheets (Ctrl+C) and paste them here (Ctrl+V). A header row is optional. Check the column matching
            below before importing.
          </p>
          <textarea
            className="paste"
            data-testid="paste-text"
            placeholder={'Name\tCompany\tJob Title\tCountry\tMobile\nElena Petrova\tBalkan Freight Group\tHead of Procurement\tBulgaria\t+359 88 412 7730'}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              // Take the clipboard text in one step. Letting the text box insert thousands of lines itself is very slow.
              const pasted = e.clipboardData.getData('text/plain');
              if (!pasted) return;
              e.preventDefault();
              const ta = e.currentTarget;
              setText(ta.value.slice(0, ta.selectionStart) + pasted + ta.value.slice(ta.selectionEnd));
            }}
          />
        </>
      )}
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 8 }}>
        <label className="check">
          <input type="checkbox" data-testid="import-header" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)} /> First row is a header
        </label>
        <label className="check">
          <input type="checkbox" data-testid="import-skipdup" checked={skipDup} onChange={(e) => setSkipDup(e.target.checked)} /> Update leads already in this list instead of adding them again
        </label>
      </div>
      {parsed.length > 0 && (
        <>
          <div className="small" style={{ marginTop: 12 }} data-testid="import-count">
            <b>{data.length}</b> row{data.length === 1 ? '' : 's'} found{data.length > 6 ? ', first 6 shown' : ''}.{' '}
            {noMobile && <span className="err">Pick which column is the Mobile (or Work) number.</span>}
          </div>
          {check && (
            <div className="importCheck" data-testid="import-check">
              <b>Check before importing:</b>{' '}
              <span className="ok" data-testid="check-add">{check.added} new</span>
              {check.updated > 0 && <span data-testid="check-update">{check.updated} already in the list, updated</span>}
              {check.unchanged > 0 && <span>{check.unchanged} already up to date</span>}
              {check.duplicates > 0 && <span className="bad" data-testid="check-dup">{check.duplicates} duplicate{check.duplicates === 1 ? '' : 's'} left out</span>}
              {check.noNumber > 0 && <span className="bad" data-testid="check-nonumber">{check.noNumber} without a number left out</span>}
              {check.blocked > 0 && <span className="bad" data-testid="check-dnc">{check.blocked} on the do-not-call list left out</span>}
              {check.overLimit > 0 && <span className="bad">{check.overLimit} over the 9,999 limit left out</span>}
              {check.warned + check.leftOut > 0 && (
                <div className="checkWarn" data-testid="check-warned">
                  <span className="bad">{check.warned + check.leftOut} number{check.warned + check.leftOut === 1 ? '' : 's'} look wrong</span>:{' '}
                  {check.problems.map((p) => `${p.name || p.number} (${p.number}: ${p.warning.toLowerCase()})`).join(', ')}
                  {check.warned + check.leftOut > check.problems.length ? ', and more' : ''}.{' '}
                  <label className="check">
                    <input type="checkbox" data-testid="import-skipwarned" checked={skipWarned} onChange={(e) => setSkipWarned(e.target.checked)} /> Leave these out
                  </label>
                  {!defaultCountry && check.problems.some((p) => /country code/i.test(p.warning)) && (
                    <div className="small muted">Tip: add a Country column, or set a Default country in Settings, so the dialing code is added.</div>
                  )}
                </div>
              )}
            </div>
          )}
          {remembered && <div className="small muted" data-testid="import-remembered">The columns are matched the way you chose last time for this sheet. Change any of them below if needed.</div>}
          <div className="preview">
            <table>
              <thead>
                <tr>
                  {mapping.map((m, i) => (
                    <th key={i}>
                      <select
                        data-testid={'import-col-' + i}
                        value={m}
                        onChange={(e) => {
                          const next = mapping.slice();
                          next[i] = e.target.value as FieldKey;
                          setMap(next);
                        }}
                      >
                        {FIELDS.map(([v, label]) => (
                          <option key={v} value={v}>{label}</option>
                        ))}
                      </select>
                      {hasHeader && <div className="small muted" style={{ fontWeight: 400, marginTop: 2 }}>{parsed[0][i] || ''}</div>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.slice(0, 6).map((r, ri) => (
                  <tr key={ri}>
                    {mapping.map((_, i) => (
                      <td key={i}>{r[i] || ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Modal>
  );
}

/* ---------- Callback: when to call again -------------------------------------------- */

const p2 = (n: number) => String(n).padStart(2, '0');
const dateValue = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const timeValue = (d: Date) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
/** Local date and time fields back to a timestamp. Null when either is missing or invalid. */
function toStamp(date: string, typedTime: string): number | null {
  const time = parseTime(typedTime);
  if (!time) return null;
  const m = `${date}T${time}`.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
  return Number.isFinite(t) ? t : null;
}

function CallbackModal({ status, keeps }: { status: StatusKey; keeps?: StatusKey }) {
  const lead = engine.current;
  const meeting = status === 'Meeting Booked' && !keeps;
  const followUp = status === 'Pitched' || !!keeps || meeting;
  const calendar = useApp((s) => s.settings.calendar);
  // A meeting or a follow-up days away belongs in the calendar. A callback in an hour usually does not.
  const [toCalendar, setToCalendar] = useState(status !== 'Callback' || !!keeps);
  // A callback is usually soon ("call me back in two hours"). A follow-up after a pitch is usually days away.
  const [when, setWhen] = useState(() => {
    const d = new Date();
    if (status === 'Pitched' || keeps || status === 'Meeting Booked') {
      d.setDate(d.getDate() + 1);
      d.setHours(10, 0, 0, 0);
    } else {
      d.setTime(d.getTime() + 2 * 3600_000);
      d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
    }
    return { date: dateValue(d), time: timeValue(d) };
  });
  const stamp = toStamp(when.date, when.time);
  const timeOk = parseTime(when.time) != null;
  const quick = (label: string, make: () => Date, id: string) => (
    <button
      key={id}
      data-testid={'cb-' + id}
      onClick={() => {
        const d = make();
        setWhen({ date: dateValue(d), time: timeValue(d) });
      }}
    >
      {label}
    </button>
  );
  const at = (days: number, hour: number) => () => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d;
  };
  const inMinutes = (m: number) => () => new Date(Date.now() + m * 60_000);
  const templates = useApp((s) => s.emailTemplates);
  const [emailAfter, setEmailAfter] = useState('');
  if (!lead) return null;
  const canEmail = followUp && !keeps && isEmail(lead?.email) && templates.length > 0;
  const canCalendar = calendar !== 'off';
  // The follow-up email opens after the result is saved, so the call is logged first.
  const finish = (at: number | null) => {
    const id = lead?.id || '';
    tagCallback(status, at, canCalendar && toCalendar && at != null);
    if (canEmail && emailAfter && id) void emailLead(id, emailAfter);
  };
  const save = () => stamp != null && finish(stamp);
  return (
    <Modal
      title={
        keeps
          ? `${status}. Follow up with ${lead.name || lead.number} again when?`
          : meeting
            ? `Meeting booked with ${lead.name || lead.number}. When is it?`
            : followUp
            ? `Pitched. Follow up with ${lead.name || lead.number} when?`
            : `Call ${lead.name || lead.number} back when?`
      }
      size="narrow"
      testId="callback-modal"
      onClose={closeModal}
      footer={
        <>
          <button className="left" data-testid="cb-none" title={keeps ? `Keep the lead as ${keeps} without a new follow-up. The dialer will not call it again by itself.` : `Mark as ${status} without a time. The dialer will not call this lead again by itself.`} onClick={() => finish(null)}>
            {meeting ? 'No set time' : followUp ? 'No follow-up' : 'No set time'}
          </button>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="cb-save" disabled={stamp == null} onClick={save}>{meeting ? 'Save meeting' : followUp ? 'Save follow-up' : 'Save callback'}</button>
        </>
      }
    >
      <div className="row cbQuick">
        {followUp ? (
          <>
            {quick('Tomorrow 10:00', at(1, 10), 'tomorrow')}
            {quick('In 3 days', at(3, 10), '3days')}
            {quick('Next week', at(7, 10), 'week')}
            {quick('In 2 weeks', at(14, 10), '2weeks')}
            {quick('In 1 month', at(30, 10), 'month')}
          </>
        ) : (
          <>
            {quick('In 30 minutes', inMinutes(30), '30min')}
            {quick('In 1 hour', inMinutes(60), 'hour')}
            {quick('In 2 hours', inMinutes(120), '2hours')}
            {quick('Later today 16:00', at(0, 16), 'today')}
            {quick('Tomorrow 10:00', at(1, 10), 'tomorrow')}
          </>
        )}
      </div>
      <div className="whenRow" onKeyDown={(e) => e.key === 'Enter' && save()}>
        <label>
          <span>Day</span>
          <input type="date" data-testid="cb-date" value={when.date} onChange={(e) => setWhen((w) => ({ ...w, date: e.target.value }))} />
        </label>
        <label>
          <span>Time</span>
          <input
            type="text"
            inputMode="numeric"
            data-testid="cb-time"
            data-autofocus
            placeholder="14:30"
            className={timeOk ? '' : 'bad'}
            value={when.time}
            onChange={(e) => setWhen((w) => ({ ...w, time: e.target.value }))}
            onBlur={() => setWhen((w) => ({ ...w, time: parseTime(w.time) || w.time }))}
          />
        </label>
        <span className="small muted whenHint" data-testid="cb-preview">
          {stamp != null ? new Date(stamp).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : 'Type the time, for example 14:30'}
          <br />your time
        </span>
      </div>
      {canEmail && (
        <label className="check small" style={{ marginTop: 12 }}>
          Then write an email:{' '}
          <select data-testid="cb-email" value={emailAfter} onChange={(e) => setEmailAfter(e.target.value)}>
            <option value="">No email</option>
            {templates.map((t) => (<option key={t.id} value={t.id}>{t.name}</option>))}
          </select>
        </label>
      )}
      {canCalendar && (
        <label className="check small" style={{ marginTop: 12 }}>
          <input type="checkbox" data-testid="cb-calendar" checked={toCalendar} onChange={(e) => setToCalendar(e.target.checked)} /> Add to my calendar ({calendar === 'google' ? 'Google Calendar' : 'Outlook'})
        </label>
      )}
      {keeps && <p className="small" style={{ marginTop: 10 }}>The lead stays <b>{keeps}</b>. The call is logged as {status}.</p>}
      {lead.timezone && <p className="small muted" style={{ marginTop: 10 }}>This lead's timezone vs Skopje: <b>{lead.timezone}</b></p>}
      <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}>
        {meeting
          ? 'The lead stays in the list as Meeting Booked and shows in your Agenda. The dialer does not call it by itself.'
          : 'When the time comes the lead moves to the front of the queue and you get a reminder.'}{' '}
        The call is not marked until you save or choose "{meeting ? 'No set time' : followUp ? 'No follow-up' : 'No set time'}".
      </p>
    </Modal>
  );
}

/* ---------- Edit lead ------------------------------------------------------------- */

function EditLeadModal({ leadId }: { leadId: string }) {
  const lead = engine.leads.find((l) => l.id === leadId);
  const [start] = useState(() => ({
    name: lead?.name || '', company: lead?.company || '', title: lead?.title || '', country: lead?.country || '',
    timezone: lead?.timezone || '', industry: lead?.industry || '',
    mobileRaw: lead?.mobileRaw || '', workRaw: lead?.workRaw || '', email: lead?.email || '', linkedin: lead?.linkedin || '',
    cbDate: lead?.callbackAt ? dateValue(new Date(lead.callbackAt)) : '', cbTime: lead?.callbackAt ? timeValue(new Date(lead.callbackAt)) : '', notes: lead?.notes || '', status: (lead?.status || 'Queued') as StatusKey, pendingRetry: !!lead?.pendingRetry,
  }));
  const [f, setF] = useState(start);
  if (!lead) return null;
  const calling = lead.status === 'Calling';
  // The same rule as saving: a new mobile is dialed even when the lead was on its work number.
  const clean = previewNumber(lead, f);
  const history = engine.records.filter((r) => r.leadId === lead.id);
  const field = (k: keyof typeof f) => ({
    value: f[k] as string,
    onChange: (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value })),
  });
  const save = () => {
    const { cbDate, cbTime, ...edit } = f;
    saveLead(lead.id, { ...edit, callbackAt: toStamp(cbDate, cbTime) });
    closeModal();
  };
  return (
    <Modal
      title="Edit lead"
      testId="edit-modal"
      onClose={closeModal}
      dirty={unsaved(start, f)}
      footer={
        <>
          <button className="danger left" data-testid="edit-delete" onClick={() => void deleteLead(lead.id).then((ok) => ok && closeModal())}>
            Delete lead
          </button>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="edit-save" onClick={save}>Save</button>
        </>
      }
    >
      <div className="form">
        <label htmlFor="e_tz">Timezone vs Skopje</label><input id="e_tz" {...field('timezone')} />
        <label htmlFor="e_industry">Industry</label><input id="e_industry" {...field('industry')} />
        <label htmlFor="e_country">Country</label><input id="e_country" list="countryList" {...field('country')} />
        <label htmlFor="e_company">Company</label><input id="e_company" {...field('company')} />
        <label htmlFor="e_title">Job title</label><input id="e_title" {...field('title')} />
        <label htmlFor="e_name">Name</label><input id="e_name" {...field('name')} />
        <label htmlFor="e_mobile">Mobile</label>
        <div>
          <input id="e_mobile" style={{ width: '100%' }} {...field('mobileRaw')} />
        </div>
        <label htmlFor="e_work">Work number</label>
        <div>
          <input id="e_work" style={{ width: '100%' }} {...field('workRaw')} />
          <div className="small muted" style={{ marginTop: 3 }} data-testid="edit-clean">
            {clean.number ? `Will dial ${clean.number}${clean.source === 'work' ? (clean.dialWork ? ' (work number)' : ' (work number, no mobile)') : ''}${clean.warning ? '. ' + clean.warning : ''}` : clean.warning}
          </div>
        </div>
        <label htmlFor="e_email">Email</label><input id="e_email" {...field('email')} />
        <label htmlFor="e_linkedin">LinkedIn</label><input id="e_linkedin" {...field('linkedin')} />
        <label htmlFor="e_status">Status</label>
        <div className="row">
          <select id="e_status" data-testid="edit-status" disabled={calling} value={calling ? 'Calling' : f.status} onChange={(e) => setF((p) => ({ ...p, status: e.target.value as StatusKey }))}>
            {(calling ? ['Calling'] : ['Queued', ...STATUSES.map((s) => s.key)]).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          {lead.status === 'Wrong Number' && <span className="small muted" data-testid="edit-wrong-hint" style={{ flexBasis: '100%' }}>Stays Wrong Number until you change the mobile or work number. With a new number the lead goes back in the queue by itself.</span>}
          <label className="check small">
            <input type="checkbox" checked={f.pendingRetry} onChange={(e) => setF((p) => ({ ...p, pendingRetry: e.target.checked }))} /> Retry queued
          </label>
        </div>
        {!!statusDef(calling ? lead.prevStatus || '' : f.status)?.schedules && (
          <>
            <label htmlFor="e_cbdate">{{ 'follow-up': 'Follow up at', meeting: 'Meeting at' }[statusDef(calling ? lead.prevStatus || '' : f.status)?.scheduleWord || ''] || 'Call back at'}</label>
            <div className="row">
              <input id="e_cbdate" type="date" data-testid="edit-cbdate" value={f.cbDate} onChange={(e) => setF((p) => ({ ...p, cbDate: e.target.value }))} />
              <input type="text" data-testid="edit-cbtime" placeholder="14:30" style={{ width: 80 }} value={f.cbTime} onChange={(e) => setF((p) => ({ ...p, cbTime: e.target.value }))} />
              <span className="small muted">Pick the day and type the time. Leave empty for no set time.</span>
            </div>
          </>
        )}
        <label htmlFor="e_notes">Notes</label><textarea id="e_notes" rows={3} {...field('notes')} />
        {history.length > 0 && (
          <div className="full">
            <div className="muted small" style={{ marginBottom: 4 }}>Call history</div>
            <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
              {history.map((h) => (
                <li key={h.id}>
                  {new Date(h.endedAt).toLocaleString()} : <b>{h.status}</b> ({fmtDur(h.durationSec)}){h.note ? ', ' + h.note : ''}
                  {h.userName ? ` (${h.userName})` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ---------- Settings ---------------------------------------------------------------- */

/** The pages of Settings, in order. The first one opens. */
const SETTINGS_TABS: [string, string][] = [['set_basics', 'Basics'], ['set_calling', 'Calling rules'], ['set_day', 'Your day'], ['set_look', 'Look'], ['set_conn', 'Connections'], ['set_pc', 'Backup and updates']];

function SettingsModal() {
  const current = useApp((s) => s.settings);
  const boot = useApp((s) => s.boot);
  // The settings as the dialog opened, to tell whether anything was changed.
  const [start] = useState<Settings>(current);
  const [st, setSt] = useState<Settings>(current);
  const up = (patch: Partial<Settings>) => setSt((p) => ({ ...p, ...patch }));
  const pickup = useApp((s) => s.pickup);
  const totalCalls = Object.values(pickup).reduce((n, c) => n + c.calls, 0);
  // An example from the rep's own data: the country of the lead on the call, or the next one.
  const topCountry = (engine.current || engine.pickNext())?.country || '';
  const topHours = topCountry ? bestHours(pickup, topCountry).map((h) => `${String(h.hour).padStart(2, '0')}:00 (${Math.round(h.rate * 100)}% picked up)`).join(', ') : '';
  const [quickText, setQuickText] = useState(current.quickNotes.join('\n'));
  const [autos, setAutos] = useState<{ name: string; at: number; size: number }[]>([]);
  const [autoPick, setAutoPick] = useState('');
  useEffect(() => {
    void window.api.autoBackups().then((a) => {
      setAutos(a);
      setAutoPick(a[0]?.name || '');
    }).catch(() => {});
  }, []);
  const save = async (then?: ModalState) => {
    const now = useApp.getState().settings;
    await saveSettings({ ...st, quickNotes: quickText.split('\n'), setupDismissed: now.setupDismissed, tourDone: now.tourDone });
    if (then) openModal(then);
    else closeModal();
  };
  const update = useApp((s) => s.update);
  const sheet = useApp((s) => s.sheet);
  const claude = useApp((s) => s.claude);
  const updateText =
    update.state === 'checking' ? 'Checking...'
    : update.state === 'none' ? 'You have the latest version.'
    : update.state === 'available' ? `This is an older version. Version ${update.version} was found and is downloading.`
    : update.state === 'downloading' ? `This is an older version. Downloading version ${update.version}${update.percent != null ? ` (${update.percent}%)` : ''}.`
    : update.state === 'ready' ? `This is an older version. Version ${update.version} is ready and installs when you close the app.`
    : update.state === 'manual' ? `You are on an older version. Version ${update.version} is out but could not be downloaded by itself: use the button at the top of the window.`
    : update.state === 'unsupported' ? 'Updates are only checked in the installed app.'
    : update.state === 'error' ? 'The last check did not work. The app tries again by itself.'
    : 'The app checks by itself every few hours.';
  // Find a setting by typing: rows that do not match are hidden, and so are sections left empty.
  const [find, setFind] = useState('');
  // One page of settings shows at a time. Typing in the search box looks through all of them.
  const [tab, setTab] = useState('set_basics');
  const formRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const q = find.trim().toLowerCase();
    form.dataset.searching = q ? '1' : '';
    let head: HTMLElement | null = null;
    let any = false;
    let shown = 0;
    const closeSection = () => {
      if (head) head.hidden = !any;
    };
    const kids = Array.from(form.children) as HTMLElement[];
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i];
      if (el.tagName === 'H4') {
        closeSection();
        head = el;
        any = false;
        continue;
      }
      const field = kids[i + 1];
      if (!field) break;
      i++;
      const hit = q
        ? (head?.textContent || '').toLowerCase().includes(q) || (el.textContent + ' ' + field.textContent).toLowerCase().includes(q)
        : head?.id === tab;
      el.hidden = field.hidden = !hit;
      if (hit) {
        any = true;
        shown++;
      }
    }
    closeSection();
    form.dataset.shown = String(shown);
  });
  const jump = (id: string) => {
    setFind('');
    setTab(id);
    formRef.current?.closest('.modalBody, .body')?.scrollTo?.({ top: 0 });
  };
  return (
    <Modal
      title="Settings"
      testId="settings-modal"
      onClose={closeModal}
      dirty={unsaved(start, st) || quickText !== start.quickNotes.join('\n')}
      footer={
        <>
          <span className="muted small left">Version {boot?.appVersion}</span>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="settings-save" onClick={() => void save()}>Save</button>
        </>
      }
    >
      <div className="setNav" data-testid="settings-nav">
        <input type="search" data-testid="settings-find" placeholder="Find a setting, e.g. goal, backup, text size" value={find} onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => {
            // Esc in the search box clears it first; with the box empty it closes Settings as usual.
            if (e.key === 'Escape' && find) { e.preventDefault(); setFind(''); }
          }}
        />
        <div className="row setTabs" role="tablist">
          {SETTINGS_TABS.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={!find.trim() && tab === id} className={'chip' + (!find.trim() && tab === id ? ' on' : '')} data-testid={'nav-' + id} onClick={() => jump(id)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="form" ref={formRef} data-testid="settings-form">
        <h4 id="set_basics">Basics</h4>
        <label htmlFor="s_rep">Your name</label>
        <div>
          <input id="s_rep" data-testid="set-rep" style={{ width: '100%' }} placeholder="Optional" value={st.repName} onChange={(e) => up({ repName: e.target.value })} />
          <div className="small muted" style={{ marginTop: 3 }}>Saved with each call, for the call log export.</div>
        </div>
        <label htmlFor="s_country">Default country</label>
        <div>
          <input id="s_country" data-testid="set-country" list="settingsCountries" style={{ width: '100%' }} placeholder="e.g. North Macedonia" value={st.defaultCountry} onChange={(e) => up({ defaultCountry: e.target.value })} />
          <datalist id="settingsCountries">{COUNTRY_NAMES.map((c) => (<option key={c} value={c} />))}</datalist>
          <div className="small muted" style={{ marginTop: 3 }}>Used to add the dialing code when a lead has no country and its number has no + code.</div>
        </div>

        <label htmlFor="s_proto">Dial using</label>
        <div>
          <select id="s_proto" data-testid="set-method" value={st.dialMethod} onChange={(e) => up({ dialMethod: e.target.value as Settings['dialMethod'] })}>
            <option value="tel">tel: links (Linkus Desktop, recommended)</option>
            <option value="callto">callto: links</option>
            <option value="sip">sip: links</option>
            <option value="yeastar-api" disabled>Yeastar API (coming later, needs the PBX admin)</option>
          </select>{' '}
          <button onClick={() => void testDial()}>Test dial</button>
        </div>
        <label>Test mode</label>
        <label className="check">
          <input type="checkbox" data-testid="set-test" checked={st.testMode} onChange={(e) => up({ testMode: e.target.checked })} /> Do not really dial.
          Shows the number instead (for practice and training).
        </label>
        <label htmlFor="s_delay">Pause before next dial</label>
        <div>
          <select id="s_delay" data-testid="set-delay" value={st.dialDelaySec} onChange={(e) => up({ dialDelaySec: +e.target.value })}>
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>{n ? `${n} second${n > 1 ? 's' : ''}` : 'None, dial at once'}</option>
            ))}
          </select>
          <div className="small muted" style={{ marginTop: 3 }}>A short pause gives you time to cancel (press P) before the next number dials.</div>
        </div>
        <label htmlFor="s_hangup">End call shortcut</label>
        <div>
          <input id="s_hangup" data-testid="set-hangup" style={{ width: 180 }} placeholder="Ctrl+Shift+F" value={st.hangupHotkey} onChange={(e) => up({ hangupHotkey: e.target.value })} />
          {st.hangupHotkey.trim() !== '' && !parseHotkey(st.hangupHotkey) && <span className="err small"> Not a valid shortcut. Example: Ctrl+Shift+F</span>}
          <div className="small muted" style={{ marginTop: 3 }}>
            The hang-up hotkey set in Linkus. The End call button (key H) presses it for you. Leave empty to turn End call off.
          </div>
          <label className="check" style={{ marginTop: 6 }}>
            <input type="checkbox" data-testid="set-hangup-tag" checked={st.hangupOnTag} onChange={(e) => up({ hangupOnTag: e.target.checked })} /> Hang up
            automatically when I tap a result, before the next number dials
          </label>
          <label className="check" style={{ marginTop: 6 }}>
            <input type="checkbox" data-testid="set-hangup-focus" checked={st.hangupFocusLinkus} onChange={(e) => up({ hangupFocusLinkus: e.target.checked })} /> Bring
            Linkus to the front first (turn this on if End call does nothing)
          </label>
        </div>
        <h4 id="set_calling">Calling rules</h4>
        <label>Call again</label>
        <div>
          <label className="check">
            <input type="checkbox" data-testid="set-retry" checked={st.retryNoAnswer} onChange={(e) => up({ retryNoAnswer: e.target.checked })} /> Move No
            Answer and Voicemail leads to the end of the list for another try
          </label>
          <div style={{ marginTop: 6 }} className="small">
            Up to{' '}
            <select data-testid="set-max" value={st.maxAttempts} onChange={(e) => up({ maxAttempts: +e.target.value })}>
              {[2, 3, 4, 5].map((n) => (<option key={n} value={n}>{n}</option>))}
            </select>{' '}
            calls per lead in total
          </div>
          <label className="check" style={{ marginTop: 6 }}>
            <input type="checkbox" data-testid="set-retry-spread" checked={st.retrySpread} disabled={!st.retryNoAnswer} onChange={(e) => up({ retrySpread: e.target.checked })} /> Try
            again at another time of day, not a few minutes later
          </label>
          <div className="small muted" style={{ marginTop: 3 }}>
            Someone who does not pick up in the morning is called again in the afternoon, and the other way round, at least 3 hours later.
            It goes by the lead's own clock. The lead waits in the list until then, also on the next day.
          </div>
        </div>
        <label>Calling hours</label>
        <div>
          <label className="check">
            <input type="checkbox" data-testid="set-hours" checked={st.callingHours} onChange={(e) => up({ callingHours: e.target.checked })} /> Only dial a lead
            during calling hours in the lead's own time
          </label>
          <div className="row small" style={{ marginTop: 6 }}>
            From <input data-testid="set-hours-from" style={{ width: 70, textAlign: 'center' }} value={st.callFrom} onChange={(e) => up({ callFrom: e.target.value })} />
            to <input data-testid="set-hours-to" style={{ width: 70, textAlign: 'center' }} value={st.callTo} onChange={(e) => up({ callTo: e.target.value })} />
            <label className="check">
              <input type="checkbox" data-testid="set-hours-weekend" checked={st.skipWeekends} onChange={(e) => up({ skipWeekends: e.target.checked })} /> Not on Saturday and Sunday
            </label>
          </div>
          <div className="small muted" style={{ marginTop: 3 }}>
            Uses the "Timezone vs Skopje" column: +1 means the lead is one hour ahead of you, -6 six hours behind. When that cell
            is empty the time is worked out from the lead's country, or from the country code of the number. Leads outside their hours are skipped and come back when their hours open. Callbacks and
            follow-ups you scheduled are always called at the agreed time.
          </div>
        </div>
        <label>Double dial</label>
        <div>
          <label className="check">
            <input type="checkbox" data-testid="set-double" checked={st.doubleDial} onChange={(e) => up({ doubleDial: e.target.checked })} /> When nobody
            answers, call the same number once more right away
          </label>
          <div className="small muted" style={{ marginTop: 3 }}>
            A second call in a row is often picked up. The first No Answer is not counted: only the second result is saved. Once a day per lead.
          </div>
        </div>
        <label>Mobiles first</label>
        <div>
          <label className="check">
            <input type="checkbox" data-testid="set-mobile-first" checked={st.mobileFirst} onChange={(e) => up({ mobileFirst: e.target.checked })} /> Call the leads
            with a mobile before the leads that only have a work number
          </label>
          <div className="small muted" style={{ marginTop: 3 }}>Nobody with a mobile waits behind a work number. Among the mobiles, the order of the list is kept.</div>
        </div>
        <label>Work number</label>
        <div>
          <label className="check">
            <input type="checkbox" data-testid="set-workfallback" checked={st.workFallback} onChange={(e) => up({ workFallback: e.target.checked })} /> After two
            unanswered calls on the mobile, call the work number on the next try
          </label>
          <div className="small muted" style={{ marginTop: 3 }}>
            Only for leads that have both numbers. You can also switch by hand with "Call this number" on the call card.
          </div>
        </div>
        <label>Smart order</label>
        <div>
          <label className="check">
            <input type="checkbox" data-testid="set-smart" checked={st.smartOrder} onChange={(e) => up({ smartOrder: e.target.checked })} /> Call first the
            leads most likely to pick up at this hour
          </label>
          <div className="small muted" style={{ marginTop: 3 }} data-testid="smart-info">
            Learned from your own calls: {totalCalls} so far, in every list. It compares countries by how often calls were picked up at this
            hour of the day, and needs about 8 calls for a country and hour before it trusts them. It is not used while you sort the list
            yourself.{topHours ? ` Best hours for ${topCountry}: ${topHours}.` : ''}
          </div>
        </div>
        <label>Not Interested</label>
        <div>
          <label className="check">
            <input type="checkbox" data-testid="set-ask-reason" checked={st.askReason} onChange={(e) => up({ askReason: e.target.checked })} /> Ask why, in one click
            (no budget, no need, bad timing, or your own words). My results then shows why people say no.
          </label>
        </div>
        <label>Starred leads</label>
        <div>
          Remind me in the Agenda when a starred lead was not called for{' '}
          <input type="number" min={0} max={90} data-testid="set-star-days" style={{ width: 64 }} value={st.starDays} onChange={(e) => up({ starDays: Math.max(0, Math.min(90, Math.round(+e.target.value) || 0)) })} /> days
          <span className="small muted"> (0 switches it off)</span>
        </div>
        <h4 id="set_day">Your day</h4>
        <label>Daily goal</label>
        <div className="row small">
          <input data-testid="set-goal-calls" type="number" min={0} max={999} style={{ width: 80 }} value={st.goalCalls || ''} placeholder="0" onChange={(e) => up({ goalCalls: +e.target.value || 0 })} /> calls and
          <input data-testid="set-goal-pitches" type="number" min={0} max={999} style={{ width: 80 }} value={st.goalPitches || ''} placeholder="0" onChange={(e) => up({ goalPitches: +e.target.value || 0 })} /> pitches a day
          <span className="muted">Leave empty for no goal. Meetings booked count as pitches.</span>
        </div>
        <label>Weekly goal</label>
        <div className="row small">
          <input data-testid="set-week-calls" type="number" min={0} max={9999} style={{ width: 80 }} value={st.goalWeekCalls || ''} placeholder="0" onChange={(e) => up({ goalWeekCalls: +e.target.value || 0 })} /> calls and
          <input data-testid="set-week-pitches" type="number" min={0} max={9999} style={{ width: 80 }} value={st.goalWeekPitches || ''} placeholder="0" onChange={(e) => up({ goalWeekPitches: +e.target.value || 0 })} /> pitches a week
          <span className="muted">Monday to Sunday. A slow day can be made up on the next one.</span>
        </div>
        <label>Reminders</label>
        <div>
          <label className="check">
            <input type="checkbox" data-testid="set-agenda-start" checked={st.agendaOnStart} onChange={(e) => up({ agendaOnStart: e.target.checked })} /> Open
            the Agenda when the app starts and promised calls are overdue
          </label>
          <label className="check" style={{ marginTop: 6 }}>
            <input type="checkbox" data-testid="set-recap-done" checked={st.recapOnDone} onChange={(e) => up({ recapOnDone: e.target.checked })} /> Show
            today's recap when a session of 5 or more calls is finished
          </label>
        </div>
        <label htmlFor="s_quick">Quick notes</label>
        <div>
          <textarea id="s_quick" data-testid="set-quicknotes" rows={4} style={{ width: '100%' }} value={quickText} onChange={(e) => setQuickText(e.target.value)} />
          <div className="small muted" style={{ marginTop: 3 }}>One per line, up to 12. They show as buttons under the notes box: one tap adds the phrase to the note.</div>
        </div>
        <label htmlFor="s_cal">Calendar</label>
        <div>
          <select id="s_cal" data-testid="set-calendar" value={st.calendar} onChange={(e) => up({ calendar: e.target.value as Settings['calendar'] })}>
            <option value="off">Do not add follow-ups to a calendar</option>
            <option value="google">Google Calendar (opens in the browser)</option>
            <option value="outlook">Outlook or another calendar program (opens an appointment)</option>
          </select>
          <div className="small muted" style={{ marginTop: 3 }}>
            When you save a follow-up, callback or meeting time, the appointment opens filled in. You press Save there.
          </div>
        </div>

        <h4 id="set_look">Look</h4>
        <label>Simple view</label>
        <label className="check">
          <input type="checkbox" data-testid="set-simple" checked={st.simpleMode} onChange={(e) => up({ simpleMode: e.target.checked })} /> Show only the basics:
          the list, the call card, notes and results. The extra tools are hidden, not turned off.
        </label>
        <label htmlFor="s_size">Text size</label>
        <div>
          <select id="s_size" data-testid="set-textsize" value={st.textSize} onChange={(e) => up({ textSize: +e.target.value })}>
            {TEXT_SIZES.map((n) => (<option key={n} value={n}>{n}%{n === 100 ? ' (normal)' : n < 100 ? ' (smaller)' : ' (bigger)'}</option>))}
          </select>
          <div className="small muted" style={{ marginTop: 3 }}>Makes everything in the window bigger or smaller. It changes when you press Save.</div>
        </div>
        <label htmlFor="s_theme">Colours</label>
        <div>
          <select id="s_theme" data-testid="set-theme" value={st.theme} onChange={(e) => up({ theme: e.target.value as Settings['theme'] })}>
            <option value="system">Same as Windows</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
          <div className="small muted" style={{ marginTop: 3 }}>Dark is easier on the eyes on long calling days. It changes when you press Save.</div>
        </div>
        <label>List rows</label>
        <label className="check">
          <input type="checkbox" data-testid="set-compact" checked={st.compactRows} onChange={(e) => up({ compactRows: e.target.checked })} /> Lower rows, so
          more leads fit on the screen (one line of text per row)
        </label>
        <label>High contrast</label>
        <label className="check">
          <input type="checkbox" data-testid="set-contrast" checked={st.highContrast} onChange={(e) => up({ highContrast: e.target.checked })} /> Stronger text,
          borders and colours, for a bright office or tired eyes
        </label>
        <label>Tour</label>
        <div className="row">
          <button data-testid="set-tour" onClick={() => void save().then(startTour)}>Take the 1-minute tour</button>
          <span className="small muted">Shows where everything is, step by step.</span>
        </div>

        <h4 id="set_conn">Connections</h4>
        <label>Google Sheet</label>
        <div className="row">
          <span className="small" data-testid="conn-sheet">{sheet.url ? 'Connected.' : 'Not connected.'}</span>
          <button data-testid="conn-sheet-setup" onClick={() => void save({ type: 'sheets' })}>Set up...</button>
          <span className="small muted">Get leads from your sheet and send results back.</span>
        </div>
        <label>Claude</label>
        <div className="row">
          <span className="small" data-testid="conn-claude">{claude.hasKey ? 'Connected.' : 'Not connected.'}</span>
          <button data-testid="conn-claude-setup" onClick={() => void save({ type: 'claude' })}>Set up...</button>
          <span className="small muted">Tailors the pitch, tidies notes and drafts follow-up emails. Needs an API key.</span>
        </div>

        <h4 id="set_pc">Backup and updates</h4>
        <label>Data folder</label>
        <div>
          <div className="path" data-testid="data-dir">{boot?.dataDir}</div>
          <div className="row" style={{ marginTop: 6 }}>
            <button onClick={() => void window.api.openDataFolder()}>Open folder</button>
            <button onClick={() => void changeDataFolder()}>Move data...</button>
          </div>
        </div>
        <label>Backup</label>
        <div>
          <div className="row">
            <button data-testid="btn-backup" onClick={() => void backup()}>Back up now...</button>
            <button onClick={() => void restore()}>Restore from a backup...</button>
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>
            The app also backs up by itself: a copy from the start of each day (the last 7 days) and a latest copy every few hours.
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <button data-testid="btn-backup-folder" title="For example a folder in OneDrive or on a network drive" onClick={() => void pickBackupFolder().then((f) => f && up({ backupFolder: f }))}>{st.backupFolder ? 'Change the copy folder...' : 'Also copy to a folder of mine...'}</button>
            {st.backupFolder && <button className="ghost" data-testid="btn-backup-folder-off" onClick={() => up({ backupFolder: '' })}>Stop copying</button>}
          </div>
          <div className="small muted" style={{ marginTop: 3 }} data-testid="backup-folder">
            {st.backupFolder
              ? <>A copy of each day's backup also goes to <b>{st.backupFolder}</b> (the last 7 days). Press Save to keep this.</>
              : 'Choose a folder in OneDrive or on a shared drive, and a lost or broken PC does not cost you your lists.'}
          </div>
          {autos.length > 0 ? (
            <div className="row" style={{ marginTop: 6 }}>
              <select data-testid="auto-backups" value={autoPick} onChange={(e) => setAutoPick(e.target.value)}>
                {autos.map((a) => (
                  <option key={a.name} value={a.name}>{backupLabel(a.name)}, saved {new Date(a.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</option>
                ))}
              </select>
              <button data-testid="auto-restore" disabled={!autoPick} onClick={() => void restoreAuto(autoPick)}>{isSafetyCopy(autoPick) ? 'Undo going back...' : 'Go back to this day...'}</button>
            </div>
          ) : (
            <div className="small muted" data-testid="auto-none">No automatic backup yet.</div>
          )}
        </div>
        <label>Updates</label>
        <div>
          <div className="row">
            <button data-testid="check-updates" onClick={() => void checkUpdates()}>Check for updates</button>
            <span className="small" data-testid="update-state">You have version {boot?.appVersion}. {updateText}</span>
          </div>
          <div className="small muted" style={{ marginTop: 3 }}>New versions download in the background and install when you close the app. Nothing to do by hand.</div>
        </div>
        <label>Problem report</label>
        <div className="row">
          <button data-testid="btn-report" onClick={() => void saveReport()}>Save a problem report...</button>
          <span className="small muted">A small text file with the version, your settings and recent errors. No leads, numbers, notes or keys are in it.</span>
        </div>
      </div>
    </Modal>
  );
}

/* ---------- Snooze ------------------------------------------------------------------- */

function SnoozeModal({ leadId }: { leadId: string }) {
  const lead = engine.leads.find((l) => l.id === leadId);
  const [date, setDate] = useState(() => dateValue(new Date(Date.now() + 3 * 86400000)));
  if (!lead) return null;
  const inDays = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    d.setHours(8, 0, 0, 0);
    return d.getTime();
  };
  const picked = toStamp(date, '08:00');
  return (
    <Modal
      title={`Snooze ${lead.name || lead.number}`}
      size="narrow"
      testId="snooze-modal"
      onClose={closeModal}
      footer={
        <>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="snooze-save" disabled={picked == null || picked <= Date.now()} onClick={() => picked != null && snoozeLead(lead.id, picked)}>Snooze until this day</button>
        </>
      }
    >
      <p className="muted">
        The lead leaves the list until the day you pick, then comes back as Queued by itself. No call is logged and its result does not change.
      </p>
      <div className="row cbQuick">
        <button data-testid="snooze-1" onClick={() => snoozeLead(lead.id, inDays(1))}>Tomorrow</button>
        <button data-testid="snooze-3" onClick={() => snoozeLead(lead.id, inDays(3))}>In 3 days</button>
        <button data-testid="snooze-7" onClick={() => snoozeLead(lead.id, inDays(7))}>In 1 week</button>
        <button data-testid="snooze-14" onClick={() => snoozeLead(lead.id, inDays(14))}>In 2 weeks</button>
        <button data-testid="snooze-30" onClick={() => snoozeLead(lead.id, inDays(30))}>In 1 month</button>
      </div>
      <div className="whenRow">
        <label>
          <span>Or pick a day</span>
          <input type="date" data-testid="snooze-date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

/* ---------- Do-not-call list --------------------------------------------------------------- */

function DncModal() {
  const dnc = useApp((s) => s.dnc);
  const [q, setQ] = useState('');
  const [number, setNumber] = useState('');
  const [name, setName] = useState('');
  const shown = dnc.filter((e) => !q.trim() || (e.number + ' ' + e.name + ' ' + e.reason).toLowerCase().includes(q.trim().toLowerCase()));
  const add = async () => {
    if (await dncAddNumber(number, name)) {
      setNumber('');
      setName('');
    }
  };
  return (
    <Modal title="Do-not-call list" testId="dnc-modal" onClose={closeModal} footer={<button className="primary" onClick={closeModal}>Close</button>}>
      <p className="muted">
        Numbers here are never dialed by the dialer, in any list, and are left out when you import. A lead you mark Not Interested or Wrong
        Number is added by itself. Taking a number off the list lets it be imported and called again.
      </p>
      <div className="row" style={{ marginBottom: 10 }}>
        <input data-testid="dnc-number" placeholder="Number to block" value={number} onChange={(e) => setNumber(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void add()} />
        <input data-testid="dnc-name" placeholder="Name (optional)" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void add()} />
        <button className="primary" data-testid="dnc-add" onClick={() => void add()}>Add</button>
        <span className="spacer" />
        <input type="search" data-testid="dnc-search" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="small muted" data-testid="dnc-count" style={{ marginBottom: 6 }}>{dnc.length} number{dnc.length === 1 ? '' : 's'} on the list</div>
      <div className="preview" style={{ maxHeight: '40vh' }}>
        <table>
          <thead><tr><th>Number</th><th>Name</th><th>Why</th><th>Added</th><th /></tr></thead>
          <tbody data-testid="dnc-rows">
            {shown.slice(0, 500).map((e) => (
              <tr key={e.number}>
                <td className="mob">{e.number}</td>
                <td>{e.name}</td>
                <td>{e.reason}</td>
                <td>{new Date(e.addedAt).toLocaleDateString()}</td>
                <td className="act"><button className="ghost" data-testid="dnc-remove" onClick={() => void dncRemove([e.number])}>Take off</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && <div className="empty">{dnc.length ? 'No number matches.' : 'The list is empty.'}</div>}
      </div>
    </Modal>
  );
}

/* ---------- Email templates ------------------------------------------------------------------ */

function EmailTemplatesModal() {
  const stored = useApp((s) => s.emailTemplates);
  const [list, setList] = useState<EmailTemplate[]>(stored);
  const [activeId, setActiveId] = useState(stored[0]?.id || '');
  const active = list.find((t) => t.id === activeId) || null;
  const patch = (p: Partial<EmailTemplate>) => setList((l) => l.map((t) => (t.id === activeId ? { ...t, ...p } : t)));
  const add = () => {
    const t = { id: uid(), name: 'New template', subject: '', body: '' };
    setList((l) => [...l, t]);
    setActiveId(t.id);
  };
  const remove = () => {
    const rest = list.filter((t) => t.id !== activeId);
    setList(rest);
    setActiveId(rest[0]?.id || '');
  };
  const save = async () => {
    await saveEmailTemplates(list.filter((t) => t.name.trim() || t.subject.trim() || t.body.trim()));
    toast('Email templates saved.');
    closeModal();
  };
  return (
    <Modal
      title="Email templates"
      testId="emails-modal"
      onClose={closeModal}
      dirty={unsaved(stored, list)}
      footer={
        <>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="emails-save" onClick={() => void save()}>Save</button>
        </>
      }
    >
      <p className="muted">
        Ready-made emails for after a call. Choosing one opens a new message in your mail program, addressed to the lead, for you to check
        and send. Use {'{first name}'}, {'{name}'}, {'{company}'}, {'{job title}'}, {'{industry}'}, {'{country}'} and {'{my name}'} to fill in the lead's details.
      </p>
      <div className="row" style={{ marginBottom: 10 }}>
        <select data-testid="emails-select" value={activeId} onChange={(e) => setActiveId(e.target.value)} disabled={!list.length}>
          {list.map((t) => (<option key={t.id} value={t.id}>{t.name || 'Untitled'}</option>))}
        </select>
        <button data-testid="emails-new" onClick={add}>New template</button>
        {active && <button className="ghost danger" onClick={remove}>Delete</button>}
      </div>
      {active ? (
        <div className="form" style={{ gridTemplateColumns: '90px 1fr' }}>
          <label htmlFor="t_name">Name</label><input id="t_name" data-testid="emails-name" value={active.name} onChange={(e) => patch({ name: e.target.value })} />
          <label htmlFor="t_subject">Subject</label><input id="t_subject" data-testid="emails-subject" value={active.subject} onChange={(e) => patch({ subject: e.target.value })} />
          <label htmlFor="t_body">Text</label>
          <div>
            <textarea id="t_body" data-testid="emails-body" rows={9} style={{ width: '100%' }} value={active.body} onChange={(e) => patch({ body: e.target.value })} />
            <div className={'small ' + (active.body.length > 1500 ? 'err' : 'muted')}>{active.body.length} of 1500 characters. A longer text is cut when the email opens.</div>
          </div>
        </div>
      ) : (
        <div className="empty">No templates yet. Press "New template".</div>
      )}
    </Modal>
  );
}

/* ---------- Agenda: what is due, from every list ------------------------------------------ */

const dayLabel = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const clock = (t: number) => `${p2(new Date(t).getHours())}:${p2(new Date(t).getMinutes())}`;

function AgendaModal() {
  useApp((s) => s.agenda);
  const items = agendaNow();
  const activeListId = useApp((s) => s.activeListId);
  const a = groupAgenda(items);
  const total = a.overdue.length + a.today.length + a.tomorrow.length + a.later.length;
  // Starred leads that went quiet: nobody called them for the number of days set in Settings.
  const starDays = useApp((s) => s.settings.starDays);
  const [stars, setStars] = useState<AgendaItem[]>([]);
  useEffect(() => {
    if (!starDays) return setStars([]);
    void window.api.starredIdle(Date.now() - starDays * 86_400_000).then(setStars).catch(() => setStars([]));
  }, [starDays, items]);
  const daysAgo = (t: number) => Math.max(1, Math.floor((Date.now() - t) / 86_400_000));
  // Meetings whose time has passed: one click says how they went.
  const meetingTick = useApp((s) => s.meetingTick);
  const [past, setPast] = useState<AgendaItem[]>([]);
  useEffect(() => {
    void window.api.meetingsToClose().then(setPast).catch(() => setPast([]));
  }, [meetingTick, items]);
  // The meeting that is being marked as a deal, and the amount typed for it.
  const [deal, setDeal] = useState<{ id: string; amount: string } | null>(null);
  const kind = (i: AgendaItem) => {
    const w = statusDef(i.status)?.scheduleWord;
    return w === 'meeting' ? 'Meeting' : w === 'follow-up' ? 'Follow-up' : 'Callback';
  };
  const section = (title: string, list: AgendaItem[], id: string, withDay = false) =>
    list.length > 0 && (
      <div className="agendaSection" data-testid={'agenda-' + id}>
        <h4>{title} ({list.length})</h4>
        <ul className="agendaList">
          {list.slice(0, 100).map((i) => (
            <li key={i.id} data-testid="agenda-item">
              <span className="when">{withDay ? dayLabel(i.callbackAt) + ' ' : ''}{clock(i.callbackAt)}</span>
              <span className={'pill ' + statusToken(i.status)}>{kind(i)}</span>
              <span className="who">
                <b>{i.name || i.number}</b>{i.company ? `, ${i.company}` : ''}
                {i.listId !== activeListId && <span className="muted small"> in "{i.listName}"</span>}
                {zoneOf(i).from !== 'none' && <span className="muted small"> ({leadTime(i)} there now)</span>}
              </span>
              <span className="btns">
                <button className="small" data-testid="agenda-show" onClick={() => void goToLead(i.listId, i.id)}>Show</button>
                <button className="small primary" data-testid="agenda-call" onClick={() => void goToLead(i.listId, i.id, true)}>Call</button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <Modal title="Agenda" size="wide" testId="agenda-modal" onClose={closeModal} footer={<button className="primary" onClick={closeModal}>Close</button>}>
      <p className="muted">
        Callbacks, follow-ups and meetings you agreed, from all your lists. Overdue callbacks and follow-ups in the open list are
        dialed first when you press Start.
      </p>
      {past.length > 0 && (
        <div className="agendaSection" data-testid="agenda-past">
          <h4>How did the meeting go? ({past.length})</h4>
          <ul className="agendaList">
            {past.slice(0, 50).map((i) => (
              <li key={i.id} data-testid="agenda-past-item">
                <span className="when">{dayLabel(i.callbackAt)} {clock(i.callbackAt)}</span>
                <span className="who">
                  <b>{i.name || i.number}</b>{i.company ? `, ${i.company}` : ''}
                  {i.listId !== activeListId && <span className="muted small"> in "{i.listName}"</span>}
                </span>
                {deal?.id === i.id ? (
                  <span className="btns">
                    <input type="number" min="0" step="any" data-testid="deal-amount" data-autofocus aria-label="Deal value" placeholder="Value (optional)" style={{ width: 130 }} value={deal.amount} onChange={(e) => setDeal({ id: i.id, amount: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Enter') { void setMeetingOutcome(i, 'won', deal.amount.trim() ? Number(deal.amount) : null); setDeal(null); } }} />
                    <button className="small primary" data-testid="deal-save" onClick={() => { void setMeetingOutcome(i, 'won', deal.amount.trim() ? Number(deal.amount) : null); setDeal(null); }}>Save deal</button>
                    <button className="small ghost" onClick={() => setDeal(null)}>Back</button>
                  </span>
                ) : (
                  <span className="btns">
                    <button className="small" data-testid="meet-held" title="The meeting took place" onClick={() => void setMeetingOutcome(i, 'held')}>Held</button>
                    <button className="small" data-testid="meet-noshow" title="The person did not turn up" onClick={() => void setMeetingOutcome(i, 'noshow')}>No-show</button>
                    <button className="small primary" data-testid="meet-won" title="The meeting ended in a deal" onClick={() => setDeal({ id: i.id, amount: '' })}>Deal won</button>
                    <button className="small ghost" data-testid="meet-skip" title="Do not ask about this meeting again" onClick={() => void setMeetingOutcome(i, 'skip')}>Skip</button>
                    <button className="small ghost" title="Show this lead in its list" onClick={() => void goToLead(i.listId, i.id)}>Show</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p className="small muted">Your answers show in My results: meetings held, no-shows and deals won.</p>
        </div>
      )}
      {total === 0 && stars.length === 0 && past.length === 0 && <div className="empty" data-testid="agenda-empty">Nothing scheduled. Times you set with Pitched, Callback or Meeting Booked show up here.</div>}
      {section('Overdue', a.overdue, 'overdue', true)}
      {section('Today', a.today, 'today')}
      {section('Tomorrow', a.tomorrow, 'tomorrow')}
      {section('Later', a.later, 'later', true)}
      {stars.length > 0 && (
        <div className="agendaSection" data-testid="agenda-stars">
          <h4>Starred, not called for {starDays} days or more ({stars.length})</h4>
          <ul className="agendaList">
            {stars.slice(0, 100).map((i) => (
              <li key={i.id} data-testid="agenda-star">
                <span className="when">{daysAgo(i.callbackAt)} days</span>
                <span className="pill warm">★ Starred</span>
                <span className="who">
                  <b>{i.name || i.number}</b>{i.company ? `, ${i.company}` : ''}
                  {i.listId !== activeListId && <span className="muted small"> in "{i.listName}"</span>}
                </span>
                <span className="btns">
                  <button className="small" onClick={() => void goToLead(i.listId, i.id)}>Show</button>
                  <button className="small primary" onClick={() => void goToLead(i.listId, i.id, true)}>Call</button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}

/* ---------- Find a person in any list ---------------------------------------------------------- */

function SearchModal() {
  const activeListId = useApp((s) => s.activeListId);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) return setHits(null);
    let live = true;
    const t = setTimeout(() => void searchEverywhere(q).then((h) => live && setHits(h)), 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <Modal title="Find a person" size="wide" testId="search-modal" onClose={closeModal} footer={<button className="primary" onClick={closeModal}>Close</button>}>
      <input
        type="search"
        data-testid="find-input"
        data-autofocus
        style={{ width: '100%' }}
        placeholder="Name, company, email, phone number or a word from a note. Searches every list."
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {hits == null ? (
        <div className="empty">Type at least 2 characters.</div>
      ) : hits.length === 0 ? (
        <div className="empty" data-testid="find-none">Nobody found in any list.</div>
      ) : (
        <>
          <div className="small muted" style={{ margin: '8px 0 4px' }} data-testid="find-count">{hits.length}{hits.length >= 60 ? ' or more' : ''} found</div>
          <ul className="agendaList findList">
            {hits.map((h) => (
              <li key={h.id} data-testid="find-hit">
                <span className="who">
                  <b>{h.name || h.number}</b>{h.title ? `, ${h.title}` : ''}{h.company ? ` at ${h.company}` : ''}
                  <span className="muted small"> {h.number}{h.email ? `, ${h.email}` : ''}</span>
                  <br />
                  <span className={'pill ' + statusToken(h.status)}>{h.status}</span>{' '}
                  <span className="muted small">
                    in "{h.listName}"{h.listId === activeListId ? ' (this list)' : ''}, {h.attempts} call{h.attempts === 1 ? '' : 's'}
                    {h.lastCalledAt ? `, last ${fmtStamp(h.lastCalledAt)}` : ''}{isOnDnc(h.number) ? ', on the do-not-call list' : ''}
                  </span>
                  {h.notes && <span className="small"> {h.notes.slice(0, 160)}</span>}
                </span>
                <span className="btns">
                  <button className="small primary" data-testid="find-show" onClick={() => void goToLead(h.listId, h.id)}>Show</button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}

/* ---------- Today's recap ------------------------------------------------------------------------ */

function RecapModal() {
  const today = useApp((s) => s.today);
  const repName = useApp((s) => s.settings.repName);
  const s = useApp((x) => x.settings);
  useApp((x) => x.agenda);
  const agenda = agendaNow();
  const r = dayRecap(today, dayStart());
  const tomorrow = groupAgenda(agenda).tomorrow.length;
  const history = useApp((x) => x.history);
  const run = streak([...history.filter((t) => t.day !== dayStart()), { day: dayStart(), calls: r.calls, pitches: r.pitches }], { calls: s.goalCalls, pitches: s.goalPitches });
  const week = weekProgress([...history.filter((t) => t.day !== dayStart()), { day: dayStart(), calls: r.calls, pitches: r.pitches }], s.goalWeekCalls);
  const text = recapText(r, repName, Date.now(), tomorrow);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Recap copied.');
    } catch {
      toast('Could not copy the recap.');
    }
  };
  const row = (label: string, value: string | number, id: string) => (
    <div className="recapItem" data-testid={'recap-' + id}><b>{value}</b><span>{label}</span></div>
  );
  return (
    <Modal
      title="Today's recap"
      testId="recap-modal"
      onClose={closeModal}
      footer={
        <>
          <button onClick={closeModal}>Close</button>
          <button className="primary" data-testid="recap-copy" onClick={() => void copy()}>Copy as text</button>
        </>
      }
    >
      <div className="recapGrid">
        {row('Calls', r.calls + (s.goalCalls ? ` / ${s.goalCalls}` : ''), 'calls')}
        {row('Conversations', r.conversations, 'conversations')}
        {row('Pitched', r.byStatus['Pitched'] || 0, 'pitched')}
        {row('Meetings booked', r.byStatus['Meeting Booked'] || 0, 'meetings')}
        {row('Callbacks agreed', r.byStatus['Callback'] || 0, 'callbacks')}
        {row('Time on calls', fmtDur(r.talkSec), 'time')}
      </div>
      {(streakText(run) || run.recordToday || run.bestMonth) && (
        <p className="small" data-testid="recap-streak">
          {run.recordToday && <b>A personal best: more calls today than on any day before. </b>}
          {streakText(run) && <>🔥 {streakText(run)}{run.todayCounts ? '' : ' (today is still open)'}. </>}
          {run.bestMonth && <span className="muted">Best day this month: {run.bestMonth.calls} calls. Longest streak: {run.longest} day{run.longest === 1 ? '' : 's'}.</span>}
        </p>
      )}
      {(s.goalWeekCalls > 0 || s.goalWeekPitches > 0) && (
        <p className="small" data-testid="recap-week">
          This week: {s.goalWeekCalls > 0 && <><b>{week.calls}</b> of {s.goalWeekCalls} calls</>}{s.goalWeekCalls > 0 && s.goalWeekPitches > 0 && ', '}{s.goalWeekPitches > 0 && <><b>{week.pitches}</b> of {s.goalWeekPitches} pitches</>}.
          {week.perDay > 0 && week.daysLeft > 0 && <span className="muted"> {week.perDay} calls a day on the {week.daysLeft} working day{week.daysLeft === 1 ? '' : 's'} left gets you there.</span>}
        </p>
      )}
      <pre className="recapText" data-testid="recap-text">{text}</pre>
      <p className="small muted" style={{ marginBottom: 0 }}>
        Counts every call you made today, in all lists{r.lists > 1 ? ` (${r.lists} lists)` : ''}. Time on calls is from dialing to tapping the result.
      </p>
    </Modal>
  );
}

/* ---------- Objection answers ------------------------------------------------------------------- */

function ObjectionsModal() {
  const stored = useApp((s) => s.objections);
  const [list, setList] = useState<Objection[]>(stored);
  const [activeId, setActiveId] = useState(stored[0]?.id || '');
  const active = list.find((t) => t.id === activeId) || null;
  const patch = (p: Partial<Objection>) => setList((l) => l.map((t) => (t.id === activeId ? { ...t, ...p } : t)));
  const add = () => {
    const t = { id: uid(), title: 'New objection', answer: '' };
    setList((l) => [...l, t]);
    setActiveId(t.id);
  };
  const remove = () => {
    const rest = list.filter((t) => t.id !== activeId);
    setList(rest);
    setActiveId(rest[0]?.id || '');
  };
  const save = async () => {
    await saveObjections(list.filter((t) => t.title.trim()));
    toast('Objection answers saved.');
    closeModal();
  };
  return (
    <Modal
      title="Objection answers"
      testId="objections-modal"
      onClose={closeModal}
      dirty={unsaved(stored, list)}
      footer={
        <>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="obj-save" onClick={() => void save()}>Save</button>
        </>
      }
    >
      <p className="muted">
        Your standard answers to what people say on calls. They show in the Pitch panel under "Objections": one click shows the answer.
        The examples are only a start: replace them with your own. {'{first name}'} and {'{company}'} are filled in.
      </p>
      <div className="row" style={{ marginBottom: 10 }}>
        <select data-testid="obj-select" value={activeId} onChange={(e) => setActiveId(e.target.value)} disabled={!list.length}>
          {list.map((t) => (<option key={t.id} value={t.id}>{t.title || 'Untitled'}</option>))}
        </select>
        <button data-testid="obj-new" onClick={add}>New objection</button>
        {active && <button className="ghost danger" data-testid="obj-delete" onClick={remove}>Delete</button>}
      </div>
      {active ? (
        <div className="form" style={{ gridTemplateColumns: '110px 1fr' }}>
          <label htmlFor="o_title">They say</label><input id="o_title" data-testid="obj-title" value={active.title} onChange={(e) => patch({ title: e.target.value })} />
          <label htmlFor="o_answer">You answer</label>
          <textarea id="o_answer" data-testid="obj-answer" rows={7} style={{ width: '100%' }} value={active.answer} onChange={(e) => patch({ answer: e.target.value })} />
        </div>
      ) : (
        <div className="empty">No objections yet. Press "New objection".</div>
      )}
    </Modal>
  );
}

/* ---------- Claude: tailoring the pitch ------------------------------------------------- */

function ClaudeModal() {
  const claude = useApp((s) => s.claude);
  const settings = useApp((s) => s.settings);
  const [key, setKey] = useState('');
  const [model, setModel] = useState<string>(claude.model);
  const [rules, setRules] = useState(settings.tailorRules);
  const [auto, setAuto] = useState(settings.tailorAuto);
  const save = async () => {
    const ok = await saveClaudeConfig({ model, ...(key.trim() ? { key: key.trim() } : {}) });
    if (!ok) return;
    await saveSettings({ ...useApp.getState().settings, tailorRules: rules, tailorAuto: auto }, true);
    toast('Claude setup saved.');
    closeModal();
  };
  return (
    <Modal
      title="Tailor the pitch with Claude"
      testId="claude-modal"
      onClose={closeModal}
      footer={
        <>
          {claude.hasKey && (
            <button className="danger left" data-testid="claude-remove" onClick={() => void saveClaudeConfig({ key: '' }).then(() => toast('The API key was removed from this computer.'))}>
              Remove the key
            </button>
          )}
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="claude-save" onClick={() => void save()}>Save</button>
        </>
      }
    >
      <div className="help">
        <p className="muted">
          Claude can rewrite your pitch for the person you are about to call, using their industry, company, job title, country and your notes.
          There are two ways to use it.
        </p>
        <h4>Without an API key</h4>
        <p>
          In the Pitch panel press <b>Copy prompt</b>, paste it into a Claude chat (claude.ai), copy the answer, and press <b>Paste result</b>.
          Nothing to set up, and it costs nothing beyond your Claude plan.
        </p>
        <h4>With an API key</h4>
        <p>
          The dialer asks Claude directly when you press <b>Tailor with Claude</b>, and can do it by itself for every lead. This needs a key from
          the Claude Console (platform.claude.com), which is billed by use and is separate from a Claude chat plan.
        </p>
        <div className="form" style={{ gridTemplateColumns: '120px 1fr' }}>
          <label htmlFor="c_key">API key</label>
          <div>
            <input
              id="c_key"
              type="password"
              data-testid="claude-key"
              style={{ width: '100%' }}
              autoComplete="off"
              placeholder={claude.hasKey ? 'A key is saved. Type a new one to replace it.' : 'sk-ant-...'}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <div className="small muted" style={{ marginTop: 3 }}>Stored on this computer, protected by Windows. It is never shown again.</div>
          </div>
          <label htmlFor="c_model">Model</label>
          <select id="c_model" data-testid="claude-model" value={model} onChange={(e) => setModel(e.target.value)}>
            {TAILOR_MODELS.map((m) => (<option key={m.id} value={m.id}>{m.label}</option>))}
          </select>
          <label>Automatic</label>
          <label className="check">
            <input type="checkbox" data-testid="claude-auto" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Tailor the pitch by itself for
            each lead as it comes up, and prepare the next one in advance
          </label>
        </div>
        <h4>Your instructions for tailoring (used both ways)</h4>
        <textarea
          data-testid="claude-rules"
          style={{ width: '100%', minHeight: 90 }}
          placeholder={'Optional. For example:\nKeep it under one minute. Never change the price or the pilot offer. Friendly but formal. Write in English.'}
          value={rules}
          onChange={(e) => setRules(e.target.value)}
        />
        <p className="small muted" style={{ marginTop: 10 }}>
          What is sent to Claude: your pitch, your instructions, and the lead's name, job title, company, industry, country and notes. Phone numbers
          and email addresses are not sent. Claude is told to use only those details and not to invent facts about the person or company. A
          tailored pitch is kept with the lead, so it is only written once unless you ask again.
        </p>
      </div>
    </Modal>
  );
}

/* ---------- Google Sheets connection --------------------------------------------------- */

const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 28);

function SheetsModal() {
  const sheet = useApp((s) => s.sheet);
  const settings = useApp((s) => s.settings);
  const [url, setUrl] = useState(sheet.url);
  const [tab, setTab] = useState(sheet.tab);
  // A key is made up here once. After it is saved it is never shown again: a new one means pasting the script again.
  const [key, setKey] = useState(() => (sheet.hasKey ? '' : randomKey()));
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{ ok: boolean; text: string } | null>(null);
  const newKey = key !== '';
  const lists = useApp((s) => s.lists);
  const activeListId = useApp((s) => s.activeListId);
  const fed = lists.find((l) => l.id === sheet.listId);
  const here = lists.find((l) => l.id === activeListId);
  const status = syncLines(sheet);

  const checkNow = async () => {
    // Check now reads with the saved connection: changes typed above are not used until they are saved.
    if (url.trim() !== sheet.url || tab.trim() !== sheet.tab) {
      setChecked({ ok: false, text: 'Press Save and test first, then Check now.' });
      return;
    }
    setChecking(true);
    setChecked(null);
    setChecked(await pullNow());
    setChecking(false);
  };

  const copyScript = async () => {
    if (!newKey) return;
    try {
      await navigator.clipboard.writeText(sheetsScript(key));
      // Remember the key now, so it matches the script that was just copied.
      await saveSheetConfig({ url: isScriptUrl(url.trim()) ? url.trim() : sheet.url, tab, key });
      toast('Script copied. Paste it into Extensions > Apps Script in your sheet.', 6000);
    } catch {
      toast('Could not copy the script.', 5000);
    }
  };
  const save = async (test: boolean) => {
    setWorking(true);
    setResult(null);
    const ok = await saveSheetConfig({ url: url.trim(), tab: tab.trim(), key: newKey ? key : undefined });
    if (ok && test) {
      try {
        setResult({ ok: true, text: await testSheet() });
      } catch (e) {
        setResult({ ok: false, text: (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': Error: /, '') });
      }
    }
    setWorking(false);
    return ok;
  };

  return (
    <Modal
      title="Connect to Google Sheets"
      testId="sheets-modal"
      onClose={closeModal}
      footer={
        <>
          <button onClick={closeModal}>Close</button>
          <button data-testid="sheets-test" disabled={working || !url.trim()} onClick={() => void save(true)}>{working ? 'Checking…' : 'Save and test'}</button>
          <button className="primary" data-testid="sheets-save" disabled={working} onClick={() => void save(false).then((ok) => ok && closeModal())}>Save</button>
        </>
      }
    >
      <div className="help">
        <p className="muted">
          The dialer reads leads from your Google Sheet and writes results back into the same rows. This is set up once, with a small script
          that lives inside your own sheet. Nothing else gets access to it.
        </p>
        <h4>1. Copy the script</h4>
        {newKey ? (
          <p>
            <button className="primary" data-testid="sheets-copy" onClick={() => void copyScript()}>Copy the script</button>{' '}
            <span className="small muted">It contains a private key made for you, so only your dialer can use it.</span>
          </p>
        ) : (
          <p>
            <span className="small">A script with your key was copied earlier and is in use.</span>{' '}
            <button data-testid="sheets-newkey" onClick={() => setKey(randomKey())}>Make a new script and key</button>
          </p>
        )}
        <h4>2. Put it in your sheet</h4>
        <ol>
          <li>Open your Google Sheet. In the menu choose <b>Extensions &gt; Apps Script</b>.</li>
          <li>Delete whatever is in the editor, paste the script (Ctrl+V), and press <b>Save</b>.</li>
          <li>Press <b>Deploy &gt; New deployment</b>. As type choose <b>Web app</b>.</li>
          <li>Set <b>Execute as: Me</b> and <b>Who has access: Anyone</b>, then press <b>Deploy</b> and allow it when Google asks.</li>
          <li>Copy the <b>Web app URL</b> it shows you.</li>
        </ol>
        <h4>3. Paste the Web app URL here</h4>
        <div className="form" style={{ gridTemplateColumns: '110px 1fr' }}>
          <label htmlFor="g_url">Web app URL</label>
          <input id="g_url" data-testid="sheets-url" placeholder="https://script.google.com/macros/s/.../exec" value={url} onChange={(e) => setUrl(e.target.value)} />
          <label htmlFor="g_tab">Tab name</label>
          <div>
            <input id="g_tab" data-testid="sheets-tab" style={{ width: '100%' }} placeholder="Leave empty for the first tab" value={tab} onChange={(e) => setTab(e.target.value)} />
          </div>
        </div>
        {result && <p className={result.ok ? '' : 'err'} data-testid="sheets-result" style={{ marginTop: 10 }}>{result.text}</p>}
        <h4>4. How to use it</h4>
        <ul>
          <li><b>Add leads &gt; Get leads from Google Sheets</b> reads the tab. New people are added and people already in the list are updated.</li>
          <li><b>Export &gt; Send results to Google Sheets</b> writes Status / comment, Next Call, Call 1 to Call 5 and Notes into each lead's row.</li>
          <li data-testid="sheets-colors">
            <b>Row colors:</b> each row is painted in the color of its result: Not Interested red, Wrong Number grey, Pitched green, Meeting Booked blue,
            Callback yellow, No Answer orange, Voicemail purple.
          </li>
          <li>
            <b>Script from before version 1.22?</b> Paste the new one: it colors the rows faster, never touches rows the dialer did not change, and
            says what went wrong when Google has a problem. Press <b>Make a new script and key</b> and <b>Copy the script</b> above, paste
            it over the old one in Apps Script and press Save. Then <b>Deploy &gt; Manage deployments &gt; Edit (the pencil) &gt; Version: New version &gt;
            Deploy</b>. The Web app URL stays the same. Back here press <b>Save and test</b>.
          </li>
        </ul>
        <label className="check" style={{ marginTop: 8 }}>
          <input
            type="checkbox"
            data-testid="sheets-auto"
            checked={settings.sheetAutoSend}
            onChange={(e) => void saveSettings({ ...useApp.getState().settings, sheetAutoSend: e.target.checked }, true)}
          />{' '}
          Send each result to the sheet by itself, right after I tap it
        </label>
        <label className="check" style={{ marginTop: 8 }}>
          Check the sheet for new and changed leads by itself:{' '}
          <select data-testid="sheets-autopull" value={settings.sheetAutoPullMin} onChange={(e) => void saveSettings({ ...useApp.getState().settings, sheetAutoPullMin: +e.target.value }, true)}>
            <option value={0}>Never</option>
            <option value={5}>Every 5 minutes</option>
            <option value={15}>Every 15 minutes</option>
            <option value={30}>Every 30 minutes</option>
            <option value={60}>Every hour</option>
          </select>{' '}
          <button data-testid="sheets-pullnow" disabled={checking || working || sheet.busy} onClick={() => void checkNow()}>{checking ? 'Checking…' : 'Check now'}</button>
        </label>
        <p className="small muted" style={{ marginTop: 4 }}>
          The automatic check adds new people and updates known ones without asking. It needs a header row in the sheet, and it waits while a
          dialog is open or a call is going on. Check now reads the sheet right away.
        </p>
        {checked && <p className={'small' + (checked.ok ? '' : ' err')} data-testid="sheets-checked" style={{ marginTop: 4 }}>{checked.text}</p>}
        {sheet.url && (
          <p className="small" data-testid="sheets-list" style={{ marginTop: 4 }}>
            {fed ? <>New people from the sheet go into the list <b>{fed.name}</b>, and only when it is open.</> : 'New people from the sheet go into the first list you get leads into.'}
            {fed && here && here.id !== fed.id && !here.practice && (
              <>
                {' '}
                <button data-testid="sheets-uselist" onClick={() => void bindSheetList(here.id)}>Use this list ({here.name}) instead</button>
              </>
            )}
          </p>
        )}
        {sheet.url && (
          <div className={'small' + (sheet.error ? ' err' : ' muted')} data-testid="sheets-status" style={{ marginTop: 8 }}>
            {status.map((line) => <div key={line}>{line}</div>)}
          </div>
        )}
        <p className="small muted" style={{ marginTop: 8 }}>
          The key is stored on this computer, protected by Windows. Anyone who has both the Web app URL and the key could read and change
          this tab, so do not share them. To cut the connection, delete the deployment in Apps Script.
        </p>
      </div>
    </Modal>
  );
}

/* ---------- Help --------------------------------------------------------------------- */

function HelpModal() {
  return (
    <Modal
      title="How to use the Auto-Next Dialer"
      testId="help-modal"
      onClose={closeModal}
      footer={
        <>
          <button className="left" data-testid="help-report" title="A small text file to send when something goes wrong. No lead details are in it." onClick={() => void saveReport()}>Save a problem report...</button>
          <button data-testid="help-updates" onClick={() => void checkUpdates()}>Check for updates</button>
          <button data-testid="help-tour" onClick={startTour}>Take the 1-minute tour</button>
          <button className="primary" onClick={closeModal}>Close</button>
        </>
      }
    >
      <div className="help">
        <h4>One-time setup on each computer</h4>
        <ol>
          <li>Install and sign in to <b>Linkus Desktop Client</b>.</li>
          <li>Windows: <b>Settings &gt; Apps &gt; Default apps</b>, search for <b>TEL</b> and pick <b>Linkus Desktop Client</b>.</li>
          <li>Press <b>Test dial</b> (in the setup banner or in Settings) and type your own mobile number. Linkus should open and call it.</li>
          <li>Not sure it works yet? Open the <b>Practice list</b> from the Help menu: invented leads, nothing is dialed and nothing counts.</li>
        </ol>
        <h4>Calling session</h4>
        <ol>
          <li>Paste your lead list, or import an Excel or CSV file.</li>
          <li>Press <b>Start</b>. The first number opens in Linkus and dials.</li>
          <li>Have the call and type notes if needed.</li>
          <li>Tap the result of the call. The status is saved and the next lead dials.</li>
          <li><b>Pause</b> stops auto-dial at any time. <b>Export</b> saves the results as Excel or CSV.</li>
        </ol>
        <h4>Keyboard shortcuts</h4>
        <ul>
          <li><kbd>1</kbd> No Answer, <kbd>2</kbd> Pitched, <kbd>3</kbd> Voicemail, <kbd>4</kbd> Not Interested, <kbd>5</kbd> Callback, <kbd>6</kbd> Wrong Number, <kbd>7</kbd> Meeting Booked</li>
          <li>While typing notes: <kbd>Alt</kbd>+number, or <kbd>Esc</kbd> to leave the notes box</li>
          <li><kbd>P</kbd> start, pause or resume. <kbd>S</kbd> skip. <kbd>R</kbd> redial. <kbd>U</kbd> undo the last status. <kbd>H</kbd> end the call. <kbd>T</kbd> show or hide the pitch. <kbd>Z</kbd> snooze. <kbd>A</kbd> agenda. <kbd>F</kbd> find a person.</li>
          <li>Shortcuts only work while this window is in front.</li>
        </ul>
        <h4>Good to know</h4>
        <ul>
          <li>Numbers are cleaned automatically: spaces, dashes and brackets are removed, 00 becomes +, and the country's dialing code is added when it is missing.</li>
          <li><b>Wrong Number</b> leads come back only with a new number: change the mobile or work number (Edit, or a new import) and the lead is Queued again. The old number stays on the do-not-call list.</li>
          <li><b>Not Interested</b> and <b>Wrong Number</b> take the lead out of the list and it is never called again. It stays in your exports, and you can see it again with the status filters &quot;Not Interested (removed)&quot; and &quot;Wrong Number (removed)&quot;. To bring it back, press Edit there and set the status to Queued.</li>
          <li>Notes: type in the notes box during a call. They are saved with the status you tap, or right away with <b>Save note</b>. The <b>Note</b> button on a row adds a note to any lead.</li>
          <li>A lead with a mobile is always called on the mobile. If it only has a work number, that is called instead.</li>
          <li>After <b>5 calls</b> without a pitch, a lead goes <b>on hold for 2 weeks</b> from the last call. It leaves the list and is not dialed, then comes back as Queued by itself. See these leads with the filter &quot;On hold&quot;. A lead marked <b>Pitched</b> or <b>Callback</b> is never put on hold or removed.</li>
          <li>The list has many columns. Use the slider under the list (or Shift + mouse wheel) to move left and right. Status, Calls and the Call, Note and Edit buttons always stay in view on the right.</li>
          <li><b>Pitched</b> asks when to follow up. The lead stays in the list as Pitched and comes to the front of the queue at that time. Choose &quot;No follow-up&quot; to just mark it. A pitched lead that does not answer a later call (No Answer or Voicemail) stays Pitched, and the app asks for a new follow-up time.</li>
          <li><b>Callback</b> is for a lead who is not fully pitched yet and asks to be called later, for example in 2 hours. It asks when to call back. When that time comes the lead goes to the front of the queue and you get a reminder, also as a Windows notification. Choose &quot;No set time&quot; to just mark the lead: then it is not called again by the dialer.</li>
          <li><b>End call</b> (key H) hangs up in Linkus by pressing its hang-up hotkey for you (Ctrl+Shift+F unless you changed it in Settings). The lead still needs a result. In Settings you can also have the app hang up by itself whenever you tap a result.</li>
          <li><b>Calling hours</b> (Settings): when on, the dialer only calls a lead while it is inside calling hours in the lead's own time, worked out from the Timezone vs Skopje column. Leads outside their hours are skipped for now and the list shows their local time. Pressing Call on a row still works after a warning.</li>
          <li><b>Pitch</b> (button at the top, or key T) opens a panel with your pitch script next to the list. Write it there or load it from a Word or text file. You can keep several pitches and switch between them. Write {'{first name}'} or {'{company}'} in the script and the app fills in the lead you are calling.</li>
          <li><b>Export &gt; CRM sheet layout</b> gives the list in the same columns as the team's Google Sheet, with Status / comment, Next Call and the dates of the last five calls in Call 1 to Call 5. &quot;Copy&quot; puts it on the clipboard to paste straight into the sheet.</li>
          <li><b>Sort and narrow the list:</b> click a column header (Timezone, Industry, Country, Company, Job Title, Name, Status, Calls) to sort, and pick a country or industry above the list to work on that group only. The dialer calls the leads you see, in the order you see them. Callbacks and follow-ups that are due are still called first.</li>
          <li><b>Google Sheets</b> (under Add leads and Export): connect the dialer to your Google Sheet once, then get leads from it and send results back into the same rows. It can also send each result by itself as you tap it.</li>
          <li><b>Tailored pitch:</b> in the Pitch panel, Claude can rewrite your pitch for the lead you are calling. Without an API key use Copy prompt and Paste result with a Claude chat. With an API key (Claude setup) press Tailor with Claude, or let it happen by itself for every lead.</li>
          <li><b>History and colleagues:</b> the call card shows every earlier call to this lead with its result and note, and the other people at the same company in your list with their results.</li>
          <li><b>Snooze</b> (key Z) puts a lead aside until a day you pick, without logging a call. It comes back as Queued by itself.</li>
          <li><b>Do-not-call list</b> (List options): numbers that are never dialed or imported, in any list. Not Interested and Wrong Number add to it by themselves.</li>
          <li><b>Email templates</b> (Email button on the call card): ready-made emails that open in your mail program with the lead's details filled in. After Pitched you can have one open by itself.</li>
          <li><b>Smart order</b> (Settings): calls first the leads most likely to pick up at this hour, learned from your own calls.</li>
          <li><b>Undo for big changes:</b> after resetting statuses, removing all leads or deleting a list, a bar at the top offers Undo.</li>
          <li><b>Meeting Booked</b> (key 7) is for a call that ends with a meeting agreed. It asks when the meeting is, counts apart from Pitched, and the dialer never calls that lead by itself.</li>
          <li><b>Agenda</b> (key A) shows every callback, follow-up and meeting that is overdue, today or tomorrow, from all your lists. <b>Find</b> (key F) finds a person in any list.</li>
          <li><b>Quick notes:</b> the buttons under the notes box add a phrase with one tap. Change them in Settings.</li>
          <li><b>Pitch by Claude:</b> &quot;Write with Claude&quot; writes a first pitch from your description. &quot;Improve with Claude&quot; rewrites it from your own results and call notes, and you choose whether to keep it. After every 30 calls with a pitch the app offers to improve it again.</li>
          <li><b>Which pitch works:</b> keep the Pitch panel open while you call. My results then shows the numbers per pitch, and a funnel from called to meeting.</li>
          <li><b>Brief me:</b> before calling someone again, Claude sums up the earlier calls in four lines, with the next step to aim for.</li>
          <li><b>Lead time:</b> when the Timezone cell is empty, the lead's local time is worked out from the country or the number.</li>
          <li><b>Easy-to-read pitch:</b> a line starting with # or a short line ending with a colon becomes a heading, lines starting with - become points, **stars** make bold, and the lead's name and company are highlighted. &quot;Bigger&quot; in the Pitch panel makes it large.</li>
          <li><b>Voicemail:</b> key <kbd>V</kbd> shows what to say after the beep (the Voicemail tab of the Pitch panel), with one button to log the call as Voicemail.</li>
          <li><b>Double dial</b> (Settings): a first No Answer calls the same number once more before it is saved.</li>
          <li><b>Claude writes more:</b> objection answers (Objections tab) and three voicemails (Voicemail tab) from your pitch, and a pitch from a document you attach under Write with Claude (PDF, Word, PowerPoint or text).</li>
          <li><b>Star a lead:</b> the ☆ at the end of a row. A starred lead is called first and shows under the Starred filter.</li>
          <li><b>Columns:</b> the Columns button above the list hides columns you do not need. Nothing is deleted: Show all columns brings them back.</li>
          <li><b>The voicemail for this lead:</b> with several voicemails under headings, the Voicemail tab shows the first on the first call, then the second, then the last.</li>
          <li><b>One document for everything:</b> Write with Claude takes a document for objection answers and voicemails too, and "Write everything in one go" writes the pitch, the answers and the voicemails together.</li>
          <li><b>Remembered columns:</b> match the columns of a sheet once, and the next sheet with the same headers is matched the same way.</li>
          <li><b>All keys:</b> press <kbd>?</kbd> for the shortcut card.</li>
          <li><b>The top bar:</b> Add leads holds Paste a list, Import a file, Google Sheets and Add one by hand. Export holds the file exports and Send results to Google Sheets. Help holds this page, the shortcuts, the tour and Simple view.</li>
          <li><b>Why people say no:</b> Not Interested asks for the reason in one click (keys 1 to 5, 6 to write your own, Enter for none; Esc in your own reason clears it). My results counts them. Settings switches the question off.</li>
          <li><b>Plan my day</b> (next to My results): which countries to call when today, in your time, with the hour each picks up best.</li>
          <li><b>When people pick up:</b> a chart in My results, countries down and hours across.</li>
          <li><b>Several leads at once:</b> tick the boxes in the first column, then star, re-queue, move to another list or delete them together. The box in the header ticks all the leads shown.</li>
          <li><b>Starred reminder:</b> the Agenda lists starred leads you have not called for 7 days (Settings changes the number).</li>
          <li><b>Move and size columns:</b> drag a column title onto another to move it, drag its right edge to change the width. Columns &gt; Show all columns, standard layout puts everything back.</li>
          <li><b>Coach me on this week</b> (in My results): Claude names three things to change, from your numbers and notes.</li>
          <li><b>Copy of the backup:</b> Settings &gt; Backup &gt; Also copy to a folder of mine, for example in OneDrive.</li>
          <li><b>Another time of day</b> (Settings, under Call again): a lead that did not answer is tried again at least 3 hours later, in the other half of its day, and not at the end of the list.</li>
          <li><b>Lower rows</b> (Settings, under Look): one line per lead, so more fit on the screen.</li>
          <li><b>Dark colours:</b> Settings &gt; Look &gt; Colours.</li>
          <li><b>Objections:</b> in the Pitch panel, the Objections tab shows your standard answers. Edit them under List options.</li>
          <li><b>Local time warning:</b> the call card warns when it is early, lunch time, late or the weekend for the lead.</li>
          <li><b>Mobiles first:</b> leads with a mobile are called before leads that only have a work number, and anyone with a mobile who was never called goes before the retries. Settings &gt; Calling rules can switch this off. When a mobile turns out to be a Wrong Number and the lead has a work number, the lead stays and the work number is called.</li>
          <li><b>Work number:</b> for a lead with both numbers, "Call this number" on the call card switches to the work number. Settings can do this by itself after two unanswered calls on the mobile.</li>
          <li><b>Daily goal and recap</b> (under the counters): set your own goal in Settings, and press Today's recap for your numbers, ready to copy.</li>
          <li><b>Calendar</b> (Settings): a follow-up, callback or meeting can also open as an appointment in Google Calendar or Outlook.</li>
          <li><b>Import check:</b> before an import is added, the dialer shows how many are new, duplicates, without a number or with a number that looks wrong.</li>
          <li><b>Simple view</b> (button at the top): hides the extra tools and leaves the list, the call card, notes and results. <b>Full view</b> brings everything back. Nothing is turned off.</li>
          <li><b>Text size and high contrast</b> (Settings &gt; Look): make everything bigger, or the colours stronger.</li>
          <li><b>My results</b> (under the counters): your own calls, conversations and pitches per day for the last 7, 14 or 30 days, your best hours and countries.</li>
          <li><b>Warm leads:</b> a lead you spoke to before, had a long call with, or whose notes sound promising gets a <b>Warm</b> mark with the reason. Tick &quot;Warm first&quot; above the list to call them first.</li>
          <li><b>Note tags:</b> your quick-note phrases work as tags. Pick one above the list to see, and call, only the leads noted with it.</li>
          <li><b>Old leads</b> (List options &gt; Clean up old leads): leads nobody touched for 30, 60 or 90 days can go back in the queue with a fresh call count, or move to the Archive list with their history.</li>
          <li><b>Dictate</b> (notes box): opens Windows voice typing so you can speak your note. The same as pressing the Windows key with H.</li>
          <li><b>Tidy with Claude</b> (notes box): rewrites rough or dictated notes as two short lines and a next step. <b>Email from notes</b> on the call card drafts a follow-up email from your notes; you read it, then it opens in your mail program. Both need the Claude API key.</li>
          <li><b>Updates</b> install by themselves when you close the app. Your version shows next to the app's name at the top: click it to check for a newer one. An &quot;Older version&quot; mark and a bar at the top appear when there is one.</li>
          <li><b>Problem report</b> (here and in Settings): saves a small text file with the version, settings and recent errors to send when something goes wrong. It contains no leads, numbers, notes or keys.</li>
          <li>No Answer and Voicemail leads go to the end of the list for another try, up to the number of calls set in Settings.</li>
          <li>The dialer cannot see when a call ends in Linkus, so your status tap moves the list forward. The call timer is the time since dialing, not exact talk time.</li>
          <li>Undo brings back the previous call and pauses auto-dial. The next number may already be ringing in Linkus: hang that up.</li>
          <li>Your lists are saved on this computer. Use Export to share results, and Settings &gt; Backup to copy everything to another computer.</li>
          <li>Importing again updates leads that are already in the list. The same person is recognised by name with company and country, then by email, mobile and work number, so a changed phone number in the CRM reaches the list. Timezone, industry, country, company, job title, name, numbers and email are refreshed and new notes are added. Their status and call count are not touched.</li>
          <li>An exported file can be imported back in later. Statuses, calls and notes come with it.</li>
        </ul>
      </div>
    </Modal>
  );
}

export function Modals() {
  const modal = useApp((s) => s.modal);
  useApp((s) => s.v);
  if (!modal) return null;
  if (modal.type === 'import') return <ImportModal sourceName={modal.sourceName} rows={modal.rows} fromSheet={modal.fromSheet} />;
  if (modal.type === 'edit') return <EditLeadModal leadId={modal.leadId} />;
  if (modal.type === 'callback') return <CallbackModal status={modal.status} keeps={modal.keeps} />;
  if (modal.type === 'settings') return <SettingsModal />;
  if (modal.type === 'sheets') return <SheetsModal />;
  if (modal.type === 'claude') return <ClaudeModal />;
  if (modal.type === 'snooze') return <SnoozeModal leadId={modal.leadId} />;
  if (modal.type === 'dnc') return <DncModal />;
  if (modal.type === 'emails') return <EmailTemplatesModal />;
  if (modal.type === 'agenda') return <AgendaModal />;
  if (modal.type === 'search') return <SearchModal />;
  if (modal.type === 'recap') return <RecapModal />;
  if (modal.type === 'objections') return <ObjectionsModal />;
  if (modal.type === 'results') return <ResultsModal />;
  if (modal.type === 'stale') return <StaleModal />;
  if (modal.type === 'emailDraft') return <EmailDraftModal leadId={modal.leadId} subject={modal.subject} body={modal.body} />;
  if (modal.type === 'writePitch') return <ClaudeWriteModal kind="pitch" />;
  if (modal.type === 'claudeWrite') return <ClaudeWriteModal kind={modal.kind} />;
  if (modal.type === 'keys') return <KeysModal />;
  if (modal.type === 'reason') return <ReasonModal status={modal.status} />;
  if (modal.type === 'plan') return <PlanModal />;
  if (modal.type === 'pipeline') return <PipelineModal />;
  if (modal.type === 'coach') return <CoachModal />;
  if (modal.type === 'improvePitch') return <ImprovePitchModal scriptId={modal.scriptId} />;
  return <HelpModal />;
}
