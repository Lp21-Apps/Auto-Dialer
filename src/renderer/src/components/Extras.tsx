import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fmtDur } from '../../../shared/format';
import { meetingStats, type MeetingOutcomeRow } from '../../../shared/streaks';
import { MAILTO_BODY_LIMIT } from '../../../shared/extras';
import { bestScript, funnel, isArchiveName, lastTouch, results, resultsSince, SCRIPT_MIN_CONVERSATIONS, scriptResults, STALE_DAYS, stepRate, trend, type Funnel, type ResultRow } from '../../../shared/insights';
import type { ImprovedPitch, SourceDoc } from '../../../shared/assist';
import { activeStatuses, statusLabel, statusToken } from '../../../shared/statuses';
import { archiveStale, closeModal, endTour, engine, improvePitchWithClaude, keepImprovedPitch, requeueStale, sendDraft, staleNow, startTour, toast, tourStep, useApp, activePitchText, coachWithClaude, openModal, setView, tagReason, writeObjectionsWithClaude, writePitchWithClaude, writeVoicemailWithClaude } from '../store';
import { Modal } from './Modals';
import { dayPlan, pickupGrid, planWindow } from '../../../shared/plan';
import { BLANK } from '../../../shared/view';
import { pipeline, PIPELINE_LABELS, PIPELINE_STAGES, type PipelineItem, type PipelineRow } from '../../../shared/pipeline';
import { goToLead, setMeetingOutcome } from '../store';
import { NO_REASONS, REASON_MAX, type StatusKey } from '../../../shared/types';
import { reasonEscape } from '../../../shared/dialogs';

/* ---------- Guided tour ------------------------------------------------------------ */

interface Step {
  /** data-testid of the thing to point at. Empty for a step in the middle of the window. */
  target: string;
  title: string;
  text: string;
}

export const TOUR: Step[] = [
  { target: '', title: 'Welcome', text: 'The dialer calls your list one lead after another. After each call you tap what happened, and the next number dials by itself. This tour shows where everything is. It takes about a minute.' },
  { target: 'btn-add', title: '1. Bring in your leads', text: 'Press Add leads. Copy the rows from your sheet and choose Paste a list, or choose Import a file for an Excel or CSV file. The dialer cleans the phone numbers for you.' },
  { target: 'btn-start', title: '2. Start calling', text: 'Start sends the first number to Linkus, which dials it. Pause stops the auto-dial at any moment.' },
  { target: 'status-buttons', title: '3. Tap the result', text: 'When the call is over, tap what happened, or press its number key. The result is saved and the next lead is called.' },
  { target: 'notes', title: '4. Notes', text: 'Type here during the call. The note is saved with the result you tap. The small buttons under the box add a phrase with one tap.' },
  { target: 'search', title: '5. Your list', text: 'Search the list here, and filter it by status next to it. Click a column header to sort: the dialer calls in the order you see.' },
  { target: 'btn-agenda', title: '6. Agenda', text: 'Callbacks, follow-ups and meetings that are due, from all your lists. A number here means something is waiting for you.' },
  { target: 'btn-pitch', title: '7. Pitch', text: 'Your pitch script and your answers to objections, next to the list while you call.' },
  { target: 'btn-help-menu', title: '8. Simple or full view', text: 'Under Help: Simple view hides the extra tools until you want them. Full view shows everything. Nothing is turned off either way.' },
  { target: 'btn-help-menu', title: 'That is it', text: 'Help explains every button and has this tour again. Press Done and paste your first list.' },
];

export function TourBanner() {
  const done = useApp((s) => s.settings.tourDone);
  const tour = useApp((s) => s.tour);
  if (done || tour != null) return null;
  return (
    <div className="banner tourBar" data-testid="tour-banner">
      <div className="grow"><p><b>New here?</b> Take the 1-minute tour to see where everything is.</p></div>
      <div className="btns">
        <button className="primary" data-testid="tour-start" onClick={startTour}>Start the tour</button>
        <button className="ghost" data-testid="tour-skip" title="Hide this. The tour stays in Help." onClick={endTour}>No thanks</button>
      </div>
    </div>
  );
}

