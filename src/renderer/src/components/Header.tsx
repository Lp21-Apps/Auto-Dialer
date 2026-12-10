import { useEffect, useRef, useState, type ReactNode } from 'react';
import { groupAgenda } from '../../../shared/daily';
import { syncChip } from '../../../shared/sheetsync';
import {
  agendaNow, clearLeads, deleteList, dismissBulkUndo, dismissSetup, duplicateList, exportList, importFile, installUpdate, checkUpdates, newList, openModal,
  renameList, requeueNoAnswer, resetStatuses, sheetPull, sheetPush, startPractice, startTour, switchList, testDial, togglePitch, toggleSimple, undoBulk, useApp,
} from '../store';

/** A button that opens a small menu. Closes on any click or Escape. */
export function Dropdown({ label, testId, ghost, adv, on, children }: { label: string; testId?: string; ghost?: boolean; adv?: boolean; on?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const t = setTimeout(() => document.addEventListener('click', close), 0);
    document.addEventListener('keydown', key);
    return () => {
      clearTimeout(t);
      document.removeEventListener('click', close);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div className={'dropdown' + (adv ? ' adv' : '')} ref={ref}>
      <button className={(ghost ? 'ghost' : '') + (on ? ' on' : '')} aria-haspopup="true" aria-expanded={open} data-testid={testId} onClick={() => setOpen((o) => !o)}>
        {label} ▾
      </button>
      <div className={'menu' + (open ? ' open' : '')} role="menu">
        {children}
      </div>
    </div>
  );
}

export function Header() {
  const lists = useApp((s) => s.lists);
  const activeListId = useApp((s) => s.activeListId);
  const testMode = useApp((s) => s.settings.testMode);
  const practice = !!lists.find((l) => l.id === activeListId)?.practice;
  const pitchOpen = useApp((s) => s.settings.pitchOpen);
  const sheet = useApp((s) => s.sheet);
  const sheetBusy = sheet.busy;
  const sheetOn = !!sheet.url && sheet.hasKey;
  // Shown only with a sheet connected and something to say. A problem shows in Simple view too.
  const chip = sheetOn ? syncChip(sheet) : null;
  const simple = useApp((s) => s.settings.simpleMode);
  const version = useApp((s) => s.boot?.appVersion || '');
  const update = useApp((s) => s.update);
  const newer = update.state === 'available' || update.state === 'downloading' || update.state === 'ready' || update.state === 'manual' ? update.version : '';
  useApp((s) => s.agenda);
  useApp((s) => s.v);
  const ag = groupAgenda(agendaNow());
  // The header can take two rows on a narrow window. Panels that sit under it follow its real height.
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = top.current;
    if (!el) return;
    const apply = () => document.documentElement.style.setProperty('--top-h', el.offsetHeight + 'px');
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const dueToday = ag.overdue.length + ag.today.length;

  return (
    <header className="top" ref={top}>
      <div className="brand">
        <span className="dot" />
        <span className="name">Auto-Next Dialer</span>
        <button
          className="ver"
          data-testid="app-version"
          title={newer ? `You are on version ${version}. Version ${newer} is newer. Click to check again.` : `Version ${version}. Click to check for a newer one.`}
          onClick={() => void checkUpdates()}
        >
          v{version}
        </button>
        {newer && <span className="tag old" data-testid="old-version">Older version</span>}
        {testMode && <span className="tag" data-testid="test-mode-badge">Test mode</span>}
        {practice && <span className="tag" data-testid="practice-badge">Practice</span>}
      </div>
      <div className="campaign">
        <label htmlFor="listSel" className="sr">List</label>
        <select id="listSel" data-testid="list-select" title="Switch call list" value={activeListId} onChange={(e) => void switchList(e.target.value)}>
          {lists.map((l) => (
            <option key={l.id} value={l.id}>{l.name} ({l.leadCount})</option>
          ))}
        </select>
        <Dropdown label="List options" testId="list-options" ghost>
          <button role="menuitem" onClick={() => void newList()}>New list</button>
          <button role="menuitem" onClick={() => void renameList()}>Rename this list</button>
          <button role="menuitem" onClick={() => void duplicateList()}>Duplicate list (statuses reset)</button>
          <hr />
          <button role="menuitem" onClick={requeueNoAnswer}>Re-queue all No Answer and Voicemail leads</button>
          <button role="menuitem" onClick={() => void resetStatuses()}>Reset all statuses to Queued</button>
          <button role="menuitem" data-testid="open-stale" onClick={() => openModal({ type: 'stale' })}>Clean up old leads…</button>
          <hr className="adv" />
          <button role="menuitem" className="adv" data-testid="open-dnc" onClick={() => openModal({ type: 'dnc' })}>Do-not-call list…</button>
          <button role="menuitem" className="adv" data-testid="open-emails" onClick={() => openModal({ type: 'emails' })}>Email templates…</button>
          <button role="menuitem" className="adv" data-testid="open-objections" onClick={() => openModal({ type: 'objections' })}>Objection answers…</button>
          <hr />
          <button role="menuitem" className="danger" onClick={() => void clearLeads()}>Remove all leads</button>
          <button role="menuitem" className="danger" onClick={() => void deleteList()}>Delete this list</button>
        </Dropdown>
      </div>
      <div className="spacer" />
      {chip && (
        <button className={'sheetChip ' + chip.tone + (chip.tone === 'ok' ? ' adv' : '')} data-testid="sheet-chip" title={chip.title} onClick={() => openModal({ type: 'sheets' })}>
          {chip.text}
        </button>
      )}
      <div className="actions">
        <button data-testid="btn-agenda" className={ag.overdue.length ? 'attn' : ''} title="Callbacks, follow-ups and meetings that are due, from every list. Key: A" onClick={() => openModal({ type: 'agenda' })}>
          Agenda{dueToday ? <span className="badge" data-testid="agenda-badge">{dueToday}</span> : null}
        </button>
        <button data-testid="btn-find" title="Find a person in any list. Key: F" onClick={() => openModal({ type: 'search' })}>Find</button>
        <Dropdown label="Add leads" testId="btn-add">
          <button role="menuitem" data-testid="btn-paste" title="Copy the rows in Excel or Google Sheets, then paste them here" onClick={() => openModal({ type: 'import' })}>Paste a list<span className="hint">copied from Excel or Google Sheets</span></button>
          <button role="menuitem" data-testid="btn-import" onClick={() => void importFile()}>Import a file<span className="hint">Excel (.xlsx) or CSV</span></button>
          <button role="menuitem" className="adv" data-testid="sheet-pull" disabled={sheetBusy} onClick={() => void sheetPull()}>Get leads from Google Sheets<span className="hint">{sheetBusy ? 'working…' : 'from the sheet you connected'}</span></button>
          <hr />
          <button role="menuitem" data-testid="btn-add-lead" onClick={() => useApp.setState({ addLeadOpen: true })}>Add one by hand</button>
        </Dropdown>
        <Dropdown label={sheetBusy ? 'Export…' : 'Export'} testId="btn-export">
          <button role="menuitem" data-testid="export-xlsx" onClick={() => void exportList('xlsx')}>Excel (.xlsx)</button>
          <button role="menuitem" data-testid="export-csv" onClick={() => void exportList('csv')}>CSV</button>
          <hr />
          <button role="menuitem" data-testid="export-crm-copy" onClick={() => void exportList('crm-copy')}>CRM sheet layout: copy, to paste into Google Sheets</button>
          <button role="menuitem" data-testid="export-crm-xlsx" onClick={() => void exportList('crm-xlsx')}>CRM sheet layout (.xlsx)</button>
          <hr />
          <button role="menuitem" onClick={() => void exportList('log-xlsx')}>Call log, one row per call (.xlsx)</button>
          <button role="menuitem" onClick={() => void exportList('log-csv')}>Call log, one row per call (CSV)</button>
          {/* With a sheet connected, sending results by hand stays in Simple view too: the messages about the sheet point here. */}
          <hr className={sheetOn ? '' : 'adv'} />
          <button role="menuitem" className={sheetOn ? '' : 'adv'} data-testid="sheet-push" disabled={sheetBusy} onClick={() => void sheetPush()}>Send results to Google Sheets</button>
          <button role="menuitem" className="adv" data-testid="sheet-setup" onClick={() => openModal({ type: 'sheets' })}>Set up Google Sheets…</button>
        </Dropdown>
        <button data-testid="btn-pitch" className={pitchOpen ? 'primary' : ''} title="Show or hide your pitch script. Key: T" onClick={togglePitch}>Pitch</button>
        <button data-testid="btn-settings" onClick={() => openModal({ type: 'settings' })}>Settings</button>
        <Dropdown label="Help" testId="btn-help-menu">
          <button role="menuitem" data-testid="btn-help" onClick={() => openModal({ type: 'help' })}>How everything works</button>
          <button role="menuitem" data-testid="help-keys" onClick={() => openModal({ type: 'keys' })}>Keyboard shortcuts<span className="hint">key: ?</span></button>
          <button role="menuitem" data-testid="menu-tour" onClick={startTour}>Show the short tour again</button>
          <button role="menuitem" data-testid="menu-practice" onClick={() => void startPractice()}>Practice list<span className="hint">invented leads, nothing is dialed</span></button>
          <hr />
          <button
            role="menuitem"
            data-testid="btn-mode"
            aria-pressed={simple}
            title={simple ? 'Simple view is on: the extra tools are hidden. Click to show everything.' : 'Hide the extra tools and keep only the basics.'}
            onClick={toggleSimple}
          >
            {simple ? 'Full view' : 'Simple view'}
            <span className="hint">{simple ? 'show every tool again' : 'hide the extra tools'}</span>
          </button>
        </Dropdown>
      </div>
    </header>
  );
}

export function Banners() {
  const setupDismissed = useApp((s) => s.settings.setupDismissed);
  const update = useApp((s) => s.update);
  const bulkUndo = useApp((s) => s.bulkUndo);
  const version = useApp((s) => s.boot?.appVersion || '');
  return (
    <>
      {bulkUndo && (
        <div className="banner undoBar" data-testid="bulk-undo">
          <div className="grow"><p><b>{bulkUndo.text}</b> You can still take this back.</p></div>
          <div className="btns">
            <button className="primary" data-testid="bulk-undo-btn" onClick={() => void undoBulk()}>Undo</button>
            <button className="ghost" title="Keep the change and hide this" onClick={dismissBulkUndo}>Dismiss</button>
          </div>
        </div>
      )}
      {(update.state === 'available' || update.state === 'downloading') && (
        <div className="banner update" data-testid="update-banner">
          <div className="grow">
            <p>
              <b>You are on an older version ({version}).</b> Version {update.version} is downloading in the background
              {update.state === 'downloading' && update.percent != null ? ` (${update.percent}%)` : ''}. You can keep calling.
            </p>
          </div>
        </div>
      )}
      {update.state === 'ready' && (
        <div className="banner update" data-testid="update-banner">
          <div className="grow">
            <p><b>You are on an older version ({version}). Version {update.version} is ready.</b> It installs by itself the next time you close the app.</p>
          </div>
          <div className="btns">
            <button data-testid="update-restart" onClick={() => void installUpdate()}>Restart now</button>
          </div>
        </div>
      )}
      {update.state === 'manual' && (
        <div className="banner undoBar" data-testid="update-banner">
          <div className="grow">
            <p><b>You are on an older version ({version}).</b> Version {update.version} is out, but it could not be downloaded by itself. Get the installer and run it; your lists stay.</p>
          </div>
          <div className="btns">
            <button className="primary" data-testid="update-download" onClick={() => void window.api.openDownloads()}>Get version {update.version}</button>
          </div>
        </div>
      )}
      {!setupDismissed && (
        <div className="banner" data-testid="setup-banner">
          <div className="grow">
            <p>
              <b>One-time setup:</b> make Linkus Desktop the phone app in Windows so numbers open there. Windows Settings &gt; Apps &gt; Default
              apps &gt; search <b>TEL</b> &gt; choose <b>Linkus Desktop Client</b>. Then press <b>Test dial</b> to check it.
            </p>
          </div>
          <div className="btns">
            <button onClick={() => void window.api.openDefaultApps()}>Open Default apps</button>
            <button onClick={() => void testDial()}>Test dial</button>
            <button className="ghost" onClick={() => openModal({ type: 'help' })}>More help</button>
            <button className="ghost" data-testid="setup-dismiss" title="Hide" onClick={dismissSetup}>Got it</button>
          </div>
        </div>
      )}
    </>
  );
}
