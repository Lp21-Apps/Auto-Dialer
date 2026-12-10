import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { COUNTRY_NAMES, normKey } from '../../../shared/countries';
import { inCallingHours, leadTime, offsetText, parseOffset, zoneOf } from '../../../shared/hours';

/** The time difference worked out for a lead whose Timezone cell is empty, e.g. "+1" or "about -6". */
const autoText = (lead: Lead): string => {
  const z = zoneOf(lead);
  return z.from === 'auto' ? (z.approx ? 'about ' : '') + offsetText(z.minutes || 0) : '';
};
import { dialsWorkNumber } from '../../../shared/phone';
import { activeStatuses, isCallbackDue, isDone, isHidden, isOpen, isRemoved, statusLabel, statusToken } from '../../../shared/statuses';
import { LIST_COLUMNS, LIST_COLUMN_LABELS, type Lead, type ListColumn } from '../../../shared/types';
import { arrange, BLANK, describeView, distinct, isNarrowed, nextSort, type SortKey } from '../../../shared/view';
import { noteTags, warmFirst, type Warmth } from '../../../shared/insights';
import { wrongMobileIds } from '../../../shared/extras';
import {
  addLead, addNoteTo, bulkDelete, bulkMove, bulkRequeue, bulkStar, callLead, clearSelection, engine, importFile, isOnDnc, moveColumn, openModal, resetColumns, restartPractice,
  selectAll, setColumnWidth, setView, startPractice, toggleColumn, toggleSelect, toggleStar, useApp, warmNow,
} from '../store';
import { Dropdown } from './Header';

// Fixed column widths keep the table fast with thousands of rows (the browser does not re-measure every row).
// #, Timezone, Industry, Country, Company, Job Title, Name, Mobile, Work Number, Email, Notes, Status, Calls, actions
// Status, Calls and the action buttons stay pinned on the right while the other columns scroll sideways.
const COL_W: Record<ListColumn, number> = { timezone: 70, industry: 106, country: 100, company: 150, title: 140, name: 150, mobile: 128, work: 128, email: 170, notes: 170 };
/** The columns on screen, in the rep's order: the ones dragged to a place first, then the rest, without the hidden ones. */
export const shownColumns = (order: string[], hidden: string[]): ListColumn[] =>
  [...LIST_COLUMNS.filter((c) => order.includes(c)).sort((a, b) => order.indexOf(a) - order.indexOf(b)), ...LIST_COLUMNS.filter((c) => !order.includes(c))].filter((c) => !hidden.includes(c));
const SORTABLE: Partial<Record<ListColumn, SortKey>> = { timezone: 'timezone', industry: 'industry', country: 'country', company: 'company', title: 'title', name: 'name' };

const SORT_LABELS: Record<SortKey, string> = {
  timezone: 'Timezone', industry: 'Industry', country: 'Country', company: 'Company', title: 'Job Title', name: 'Name', status: 'Status', calls: 'Calls',
};

/** Every row has the same height, so only the rows on screen need to be drawn (a list can hold 9,999 leads). */
const ROW_H = 52;
/** With "lower rows" switched on in Settings. */
const ROW_H_COMPACT = 34;
const HEAD_H = 34;
const OVERSCAN = 12;

/** Cell text, cut to two lines. The full text shows on hover. */
const C = ({ children, title }: { children: ReactNode; title?: string }) => (
  <div className="c" title={title}>{children}</div>
);

