import { useEffect, useMemo, useRef, useState } from 'react';
import { streak, streakText } from '../../../shared/streaks';
import { weekProgress } from '../../../shared/pipeline';
import { fmtDur, ordinal } from '../../../shared/format';
import { bestHours, colleagues, leadHistory } from '../../../shared/extras';
import { fmtStamp } from '../../../shared/exporter';
import { leadTime, offsetText, zoneOf } from '../../../shared/hours';
import { outsideHoursText } from '../../../shared/session';
import { retryWaitText } from '../../../shared/retry';
import { dialsWorkNumber, hasBothNumbers } from '../../../shared/phone';
import { dayRecap, dayStart, timeAdvice } from '../../../shared/daily';
import { listStats, sessionRate } from '../../../shared/stats';
import { activeStatuses, isCallbackDue, isDone, statusDef, statusLabel, statusToken } from '../../../shared/statuses';
import { isEmail, linkedinUrl } from '../../../shared/pitch';
import { describeView } from '../../../shared/view';
import type { Lead } from '../../../shared/types';
import { briefFor, dictate, draftEmailFor, tidyNotes, warmNow, addQuickNote, useWorkNumber as switchNumber, copyNumber, emailLead, endCall, engine, exportList, isOnDnc, mobileMarkedWrong, openLink, openModal, openSnooze, setView, redial, saveCallNote, skip, startOrPause, stop, tag, undo, useApp } from '../store';

