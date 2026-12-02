import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { COUNTRY_NAMES } from '../../../shared/countries';
import { fmtDur, parseTime } from '../../../shared/format';
import { parseHotkey } from '../../../shared/hotkey';
import { FIELDS, guessMapping, parseDelimited, type FieldKey } from '../../../shared/importer';
import { bestHours, type EmailTemplate } from '../../../shared/extras';
import { uid } from '../../../shared/types';
import { TAILOR_MODELS } from '../../../shared/tailor';
import { sheetsScript } from '../../../shared/sheetsScript';
import { isScriptUrl } from '../../../shared/sheetsync';
import { STATUSES } from '../../../shared/statuses';
import type { Settings, StatusKey } from '../../../shared/types';
import {
  backup, changeDataFolder, closeModal, deleteLead, engine, importRows, previewNumber, restore, saveLead, saveSettings,
  dncAddNumber, dncRemove, emailLead, pullNow, saveClaudeConfig, saveEmailTemplates, saveSheetConfig, snoozeLead, tagCallback, testDial,
  testSheet, toast, useApp,
} from '../store';

/* ---------- Building blocks ---------------------------------------------------- */

export function Modal({ title, size, onClose, footer, children, testId }: {
  title: string; size?: 'narrow' | 'wide'; onClose: () => void; footer: ReactNode; children: ReactNode; testId?: string;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  // Put the cursor in the first field as soon as the dialog opens. This must not be delayed with a timer:
  // a late timer would pull the cursor out of whatever field is being typed in by then.
  useEffect(() => {
    const first = bodyRef.current?.querySelector<HTMLElement>('[data-autofocus], textarea, input, select');
    first?.focus();
    if (first instanceof HTMLInputElement && first.type === 'text') first.select();
  }, []);
  return (
    <div className="modalBack" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal ' + (size || '')} role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
        <header>
          <h3>{title}</h3>
          <button className="ghost" aria-label="Close" onClick={onClose}>✕</button>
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
  useEffect(() => setValue(ask?.defaultValue || ''), [ask]);
  useEffect(() => {
    if (!ask) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') ask.resolve(null);
      else if (e.key === 'Enter' && ask.kind === 'confirm') { e.preventDefault(); ask.resolve(''); }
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
          <button data-testid="ask-cancel" onClick={() => ask.resolve(null)}>{ask.cancelLabel || 'Cancel'}</button>
          <button className={ask.danger ? 'danger' : 'primary'} data-testid="ask-ok" onClick={ok}>{ask.confirmLabel || 'OK'}</button>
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

function ImportModal({ sourceName, rows: fileRows }: { sourceName?: string; rows?: string[][] }) {
  const defaultSkip = useApp((s) => s.settings.skipDuplicates);
  const [text, setText] = useState('');
  const [hasHeader, setHasHeader] = useState(false);
  const [map, setMap] = useState<FieldKey[]>([]);
  const [skipDup, setSkipDup] = useState(defaultSkip);

  const parsed = useMemo(() => fileRows || parseDelimited(text), [fileRows, text]);
  // Guess the columns again whenever the rows change. Manual choices are kept until then.
  useEffect(() => {
    const g = guessMapping(parsed);
    setMap(g.map);
    setHasHeader(g.hasHeader);
  }, [parsed]);

  const ncol = parsed.reduce((m, r) => Math.max(m, r.length), 0);
  const mapping = Array.from({ length: ncol }, (_, i) => map[i] || 'ignore');
  const data = hasHeader ? parsed.slice(1) : parsed;
  const noMobile = !mapping.includes('mobile') && !mapping.includes('work') && !mapping.includes('dialed');
  const doImport = () => {
    void importRows(parsed, mapping, hasHeader, skipDup).then((ok) => ok && closeModal());
  };

  return (
    <Modal
      title={sourceName ? 'Import ' + sourceName : 'Paste a list'}
      size="wide"
      testId="import-modal"
      onClose={closeModal}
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
  const followUp = status === 'Pitched' || !!keeps;
  // A callback is usually soon ("call me back in two hours"). A follow-up after a pitch is usually days away.
  const [when, setWhen] = useState(() => {
    const d = new Date();
    if (status === 'Pitched' || keeps) {
      d.setDate(d.getDate() + 1);
      d.setHours(10, 0, 0, 0);
    } else {
      d.setTime(d.getTime() + 2 * 3600_000);
      d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
    }
    return { date: dateValue(d), time: timeValue(d) };
  });
  if (!lead) return null;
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
  const canEmail = followUp && !keeps && !!lead?.email && templates.length > 0;
  // The follow-up email opens after the result is saved, so the call is logged first.
  const finish = (at: number | null) => {
    const id = lead?.id || '';
    tagCallback(status, at);
    if (canEmail && emailAfter && id) void emailLead(id, emailAfter);
  };
  const save = () => stamp != null && finish(stamp);
  return (
    <Modal
      title={
        keeps
          ? `${status}. Follow up with ${lead.name || lead.number} again when?`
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
            {followUp ? 'No follow-up' : 'No set time'}
          </button>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="cb-save" disabled={stamp == null} onClick={save}>{followUp ? 'Save follow-up' : 'Save callback'}</button>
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
      {keeps && <p className="small" style={{ marginTop: 10 }}>The lead stays <b>{keeps}</b>. The call is logged as {status}.</p>}
      {lead.timezone && <p className="small muted" style={{ marginTop: 10 }}>This lead's timezone vs Skopje: <b>{lead.timezone}</b></p>}
      <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}>
        When the time comes the lead moves to the front of the queue and you get a reminder. The call is not marked until you save or
        choose "{followUp ? 'No follow-up' : 'No set time'}".
      </p>
    </Modal>
  );
}

/* ---------- Edit lead ------------------------------------------------------------- */

function EditLeadModal({ leadId }: { leadId: string }) {
  const lead = engine.leads.find((l) => l.id === leadId);
  const [f, setF] = useState(() => ({
    name: lead?.name || '', company: lead?.company || '', title: lead?.title || '', country: lead?.country || '',
    timezone: lead?.timezone || '', industry: lead?.industry || '',
    mobileRaw: lead?.mobileRaw || '', workRaw: lead?.workRaw || '', email: lead?.email || '', linkedin: lead?.linkedin || '',
    cbDate: lead?.callbackAt ? dateValue(new Date(lead.callbackAt)) : '', cbTime: lead?.callbackAt ? timeValue(new Date(lead.callbackAt)) : '', notes: lead?.notes || '', status: (lead?.status || 'Queued') as StatusKey, pendingRetry: !!lead?.pendingRetry,
  }));
  if (!lead) return null;
  const calling = lead.status === 'Calling';
  const clean = previewNumber(f.mobileRaw, f.workRaw, f.country);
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
            {clean.number ? `Will dial ${clean.number}${clean.source === 'work' ? ' (work number, no mobile)' : ''}${clean.warning ? '. ' + clean.warning : ''}` : clean.warning}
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
          <label className="check small">
            <input type="checkbox" checked={f.pendingRetry} onChange={(e) => setF((p) => ({ ...p, pendingRetry: e.target.checked }))} /> Retry queued
          </label>
        </div>
        {(f.status === 'Callback' || f.status === 'Pitched' || (calling && (lead.prevStatus === 'Callback' || lead.prevStatus === 'Pitched'))) && (
          <>
            <label htmlFor="e_cbdate">{(calling ? lead.prevStatus : f.status) === 'Pitched' ? 'Follow up at' : 'Call back at'}</label>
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

function SettingsModal() {
  const current = useApp((s) => s.settings);
  const boot = useApp((s) => s.boot);
  const [st, setSt] = useState<Settings>(current);
  const up = (patch: Partial<Settings>) => setSt((p) => ({ ...p, ...patch }));
  const pickup = useApp((s) => s.pickup);
  const totalCalls = Object.values(pickup).reduce((n, c) => n + c.calls, 0);
  // An example from the rep's own data: the country of the lead on the call, or the next one.
  const topCountry = (engine.current || engine.pickNext())?.country || '';
  const topHours = topCountry ? bestHours(pickup, topCountry).map((h) => `${String(h.hour).padStart(2, '0')}:00 (${Math.round(h.rate * 100)}% picked up)`).join(', ') : '';
  const save = async () => {
    await saveSettings({ ...st, setupDismissed: useApp.getState().settings.setupDismissed });
    closeModal();
  };
  return (
    <Modal
      title="Settings"
      testId="settings-modal"
      onClose={closeModal}
      footer={
        <>
          <span className="muted small left">Version {boot?.appVersion}</span>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid="settings-save" onClick={() => void save()}>Save</button>
        </>
      }
    >
      <div className="form">
        <h4>Calling</h4>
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
            Uses the "Timezone vs Skopje" column: +1 means the lead is one hour ahead of you, -6 six hours behind. An empty cell
            means the same time as you. Leads outside their hours are skipped and come back when their hours open. Callbacks and
            follow-ups you scheduled are always called at the agreed time.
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
        <label htmlFor="s_delay">Pause before next dial</label>
        <div>
          <select id="s_delay" data-testid="set-delay" value={st.dialDelaySec} onChange={(e) => up({ dialDelaySec: +e.target.value })}>
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>{n ? `${n} second${n > 1 ? 's' : ''}` : 'None, dial at once'}</option>
            ))}
          </select>
          <div className="small muted" style={{ marginTop: 3 }}>A short pause gives you time to cancel (press P) before the next number dials.</div>
        </div>
        <label htmlFor="s_country">Default country</label>
        <div>
          <input id="s_country" data-testid="set-country" list="settingsCountries" style={{ width: '100%' }} placeholder="e.g. North Macedonia" value={st.defaultCountry} onChange={(e) => up({ defaultCountry: e.target.value })} />
          <datalist id="settingsCountries">{COUNTRY_NAMES.map((c) => (<option key={c} value={c} />))}</datalist>
          <div className="small muted" style={{ marginTop: 3 }}>Used to add the dialing code when a lead has no country and its number has no + code.</div>
        </div>

        <h4>This computer</h4>
        <label htmlFor="s_rep">Your name</label>
        <div>
          <input id="s_rep" data-testid="set-rep" style={{ width: '100%' }} placeholder="Optional" value={st.repName} onChange={(e) => up({ repName: e.target.value })} />
          <div className="small muted" style={{ marginTop: 3 }}>Saved with each call, for the call log export.</div>
        </div>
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
          <div className="small muted" style={{ marginTop: 3 }}>The app also keeps one automatic backup per day (last 7 days) in the data folder.</div>
        </div>
        <label>Updates</label>
        <div className="row">
          <button onClick={() => void window.api.checkForUpdates()}>Check for updates</button>
          <span className="small muted">Updates download in the background and install when you close the app.</span>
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
  const newKey = key !== '';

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
          <li><b>Sheet &gt; Get leads from Google Sheets</b> reads the tab. New people are added and people already in the list are updated.</li>
          <li><b>Sheet &gt; Send results to Google Sheets</b> writes Status / comment, Next Call, Call 1 to Call 5 and Notes into each lead's row.</li>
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
          <button data-testid="sheets-pullnow" onClick={() => void pullNow()}>Check now</button>
        </label>
        <p className="small muted" style={{ marginTop: 4 }}>
          The automatic check adds new people and updates known ones without asking. It needs a header row in the sheet, and it waits while a
          dialog is open.
        </p>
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
    <Modal title="How to use the Auto-Next Dialer" testId="help-modal" onClose={closeModal} footer={<button className="primary" onClick={closeModal}>Close</button>}>
      <div className="help">
        <h4>One-time setup on each computer</h4>
        <ol>
          <li>Install and sign in to <b>Linkus Desktop Client</b>.</li>
          <li>Windows: <b>Settings &gt; Apps &gt; Default apps</b>, search for <b>TEL</b> and pick <b>Linkus Desktop Client</b>.</li>
          <li>Press <b>Test dial</b> (in the setup banner or in Settings) and type your own mobile number. Linkus should open and call it.</li>
          <li>Not sure it works yet? Turn on <b>Test mode</b> in Settings to practice without dialing.</li>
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
          <li><kbd>1</kbd> No Answer, <kbd>2</kbd> Pitched, <kbd>3</kbd> Voicemail, <kbd>4</kbd> Not Interested, <kbd>5</kbd> Callback, <kbd>6</kbd> Wrong Number</li>
          <li>While typing notes: <kbd>Alt</kbd>+number, or <kbd>Esc</kbd> to leave the notes box</li>
          <li><kbd>P</kbd> start, pause or resume. <kbd>S</kbd> skip. <kbd>R</kbd> redial. <kbd>U</kbd> undo the last status. <kbd>H</kbd> end the call. <kbd>T</kbd> show or hide the pitch.</li>
          <li>Shortcuts only work while this window is in front.</li>
        </ul>
        <h4>Good to know</h4>
        <ul>
          <li>Numbers are cleaned automatically: spaces, dashes and brackets are removed, 00 becomes +, and the country's dialing code is added when it is missing.</li>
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
          <li><b>Google Sheets</b> (Sheet button): connect the dialer to your Google Sheet once, then get leads from it and send results back into the same rows. It can also send each result by itself as you tap it.</li>
          <li><b>Tailored pitch:</b> in the Pitch panel, Claude can rewrite your pitch for the lead you are calling. Without an API key use Copy prompt and Paste result with a Claude chat. With an API key (Claude setup) press Tailor with Claude, or let it happen by itself for every lead.</li>
          <li><b>History and colleagues:</b> the call card shows every earlier call to this lead with its result and note, and the other people at the same company in your list with their results.</li>
          <li><b>Snooze</b> (key Z) puts a lead aside until a day you pick, without logging a call. It comes back as Queued by itself.</li>
          <li><b>Do-not-call list</b> (List options): numbers that are never dialed or imported, in any list. Not Interested and Wrong Number add to it by themselves.</li>
          <li><b>Email templates</b> (Email button on the call card): ready-made emails that open in your mail program with the lead's details filled in. After Pitched you can have one open by itself.</li>
          <li><b>Smart order</b> (Settings): calls first the leads most likely to pick up at this hour, learned from your own calls.</li>
          <li><b>Undo for big changes:</b> after resetting statuses, removing all leads or deleting a list, a bar at the top offers Undo.</li>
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
  if (modal.type === 'import') return <ImportModal sourceName={modal.sourceName} rows={modal.rows} />;
  if (modal.type === 'edit') return <EditLeadModal leadId={modal.leadId} />;
  if (modal.type === 'callback') return <CallbackModal status={modal.status} keeps={modal.keeps} />;
  if (modal.type === 'settings') return <SettingsModal />;
  if (modal.type === 'sheets') return <SheetsModal />;
  if (modal.type === 'claude') return <ClaudeModal />;
  if (modal.type === 'snooze') return <SnoozeModal leadId={modal.leadId} />;
  if (modal.type === 'dnc') return <DncModal />;
  if (modal.type === 'emails') return <EmailTemplatesModal />;
  return <HelpModal />;
}
