/**
 * Small rules for dialogs that hold typed or pasted input, so a stray click or Esc does not throw it away.
 * Kept free of React so they can be unit tested.
 */

/** True when what the rep has in the dialog now differs from what it opened with. */
export function unsaved(start: unknown, now: unknown): boolean {
  return JSON.stringify(start) !== JSON.stringify(now);
}

/**
 * Whether a mouse press on the dark area around a dialog should close it.
 * Never when the dialog holds unsaved input, and never on the area's own scroll bar
 * (the press is then right of, or below, its inner width or height).
 */
export function backdropCloses(p: { dirty: boolean; x: number; y: number; width: number; height: number }): boolean {
  if (p.dirty) return false;
  return p.x < p.width && p.y < p.height;
}

/** Esc in the "own reason" box of the Not Interested question: clear the text first, close only when it is empty. */
export function reasonEscape(own: string): 'clear' | 'close' {
  return own ? 'clear' : 'close';
}

export const DISCARD_TITLE = 'Discard your changes?';
export const DISCARD_MESSAGE = 'What you typed in this window is not saved.';
