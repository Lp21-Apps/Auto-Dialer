import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { fmtDur } from '../../../shared/format';
import { MAILTO_BODY_LIMIT } from '../../../shared/extras';
import { isArchiveName, lastTouch, results, resultsSince, STALE_DAYS, trend, type ResultRow } from '../../../shared/insights';
import { statusLabel, statusToken } from '../../../shared/statuses';
import { archiveStale, closeModal, endTour, engine, requeueStale, sendDraft, staleNow, startTour, toast, tourStep, useApp } from '../store';
import { Modal } from './Modals';

/* ---------- Guided tour ------------------------------------------------------------ */

interface Step {
  /** data-testid of the thing to point at. Empty for a step in the middle of the window. */
  target: string;
  title: string;
  text: string;
}

export const TOUR: Step[] = [
  { target: '', title: 'Welcome', text: 'The dialer calls your list one lead after another. After each call you tap what happened, and the next number dials by itself. This tour shows where everything is. It takes about a minute.' },
  { target: 'btn-paste', title: '1. Bring in your leads', text: 'Copy the rows from your sheet and press Paste list, or use Import for an Excel or CSV file. The dialer cleans the phone numbers for you.' },
  { target: 'btn-start', title: '2. Start calling', text: 'Start sends the first number to Linkus, which dials it. Pause stops the auto-dial at any moment.' },
  { target: 'status-buttons', title: '3. Tap the result', text: 'When the call is over, tap what happened, or press its number key. The result is saved and the next lead is called.' },
  { target: 'notes', title: '4. Notes', text: 'Type here during the call. The note is saved with the result you tap. The small buttons under the box add a phrase with one tap.' },
  { target: 'search', title: '5. Your list', text: 'Search the list here, and filter it by status next to it. Click a column header to sort: the dialer calls in the order you see.' },
  { target: 'btn-agenda', title: '6. Agenda', text: 'Callbacks, follow-ups and meetings that are due, from all your lists. A number here means something is waiting for you.' },
  { target: 'btn-pitch', title: '7. Pitch', text: 'Your pitch script and your answers to objections, next to the list while you call.' },
  { target: 'btn-mode', title: '8. Simple or full view', text: 'Simple view hides the extra tools until you want them. Full view shows everything. Nothing is turned off either way.' },
  { target: 'btn-help', title: 'That is it', text: 'Help explains every button and has this tour again. Press Done and paste your first list.' },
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
  const max = Math.max(1, ...r.days.map((d) => d.calls));
  const tile = (label: string, value: string | number, id: string, sub = '') => (
    <div className="recapItem" data-testid={'res-' + id}><b>{value}</b><span>{label}</span>{sub && <span className="small muted">{sub}</span>}</div>
  );
  return (
    <Modal title="My results" size="wide" testId="results-modal" onClose={closeModal} footer={<button className="primary" onClick={closeModal}>Close</button>}>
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
          </div>
          <h4 className="resTitle">Calls per day <span className="small muted">(dark part: conversations)</span></h4>
          <div className={'resChart' + (days > 14 ? ' dense' : '')} data-testid="res-chart" role="img" aria-label={`Calls per day for the last ${days} days`}>
            {r.days.map((d) => (
              <div key={d.day} className="resDay" data-testid="res-day" title={`${d.label}: ${d.calls} calls, ${d.conversations} conversations, ${d.pitches} pitched`}>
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