// `due` is passed in so a row redraws when its callback time comes, even though the lead itself did not change.
const Row = memo(function Row({ lead, index, current, countdown, due, clock, auto, closed, blocked, wrongMobile, warm, cols, selected }: {
  /** The columns to draw, in order, as one string ("name,company,mobile"). */
  cols: string;
  /** Ticked for a bulk action. */
  selected: boolean;
  /** Why this lead is marked warm. Empty when it is not. */
  warm: string;
  lead: Lead; index: number; current: boolean; countdown: boolean; due: boolean;
  /** The lead's local time now ("14:32"), shown when calling hours are on. Empty otherwise. */
  clock: string;
  /** The time difference worked out from the country, when the CRM gave none. */
  auto: string;
  /** Outside calling hours right now. */
  closed: boolean;
  /** Still to be called, but its number is on the do-not-call list. */
  blocked: boolean;
  /** The mobile was marked a wrong number, so the work number is dialed. */
  wrongMobile: boolean;
}) {
  const removed = isHidden(lead);
  const viaWork = dialsWorkNumber(lead);
  // A lead that has a mobile but dials its work number still shows the mobile, greyed.
  const spareMobile = viaWork && /\d/.test(lead.mobileRaw);
  const upNext = current && countdown;
  const cells: Record<ListColumn, ReactNode> = {
    timezone: (
      <td key="timezone" className={'tz' + (closed ? ' closed' : '')} data-testid="lead-tz" title={clock ? `${clock} for this lead now${closed ? ', outside calling hours' : ''}` : auto ? `${auto}h, worked out from the country or number` : lead.timezone}>
        <div className={'c' + (auto ? ' muted' : '')}>{auto || lead.timezone}</div>
        {clock && <div className="clock" data-testid="lead-clock">{clock}{closed ? ' ⏾' : ''}</div>}
      </td>
    ),
    industry: (
      <td key="industry" data-testid="lead-industry"><C title={lead.industry}>{lead.industry}</C></td>
    ),
    country: (
      <td key="country"><C title={lead.country}>{lead.country}</C></td>
    ),
    company: (
      <td key="company" data-testid="lead-company"><C title={lead.company}>{lead.company}</C></td>
    ),
    title: (
      <td key="title" data-testid="lead-title"><C title={lead.title}>{lead.title}</C></td>
    ),
    name: (
      <td key="name">
        <div className="c nm" title={lead.name}>{lead.name || <span className="muted">No name</span>}</div>
      </td>
    ),
    mobile: (
      <td key="mobile" className={'mob' + (spareMobile ? ' unused' : '') + (wrongMobile ? ' struck' : '')} data-testid="lead-mobile"
        title={wrongMobile ? 'Marked as a wrong number: the work number is called' : spareMobile ? 'Not dialed: the work number is called' : undefined}>
        {viaWork ? (spareMobile ? lead.mobileRaw : '') : lead.number || lead.mobileRaw}
        {!viaWork && lead.numberWarning && <span className="warn">{lead.numberWarning}</span>}
      </td>
    ),
    work: (
      <td key="work" className={'mob work' + (viaWork ? '' : ' unused')} data-testid="lead-work" title={viaWork ? (spareMobile ? 'The dialer calls this work number' : 'No mobile: the dialer calls this work number') : lead.workRaw ? 'Not dialed: the mobile is called' : ''}>
        {viaWork ? lead.number : lead.workRaw}
        {viaWork && lead.numberWarning && <span className="warn">{lead.numberWarning}</span>}
      </td>
    ),
    email: (
      <td key="email" className="email" data-testid="lead-email"><C title={lead.email}>{lead.email}</C></td>
    ),
    notes: (
      <td key="notes" className="notes"><C title={lead.notes}>{lead.notes}</C></td>
    ),
  };
  return (
    <tr
      data-id={lead.id}
      data-testid="lead-row"
      className={(current ? 'isCurrent' : '') + (selected ? ' isPicked' : '')}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest('button')) openModal({ type: 'edit', leadId: lead.id });
      }}
    >
      <td className="num">
        <label className="pick"><input type="checkbox" data-testid="row-select" aria-label={'Select ' + (lead.name || 'this lead')} checked={selected} onChange={() => toggleSelect(lead.id)} /><span>{index + 1}</span></label>
      </td>
      {(cols ? cols.split(',') : []).map((c) => cells[c as ListColumn])}
      <td className="st">
        <span className={'pill ' + (upNext ? 'call' : statusToken(lead.status)) + (due && !upNext ? ' due' : '')} data-testid="lead-status" title={statusLabel(lead)}>
          {upNext ? 'Up next' : blocked ? 'Do not call' : statusLabel(lead)}
        </span>
        {warm && <span className="pill warm" data-testid="lead-warm" title={'Warm lead: ' + warm}>Warm</span>}
      </td>
      <td className="calls" data-testid="lead-calls">{lead.attempts || ''}</td>
      <td className="act">
        <button className={'ghost star' + (lead.starred ? ' on' : '')} data-testid="row-star" aria-pressed={!!lead.starred} aria-label={lead.starred ? 'Remove the star' : 'Star this lead'} title={lead.starred ? 'Starred: called first. Click to remove the star.' : 'Star this lead: it is called first and shows under Starred'} onClick={() => toggleStar(lead.id)}>{lead.starred ? '★' : '☆'}</button>{' '}
        {!removed && <button data-testid="row-call" title="Call this lead now" onClick={() => void callLead(lead.id)}>Call</button>}{' '}
        <button className="ghost" data-testid="row-note" title="Add a note to this lead" onClick={() => void addNoteTo(lead.id)}>Note</button>{' '}
        <button className="ghost" data-testid="row-edit" title="Edit" onClick={() => openModal({ type: 'edit', leadId: lead.id })}>Edit</button>
      </td>
    </tr>
  );
});