/** Re-render every `ms` while mounted. */
function useTick(ms: number): void {
  const [, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

function Timer({ since }: { since: number }) {
  useTick(1000);
  return (
    <span className="timer" data-testid="call-timer" title="Time since dialing. The app cannot see when the call ends in Linkus.">
      {fmtDur((Date.now() - since) / 1000)}
    </span>
  );
}

/** When people in this lead's country pick up most, from the rep's own calls. Nothing until there are enough calls. */
function BestTime({ country }: { country: string }) {
  const pickup = useApp((s) => s.pickup);
  const best = country ? bestHours(pickup, country) : [];
  if (!best.length) return null;
  const hour = new Date().getHours();
  const hours = best.map((h) => `${String(h.hour).padStart(2, '0')}:00`).join(', ');
  return (
    <div className="small muted adv" data-testid="best-time">
      {best.some((h) => h.hour === hour) ? `Good time: people in ${country} pick up most around now.` : `People in ${country} pick up most around ${hours} (from your own calls).`}
    </div>
  );
}

/** Three lines from Claude before calling someone again: what happened, what they care about, how to open. */
function Brief({ lead }: { lead: Lead }) {
  const brief = useApp((s) => s.briefs[lead.id]);
  // Only for someone with a past: there is nothing to brief on before a first call without notes.
  if (!(lead.attempts || 0) && !lead.notes.trim()) return null;
  return (
    <div className="brief adv" data-testid="brief">
      {brief?.text && (
        <div className="briefText" data-testid="brief-text">
          {brief.text.split('\n').map((line, i) => {
            const m = /^([^:]{3,20}):\s*(.*)$/.exec(line);
            return <div key={i}>{m ? (<><b>{m[1]}:</b> {m[2]}</>) : line}</div>;
          })}
        </div>
      )}
      <button className="small" data-testid="btn-brief" disabled={!!brief?.busy} title="Claude reads the earlier calls and notes and tells you in four lines where you left off" onClick={() => void briefFor(lead.id)}>
        {brief?.busy ? 'Reading the history…' : brief?.text ? 'Brief me again' : 'Brief me before this call'}
      </button>
    </div>
  );
}

function CurrentCard() {
  const { state, leads } = engine;
  const templates = useApp((s) => s.emailTemplates);
  const assist = useApp((s) => s.assist);
  const view = useApp((s) => s.view);
  const l = engine.current;

  if (!l) {
    const next = engine.pickNext();
    const done = leads.filter((x) => isDone(x)).length;
    if (!leads.length) {
      return (
        <div className="card current" data-testid="current-card" data-state="empty" aria-live="polite">
          <div className="idle">
            <div className="big">No leads yet</div>
            <div className="muted">Paste a list from Excel or Google Sheets, import a file, or add leads one at a time.</div>
          </div>
        </div>
      );
    }
    const hours = next ? { count: 0, opensAt: null } : engine.waitingForHours();
    if (!next && hours.count) {
      return (
        <div className="card current" data-testid="current-card" data-state="hours" aria-live="polite">
          <div className="idle">
            <div className="big">Outside calling hours</div>
            <div className="muted" data-testid="hours-text">{outsideHoursText(hours)}</div>
            <div className="muted small" style={{ marginTop: 6 }}>
              {done} of {leads.length} done. You can still press Call on a row, or change the hours in Settings.
            </div>
          </div>
        </div>
      );
    }
    const later = next ? { count: 0, readyAt: null } : engine.waitingForRetry();
    if (!next && later.count) {
      return (
        <div className="card current" data-testid="current-card" data-state="retry-wait" aria-live="polite">
          <div className="idle">
            <div className="big">Waiting for another time of day</div>
            <div className="muted" data-testid="retry-text">{retryWaitText(later)}</div>
            <div className="muted small" style={{ marginTop: 6 }}>
              {done} of {leads.length} done. You can still press Call on a row, or switch this off in Settings under Call again.
            </div>
          </div>
        </div>
      );
    }
    const outside = next ? 0 : engine.waitingOutsideSelection();
    if (!next && outside) {
      return (
        <div className="card current" data-testid="current-card" data-state="selection-done" aria-live="polite">
          <div className="idle">
            <div className="big">Selection done</div>
            <div className="muted">
              Every lead in {describeView(view) || 'this selection'} has been called. {outside} lead{outside === 1 ? '' : 's'} outside it{' '}
              {outside === 1 ? 'is' : 'are'} still to call.
            </div>
            <div style={{ marginTop: 12 }}>
              <button data-testid="clear-view" onClick={() => setView({ country: '', industry: '', tag: '' })}>Show all leads</button>
            </div>
          </div>
        </div>
      );
    }
    if (!next) {
      return (
        <div className="card current" data-testid="current-card" data-state="complete" aria-live="polite">
          <div className="idle">
            <div className="big">List complete</div>
            <div className="muted">All {leads.length} leads have a status. Export the results, or re-queue leads from List options.</div>
            <div style={{ marginTop: 12, display: 'flex', gap: 8, justifyContent: 'center' }}>
              <button onClick={() => void exportList('xlsx')}>Export Excel</button>
              <button onClick={() => void exportList('csv')}>Export CSV</button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="card current" data-testid="current-card" data-state={state.running && state.paused ? 'paused' : 'ready'} aria-live="polite">
        <div className="idle">
          <div className="big">{state.running && state.paused ? 'Paused' : 'Ready to call'}</div>
          <div className="muted">
            Next up: <b data-testid="next-up">{next.name || next.number}</b>
            {next.company ? ' at ' + next.company : ''}
            {isCallbackDue(next) ? (next.status === 'Pitched' ? ' (follow-up due)' : ' (callback due)') : next.pendingRetry ? ` (${ordinal((next.attempts || 0) + 1)} attempt)` : ''}
          </div>
          {timeAdvice(next) && !isCallbackDue(next) && <div className="timeWarn" data-testid="time-warn">{timeAdvice(next)}</div>}
          <BestTime country={next.country} />
          <Brief lead={next} />
          <div className="muted small" style={{ marginTop: 6 }}>
            {done} of {leads.length} done. Press <b>{state.running ? 'Resume' : 'Start'}</b> or <kbd>P</kbd>.
          </div>
        </div>
      </div>
    );
  }

  const sub = [l.title, l.company].filter(Boolean).join(' at ');
  const history = leadHistory(l, engine.records);
  const peers = colleagues(l, leads);
  const counting = state.countdown != null;
  const advice = timeAdvice(l);
  const zone = zoneOf(l);
  const warm = warmNow().get(l.id);
  const both = hasBothNumbers(l);
  const viaWork = dialsWorkNumber(l);
  // The lead moved to its work number because the mobile was a wrong number.
  const wrongMobile = both && viaWork && mobileMarkedWrong(l.id);
  // Calls in this round that were not answered, all of them on the number now dialed.
  const unanswered = !viaWork && both && (l.prevStatus === 'No Answer' || l.prevStatus === 'Voicemail') ? l.attempts || 0 : 0;
  return (
    <div className="card current" data-testid="current-card" data-state={counting ? 'countdown' : 'calling'} aria-live="polite">
      <div className="state">
        {counting ? (
          <span>
            <span className="muted">Dialing in</span> <span className="countdown" data-testid="countdown">{state.countdown}</span>
          </span>
        ) : (
          <>
            <span>
              <span className="pulse" />
              <b style={{ color: 'var(--call)' }}>Calling</b>{' '}
              <span className="attemptTag" data-testid="attempt">{ordinal((l.attempts || 0) + 1)} attempt</span>
              {l.callbackAt != null && statusDef(l.prevStatus || '')?.schedules && (
                <span className="tag cbTag" data-testid="cb-tag">
                  {l.prevStatus === 'Pitched' ? 'Scheduled follow-up' : l.prevStatus === 'Meeting Booked' ? 'Meeting booked' : 'Scheduled callback'}
                </span>
              )}
            </span>
            <Timer since={state.callStartedAt} />
          </>
        )}
      </div>
      <h2 data-testid="current-name">{l.name || 'Unnamed lead'}</h2>
      <div className="sub">{sub || ' '}</div>
      {(l.country || l.industry || zone.from !== 'none') && (
        <div className="facts">
          {l.country && <span>{l.country}</span>}
          {l.industry && <span data-testid="current-industry">{l.industry}</span>}
          {zone.from === 'written' && <span data-testid="current-tz">{leadTime(l)} there now <i>({l.timezone} vs Skopje)</i></span>}
          {zone.from === 'auto' && (
            <span data-testid="current-tz">
              {zone.approx ? 'about ' : ''}{leadTime(l)} there now <i>({offsetText(zone.minutes || 0)}h, worked out from the {l.country ? 'country' : 'number'}{zone.approx ? ': it has several time zones' : ''})</i>
            </span>
          )}
        </div>
      )}
      {advice && <div className="timeWarn" data-testid="time-warn">{advice}</div>}
      <dl>
        <dt>{viaWork ? 'Work number' : 'Mobile'}</dt>
        <dd>
          <span className="number" data-testid="current-number">{l.number || 'none'}</span>{' '}
          <button className="ghost small" title="Copy number" onClick={() => void copyNumber()}>Copy</button>
          {l.numberWarning && <span className="warn">{l.numberWarning}</span>}
        </dd>
        {both && !viaWork && (
          <>
            <dt>Work number</dt>
            <dd>
              <span className="muted">{l.workRaw}</span>{' '}
              <button className={unanswered >= 2 ? 'small primary' : 'ghost small'} data-testid="use-work" title="Dial the work number instead of the mobile" onClick={() => void switchNumber(l.id, true)}>Call this number</button>
              {unanswered >= 2 && <span className="warn" data-testid="work-hint">The mobile was not answered {unanswered} times.</span>}
            </dd>
          </>
        )}
        {both && viaWork && (
          <>
            <dt>Mobile</dt>
            <dd>
              <span className={'muted' + (wrongMobile ? ' struck' : '')}>{l.mobileRaw}</span>{' '}
              {wrongMobile && <span className="warn" data-testid="mobile-wrong">(marked wrong)</span>}{' '}
              <button className="ghost small" data-testid="use-mobile" title={wrongMobile ? 'This mobile was marked as a wrong number. You are asked before it is dialed.' : 'Go back to dialing the mobile'} onClick={() => void switchNumber(l.id, false)}>Call this number</button>
            </dd>
          </>
        )}
        {l.email && (
          <><dt>Email</dt><dd data-testid="current-email">
            {isEmail(l.email)
              ? <button className="linkBtn" title="Write an email to this lead" onClick={() => void openLink('email', l.email)}>{l.email}</button>
              : <span title="This is not a plain email address, so no email can be opened. Fix it with Edit.">{l.email}</span>}
          </dd></>
        )}
        {linkedinUrl(l.linkedin) && (<><dt>LinkedIn</dt><dd><button className="linkBtn" data-testid="current-linkedin" title={linkedinUrl(l.linkedin)} onClick={() => void openLink('linkedin', l.linkedin)}>Open profile</button></dd></>)}
        {l.notes && (<><dt>Earlier notes</dt><dd className="small">{l.notes}</dd></>)}
        {warm && (<><dt>Warm lead</dt><dd className="small" data-testid="warm-why"><span className="pill warm">Warm</span> {warm.reasons.join('. ')}.</dd></>)}
      </dl>
      <Brief lead={l} />
      {isOnDnc(l.number) && <div className="dncWarn" data-testid="dnc-warn">This number is on the do-not-call list.</div>}
      {isEmail(l.email) && (
        <div className="emailRow adv">
          {templates.map((t) => (
            <button key={t.id} data-testid="email-template" title={`Open an email to ${l.email} from this template`} onClick={() => void emailLead(l.id, t.id)}>Email: {t.name}</button>
          ))}
          <button data-testid="email-claude" disabled={assist !== ''} title="Claude drafts a follow-up email from your notes about this lead. You read it before it opens in your mail program." onClick={() => void draftEmailFor(l.id, templates[0]?.id)}>
            {assist === 'email' ? 'Writing…' : 'Email from notes'}
          </button>
          <button className="ghost" data-testid="email-templates" onClick={() => openModal({ type: 'emails' })}>{templates.length ? 'Edit templates' : 'Set up email templates'}</button>
        </div>
      )}
      {history.length > 0 && (
        <div className="cardBlock" data-testid="history">
          <div className="blockTitle">Earlier calls ({history.length})</div>
          <ul>
            {history.slice(0, 8).map((h, i) => (
              <li key={i}>
                <span className="when">{fmtStamp(h.at)}</span> <span className={'pill ' + statusToken(h.status)}>{h.status}</span>
                {h.durationSec > 0 && <span className="muted"> {fmtDur(h.durationSec)}</span>}
                {h.note && <span> {h.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {peers.length > 0 && (
        <div className="cardBlock" data-testid="colleagues">
          <div className="blockTitle">Also at {l.company} ({peers.length})</div>
          <ul>
            {peers.slice(0, 6).map((c) => (
              <li key={c.id}>
                <b>{c.name || c.number}</b>{c.title ? `, ${c.title}` : ''} <span className={'pill ' + statusToken(c.status)}>{statusLabel(c)}</span>
                {c.notes && <span className="muted"> {c.notes}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function NotesCard() {
  const quick = useApp((s) => s.settings.quickNotes);
  const assist = useApp((s) => s.assist);
  const speak = () => {
    ref.current?.focus();
    void dictate();
  };
  const ref = useRef<HTMLTextAreaElement>(null);
  const taggedTick = useApp((s) => s.taggedTick);
  // After a status is tagged, leave the notes box so the next 1/2/3 press tags the next call instead of typing a digit.
  useEffect(() => {
    if (taggedTick && document.activeElement === ref.current) ref.current?.blur();
  }, [taggedTick]);
  return (
    <div className="card notesCard">
      <div className="notesHead">
        <label htmlFor="notes">Notes</label>
        <span className="spacer" />
        <button className="small" data-testid="btn-dictate" disabled={!engine.current} title="Speak your note: opens Windows voice typing in the notes box (the same as the Windows key with H)" onClick={speak}>🎤 Dictate</button>
        <button className="small adv" data-testid="btn-tidy" disabled={!engine.current || !engine.state.notes.trim() || assist !== ''} title="Claude rewrites the note as two short lines and a next step" onClick={() => void tidyNotes()}>
          {assist === 'tidy' ? 'Tidying…' : 'Tidy with Claude'}
        </button>
        <button
          className="small"
          data-testid="save-note"
          title="Save this note to the lead now, without choosing a status"
          disabled={!engine.current || !engine.state.notes.trim()}
          onClick={saveCallNote}
        >
          Save note
        </button>
      </div>
      <textarea
        id="notes"
        ref={ref}
        data-testid="notes"
        placeholder="Type during the call. Saved with the result you tap."
        title="While typing, Alt with 1, 2, 3... tags the call. Or press Esc, then the number."
        value={engine.state.notes}
        onChange={(e) => engine.setNotes(e.target.value)}
      />
      {quick.length > 0 && (
        <div className="quickNotes" data-testid="quick-notes">
          {quick.map((q) => (
            <button key={q} className="chip" data-testid="quick-note" disabled={!engine.current} title="Add this to the notes" onClick={() => addQuickNote(q)}>{q}</button>
          ))}
        </div>
      )}
    </div>
  );
}

function StatusButtons() {
  const extra = useApp((s) => s.settings.extraStatuses);
  const canTag = engine.callInProgress;
  const list = activeStatuses(extra);
  return (
    <div className="statusBtns" data-testid="status-buttons">
      {list.map((s) => (
        <button
          key={s.key}
          className={`sbtn ${s.colorToken}${s.core ? '' : ' extra'}`}
          data-testid={'status-' + s.colorToken}
          disabled={!canTag}
          onClick={() => tag(s.key)}
        >
          {s.key} <kbd>{s.hotkey}</kbd>
        </button>
      ))}
    </div>
  );
}

function Controls() {
  const { state } = engine;
  const hasCurrent = !!engine.current;
  const label = !state.running ? 'Start' : state.paused ? 'Resume' : 'Pause';
  const title = !state.running ? 'Start dialing the list' : state.paused ? 'Resume auto-dial' : 'Pause auto-dial (the current call can still be tagged)';
  return (
    <div className="controls">
      <button className="primary" data-testid="btn-start" title={title + '. Key: P'} disabled={!engine.leads.length} onClick={startOrPause}>
        {label}
      </button>
      {state.running && (
        <button data-testid="btn-stop" title="Stop the session" onClick={stop}>Stop</button>
      )}
      <button className="danger" data-testid="btn-endcall" title="End the call in Linkus. Key: H" disabled={!engine.callInProgress} onClick={endCall}>
        End call
      </button>
      <button data-testid="btn-skip" title="Skip this lead for now (moves it to the end). Key: S" disabled={!hasCurrent} onClick={skip}>Skip</button>
      <button className="adv" data-testid="btn-snooze" title="Put this lead aside until a day you pick, without logging a call. Key: Z" disabled={!hasCurrent && !engine.pickNext()} onClick={openSnooze}>Snooze</button>
      <button data-testid="btn-redial" title="Dial the current number again. Key: R" disabled={!hasCurrent} onClick={redial}>Redial</button>
      <button data-testid="btn-undo" title="Undo the last status. Key: U" disabled={!state.undoDepth} onClick={undo}>Undo</button>
    </div>
  );
}

function Stats() {
  useTick(30_000);
  const extra = useApp((s) => s.settings.extraStatuses);
  const goalCalls = useApp((s) => s.settings.goalCalls);
  const goalPitches = useApp((s) => s.settings.goalPitches);
  const todayRecords = useApp((s) => s.today);
  const day = dayRecap(todayRecords, dayStart());
  const history = useApp((s) => s.history);
  const goalWeekCalls = useApp((s) => s.settings.goalWeekCalls);
  const goalWeekPitches = useApp((s) => s.settings.goalWeekPitches);
  const week = useMemo(
    () => weekProgress([...history.filter((t) => t.day !== dayStart()), { day: dayStart(), calls: day.calls, pitches: day.pitches }], goalWeekCalls),
    [history, day.calls, day.pitches, goalWeekCalls],
  );
  const weekPart = (have: number, want: number, id: string) =>
    want > 0 && <span className={have >= want ? 'met' : ''} data-testid={'week-' + id}>{have}/{want} {id}{have >= want ? ' ✓' : ''}</span>;
  const weekTitle = [
    goalWeekCalls > 0 ? (week.calls >= goalWeekCalls ? 'Weekly call goal reached.' : `${goalWeekCalls - week.calls} calls to go this week.${week.perDay && week.daysLeft ? ` About ${week.perDay} a day on the ${week.daysLeft} working day${week.daysLeft === 1 ? '' : 's'} left.` : ''}`) : '',
    goalWeekPitches > 0 ? (week.pitches >= goalWeekPitches ? 'Weekly pitch goal reached.' : `${goalWeekPitches - week.pitches} pitches to go this week.`) : '',
  ].filter(Boolean).join(' ');
  // Today's own count is the live one: the history is read a moment after each call.
  const run = useMemo(
    () => streak([...history.filter((t) => t.day !== dayStart()), { day: dayStart(), calls: day.calls, pitches: day.pitches }], { calls: goalCalls, pitches: goalPitches }),
    [history, day.calls, day.pitches, goalCalls, goalPitches],
  );
  const goal = (label: string, have: number, want: number, id: string) =>
    want > 0 && (
      <div className={'goal' + (have >= want ? ' met' : '')} data-testid={'goal-' + id} title={have >= want ? 'Goal reached' : `${want - have} to go`}>
        <span>{label}: <b>{have}</b> of {want}{have >= want ? ' ✓' : ''}</span>
        <i><em style={{ width: Math.min(100, (have / want) * 100).toFixed(1) + '%' }} /></i>
      </div>
    );
  const s = listStats(engine.leads, engine.records);
  const rate = sessionRate(engine.state.sessionStartedAt, engine.state.sessionCalls, Date.now());
  const counters: [string, number, string][] = [
    ['Calls made', s.calls, ''],
    ...activeStatuses(extra).map((x): [string, number, string] => [x.key, s.byStatus[x.key] || 0, statusToken(x.key)]),
  ];
  return (
    <div className="card stats" data-testid="stats">
      <div className="todayBtns">
        <button className="small" data-testid="btn-results" title="Your calls, conversations and pitches over the last weeks" onClick={() => openModal({ type: 'results' })}>My results</button>
        <button className="small adv" data-testid="btn-pipeline" title="Everyone from Pitched to a deal, in every list" onClick={() => openModal({ type: 'pipeline' })}>Pipeline</button>
        <button className="small adv" data-testid="btn-plan" title="Which countries to call when, for the rest of today" onClick={() => openModal({ type: 'plan' })}>Plan my day</button>
        <button className="small" data-testid="btn-recap" title="Today's recap: your numbers for today, ready to copy" onClick={() => openModal({ type: 'recap' })}>Recap</button>
      </div>
      <div className="todayRow" data-testid="today-row">
        {goal('Calls today', day.calls, goalCalls, 'calls')}
        {goal('Pitches today', day.pitches, goalPitches, 'pitches')}
        {!goalCalls && !goalPitches && <span className="small muted" data-testid="today-text">Today: {day.calls} call{day.calls === 1 ? '' : 's'}, {day.pitches} pitched</span>}
        {(goalWeekCalls > 0 || goalWeekPitches > 0) && (
          <span className="streak week" data-testid="week-goal" title={weekTitle}>
            Week: {weekPart(week.calls, goalWeekCalls, 'calls')}{goalWeekCalls > 0 && goalWeekPitches > 0 && ' · '}{weekPart(week.pitches, goalWeekPitches, 'pitches')}
          </span>
        )}
        {run.days >= 2 && (
          <span className="streak" data-testid="streak" title={`${streakText(run)}${run.todayCounts ? '' : '. Today is still open: ' + (run.atGoal ? 'reach your goal' : 'make a call') + ' to keep it going'}. Longest so far: ${run.longest} days.`}>
            🔥 {run.days} days
          </span>
        )}
        {run.recordToday ? (
          <span className="streak best" data-testid="streak-record" title="More calls today than on any day before">★ Personal best</span>
        ) : run.bestMonth && run.bestMonth.calls >= 10 ? (
          <span className="streak quiet" data-testid="streak-best" title={`Your best day this month: ${run.bestMonth.calls} calls. Best ever: ${run.bestEver?.calls || 0} calls.`}>Best: {run.bestMonth.calls}</span>
        ) : null}
      </div>
      <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.pct} aria-label="List progress">
        {s.segments.map((g) => (
          <i key={g.status} className={statusToken(g.status)} style={{ width: g.pct.toFixed(2) + '%' }} title={`${g.status}: ${g.count}`} />
        ))}
      </div>
      <div className="progressText">
        <span data-testid="progress-text">
          {s.done} of {s.total} leads done ({s.pct}%){s.retry ? `, ${s.retry} to retry` : ''}
        </span>
        <span data-testid="session-rate">{rate}</span>
      </div>
      <div className="counters">
        {counters.map(([name, n, cls]) => (
          <div key={name} className={'counter ' + cls} data-testid={'counter-' + name.toLowerCase().replace(/\s+/g, '-')}>
            <b>{n}</b>
            <span>{name}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function CallPanel() {
  useApp((s) => s.v);
  return (
    <section className="callPanel" aria-label="Current call">
      {/* The lead scrolls when it is long. Notes, result buttons and controls sit right under it; the numbers come last. */}
      <div className="callScroll">
        <CurrentCard />
      </div>
      <div className="actBar">
        <NotesCard />
        <StatusButtons />
        <Controls />
      </div>
      <Stats />
    </section>
  );
}
