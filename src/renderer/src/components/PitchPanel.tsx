import { useEffect, useState } from 'react';
import { fillPitch, pitchBlocks, pitchHighlights, pitchParts, splitVoicemails, voicemailFor, type PitchData } from '../../../shared/pitch';
import { uid } from '../../../shared/types';
import {
  clearTailored, confirmBox, copyTailorPrompt, engine, loadTailored, openModal, pasteTailored, promptBox, saveSettings, setPitch,
  IMPROVE_EVERY_CALLS, setPitchTab, snoozeImprove, tag, tailorWithClaude, toast, useApp, openClaudeWrite,
} from '../store';

/** A pitch laid out for reading while talking: headings stand out, points are indented, the lead's details are marked. */
function PitchText({ text, highlights }: { text: string; highlights: string[] }) {
  const blocks = pitchBlocks(text);
  return (
    <>
      {blocks.map((b, i) => (
        <span key={i}>
          {b.kind === 'gap' ? <span className="pGap" /> : (
            <span className={'pLine ' + b.kind}>
              {pitchParts(b.text, highlights).map((p, j) => (p.mark === 'b' ? <b key={j}>{p.text}</b> : p.mark === 'hit' ? <mark key={j}>{p.text}</mark> : p.text))}
            </span>
          )}
          {i < blocks.length - 1 ? '\n' : ''}
        </span>
      ))}
    </>
  );
}