function AddLeadRow() {
  const firstRef = useRef<HTMLInputElement>(null);
  useEffect(() => firstRef.current?.focus(), []);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = Object.fromEntries(new FormData(form)) as Record<string, string>;
    if (await addLead(fd)) {
      form.reset();
      firstRef.current?.focus();
    }
  };
  return (
    <form className="addRow" data-testid="add-form" autoComplete="off" onSubmit={(e) => void onSubmit(e)}>
      <input name="timezone" placeholder="Timezone" aria-label="Timezone vs Skopje" />
      <input name="industry" placeholder="Industry" aria-label="Industry" />
      <input name="country" placeholder="Country" list="countryList" aria-label="Country" />
      <input name="company" placeholder="Company" aria-label="Company" />
      <input name="title" placeholder="Job title" aria-label="Job title" />
      <input name="name" ref={firstRef} placeholder="Name" aria-label="Name" />
      <input name="mobile" placeholder="Mobile" aria-label="Mobile" />
      <input name="work" placeholder="Work number" aria-label="Work number" />
      <input name="email" placeholder="Email" aria-label="Email" />
      <button className="primary" type="submit">Add lead</button>
    </form>
  );
}

export function ListPanel() {
  useApp((s) => s.v);
  const lists = useApp((s) => s.lists);
  const activeListId = useApp((s) => s.activeListId);
  const extra = useApp((s) => s.settings.extraStatuses);
  const hours = useApp((s) => s.settings);
  // Local times and "outside hours" marks need a fresh look every half minute.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const search = useApp((s) => s.search);
  const filter = useApp((s) => s.filter);
  const focus = useApp((s) => s.focus);
  const view = useApp((s) => s.view);
  const wrapRef = useRef<HTMLDivElement>(null);
  const rowH = hours.compactRows ? ROW_H_COMPACT : ROW_H;
  const columns = shownColumns(hours.columnOrder, hours.hiddenColumns);
  const cols = columns.join(',');
  // While a column edge is dragged its width follows the mouse; it is saved when the mouse is let go.
  const [dragW, setDragW] = useState<{ col: ListColumn; w: number } | null>(null);
  const widthOf = (c: ListColumn) => (dragW?.col === c ? dragW.w : hours.columnWidths[c] || COL_W[c]);
  const COL_WIDTHS = [58, ...columns.map(widthOf), 150, 46, 168];
  const col = (c: ListColumn) => !hours.hiddenColumns.includes(c);
  const selected = useApp((s) => s.selected);
  const picked = useMemo(() => new Set(selected), [selected]);
  const [dragCol, setDragCol] = useState<ListColumn | null>(null);
  const grip = (c: ListColumn) => (
    <span
      className="colGrip"
      data-testid={'grip-' + c}
      title="Drag to make this column wider or narrower"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startW = widthOf(c);
        let w = startW;
        const move = (ev: MouseEvent) => {
          w = Math.max(50, Math.min(600, Math.round(startW + ev.clientX - startX)));
          setDragW({ col: c, w });
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          setDragW(null);
          if (w !== startW) setColumnWidth(c, w);
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      }}
    />
  );
  // A header can be dragged onto another one: the column moves to that place.
  const dragProps = (c: ListColumn) => ({
    draggable: true,
    'data-col': c,
    onDragStart: (e: DragEvent<HTMLTableCellElement>) => {
      setDragCol(c);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', c);
    },
    onDragOver: (e: DragEvent<HTMLTableCellElement>) => {
      if (dragCol && dragCol !== c) e.preventDefault();
    },
    onDrop: (e: DragEvent<HTMLTableCellElement>) => {
      e.preventDefault();
      if (dragCol && dragCol !== c) moveColumn(dragCol, c);
      setDragCol(null);
    },
    onDragEnd: () => setDragCol(null),
  });
  // Adding a lead by hand is rare next to pasting a list, so its row of boxes stays folded away until asked for.
  const addOpen = useApp((s) => s.addLeadOpen);
  const setAddOpen = (addLeadOpen: boolean) => useApp.setState({ addLeadOpen });

  const { leads, state } = engine;
  const list = lists.find((l) => l.id === activeListId);
  const heldCount = useMemo(() => leads.filter((l) => l.holdUntil != null && l.status !== 'Calling').length, [leads]);
  const removedCount = useMemo(() => leads.filter((l) => isRemoved(l) && l.holdUntil == null).length, [leads]);
  const listed = leads.length - removedCount - heldCount;
  // A callback whose number is on the do-not-call list is not dialed, so it does not count as due.
  const dueNow = (l: Lead) => isCallbackDue(l) && !isOnDnc(l.number);
  const dueCount = leads.filter(dueNow).length;
  const wrongIds = useMemo(() => wrongMobileIds(leads, engine.records), [leads, engine.records]);

  const warm: Map<string, Warmth> = warmNow();
  const quick = hours.quickNotes;
  const tags = useMemo(() => noteTags(leads, quick), [leads, quick]);
  const filterOptions = useMemo<[string, string][]>(
    () => [
      ['all', 'All statuses'], ['open', 'To call'], ['done', 'Done'], ['Queued', 'Queued'], ['retry', 'Retry queued'],
      ['hold', 'On hold (2 weeks after 5 calls)'],
      ['cbdue', 'Callbacks and follow-ups due now'],
      ['starred', 'Starred'],
      ['warm', 'Warm leads'],
      ['closed', 'Outside calling hours now'],
      ...activeStatuses(extra).map((s) => [s.key, s.removes ? `${s.key} (removed)` : s.key] as [string, string]),
    ],
    [extra],
  );
  const f = filterOptions.some((o) => o[0] === filter) ? filter : 'all';
  const filterCount = [f !== 'all', !!view.country, !!view.industry, !!view.tag, view.warmFirst].filter(Boolean).length;

  const visible = useMemo(() => {
    const q = normKey(search);
    const qDigits = search.replace(/\D/g, '');
    const out: { lead: Lead; index: number }[] = [];
    let index = -1;
    const pool = arrange(leads, view);
    (view.warmFirst && !view.sort ? warmFirst(pool, warm) : pool).forEach((l) => {
      // Not Interested leads are out of the dialer list. They only show under their own filter.
      const held = l.holdUntil != null && l.status !== 'Calling';
      if (f === 'hold' ? !held : held || (isRemoved(l) && l.status !== f)) return;
      index++;
      if (f === 'cbdue' && !dueNow(l)) return;
      if (f === 'closed' && (inCallingHours(l, hours) || !isOpen(l))) return;
      if (f === 'open' && !isOpen(l)) return;
      if (f === 'done' && !isDone(l)) return;
      if (f === 'retry' && !l.pendingRetry) return;
      if (f === 'warm' && !warm.has(l.id)) return;
      if (f === 'starred' && !l.starred) return;
      if (!['all', 'open', 'done', 'retry', 'hold', 'cbdue', 'closed', 'warm', 'starred'].includes(f) && l.status !== f) return;
      if (q || qDigits) {
        const text = normKey([l.name, l.company, l.title, l.industry, l.country, l.timezone, l.mobileRaw, l.workRaw, l.email, l.number, l.notes].join(' '));
        const textHit = !!q && text.includes(q);
        const digitHit = qDigits.length >= 3 && (l.number + ' ' + l.workRaw).replace(/\D/g, '').includes(qDigits);
        if (!textHit && !digitHit) return;
      }
      out.push({ lead: l, index });
    });
    return out;
  }, [leads, view, warm, search, f, hours.callingHours, hours.callFrom, hours.callTo, hours.skipWeekends, f === 'cbdue' || f === 'open' || f === 'done' || f === 'closed' ? Math.floor(Date.now() / 20_000) : 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // Only the rows in view (plus a few above and below) are drawn.
  const [port, setPort] = useState({ top: 0, height: 600 });
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const read = () => setPort((v) => (v.top === el.scrollTop && v.height === el.clientHeight ? v : { top: el.scrollTop, height: el.clientHeight }));
    read();
    el.addEventListener('scroll', read, { passive: true });
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', read);
      ro.disconnect();
    };
  }, []);
  const first = Math.max(0, Math.floor(port.top / rowH) - OVERSCAN);
  const last = Math.min(visible.length, Math.ceil((port.top + port.height) / rowH) + OVERSCAN);
  const shown = visible.slice(first, last);

  // Keep the current lead's row in view.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  useEffect(() => {
    const el = wrapRef.current;
    if (!focus || !el) return;
    const i = visibleRef.current.findIndex((x) => x.lead.id === focus.id);
    if (i < 0) return;
    const rowTop = i * rowH;
    const room = el.clientHeight - HEAD_H;
    if (rowTop < el.scrollTop) el.scrollTo({ top: rowTop, behavior: 'smooth' });
    else if (rowTop + rowH > el.scrollTop + room) el.scrollTo({ top: rowTop + rowH - room, behavior: 'smooth' });
  }, [focus, rowH]);

  const countries = useMemo(() => distinct(leads, 'country'), [leads]);
  const industries = useMemo(() => distinct(leads, 'industry'), [leads]);
  // A header you can click to sort: ascending, descending, then back to the list order.
  const sortHead = (key: SortKey, label: string, title = '', className = '', more: Record<string, unknown> = {}, tail: ReactNode = null) => {
    const on = view.sort?.key === key ? view.sort.dir : null;
    return (
      <th
        className={`sortable ${className}${on ? ' sorted' : ''}`}
        data-testid={'sort-' + key}
        title={(title ? title + '. ' : '') + 'Click to sort. The dialer calls in the order shown.'}
        aria-sort={on === 'asc' ? 'ascending' : on === 'desc' ? 'descending' : 'none'}
        onClick={() => setView({ sort: nextSort(view.sort, key) })}
        {...more}
      >
        {label}
        <span className="arrow">{on === 'asc' ? ' ▲' : on === 'desc' ? ' ▼' : ''}</span>
        {tail}
      </th>
    );
  };

  return (
    <section className="card listPanel" aria-label="Call list">
      <div className="listHead">
        <h2 data-testid="list-title">
          {list?.name || 'Call list'}
          <span className="count" data-testid="list-count">
            {listed} lead{listed === 1 ? '' : 's'}
            {removedCount > 0 && `, ${removedCount} removed`}
            {heldCount > 0 && `, ${heldCount} on hold`}
          </span>
          {dueCount > 0 && (
            <button className="dueChip" data-testid="due-chip" title="Show the callbacks and follow-ups that are due" onClick={() => useApp.setState({ filter: 'cbdue' })}>
              {dueCount} due now
            </button>
          )}
        </h2>
        <input
          type="search"
          data-testid="search"
          placeholder="Search name, company, industry, number"
          value={search}
          onChange={(e) => useApp.setState({ search: e.target.value })}
        />
        <Dropdown label={filterCount ? `Filter (${filterCount})` : 'Filter'} testId="btn-filter" on={filterCount > 0}>
          <div className="colMenu filterMenu" data-testid="filter-menu" onClick={(e) => e.stopPropagation()}>
            <div className="small muted">Show part of the list. The dialer only calls the leads shown.</div>
            <select data-testid="filter-country" className={view.country ? 'on' : ''} title="Work on one country. The dialer only calls the leads shown." value={view.country} onChange={(e) => setView({ country: e.target.value })}>
              <option value="">All countries</option>
              {countries.map((c) => (
                <option key={c.value} value={c.value}>{c.value === BLANK ? 'No country' : c.value} ({c.count})</option>
              ))}
            </select>
            <select data-testid="filter-industry" className={view.industry ? 'on' : ''} title="Work on one industry. The dialer only calls the leads shown." value={view.industry} onChange={(e) => setView({ industry: e.target.value })}>
              <option value="">All industries</option>
              {industries.map((c) => (
                <option key={c.value} value={c.value}>{c.value === BLANK ? 'No industry' : c.value} ({c.count})</option>
              ))}
            </select>
            {(tags.length > 0 || view.tag) && (
              <select data-testid="filter-tag" className={'adv' + (view.tag ? ' on' : '')} title="Work on the leads whose notes carry one of your quick-note phrases. The dialer only calls the leads shown." value={view.tag} onChange={(e) => setView({ tag: e.target.value })}>
                <option value="">All notes</option>
                {view.tag && !tags.some((t) => t.tag === view.tag) && <option value={view.tag}>{view.tag} (0)</option>}
                {tags.map((t) => (
                  <option key={t.tag} value={t.tag}>{t.tag} ({t.count})</option>
                ))}
              </select>
            )}
            {(warm.size > 0 || view.warmFirst) && (
              <label className={'check warmFirst adv' + (view.warmFirst ? ' on' : '')} title="Call the warm leads before the others: people you spoke to before, long calls, promising notes">
                <input type="checkbox" data-testid="warm-first" checked={view.warmFirst} onChange={(e) => setView({ warmFirst: e.target.checked })} /> Warm first ({warm.size})
              </label>
            )}
            <select data-testid="filter" className={f !== 'all' ? 'on' : ''} title="Filter by status" value={f} onChange={(e) => useApp.setState({ filter: e.target.value })}>
              {filterOptions.map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
            {filterCount > 0 && (
              <button className="ghost small" data-testid="filter-clear" onClick={() => { useApp.setState({ filter: 'all' }); setView({ country: '', industry: '', tag: '', warmFirst: false }); }}>Clear the filters</button>
            )}
          </div>
        </Dropdown>
        <Dropdown label={hours.hiddenColumns.length ? `Columns (${hours.hiddenColumns.length} hidden)` : 'Columns'} testId="btn-columns">
          <div className="colMenu" data-testid="columns-menu" onClick={(e) => e.stopPropagation()}>
            <div className="small muted">Untick what you do not need to see. Nothing is deleted: the details stay with the lead and in your exports.</div>
            {LIST_COLUMNS.map((c) => (
              <label key={c} className="check">
                <input type="checkbox" data-testid={'col-' + c} checked={col(c)} onChange={() => toggleColumn(c)} /> {LIST_COLUMN_LABELS[c]}
              </label>
            ))}
            <div className="small muted">Drag a column title in the list to move it, or its right edge to change its width.</div>
            {(hours.hiddenColumns.length > 0 || hours.columnOrder.length > 0 || Object.keys(hours.columnWidths).length > 0) && (
              <button className="ghost small" data-testid="col-all" title="Every column back, in the standard order and width" onClick={resetColumns}>Show all columns, standard layout</button>
            )}
          </div>
        </Dropdown>
      </div>
      {(isNarrowed(view) || view.sort || view.warmFirst) && (
        <div className="viewBar" data-testid="view-bar">
          <span>
            {isNarrowed(view) ? <>The dialer is working on <b>{describeView(view)}</b> only. </> : null}
            {view.sort ? <>Calling order: <b>{SORT_LABELS[view.sort.key]}</b>, {view.sort.dir === 'asc' ? 'A to Z / low to high' : 'Z to A / high to low'}.</> : null}
            {view.warmFirst ? (view.sort ? <> Warm first waits while you sort by a column.</> : <>Calling order: <b>warm leads first</b>.</>) : null}
          </span>
          <button className="ghost" data-testid="view-reset" onClick={() => setView({ sort: null, country: '', industry: '', tag: '', warmFirst: false })}>Back to the full list</button>
        </div>
      )}
      {list?.practice && (
        <div className="viewBar practiceBar" data-testid="practice-bar">
          <span><b>Practice list.</b> Nothing is really dialed here, and these calls do not count in your numbers. Press Start and try every button.</span>
          <button className="ghost" data-testid="practice-restart" onClick={() => void restartPractice()}>Start over</button>
        </div>
      )}
      {selected.length > 0 && (
        <div className="bulkBar" data-testid="bulk-bar">
          <b data-testid="bulk-count">{selected.length} selected</b>
          <button className="small" data-testid="bulk-star" onClick={() => bulkStar(true)}>★ Star</button>
          <button className="small" data-testid="bulk-unstar" onClick={() => bulkStar(false)}>Remove star</button>
          <button className="small" data-testid="bulk-requeue" title="Back to Queued with a fresh call count" onClick={() => void bulkRequeue()}>Back in the queue</button>
          {lists.length > 1 && (
            <select data-testid="bulk-move" title="Move the selected leads, with their history, to another list" value="" onChange={(e) => e.target.value && void bulkMove(e.target.value)}>
              <option value="">Move to…</option>
              {lists.filter((l) => l.id !== activeListId).map((l) => (<option key={l.id} value={l.id}>{l.name}</option>))}
            </select>
          )}
          <button className="small danger" data-testid="bulk-delete" onClick={() => void bulkDelete()}>Delete</button>
          <button className="small ghost" data-testid="bulk-clear" onClick={clearSelection}>Clear</button>
        </div>
      )}
      {addOpen && (
        <div className="addWrap">
          <AddLeadRow />
          <button className="ghost small" data-testid="add-close" title="Close the boxes for adding a lead" aria-label="Close" onClick={() => setAddOpen(false)}>✕</button>
        </div>
      )}
      <div className="tableWrap" ref={wrapRef}>
        {leads.length > 0 && (
          <table className={'leads' + (hours.compactRows ? ' compact' : '')} style={{ minWidth: COL_WIDTHS.reduce((a, b) => a + b, 0) }}>
            <colgroup>
              {COL_WIDTHS.map((w, i) => (<col key={i} style={{ width: w }} />))}
            </colgroup>
            <thead>
              <tr>
                <th className="num">
                  <input type="checkbox" data-testid="select-all" aria-label="Select all the leads shown" title="Select all the leads shown"
                    checked={visible.length > 0 && visible.every((x) => picked.has(x.lead.id))} onChange={() => selectAll(visible.map((x) => x.lead.id))} />
                </th>
                {columns.map((c) =>
                  SORTABLE[c]
                    ? sortHead(SORTABLE[c]!, LIST_COLUMN_LABELS[c], c === 'timezone' ? 'Timezone vs Skopje' : '', dragCol === c ? 'dragging' : '', { key: c, ...dragProps(c) }, grip(c))
                    : <th key={c} className={dragCol === c ? 'dragging' : ''} {...dragProps(c)}>{LIST_COLUMN_LABELS[c]}{grip(c)}</th>,
                )}
                {sortHead('status', 'Status', '', 'st')}
                {sortHead('calls', 'Calls', 'Number of calls made to this lead', 'calls')}
                <th className="act" />
              </tr>
            </thead>
            <tbody data-testid="lead-body">
              {first > 0 && <tr className="spacer" style={{ height: first * rowH }}><td colSpan={COL_WIDTHS.length} /></tr>}
              {shown.map(({ lead, index }) => (
                <Row key={lead.id} lead={lead} index={index} current={lead.id === state.currentLeadId} countdown={state.countdown != null} due={isCallbackDue(lead) && !isOnDnc(lead.number)}
                  clock={hours.callingHours && parseOffset(lead) != null ? leadTime(lead) : ''}
                  auto={autoText(lead)}
                  cols={cols}
                  selected={picked.has(lead.id)}
                  blocked={isOpen(lead) && isOnDnc(lead.number)}
                  wrongMobile={wrongIds.has(lead.id)}
                  warm={warm.get(lead.id)?.reasons.join('. ') || ''}
                  closed={hours.callingHours && isOpen(lead) && !isCallbackDue(lead) && !inCallingHours(lead, hours)}
                />
              ))}
              {last < visible.length && <tr className="spacer" style={{ height: (visible.length - last) * rowH }}><td colSpan={COL_WIDTHS.length} /></tr>}
            </tbody>
          </table>
        )}
        {!leads.length && (
          <div className="empty" data-testid="empty-state">
            <div className="big">This list is empty</div>
            <div>Copy rows from Excel or Google Sheets (with or without a header row) and paste them in, import a file, or add a lead by hand.</div>
            <div className="row">
              <button className="primary" onClick={() => openModal({ type: 'import' })}>Paste list</button>
              <button onClick={() => void importFile()}>Import file</button>
              <button onClick={() => setAddOpen(true)}>Add one by hand</button>
              <button data-testid="btn-sample" title="A list of invented leads for learning the app. Nothing is dialed." onClick={() => void startPractice()}>Try the practice list</button>
            </div>
          </div>
        )}
        {leads.length > 0 && !visible.length && <div className="empty">No leads to show here.</div>}
      </div>
      <datalist id="countryList">
        {COUNTRY_NAMES.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
    </section>
  );
}
