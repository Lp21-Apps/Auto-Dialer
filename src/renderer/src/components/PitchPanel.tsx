import { useEffect, useRef, useState } from 'react';
import { fillPitch, normalizePitch, type PitchData } from '../../../shared/pitch';
import { uid } from '../../../shared/types';
import { confirmBox, engine, promptBox, saveSettings, toast, useApp } from '../store';

/** The pitch script, kept in front of the rep during calls. Written here or loaded from a document. */
export function PitchPanel() {
  useApp((s) => s.v); // the current lead's details are filled into the script
  const settings = useApp((s) => s.settings);
  const [data, setData] = useState<PitchData | null>(null);
  const [editing, setEditing] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<PitchData | null>(null);

  useEffect(() => {
    void window.api.getPitch().then((d) => {
      const n = normalizePitch(d);
      setData(n);
      if (!n.scripts.length) setEditing(true);
    });
    // Save anything still waiting when the panel closes.
    return () => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        if (latest.current) void window.api.savePitch(latest.current);
      }
    };
  }, []);

  const change = (next: PitchData, now = false) => {
    setData(next);
    latest.current = next;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const save = () => {
      saveTimer.current = null;
      void window.api.savePitch(next).catch(() => toast('Could not save the pitch.', 5000));
    };
    if (now) save();
    else saveTimer.current = setTimeout(save, 600);
  };

  if (!data) return <aside className="card pitch" data-testid="pitch-panel" />;
  const active = data.scripts.find((s) => s.id === data.activeId) || null;
  const setText = (text: string) => {
    if (active) change({ ...data, scripts: data.scripts.map((s) => (s.id === active.id ? { ...s, text } : s)) });
    else {
      const id = uid();
      change({ scripts: [{ id, name: 'My pitch', text }], activeId: id });
    }
  };
  const addScript = async () => {
    const name = (await promptBox('New pitch', 'Name for this pitch, for example an industry or a product:', 'New pitch', 'Create'))?.trim();
    if (!name) return;
    const id = uid();
    change({ scripts: [...data.scripts, { id, name, text: '' }], activeId: id }, true);
    setEditing(true);
  };
  const rename = async () => {
    if (!active) return;
    const name = (await promptBox('Rename pitch', 'New name:', active.name, 'Rename'))?.trim();
    if (name) change({ ...data, scripts: data.scripts.map((s) => (s.id === active.id ? { ...s, name } : s)) }, true);
  };
  const remove = async () => {
    if (!active || !(await confirmBox('Delete pitch', `Delete the pitch "${active.name}"?`, 'Delete pitch', true))) return;
    const scripts = data.scripts.filter((s) => s.id !== active.id);
    change({ scripts, activeId: scripts[0]?.id || '' }, true);
  };
  const load = async () => {
    const file = await window.api.importPitchFile();
    if (!file) return;
    if (file.error) return toast(file.error, 7000);
    if (!file.text.trim()) return toast(`${file.name} has no text in it.`, 5000);
    const id = uid();
    change({ scripts: [...data.scripts, { id, name: file.name.slice(0, 80), text: file.text }], activeId: id }, true);
    setEditing(false);
    toast(`Pitch loaded from ${file.name}.`);
  };
  const size = (delta: number) => void saveSettings({ ...settings, pitchFontSize: settings.pitchFontSize + delta }, true);
  const shown = active ? fillPitch(active.text, engine.current, settings.repName) : '';

  return (
    <aside className="card pitch" data-testid="pitch-panel" aria-label="Pitch script">
      <div className="pitchHead">
        <h2>Pitch</h2>
        {data.scripts.length > 0 && (
          <select data-testid="pitch-select" title="Choose a pitch" value={data.activeId} onChange={(e) => change({ ...data, activeId: e.target.value }, true)}>
            {data.scripts.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        )}
        <button className="ghost" title="Hide the pitch. Key: T" aria-label="Hide the pitch" onClick={() => void saveSettings({ ...settings, pitchOpen: false }, true)}>✕</button>
      </div>
      <div className="pitchTools">
        <button data-testid="pitch-edit" className={editing ? 'primary' : ''} onClick={() => setEditing((e) => !e)}>{editing ? 'Done' : 'Write / edit'}</button>
        <button data-testid="pitch-load" title="Load the pitch from a Word (.docx) or text file" onClick={() => void load()}>Load document</button>
        <button data-testid="pitch-new" onClick={() => void addScript()}>New</button>
        {active && <button className="ghost" onClick={() => void rename()}>Rename</button>}
        {active && <button className="ghost danger" onClick={() => void remove()}>Delete</button>}
        <span className="spacer" />
        <button className="ghost" title="Smaller text" onClick={() => size(-1)}>A−</button>
        <button className="ghost" title="Larger text" onClick={() => size(1)}>A+</button>
      </div>
      {editing ? (
        <>
          <textarea
            className="pitchEdit"
            data-testid="pitch-text"
            style={{ fontSize: settings.pitchFontSize }}
            placeholder={'Write or paste your pitch here.\n\nTip: write {first name}, {company}, {job title}, {industry} or {country} and the app fills in the details of the lead you are calling.'}
            value={active?.text || ''}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="small muted pitchHint">
            Saved as you type. Use <code>{'{first name}'}</code>, <code>{'{name}'}</code>, <code>{'{company}'}</code>, <code>{'{job title}'}</code>,{' '}
            <code>{'{industry}'}</code>, <code>{'{country}'}</code> and <code>{'{my name}'}</code> to have the current lead's details filled in.
          </div>
        </>
      ) : (
        <div className="pitchRead" data-testid="pitch-read" style={{ fontSize: settings.pitchFontSize }}>
          {shown || <span className="muted">This pitch is empty. Press "Write / edit" to type it, or "Load document".</span>}
        </div>
      )}
    </aside>
  );
}