/** The pitch script, kept in front of the rep during calls. Written here or loaded from a document. */
export function PitchPanel() {
  useApp((s) => s.v); // the current lead's details are filled into the script
  const settings = useApp((s) => s.settings);
  const data = useApp((s) => s.pitch);
  const claude = useApp((s) => s.claude);
  const tailoredAll = useApp((s) => s.tailored);
  const [editing, setEditing] = useState(false);
  // Which version is showing: the tailored one when there is one, unless the rep asked for their own script.
  const [wantScript, setWantScript] = useState(false);
  const objections = useApp((s) => s.objections);
  const scriptCalls = useApp((s) => s.scriptCalls);
  const tab = useApp((s) => s.pitchTab);
  const setTab = setPitchTab;
  const [vmEdit, setVmEdit] = useState(false);
  const [vmAll, setVmAll] = useState(false);
  const [openObj, setOpenObj] = useState('');
  const assist = useApp((s) => s.assist);
  const change = (next: PitchData, now = false) => setPitch(next, now);

  // The lead the pitch is for: the one on the call, or the one coming up next.
  const target = engine.current || engine.pickNext();
  const targetId = target?.id || '';
  useEffect(() => {
    if (targetId) void loadTailored(targetId);
    setWantScript(false);
  }, [targetId]);
  useEffect(() => {
    if (data && !data.scripts.length) setEditing(true);
  }, [data]);
  const mine = targetId ? tailoredAll[targetId] : undefined;
  const tailoredText = mine?.text || '';
  const showTailored = !!tailoredText && !wantScript && !editing;

  if (!data) return <aside className="card pitch" data-testid="pitch-panel" />;
  const active = data.scripts.find((s) => s.id === data.activeId) || null;
  const setText = (text: string) => {
    if (active) change({ ...data, scripts: data.scripts.map((s) => (s.id === active.id ? { ...s, text } : s)) });
    else {
      const id = uid();
      change({ ...data, scripts: [{ id, name: 'My pitch', text }], activeId: id });
    }
  };
  const addScript = async () => {
    const name = (await promptBox('New pitch', 'Name for this pitch, for example an industry or a product:', 'New pitch', 'Create'))?.trim();
    if (!name) return;
    const id = uid();
    change({ ...data, scripts: [...data.scripts, { id, name, text: '' }], activeId: id }, true);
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
    change({ ...data, scripts, activeId: scripts[0]?.id || '' }, true);
  };
  const load = async () => {
    const file = await window.api.importPitchFile();
    if (!file) return;
    if (file.error) return toast(file.error, 7000);
    if (!file.text.trim()) return toast(`${file.name} has no text in it.`, 5000);
    const id = uid();
    change({ ...data, scripts: [...data.scripts, { id, name: file.name.slice(0, 80), text: file.text }], activeId: id }, true);
    setEditing(false);
    toast(`Pitch loaded from ${file.name}.`);
  };
  // Every so many calls the app offers to improve the pitch, so it keeps getting better with use.
  const newCalls = active ? (scriptCalls[active.name] || 0) - (active.reviewedCalls || 0) : 0;
  const dueForReview = !!active?.text.trim() && claude.hasKey && newCalls >= IMPROVE_EVERY_CALLS;
  const size = (delta: number) => void saveSettings({ ...settings, pitchFontSize: settings.pitchFontSize + delta }, true);
  const shown = showTailored ? tailoredText : active ? fillPitch(active.text, engine.current, settings.repName) : '';
  const who = target ? target.name || target.number : '';
  // The voicemail that fits this lead: by the calls made to them so far.
  const vmParts = splitVoicemails(data.voicemail);
  const vmCalls = target?.attempts || 0;
  const vmPick = target ? voicemailFor(vmParts, vmCalls) : -1;

  return (
    <aside className={'card pitch' + (settings.pitchWide ? ' wide' : '')} data-testid="pitch-panel" aria-label="Pitch script">
      <div className="pitchHead">
        <h2>Pitch</h2>
        {data.scripts.length > 0 && (
          <select data-testid="pitch-select" title="Choose a pitch" value={data.activeId} onChange={(e) => change({ ...data, activeId: e.target.value }, true)}>
            {data.scripts.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        )}
        <button className="ghost" data-testid="pitch-wide" title={settings.pitchWide ? 'Back to the normal size' : 'Make the pitch big, for easy reading'} aria-pressed={settings.pitchWide} onClick={() => void saveSettings({ ...settings, pitchWide: !settings.pitchWide }, true)}>{settings.pitchWide ? 'Smaller' : 'Bigger'}</button>
        <button className="ghost" title="Hide the pitch. Key: T" aria-label="Hide the pitch" onClick={() => void saveSettings({ ...settings, pitchOpen: false }, true)}>✕</button>
      </div>
      <div className="seg pitchTabs">
        <button className={tab === 'pitch' ? 'on' : ''} data-testid="tab-pitch" onClick={() => setTab('pitch')}>Pitch</button>
        <button className={tab === 'objections' ? 'on' : ''} data-testid="tab-objections" onClick={() => setTab('objections')}>Objections ({objections.length})</button>
        <button className={tab === 'voicemail' ? 'on' : ''} data-testid="tab-voicemail" title="What to say after the beep. Key: V" onClick={() => setTab('voicemail')}>Voicemail</button>
      </div>
      {tab === 'voicemail' && (
        <div className="objections" data-testid="voicemail" style={{ fontSize: settings.pitchFontSize }}>
          {vmEdit || !data.voicemail.trim() ? (
            <>
              <textarea
                className="vmEdit"
                data-testid="vm-text"
                placeholder={'What you say after the beep, for example:\n\nHi {first name}, this is {my name}. I am calling about ... I will try you again tomorrow.'}
                value={data.voicemail}
                onChange={(e) => change({ ...data, voicemail: e.target.value })}
              />
              <div className="small muted">Saved as you type. {'{first name}'}, {'{company}'} and {'{my name}'} are filled in for the lead you are calling.</div>
            </>
          ) : (
            <>
              {vmPick >= 0 && !vmAll && (
                <div className="vmWhich" data-testid="vm-which">
                  <b>{vmParts[vmPick].label}</b>
                  <span className="muted small"> {target ? `${vmCalls === 0 ? 'first call' : 'call ' + (vmCalls + 1)} to ${who || 'this lead'}` : ''}</span>
                </div>
              )}
              <div className="answer pitchBody" data-testid="vm-read"><PitchText text={fillPitch(vmPick >= 0 && !vmAll ? vmParts[vmPick].text : data.voicemail, target, settings.repName)} highlights={pitchHighlights(target)} /></div>
            </>
          )}
          <div className="row">
            {data.voicemail.trim() && <button data-testid="vm-edit" className={vmEdit ? 'primary' : ''} onClick={() => setVmEdit((v) => !v)}>{vmEdit ? 'Done' : 'Write / edit'}</button>}
            {vmPick >= 0 && !vmEdit && <button className="ghost" data-testid="vm-all" aria-pressed={vmAll} title="The app shows the voicemail that fits this lead: the first one on the first call, then the second, then the last" onClick={() => setVmAll((v) => !v)}>{vmAll ? 'Show the one for this lead' : `Show all ${vmParts.length}`}</button>}
            <button className="adv" data-testid="vm-write" disabled={assist !== ''} title="Claude writes three short voicemails from your pitch or from a document: a first one, a second one and a last one" onClick={() => { setVmEdit(false); openClaudeWrite('voicemail'); }}>
              {assist === 'voicemail' ? 'Writing…' : 'Write with Claude'}
            </button>
            <button data-testid="vm-log" disabled={!engine.callInProgress} title="Saves the call as Voicemail and moves on" onClick={() => tag('Voicemail')}>Message left: log Voicemail</button>
          </div>
        </div>
      )}
      {tab === 'objections' && (
        <div className="objections" data-testid="objections" style={{ fontSize: settings.pitchFontSize }}>
          {objections.length === 0 && <div className="muted">No objection answers yet.</div>}
          {objections.map((o) => (
            <div key={o.id} className={'objection' + (openObj === o.id ? ' open' : '')}>
              <button data-testid="objection" aria-expanded={openObj === o.id} onClick={() => setOpenObj(openObj === o.id ? '' : o.id)}>{o.title}</button>
              {openObj === o.id && <div className="answer" data-testid="objection-answer">{fillPitch(o.answer, target, settings.repName) || <span className="muted">No answer written yet.</span>}</div>}
            </div>
          ))}
          <div className="row">
            <button className="small adv" data-testid="objections-write" disabled={assist !== ''} title="Claude works out the objections your pitch is likely to meet and writes an answer to each. They are added to your list." onClick={() => openClaudeWrite('objections')}>
              {assist === 'objections' ? 'Writing…' : 'Write with Claude'}
            </button>
            <button className="ghost small" data-testid="objections-edit" onClick={() => openModal({ type: 'objections' })}>Edit the answers</button>
          </div>
        </div>
      )}
      {tab === 'pitch' && (<>
      <div className="pitchTools">
        <button data-testid="pitch-edit" className={editing ? 'primary' : ''} onClick={() => setEditing((e) => !e)}>{editing ? 'Done' : 'Write / edit'}</button>
        <button data-testid="pitch-load" title="Load the pitch from a Word (.docx) or text file" onClick={() => void load()}>Load document</button>
        <button data-testid="pitch-new" onClick={() => void addScript()}>New</button>
        <button className="adv" data-testid="pitch-write" title="Describe what you sell and Claude writes a first pitch" onClick={() => openModal({ type: 'writePitch' })}>Write with Claude</button>
        {active && active.text.trim() && <button className="adv" data-testid="pitch-improve" title="Claude improves this pitch from your own results and call notes" onClick={() => openModal({ type: 'improvePitch', scriptId: active.id })}>Improve with Claude</button>}
        {active && <button className="ghost" onClick={() => void rename()}>Rename</button>}
        {active && <button className="ghost danger" onClick={() => void remove()}>Delete</button>}
        <span className="spacer" />
        <button className="ghost" title="Smaller text" onClick={() => size(-1)}>A−</button>
        <button className="ghost" title="Larger text" onClick={() => size(1)}>A+</button>
      </div>
      {dueForReview && !editing && (
        <div className="improveHint adv" data-testid="improve-hint">
          <span><b>{newCalls} calls</b> with this pitch since you last reviewed it. Claude can improve it from your results and notes.</span>
          <button className="primary small" data-testid="improve-hint-go" onClick={() => openModal({ type: 'improvePitch', scriptId: active!.id })}>Improve it</button>
          <button className="ghost small" data-testid="improve-hint-later" onClick={() => snoozeImprove(active!.id)}>Not now</button>
        </div>
      )}
      {target && !editing && (
        <div className="tailorBar adv" data-testid="tailor-bar">
          <div className="tailorFor">
            For <b>{who}</b>
            {tailoredText && (
              <span className="seg">
                <button className={showTailored ? 'on' : ''} data-testid="view-tailored" onClick={() => setWantScript(false)}>Tailored</button>
                <button className={showTailored ? '' : 'on'} data-testid="view-script" onClick={() => setWantScript(true)}>My script</button>
              </span>
            )}
          </div>
          <div className="tailorBtns">
            <button
              className="primary"
              data-testid="tailor-claude"
              disabled={!!mine?.busy}
              title={claude.hasKey ? 'Claude rewrites your pitch for this lead' : 'Needs a Claude API key: opens the setup'}
              onClick={() => { setWantScript(false); void tailorWithClaude(targetId); }}
            >
              {mine?.busy ? 'Writing…' : tailoredText ? 'Tailor again' : 'Tailor with Claude'}
            </button>
            <button data-testid="tailor-copy" title="No API key needed: copies a ready-made prompt to paste into a Claude chat" onClick={() => void copyTailorPrompt(targetId)}>Copy prompt</button>
            <button data-testid="tailor-paste" title="Takes Claude's answer from the clipboard and keeps it for this lead" onClick={() => { setWantScript(false); void pasteTailored(targetId); }}>Paste result</button>
            {tailoredText && <button className="ghost danger" data-testid="tailor-clear" title="Remove the tailored pitch for this lead" onClick={() => void clearTailored(targetId)}>Remove</button>}
            <button className="ghost" data-testid="tailor-setup" onClick={() => openModal({ type: 'claude' })}>Claude setup</button>
          </div>
        </div>
      )}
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
        <div className={'pitchRead pitchBody' + (showTailored ? ' tailored' : '')} data-testid="pitch-read" data-version={showTailored ? 'tailored' : 'script'} style={{ fontSize: settings.pitchFontSize }}>
          {shown ? <PitchText text={shown} highlights={pitchHighlights(engine.current)} /> : <span className="muted">This pitch is empty. Press "Write / edit" to type it, or "Load document".</span>}
        </div>
      )}
      </>)}
    </aside>
  );
}
