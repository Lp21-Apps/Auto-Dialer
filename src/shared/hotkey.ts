export interface ParsedHotkey {
  /** Normalised text, e.g. "Ctrl+Shift+F" */
  label: string;
  /** The same shortcut in Windows SendKeys notation, e.g. "^+f" */
  sendKeys: string;
}

/**
 * Parse a keyboard shortcut typed in Settings, such as "Ctrl+Shift+F" or "Alt+F9".
 * Only modifiers plus one letter, digit or function key are accepted, and a letter or digit needs a modifier.
 * The SendKeys text is built from the parsed parts only, never from the raw input.
 */
export function parseHotkey(text: unknown): ParsedHotkey | null {
  const parts = String(text ?? '').split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) return null;
  let ctrl = false;
  let shift = false;
  let alt = false;
  let key = '';
  for (const p of parts) {
    if (p === 'ctrl' || p === 'control') ctrl = true;
    else if (p === 'shift') shift = true;
    else if (p === 'alt') alt = true;
    else if (!key && /^([a-z0-9]|f([1-9]|1[0-9]|2[0-4]))$/.test(p)) key = p;
    else return null;
  }
  if (!key) return null;
  const isFn = key.length > 1;
  if (!isFn && !ctrl && !alt) return null; // a bare letter would just be typed
  const label = [ctrl && 'Ctrl', shift && 'Shift', alt && 'Alt', key.toUpperCase()].filter(Boolean).join('+');
  const sendKeys = (ctrl ? '^' : '') + (shift ? '+' : '') + (alt ? '%' : '') + (isFn ? `{${key.toUpperCase()}}` : key);
  return { label, sendKeys };
}

/** What the main process accepts: SendKeys text made only of modifier marks and one key. */
export const isSafeSendKeys = (s: unknown): s is string => typeof s === 'string' && /^[\^+%]{0,3}([a-z0-9]|\{F\d{1,2}\})$/.test(s);
