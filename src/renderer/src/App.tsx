import { useEffect } from 'react';
import { activeStatuses } from '../../shared/statuses';
import { CallPanel } from './components/CallPanel';
import { Banners, Header } from './components/Header';
import { ListPanel } from './components/ListPanel';
import { PitchPanel } from './components/PitchPanel';
import { AskDialog, Modals, Toasts } from './components/Modals';
import { Tour, TourBanner } from './components/Extras';
import { endCall, endTour, init, openModal, openSnooze, showVoicemail, togglePitch, redial, requestClose, skip, startOrPause, tag, undo, useApp } from './store';

/**
 * The digit a key press stands for. Numpad digits count (with NumLock on), and the top row works by
 * position, so layouts where it types other characters without Shift (French, Czech...) still work.
 */
function digitOf(e: KeyboardEvent): string {
  if (/^[0-9]$/.test(e.key)) return e.key;
  const m = e.code.match(/^Digit([0-9])$/);
  return m ? m[1] : '';
}

function useHotkeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useApp.getState();
      if (!s.ready) return;
      if (s.ask) return; // the question dialog handles its own keys
      if (s.tour != null) {
        if (e.key === 'Escape') endTour();
        return;
      }
      if (s.modal) {
        // A field in the dialog that used Esc itself (clearing a search, clearing a typed reason) keeps it open.
        // A dialog with typed input that is not saved asks before it closes.
        if (e.key === 'Escape' && !e.defaultPrevented) void requestClose();
        return;
      }
      const statuses = activeStatuses(s.settings.extraStatuses);
      const target = e.target as HTMLElement | null;
      // A tick box is not a place to type: the keys keep working after ticking one.
      const typing = !!target?.matches?.('input:not([type=checkbox]):not([type=radio]), textarea, select');
      // Alt + number works even while typing in the notes box.
      if (e.altKey && !e.ctrlKey && !e.metaKey && /^(Digit|Numpad)[1-9]$/.test(e.code)) {
        const st = statuses.find((x) => x.hotkey === digitOf(e));
        if (st) {
          e.preventDefault();
          tag(st.key);
        }
        return;
      }
      if (typing) {
        if (e.key === 'Escape') target!.blur();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const st = statuses.find((x) => x.hotkey === digitOf(e)); // top row and numpad digits
      if (st) {
        e.preventDefault();
        tag(st.key);
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        openModal({ type: 'keys' });
        return;
      }
      const k = e.key.toLowerCase();
      if (k === 'p') { e.preventDefault(); startOrPause(); }
      else if (k === 's') { e.preventDefault(); skip(); }
      else if (k === 'r') { e.preventDefault(); redial(); }
      else if (k === 'u') { e.preventDefault(); undo(); }
      else if (k === 'h') { e.preventDefault(); endCall(); }
      else if (k === 't') { e.preventDefault(); togglePitch(); }
      else if (k === 'v') { e.preventDefault(); showVoicemail(); }
      else if (k === 'z') { e.preventDefault(); openSnooze(); }
      else if (k === 'a') { e.preventDefault(); openModal({ type: 'agenda' }); }
      else if (k === 'f') { e.preventDefault(); openModal({ type: 'search' }); }
    };
    // Hotkeys only work while the app window has focus: there are no global shortcuts.
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

export function App() {
  const ready = useApp((s) => s.ready);
  const fatal = useApp((s) => s.fatal);
  const pitchOpen = useApp((s) => s.settings.pitchOpen);
  useHotkeys();
  useEffect(() => {
    void init();
  }, []);

  if (fatal) {
    return (
      <div className="card fatal">
        <h2>Auto-Next Dialer could not start</h2>
        <p className="err">{fatal}</p>
        <p className="muted">Close the app and open it again. If this keeps happening, restore a backup from the data folder.</p>
      </div>
    );
  }
  if (!ready) return <div className="loading">Loading your lists...</div>;

  return (
    <>
      <Header />
      <TourBanner />
      <Banners />
      <main className={'grid' + (pitchOpen ? ' withPitch' : '')}>
        <CallPanel />
        <ListPanel />
        {pitchOpen && <PitchPanel />}
      </main>
      <Modals />
      <AskDialog />
      <Toasts />
      <Tour />
    </>
  );
}