export function Tour() {
  const n = useApp((s) => s.tour);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [, setTick] = useState(0);
  const step = n == null ? null : TOUR[n];
  useLayoutEffect(() => {
    if (!step) return;
    const measure = () => {
      const el = step.target ? document.querySelector<HTMLElement>(`[data-testid="${step.target}"]`) : null;
      if (!el || !el.offsetParent) return setBox(null);
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      setBox({ x: r.left - 6, y: r.top - 6, w: r.width + 12, h: r.height + 12 });
      setTick((t) => t + 1);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [step]);
  if (n == null || !step) return null;
  const last = n === TOUR.length - 1;
  const CARD_W = Math.min(360, window.innerWidth - 24);
  const CARD_H = 210;
  // Under the thing it points at when there is room, otherwise above it. In the middle when it points at nothing.
  let left = (window.innerWidth - CARD_W) / 2;
  let top = Math.max(12, (window.innerHeight - CARD_H) / 2);
  if (box) {
    left = Math.min(Math.max(12, box.x), window.innerWidth - CARD_W - 12);
    top = box.y + box.h + 10 + CARD_H < window.innerHeight ? box.y + box.h + 10 : Math.max(12, box.y - CARD_H - 10);
  }
  return (
    <div className="tourLayer" data-testid="tour">
      {box ? <div className="tourRing" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} /> : <div className="tourDim" />}
      <div className="tourCard" role="dialog" aria-label="Tour" style={{ left, top, width: CARD_W }}>
        <div className="small muted" data-testid="tour-count">Step {n + 1} of {TOUR.length}</div>
        <h3 data-testid="tour-title">{step.title}</h3>
        <p>{step.text}</p>
        <div className="row">
          <button className="ghost" data-testid="tour-end" onClick={endTour}>{last ? 'Close' : 'Skip the tour'}</button>
          <span className="spacer" />
          {n > 0 && <button data-testid="tour-back" onClick={() => tourStep(n - 1)}>Back</button>}
          <button className="primary" data-testid="tour-next" autoFocus onClick={() => (last ? endTour() : tourStep(n + 1))}>{last ? 'Done' : 'Next'}</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- My results ---------------------------------------------------------------- */

const pct = (x: number) => Math.round(x * 100) + '%';

export function ResultsModal() {
  const [days, setDays] = useState(14);
  const [rows, setRows] = useState<ResultRow[] | null>(null);
  useEffect(() => {
    // Enough for the longest period and the one before it, to compare.
    void window.api.resultRows(resultsSince(30)).then(setRows).catch(() => setRows([]));
  }, []);
  const r = useMemo(() => results(rows || [], days), [rows, days]);
  // The pitch table and the funnel look at the same period.
  const since = r.days[0]?.day || 0;
  const scripts = useMemo(() => scriptResults(rows || [], since), [rows, since]);
  const winner = bestScript(scripts);
  const fun = useMemo(() => funnel(rows || [], since), [rows, since]);
  const max = Math.max(1, ...r.days.map((d) => d.calls));
  const pickup = useApp((s) => s.pickup);
  const grid = useMemo(() => pickupGrid(pickup), [pickup]);
  const [outcomes, setOutcomes] = useState<MeetingOutcomeRow[]>([]);
  useEffect(() => {
    void window.api.meetingOutcomes(resultsSince(30)).then(setOutcomes).catch(() => setOutcomes([]));
  }, []);
  const meet = useMemo(() => meetingStats(outcomes, since), [outcomes, since]);
  const tile = (label: string, value: string | number, id: string, sub = '') => (
    <div className="recapItem" data-testid={'res-' + id}><b>{value}</b><span>{label}</span>{sub && <span className="small muted">{sub}</span>}</div>
  );
  return (
    <Modal
      title="My results"
      size="wide"
      testId="results-modal"
      onClose={closeModal}
      footer={
        <>
          <button className="adv left" data-testid="btn-coach" title="Claude reads your last 7 days and names three things to change" onClick={() => openModal({ type: 'coach' })}>Coach me on this week</button>
          <button className="primary" onClick={closeModal}>Close</button>
        </>
      }
    >
      <div className="row resHead">
        <span className="muted small">Show the last</span>
        {[7, 14, 30].map((d) => (
          <button key={d} className={'chip' + (days === d ? ' on' : '')} data-testid={'res-days-' + d} aria-pressed={days === d} onClick={() => setDays(d)}>{d} days</button>
        ))}
        <span className="spacer" />
        <span className="small muted">Your own calls on this computer, in every list.</span>
      </div>
      {rows == null ? (
        <p className="muted">Loading...</p>
      ) : r.calls === 0 ? (
        <p className="muted" data-testid="res-empty">No calls in the last {days} days yet. Your numbers show here as you call.</p>
      ) : (
        <>
          <div className="recapGrid">
            {tile('Calls', r.calls, 'calls', trend(r.calls, r.prev.calls))}
            {tile('Conversations', r.conversations, 'conversations', `${pct(r.pickupRate)} of calls`)}
            {tile('Pitched', r.pitches, 'pitches', `${r.pitchRate.toFixed(1)} per 100 calls`)}
            {tile('Meetings booked', r.meetings, 'meetings')}
            {tile('Days you called', r.activeDays, 'days', r.activeDays ? `${Math.round(r.calls / r.activeDays)} calls a day` : '')}
            {tile('Time on calls', fmtDur(r.talkSec), 'time')}
            {tile('Average conversation', fmtDur(r.avgConvSec), 'avg-talk', r.longestSec ? `longest ${fmtDur(r.longestSec)}` : '')}
          </div>
          {meet.held + meet.noShow > 0 && (
            <>
              <h4 className="resTitle">How the meetings went <span className="small muted">(meetings in this period you gave an answer for in the Agenda)</span></h4>
              <div className="recapGrid" data-testid="res-meetings-went">
                {tile('Meetings held', meet.held, 'held', `${pct(meet.showRate)} turned up`)}
                {tile('No-shows', meet.noShow, 'noshow')}
                {tile('Deals won', meet.won, 'won', meet.value ? `value ${meet.value.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : '')}
              </div>
            </>
          )}
          <h4 className="resTitle">Calls per day <span className="small muted">(dark part: conversations)</span></h4>
          <div className={'resChart' + (days > 14 ? ' dense' : '')} data-testid="res-chart" role="img" aria-label={`Calls per day for the last ${days} days`}>
            {r.days.map((d) => (
              <div key={d.day} className="resDay" data-testid="res-day" title={`${d.label}: ${d.calls} calls, ${d.conversations} conversations, ${d.pitches} pitched${d.conversations ? ', ' + fmtDur(Math.round(d.talkSec / d.conversations)) + ' per conversation' : ''}`}>
                <span className="n">{d.calls || ''}</span>
                <div className="col" style={{ height: (d.calls / max) * 100 + '%' }}>
                  <i style={{ height: d.calls ? (d.conversations / d.calls) * 100 + '%' : 0 }} />
                </div>
                <span className="d">{d.label}</span>
              </div>
            ))}
          </div>
          <div className="resCols">
            <div>
              <h4 className="resTitle">Best hours to reach people</h4>
              {r.bestHours.length ? (
                <ul className="plain" data-testid="res-hours">
                  {r.bestHours.map((h) => (
                    <li key={h.hour}><b>{String(h.hour).padStart(2, '0')}:00</b> {pct(h.rate)} picked up <span className="muted">({h.calls} calls)</span></li>
                  ))}
                </ul>
              ) : (
                <p className="small muted">Needs at least 5 calls in the same hour of the day.</p>
              )}
              {r.bestDay && <p className="small muted" data-testid="res-bestday">Busiest day: {r.bestDay.label} with {r.bestDay.calls} calls.</p>}
            </div>
            <div>
              <h4 className="resTitle">By country</h4>
              <table className="mini" data-testid="res-countries">
                <thead><tr><th>Country</th><th>Calls</th><th>Picked up</th><th>Pitched</th></tr></thead>
                <tbody>
                  {r.countries.map((c) => (
                    <tr key={c.country}><td>{c.country}</td><td>{c.calls}</td><td>{pct(c.rate)}</td><td>{c.pitches}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {grid.rows.length > 0 && (
            <>
              <h4 className="resTitle">When people pick up <span className="muted small">all your calls, by the hour of your day. Darker is better.</span></h4>
              <div className="heatWrap">
                <table className="heat" data-testid="res-heat">
                  <thead><tr><th />{grid.hours.map((h) => (<th key={h}>{String(h).padStart(2, '0')}</th>))}</tr></thead>
                  <tbody>
                    {grid.rows.map((row) => (
                      <tr key={row.country}>
                        <th>{row.country}</th>
                        {row.cells.map((c, i) => (
                          <td
                            key={i}
                            className={c ? (c.calls < 3 ? 'few' : '') : 'none'}
                            style={c ? { background: `color-mix(in srgb, var(--accent) ${Math.round(8 + c.rate * 82)}%, transparent)`, color: c.rate > 0.5 && c.calls >= 3 ? '#fff' : undefined } : undefined}
                            title={c ? `${row.country}, ${String(grid.hours[i]).padStart(2, '0')}:00. ${pct(c.rate)} picked up, ${c.calls} call${c.calls === 1 ? '' : 's'}` : 'No calls yet'}
                          >
                            {c ? Math.round(c.rate * 100) : ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="small muted">The number is the share of calls picked up, in percent. Pale numbers come from fewer than 3 calls.</p>
            </>
          )}
          {r.reasons.length + r.noReason > 0 && (
            <>
              <h4 className="resTitle">Why people say no</h4>
              <table className="mini" data-testid="res-reasons">
                <thead><tr><th>Reason</th><th>Times</th></tr></thead>
                <tbody>
                  {r.reasons.map((x) => (<tr key={x.reason}><td>{x.reason}</td><td>{x.count}</td></tr>))}
                  {r.noReason > 0 && <tr><td className="muted">No reason given</td><td>{r.noReason}</td></tr>}
                </tbody>
              </table>
            </>
          )}
          {r.industries.some((c) => c.industry !== 'No industry') && (
            <>
              <h4 className="resTitle">By industry</h4>
              <table className="mini" data-testid="res-industries">
                <thead><tr><th>Industry</th><th>Calls</th><th>Picked up</th><th>Pitched</th><th>Meetings</th></tr></thead>
                <tbody>
                  {r.industries.map((c) => (
                    <tr key={c.industry}><td>{c.industry}</td><td>{c.calls}</td><td>{pct(c.rate)}</td><td>{c.pitches}</td><td>{c.meetings}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          <h4 className="resTitle">From called to meeting <span className="small muted">(people, each counted once)</span></h4>
          <FunnelBars f={fun.all} testId="res-funnel" />
          {fun.lists.length > 1 && (
            <table className="mini" data-testid="res-funnel-lists">
              <thead><tr><th>List</th><th>Called</th><th>Reached</th><th>Pitched</th><th>Meetings</th></tr></thead>
              <tbody>
                {fun.lists.slice(0, 8).map((f) => (
                  <tr key={f.name}><td>{f.name}</td><td>{f.called}</td><td>{f.reached} <span className="muted">{stepRate(f.reached, f.called)}</span></td><td>{f.pitched} <span className="muted">{stepRate(f.pitched, f.reached)}</span></td><td>{f.meetings} <span className="muted">{stepRate(f.meetings, f.pitched)}</span></td></tr>
                ))}
              </tbody>
            </table>
          )}
          <h4 className="resTitle">Which pitch works <span className="small muted">(calls made while that pitch was open)</span></h4>
          {scripts.length ? (
            <>
              <table className="mini" data-testid="res-scripts">
                <thead><tr><th>Pitch</th><th>Calls</th><th>Conversations</th><th>Pitched</th><th>Meetings</th><th title="Share of conversations that ended as Pitched or Meeting Booked">Win rate</th><th title="Average length of a conversation, from dialing to the result">Avg talk</th></tr></thead>
                <tbody>
                  {scripts.slice(0, 8).map((s) => (
                    <tr key={s.script} className={winner?.script === s.script ? 'best' : ''}>
                      <td>{s.script}{winner?.script === s.script && <span className="pill warm" data-testid="res-script-best"> Best</span>}</td>
                      <td>{s.calls}</td><td>{s.conversations}</td><td>{s.pitches}</td><td>{s.meetings}</td>
                      <td>{s.conversations >= SCRIPT_MIN_CONVERSATIONS ? pct(s.winRate) : <span className="muted" title={`Needs ${SCRIPT_MIN_CONVERSATIONS} conversations`}>too few</span>}</td>
                      <td>{s.conversations ? fmtDur(s.avgConvSec) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted">Win rate: conversations that ended as Pitched or Meeting Booked. A pitch needs {SCRIPT_MIN_CONVERSATIONS} conversations before it is compared.</p>
            </>
          ) : (
            <p className="small muted" data-testid="res-scripts-empty">Nothing yet. Keep the Pitch panel open while you call (key T) and each call is counted for the pitch that was showing.</p>
          )}
        </>
      )}
    </Modal>
  );
}

/* ---------- Old leads --------------------------------------------------------------------- */

const SHOW_MAX = 200;

export function StaleModal() {
  useApp((s) => s.v);
  const inArchive = useApp((s) => isArchiveName(s.lists.find((l) => l.id === s.activeListId)?.name || ''));
  const [days, setDays] = useState<number>(30);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const found = staleNow(days);
  const picked = found.filter((l) => !skip.has(l.id));
  const ids = picked.map((l) => l.id);
  const toggle = (id: string) =>
    setSkip((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const date = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <Modal
      title="Clean up old leads"
      size="wide"
      testId="stale-modal"
      onClose={closeModal}
      footer={
        <>
          <span className="muted small left" data-testid="stale-count">{picked.length} of {found.length} chosen</span>
          <button onClick={closeModal}>Close</button>
          {!inArchive && <button data-testid="stale-archive" disabled={!ids.length} title='Move them, with their history, to a list called "Archive"' onClick={() => void archiveStale(ids)}>Move to Archive</button>}
          <button className="primary" data-testid="stale-requeue" disabled={!ids.length} title="Back to Queued with a fresh call count. Notes and history stay." onClick={() => void requeueStale(ids)}>Put back in the queue</button>
        </>
      }
    >
      <div className="row resHead">
        <span className="muted small">Not touched for</span>
        {STALE_DAYS.map((d) => (
          <button key={d} className={'chip' + (days === d ? ' on' : '')} data-testid={'stale-days-' + d} aria-pressed={days === d} onClick={() => { setDays(d); setSkip(new Set()); }}>{d} days</button>
        ))}
      </div>
      <p className="small muted">
        Leads in this list that are still to be worked but had no call for that long. Pitched leads, meetings, removed leads, snoozed leads and anything scheduled ahead are left alone.
        Stop the session before you use this.
        Untick the ones you want to keep as they are. Both actions can be undone with the Undo bar, until you make your next call or switch lists.
      </p>
      {found.length === 0 ? (
        <p className="muted" data-testid="stale-empty">Nothing here: no lead in this list has been waiting for {days} days or more.</p>
      ) : (
        <table className="mini staleTable" data-testid="stale-list">
          <thead><tr><th /><th>Name</th><th>Company</th><th>Status</th><th>Calls</th><th>Last touched</th></tr></thead>
          <tbody>
            {found.slice(0, SHOW_MAX).map((l) => (
              <tr key={l.id} data-testid="stale-row">
                <td><input type="checkbox" aria-label={`Include ${l.name || l.number}`} checked={!skip.has(l.id)} onChange={() => toggle(l.id)} /></td>
                <td>{l.name || <span className="muted">No name</span>}</td>
                <td>{l.company}</td>
                <td><span className={'pill ' + statusToken(l.status)}>{l.holdUntil != null ? 'On hold' : statusLabel(l)}</span></td>
                <td>{l.attempts || ''}</td>
                <td>{date(lastTouch(l))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {found.length > SHOW_MAX && <p className="small muted">Showing the first {SHOW_MAX}. The action applies to all {picked.length} chosen.</p>}
    </Modal>
  );
}

/* ---------- Email drafted by Claude ---------------------------------------------------------- */

export function EmailDraftModal({ leadId, subject: s0, body: b0 }: { leadId: string; subject: string; body: string }) {
  const lead = engine.leads.find((l) => l.id === leadId);
  const [subject, setSubject] = useState(s0);
  const [body, setBody] = useState(b0);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${subject}\n\n${body}`);
      toast('Email text copied.');
    } catch {
      toast('Could not copy the text.');
    }
  };
  return (
    <Modal
      title={`Email to ${lead?.name || lead?.email || 'this lead'}`}
      testId="draft-modal"
      onClose={closeModal}
      footer={
        <>
          <span className="muted small left">Written by Claude from your notes. Read it before you send it.</span>
          <button data-testid="draft-copy" onClick={() => void copy()}>Copy text</button>
          <button className="primary" data-testid="draft-open" disabled={!lead?.email || !body.trim()} onClick={() => void sendDraft(leadId, subject, body)}>Open in my email program</button>
        </>
      }
    >
      <div className="form">
        <label>To</label>
        <div data-testid="draft-to">{lead?.email}</div>
        <label htmlFor="d_subject">Subject</label>
        <input id="d_subject" data-testid="draft-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
        <label htmlFor="d_body">Text</label>
        <textarea id="d_body" data-testid="draft-body" data-autofocus rows={12} style={{ width: '100%' }} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
      {body.length > MAILTO_BODY_LIMIT && (
        <p className="small muted" style={{ marginTop: 8 }} data-testid="draft-long">
          This is long for an email link. The full text is copied when you open it, so you can paste it into the email.
        </p>
      )}
    </Modal>
  );
}

/* ---------- Funnel ------------------------------------------------------------------------- */

function FunnelBars({ f, testId }: { f: Funnel; testId: string }) {
  const steps: [string, number, number][] = [['Called', f.called, f.called], ['Reached', f.reached, f.called], ['Pitched', f.pitched, f.reached], ['Meetings', f.meetings, f.pitched]];
  return (
    <div className="funnel" data-testid={testId}>
      {steps.map(([label, n, of], i) => (
        <div className="fStep" key={label} data-testid={'funnel-' + label.toLowerCase()}>
          <span className="fLabel">{label}</span>
          <div className="fBar"><i style={{ width: (f.called ? Math.max(n ? 2 : 0, (n / f.called) * 100) : 0) + '%' }} /></div>
          <b>{n}</b>
          <span className="small muted fRate">{i ? stepRate(n, of) && `${stepRate(n, of)} of ${steps[i - 1][0].toLowerCase()}` : ''}</span>
        </div>
      ))}
    </div>
  );
}

/* ---------- Pitch written and improved by Claude ------------------------------------------------- */

type WriteKind = 'pitch' | 'objections' | 'voicemail';
const WRITE_TEXT: Record<WriteKind, { title: string; go: string; intro: string; placeholder: string; foot: string; withDoc: string; noDoc: string }> = {
  pitch: {
    title: 'Write a pitch with Claude',
    go: 'Write the pitch',
    intro: 'Tell Claude in your own words what you sell, who you call, and what you want from the call. A few sentences are enough. You can also attach a document and let Claude take the facts from it. Claude only uses what you give it here: it does not make up prices or results.',
    placeholder: 'For example:\nWe sell freight management software to logistics companies with 20 to 200 trucks. It cuts empty kilometres. I call operations directors and want a 20-minute demo.',
    foot: 'It is added as a new pitch. Your other pitches stay as they are.',
    withDoc: 'Claude reads it and writes the pitch about it. Add above what you want from the call, if you like. The document is sent to Claude for this one request and is not stored in the app.',
    noDoc: 'Optional: an agenda, a brochure or a one-pager. Claude reads it and writes the pitch about it.',
  },
  objections: {
    title: 'Objection answers by Claude',
    go: 'Write the answers',
    intro: 'Claude works out the objections you are likely to hear and writes a short answer to each, from your pitch, from a document you attach, or from both.',
    placeholder: 'Which objections do you hear most? For example:\nThey say they already have a supplier.\n\nLeave it empty and Claude picks the likely ones.',
    foot: 'They are added to your list. Answers you already have are not changed.',
    withDoc: 'Claude takes the facts from it. The document is sent to Claude for this one request and is not stored in the app.',
    noDoc: 'Optional: an agenda, a brochure or a one-pager. With a document this works without a pitch too.',
  },
  voicemail: {
    title: 'Voicemails by Claude',
    go: 'Write the voicemails',
    intro: 'Claude writes three short voicemails: a first one, a second one and a last one, from your pitch, from a document you attach, or from both.',
    placeholder: 'Anything you want in them? For example:\nMention the event date.\n\nYou can leave this empty.',
    foot: 'They replace the voicemail text you have now.',
    withDoc: 'Claude takes the facts from it. The document is sent to Claude for this one request and is not stored in the app.',
    noDoc: 'Optional: an agenda, a brochure or a one-pager. With a document this works without a pitch too.',
  },
};

/** The box where Claude is asked to write a pitch, objection answers or voicemails, with a document if the rep has one. */
export function ClaudeWriteModal({ kind }: { kind: WriteKind }) {
  const assist = useApp((s) => s.assist);
  const busy = assist !== '';
  const [brief, setBrief] = useState('');
  const [doc, setDoc] = useState<SourceDoc | null>(null);
  const [all, setAll] = useState(false);
  const [step, setStep] = useState('');
  const t = WRITE_TEXT[kind];
  const id = kind === 'pitch' ? 'write-pitch' : 'claude-write';
  // The attached file is kept by the app, not by this window. Closing the box lets go of it.
  useEffect(() => () => void window.api.clearPitchSource(), []);
  const attach = async () => {
    const d = await window.api.pickPitchSource();
    if (!d) return;
    if (d.error) {
      setDoc(null);
      return toast(d.error, 8000);
    }
    setDoc(d);
    if (d.cut) toast('That document is long: Claude reads the first part of it.', 6000);
  };
  const detach = () => {
    setDoc(null);
    void window.api.clearPitchSource();
  };
  const ready = kind === 'pitch' ? !!brief.trim() || !!doc : !!doc || !!activePitchText().trim();
  const go = async () => {
    if (kind === 'objections') {
      if (await writeObjectionsWithClaude(brief, !!doc)) closeModal();
      return;
    }
    if (kind === 'voicemail') {
      if (await writeVoicemailWithClaude(brief, !!doc)) closeModal();
      return;
    }
    setStep(all ? 'Writing the pitch…' : '');
    if (!(await writePitchWithClaude(brief, !!doc))) return setStep('');
    if (all) {
      // The new pitch is the selected one now: the answers and voicemails are written from it and from the document.
      setStep('Writing the objection answers…');
      await writeObjectionsWithClaude('', !!doc);
      setStep('Writing the voicemails…');
      await writeVoicemailWithClaude('', !!doc, true);
    }
    closeModal();
  };
  return (
    <Modal
      title={t.title}
      testId={id + '-modal'}
      onClose={closeModal}
      footer={
        <>
          <span className="muted small left" data-testid={id + '-foot'}>{step || (kind === 'pitch' && all ? 'A new pitch is added, new objection answers are added to your list, and the voicemails are replaced.' : t.foot)}</span>
          <button onClick={closeModal}>Cancel</button>
          <button className="primary" data-testid={id + '-go'} disabled={busy || !ready} onClick={() => void go()}>
            {busy ? (doc ? 'Reading and writing…' : 'Writing…') : kind === 'pitch' && all ? 'Write everything' : t.go}
          </button>
        </>
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>{t.intro}</p>
      <textarea
        data-testid={kind === 'pitch' ? 'write-pitch-brief' : 'claude-write-wish'}
        data-autofocus
        rows={kind === 'pitch' ? 8 : 4}
        style={{ width: '100%' }}
        placeholder={t.placeholder}
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
      />
      {kind !== 'pitch' && !ready && <p className="small warnText" data-testid="claude-write-need">You have no pitch yet: attach a document, or write your pitch first.</p>}
      <div className="sourceDoc" data-testid={id + '-doc'}>
        {doc ? (
          <>
            <span className="docChip" data-testid={id + '-doc-name'} title={doc.name}>📎 {doc.name} <i>({doc.kind === 'pdf' ? `PDF, ${(doc.size / 1024 / 1024).toFixed(1)} MB` : `${doc.size.toLocaleString()} characters`})</i></span>
            <button className="ghost small" data-testid={id + '-detach'} disabled={busy} onClick={detach}>Remove</button>
          </>
        ) : (
          <button data-testid={id + '-attach'} disabled={busy} title="PDF, Word (.docx), PowerPoint (.pptx) or a text file, for example an event agenda or a brochure" onClick={() => void attach()}>📎 Attach a document</button>
        )}
        <span className="small muted">{doc ? t.withDoc : t.noDoc}</span>
      </div>
      {kind === 'pitch' && (
        <label className="check" style={{ marginTop: 10 }} title="One click: the pitch, the objection answers and the three voicemails, all from what you give here">
          <input type="checkbox" data-testid="write-pitch-all" checked={all} disabled={busy} onChange={(e) => setAll(e.target.checked)} /> Write everything in one go: the pitch, the objection answers and the voicemails
        </label>
      )}
    </Modal>
  );
}

const KEY_ROWS: [string, string][] = [
  ['P', 'Start, pause or resume the session'],
  ['S', 'Skip this lead'],
  ['R', 'Call the same lead again'],
  ['H', 'Hang up'],
  ['U', 'Undo the last result'],
  ['Z', 'Call back later (snooze)'],
  ['T', 'Show or hide your pitch'],
  ['V', 'Show the voicemail to leave'],
  ['A', 'Agenda: what is due'],
  ['F', 'Find a person in any list'],
  ['?', 'This card'],
  ['Esc', 'Close a box, or leave a text field'],
];

/** Claude reads the week and names three things to change. For the rep only. */
export function CoachModal() {
  const busy = useApp((s) => s.assist === 'coach');
  const [text, setText] = useState('');
  const ask = async () => {
    const t = await coachWithClaude();
    if (t) setText(t);
  };
  return (
    <Modal
      title="Coach me on this week"
      testId="coach-modal"
      onClose={closeModal}
      footer={
        <>
          <span className="muted small left">For you only: nothing is sent to anyone else.</span>
          {text && <button data-testid="coach-copy" onClick={() => void navigator.clipboard.writeText(text).then(() => toast('Copied.'))}>Copy</button>}
          <button onClick={closeModal}>Close</button>
          <button className="primary" data-testid="coach-go" disabled={busy} onClick={() => void ask()}>{busy ? 'Reading your week…' : text ? 'Ask again' : 'Coach me'}</button>
        </>
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        Claude reads your numbers from the last 7 days (calls, pickups, best hours, countries, industries, why people said no) and the notes you wrote on calls,
        and names three things to change. Names, phone numbers and email addresses of leads are not sent.
      </p>
      {text ? (
        <div className="coachText" data-testid="coach-text">
          {text.split(/\n\s*\n/).map((block, i) => (
            <div key={i} className="coachPoint">
              <span className="coachNum">{i + 1}</span>
              <div>
                {block.split('\n').map((line, j) => {
                  const m = /^([^:]{2,12}):\s*(.*)$/.exec(line);
                  return <div key={j}>{m ? (<><b>{m[1]}:</b> {m[2]}</>) : line}</div>;
                })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="muted" data-testid="coach-empty">{busy ? 'One moment…' : 'Press Coach me. It needs at least 10 calls in the last 7 days.'}</p>
      )}
    </Modal>
  );
}

/** One click after Not Interested: why? The keys 1 to 5 pick a reason, 6 is for the rep's own words, Enter skips. */
export function ReasonModal({ status }: { status: StatusKey }) {
  const lead = engine.current;
  const [own, setOwn] = useState('');
  const ownRef = useRef<HTMLInputElement>(null);
  const saveOwn = () => { if (own.trim()) tagReason(status, own.trim().slice(0, REASON_MAX)); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target === ownRef.current) return; // typing the own reason
      const n = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1];
      if (n && NO_REASONS[+n - 1]) {
        e.preventDefault();
        tagReason(status, NO_REASONS[+n - 1]);
      } else if (n === String(NO_REASONS.length + 1)) {
        e.preventDefault();
        ownRef.current?.focus();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        tagReason(status, '');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [status]);
  return (
    <Modal
      title={'Not interested: why?'}
      size="narrow"
      testId="reason-modal"
      onClose={closeModal}
      footer={
        <>
          <span className="muted small left">Cancel keeps the call open.</span>
          <button onClick={closeModal}>Cancel</button>
          <button data-testid="reason-skip" title="Save Not Interested without a reason. Key: Enter" onClick={() => tagReason(status, '')}>No reason</button>
        </>
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>{lead?.name || 'This lead'} said no. One click saves the result with the reason. My results then shows why people say no.</p>
      <div className="reasonGrid">
        {NO_REASONS.map((r, i) => (
          <button key={r} data-testid={'reason-' + (i + 1)} data-autofocus={i === 0 ? true : undefined} onClick={() => tagReason(status, r)}><kbd>{i + 1}</kbd> {r}</button>
        ))}
        <div className="reasonOwn">
          <kbd>{NO_REASONS.length + 1}</kbd>
          <input
            ref={ownRef}
            data-testid="reason-own"
            aria-label="Your own reason"
            placeholder="Custom: write what the issue is"
            maxLength={REASON_MAX}
            value={own}
            onChange={(e) => setOwn(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); saveOwn(); }
              else if (e.key === 'Escape' && reasonEscape(own) === 'clear') {
                // Esc with text typed clears it and goes back to the reasons; the question stays open.
                // A second Esc (the box now empty) closes it as before.
                e.preventDefault();
                e.stopPropagation();
                setOwn('');
                document.querySelector<HTMLElement>('[data-testid="reason-1"]')?.focus();
              }
            }}
          />
          <button data-testid="reason-own-save" disabled={!own.trim()} onClick={saveOwn}>Save</button>
        </div>
      </div>
    </Modal>
  );
}

/** Which countries to call when, for the rest of today. */
export function PlanModal() {
  useApp((s) => s.v);
  const settings = useApp((s) => s.settings);
  const pickup = useApp((s) => s.pickup);
  const rows = dayPlan(engine.leads, settings, pickup);
  const open = rows.filter((r) => r.from != null);
  return (
    <Modal title="Plan my day" testId="plan-modal" onClose={closeModal} footer={<button className="primary" onClick={closeModal}>Close</button>}>
      {!rows.length ? (
        <p className="muted">Nothing left to call in this list.</p>
      ) : (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>
            The leads still to call in this list, by country: when their day is inside calling hours ({settings.callFrom} to {settings.callTo}, their time), shown in your time.
            {settings.callingHours ? '' : ' Calling hours are switched off in Settings, so the dialer does not hold to them by itself.'}
          </p>
          <table className="mini" data-testid="plan-table">
            <thead><tr><th>Country</th><th>To call</th><th>Call them (your time)</th><th>Picks up best</th><th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.country} data-testid="plan-row" className={r.from == null ? 'muted' : ''}>
                  <td>{r.country}</td>
                  <td>{r.leads}</td>
                  <td>{r.openNow ? <b>{planWindow(r)}</b> : planWindow(r)}</td>
                  <td>{r.bestHour != null ? `${String(r.bestHour).padStart(2, '0')}:00 (${pct(r.bestRate || 0)})` : <span className="muted">not enough calls yet</span>}</td>
                  <td>
                    {r.from != null && <button className="small" data-testid="plan-work" title="Show only this country in the list. The dialer then calls only these leads." onClick={() => { setView({ country: planCountry(r.country) }); closeModal(); }}>Work on it</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!open.length && <p className="small muted">No country is inside calling hours for the rest of today.</p>}
          <p className="small muted">"Picks up best" comes from your own calls and needs 8 or more calls to that country in the same hour.</p>
        </>
      )}
    </Modal>
  );
}
/** The country filter value for a plan line: its name without the time difference, or the "no country" value. */
const planCountry = (name: string) => (name === 'No country' ? BLANK : name.replace(/ \([+-]?[\d.:]+h\)$/, ''));

/** Every key on one card. Opens with the ? key. */
export function KeysModal() {
  const extra = useApp((s) => s.settings.extraStatuses);
  const statuses = activeStatuses(extra).filter((s) => s.hotkey);
  return (
    <Modal title="Keyboard shortcuts" testId="keys-modal" onClose={closeModal} footer={<button className="primary" onClick={closeModal}>Close</button>}>
      <div className="keysGrid">
        <div>
          <h4 className="resTitle" style={{ marginTop: 0 }}>Result of the call</h4>
          <table className="mini keys" data-testid="keys-statuses">
            <tbody>
              {statuses.map((s) => (<tr key={s.key}><td><kbd>{s.hotkey}</kbd></td><td>{s.key}</td></tr>))}
            </tbody>
          </table>
          <p className="small muted">While you type a note, hold <kbd>Alt</kbd> with the number.</p>
        </div>
        <div>
          <h4 className="resTitle" style={{ marginTop: 0 }}>Everything else</h4>
          <table className="mini keys">
            <tbody>
              {KEY_ROWS.map(([k, what]) => (<tr key={k}><td><kbd>{k}</kbd></td><td>{what}</td></tr>))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="small muted">The keys work while the dialer window is in front and you are not typing in a text field.</p>
    </Modal>
  );
}

export function ImprovePitchModal({ scriptId }: { scriptId: string }) {
  const script = useApp((s) => s.pitch?.scripts.find((x) => x.id === scriptId));
  const calls = useApp((s) => (script ? s.scriptCalls[script.name] || 0 : 0));
  const busy = useApp((s) => s.assist === 'improve');
  const [wish, setWish] = useState('');
  const [result, setResult] = useState<ImprovedPitch | null>(null);
  const [text, setText] = useState('');
  if (!script) return null;
  const run = async () => {
    const r = await improvePitchWithClaude(scriptId, wish);
    if (r) {
      setResult(r);
      setText(r.pitch);
    }
  };
  return (
    <Modal
      title={`Improve "${script.name}" with Claude`}
      size="wide"
      testId="improve-modal"
      onClose={closeModal}
      footer={
        result ? (
          <>
            <span className="muted small left">Read it through. You can still edit the text here.</span>
            <button data-testid="improve-again" disabled={busy} onClick={() => void run()}>{busy ? 'Writing…' : 'Try again'}</button>
            <button data-testid="improve-replace" disabled={!text.trim()} onClick={() => keepImprovedPitch(scriptId, text, false)}>Replace my pitch</button>
            <button className="primary" data-testid="improve-keep-new" disabled={!text.trim()} onClick={() => keepImprovedPitch(scriptId, text, true)}>Save as a new version</button>
          </>
        ) : (
          <>
            <button onClick={closeModal}>Cancel</button>
            <button className="primary" data-testid="improve-go" disabled={busy} onClick={() => void run()}>{busy ? 'Reading your results…' : 'Improve the pitch'}</button>
          </>
        )
      }
    >
      {!result ? (
        <>
          <p style={{ marginTop: 0 }} data-testid="improve-info">
            Claude reads this pitch together with how your calls with it went ({calls} call{calls === 1 ? '' : 's'} so far) and the notes you wrote on those
            calls, and suggests a better version. Nothing changes until you choose to keep it.
          </p>
          {calls < 10 && <p className="small muted" data-testid="improve-few">With few calls there is little to learn from yet, so expect small changes. It gets better the more you call with the Pitch panel open.</p>}
          <label htmlFor="imp_wish" className="small">Anything you want changed? (optional)</label>
          <textarea id="imp_wish" data-testid="improve-wish" rows={3} style={{ width: '100%' }} placeholder="For example: shorter opening, or answer the objection that they already have a supplier" value={wish} onChange={(e) => setWish(e.target.value)} />
          <p className="small muted">Sent to Claude: the pitch, your numbers for it, and up to 40 recent call notes as you wrote them. Phone numbers and email addresses of leads are not sent.</p>
        </>
      ) : (
        <>
          {result.changes.length > 0 && (
            <div className="improveChanges" data-testid="improve-changes">
              <b>What Claude changed</b>
              <ul>{result.changes.map((c, i) => (<li key={i}>{c}</li>))}</ul>
            </div>
          )}
          <textarea data-testid="improve-text" rows={16} style={{ width: '100%' }} value={text} onChange={(e) => setText(e.target.value)} />
          <p className="small muted">"Save as a new version" keeps your current pitch too, so My results can show which one does better.</p>
        </>
      )}
    </Modal>
  );
}

/* ---------- Pipeline ------------------------------------------------------------------- */

const shortDate = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const money = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

/** Everyone from Pitched to a deal, in every list, by stage. */
export function PipelineModal() {
  const meetingTick = useApp((s) => s.meetingTick);
  const [rows, setRows] = useState<PipelineRow[] | null>(null);
  useEffect(() => {
    void window.api.pipelineRows().then(setRows).catch(() => setRows([]));
  }, [meetingTick]);
  const p = useMemo(() => pipeline(rows || []), [rows]);
  const [deal, setDeal] = useState<{ id: string; amount: string } | null>(null);
  const now = Date.now();
  const asMeeting = (i: PipelineItem) => ({ id: i.id, listId: i.listId, listName: i.listName, name: i.name, company: i.company, number: i.number, status: i.status, callbackAt: i.callbackAt || 0, timezone: '' });
  const saveDeal = (i: PipelineItem) => {
    if (!deal) return;
    void setMeetingOutcome(asMeeting(i), 'won', deal.amount.trim() ? Number(deal.amount) : null);
    setDeal(null);
  };
  const when = (i: PipelineItem): string => {
    if (i.stage === 'won') return i.amount ? money(i.amount) : 'no value given';
    if (i.callbackAt == null) return i.stage === 'pitched' ? 'no follow-up set' : 'no time set';
    if (i.stage === 'pitched') return (i.callbackAt < now ? 'follow-up was due ' : 'follow up ') + shortDate(i.callbackAt);
    if (i.stage === 'booked') return i.noShow ? 'no-show on ' + shortDate(i.callbackAt) : (i.callbackAt < now ? 'was on ' : 'on ') + shortDate(i.callbackAt);
    return 'held ' + shortDate(i.callbackAt);
  };
  return (
    <Modal title="Pipeline" size="wide" testId="pipeline-modal" onClose={closeModal} footer={<button className="primary" onClick={closeModal}>Close</button>}>
      <p className="small muted" style={{ marginTop: 0 }}>
        Everyone who heard your pitch and is still in play, from all your lists. Click a name to go to that lead. A meeting moves to Held or Deal won when you answer "How did the meeting go?" in the Agenda.
      </p>
      {rows == null ? (
        <p className="muted">Loading...</p>
      ) : p.total === 0 ? (
        <div className="empty" data-testid="pipeline-empty">Nobody here yet. A lead shows up once you tap Pitched or Meeting Booked.</div>
      ) : (
        <div className="pipe" data-testid="pipeline">
          {PIPELINE_STAGES.map((st) => (
            <div key={st} className={'pipeCol ' + st} data-testid={'pipe-' + st}>
              <h4>
                {PIPELINE_LABELS[st]} <span className="count" data-testid={'pipe-count-' + st}>{p.stages[st].length}</span>
                {st === 'won' && p.value > 0 && <span className="small muted" data-testid="pipe-value"> {money(p.value)}</span>}
              </h4>
              <ul>
                {p.stages[st].slice(0, 200).map((i) => (
                  <li key={i.id} data-testid="pipe-card" className={i.noShow || (st !== 'won' && st !== 'held' && i.callbackAt != null && i.callbackAt < now) ? 'late' : ''}>
                    <button className="ghost who" data-testid="pipe-show" title={`Show in "${i.listName}"`} onClick={() => void goToLead(i.listId, i.id)}>
                      <b>{i.name || i.number}</b>
                      {i.company && <span>{i.company}</span>}
                    </button>
                    <span className="small muted">{when(i)}</span>
                    {st === 'held' && (deal?.id === i.id ? (
                      <span className="row">
                        <input type="number" min="0" step="any" data-testid="pipe-amount" data-autofocus aria-label="Deal value" placeholder="Value (optional)" value={deal.amount}
                          onChange={(e) => setDeal({ id: i.id, amount: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && saveDeal(i)} />
                        <button className="small primary" data-testid="pipe-save" onClick={() => saveDeal(i)}>Save</button>
                      </span>
                    ) : (
                      <button className="small" data-testid="pipe-deal" onClick={() => setDeal({ id: i.id, amount: '' })}>Deal won</button>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
