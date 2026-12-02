import { memo, useEffect, useMemo, useRef, type FormEvent } from 'react';
import { COUNTRY_NAMES, normKey } from '../../../shared/countries';
import { activeStatuses, isDone, isOpen, isRemoved, statusLabel, statusToken } from '../../../shared/statuses';
import type { Lead } from '../../../shared/types';
import { addLead, addNoteTo, callLead, engine, importFile, loadSample, openModal, useApp } from '../store';

const Row = memo(function Row({ lead, index, current, countdown }: { lead: Lead; index: number; current: boolean; countdown: boolean }) {
  const removed = isRemoved(lead);
  const upNext = current && countdown;
  return (
    <tr
      data-id={lead.id}
      data-testid="lead-row"
      className={current ? 'isCurrent' : ''}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest('button')) openModal({ type: 'edit', leadId: lead.id });
      }}
    >
      <td className="num">{index + 1}</td>
      <td>
        <div className="nm">{lead.name || <span className="muted">No name</span>}</div>
        <div className="co">{[lead.title, lead.company].filter(Boolean).join(', ')}</div>
      </td>
      <td>{lead.country}</td>
      <td className="mob">
        {lead.number || lead.mobileRaw}
        {lead.numberWarning && <span className="warn">{lead.numberWarning}</span>}
      </td>
      <td>
        <span className={'pill ' + (upNext ? 'call' : statusToken(lead.status))} data-testid="lead-status">
          {upNext ? 'Up next' : statusLabel(lead)}
        </span>
      </td>
      <td data-testid="lead-calls">{lead.attempts || ''}</td>
      <td className="notes">
        <div title={lead.notes}>{lead.notes}</div>
      </td>
      <td className="act">
        {!removed && <button data-testid="row-call" title="Call this lead now" onClick={() => void callLead(lead.id)}>Call</button>}{' '}
        <button className="ghost" data-testid="row-note" title="Add a note to this lead" onClick={() => void addNoteTo(lead.id)}>Note</button>{' '}
        <button className="ghost" data-testid="row-edit" title="Edit" onClick={() => openModal({ type: 'edit', leadId: lead.id })}>Edit</button>
      </td>
    </tr>
  );
});

function AddLeadRow() {
  const nameRef = useRef<HTMLInputElement>(null);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = Object.fromEntries(new FormData(form)) as Record<string, string>;
    if (await addLead(fd)) {
      form.reset();
      nameRef.current?.focus();
    }
  };
  return (
    <form className="addRow" data-testid="add-form" autoComplete="off" onSubmit={(e) => void onSubmit(e)}>
      <input name="name" ref={nameRef} placeholder="Name" aria-label="Name" />
      <input name="company" placeholder="Company" aria-label="Company" />
      <input name="title" placeholder="Job title" aria-label="Job title" />
      <input name="country" placeholder="Country" list="countryList" aria-label="Country" />
      <input name="mobile" placeholder="Mobile" aria-label="Mobile" />
      <button className="primary" type="submit">Add lead</button>
    </form>
  );
}

export function ListPanel() {
  useApp((s) => s.v);
  const lists = useApp((s) => s.lists);
  const activeListId = useApp((s) => s.activeListId);
  const extra = useApp((s) => s.settings.extraStatuses);
  const search = useApp((s) => s.search);
  const filter = useApp((s) => s.filter);
  const focus = useApp((s) => s.focus);
  const wrapRef = useRef<HTMLDivElement>(null);

  const { leads, state } = engine;
  const list = lists.find((l) => l.id === activeListId);
  const removedCount = useMemo(() => leads.filter(isRemoved).length, [leads]);

  const filterOptions = useMemo<[string, string][]>(
    () => [
      ['all', 'All statuses'], ['open', 'To call'], ['done', 'Done'], ['Queued', 'Queued'], ['retry', 'Retry queued'],
      ...activeStatuses(extra).map((s) => [s.key, s.removes ? `${s.key} (removed)` : s.key] as [string, string]),
    ],
    [extra],
  );
  const f = filterOptions.some((o) => o[0] === filter) ? filter : 'all';

  const visible = useMemo(() => {
    const q = normKey(search);
    const qDigits = search.replace(/\D/g, '');
    const out: { lead: Lead; index: number }[] = [];
    let index = -1;
    leads.forEach((l) => {
      // Not Interested leads are out of the dialer list. They only show under their own filter.
      if (isRemoved(l) && l.status !== f) return;
      index++;
      if (f === 'open' && !isOpen(l)) return;
      if (f === 'done' && !isDone(l)) return;
      if (f === 'retry' && !l.pendingRetry) return;
      if (!['all', 'open', 'done', 'retry'].includes(f) && l.status !== f) return;
      if (q || qDigits) {
        const text = normKey([l.name, l.company, l.title, l.country, l.mobileRaw, l.number, l.notes].join(' '));
        const textHit = !!q && text.includes(q);
        const digitHit = qDigits.length >= 3 && l.number.replace(/\D/g, '').includes(qDigits);
        if (!textHit && !digitHit) return;
      }
      out.push({ lead: l, index });
    });
    return out;
  }, [leads, search, f]);

  // Keep the current lead's row in view.
  useEffect(() => {
    if (!focus) return;
    const tr = wrapRef.current?.querySelector(`tr[data-id="${CSS.escape(focus.id)}"]`);
    tr?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focus]);

  return (
    <section className="card listPanel" aria-label="Call list">
      <div className="listHead">
        <h2 data-testid="list-title">
          {list?.name || 'Call list'}
          <span className="count" data-testid="list-count">
            {leads.length - removedCount} lead{leads.length - removedCount === 1 ? '' : 's'}
            {removedCount > 0 && `, ${removedCount} removed`}
          </span>
        </h2>
        <input
          type="search"
          data-testid="search"
          placeholder="Search name, company, number"
          value={search}
          onChange={(e) => useApp.setState({ search: e.target.value })}
        />
        <select data-testid="filter" title="Filter by status" value={f} onChange={(e) => useApp.setState({ filter: e.target.value })}>
          {filterOptions.map(([v, label]) => (
            <option key={v} value={v}>{label}</option>
          ))}
        </select>
      </div>
      <AddLeadRow />
      <div className="tableWrap" ref={wrapRef}>
        {leads.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>#</th><th>Lead</th><th>Country</th><th>Mobile</th><th>Status</th>
                <th title="Number of calls made to this lead">Calls</th><th>Notes</th><th />
              </tr>
            </thead>
            <tbody data-testid="lead-body">
              {visible.map(({ lead, index }) => (
                <Row key={lead.id} lead={lead} index={index} current={lead.id === state.currentLeadId} countdown={state.countdown != null} />
              ))}
            </tbody>
          </table>
        )}
        {!leads.length && (
          <div className="empty" data-testid="empty-state">
            <div className="big">This list is empty</div>
            <div>Copy rows from Excel or Google Sheets (with or without a header row) and paste them in, import a file, or add a lead above.</div>
            <div className="row">
              <button className="primary" onClick={() => openModal({ type: 'import' })}>Paste list</button>
              <button onClick={() => void importFile()}>Import file</button>
              <button data-testid="btn-sample" onClick={loadSample}>Try with sample leads</button>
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
