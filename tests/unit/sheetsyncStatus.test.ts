import { describe, expect, it } from 'vitest';
import {
  clockTime, EMPTY_SYNC, explainHttpError, pullBlock, SEND_RETRY_MINUTES, sendRetryDelay, sheetListAfterSave, syncChip, syncError, syncLines, syncOk,
  type PullState,
} from '../../src/shared/sheetsync';

const NOW = new Date(2026, 11, 10, 14, 5).getTime();
const base: PullState = {
  manual: false, every: 5, ready: true, busy: false, dialog: false, inCall: false, practice: false,
  activeList: 'A', sheetList: 'A', sheetListExists: true, lastPull: NOW - 10 * 60_000, now: NOW,
};

describe('1.22: when the sheet is read by itself, and when Check now reads it', () => {
  it('reads when everything allows it', () => {
    expect(pullBlock(base)).toBeNull();
  });

  it('waits for each reason the automatic check has', () => {
    expect(pullBlock({ ...base, ready: false })).toBe('not-set-up');
    expect(pullBlock({ ...base, busy: true })).toBe('busy');
    expect(pullBlock({ ...base, every: 0 })).toBe('off');
    expect(pullBlock({ ...base, dialog: true })).toBe('dialog');
    expect(pullBlock({ ...base, lastPull: NOW - 60_000 })).toBe('not-yet');
  });

  it('never reads during a call: the next minute after the call does', () => {
    expect(pullBlock({ ...base, inCall: true })).toBe('call');
  });

  it('never reads the sheet into the practice list', () => {
    expect(pullBlock({ ...base, practice: true })).toBe('practice');
    expect(pullBlock({ ...base, practice: true, manual: true })).toBe('practice');
  });

  it('reads only into the list the sheet feeds', () => {
    expect(pullBlock({ ...base, activeList: 'B' })).toBe('other-list');
    expect(pullBlock({ ...base, activeList: 'B', manual: true })).toBe('other-list');
    // Before the first import from the sheet (a connection from 1.21), and after that list was deleted, any list is fine.
    expect(pullBlock({ ...base, activeList: 'B', sheetList: '' })).toBeNull();
    expect(pullBlock({ ...base, activeList: 'B', sheetListExists: false })).toBeNull();
  });

  it('Check now ignores the interval, Never, an open dialog and a call, but not a running read', () => {
    const manual = { ...base, manual: true };
    expect(pullBlock({ ...manual, every: 0, dialog: true, inCall: true, lastPull: NOW })).toBeNull();
    expect(pullBlock({ ...manual, busy: true })).toBe('busy');
    expect(pullBlock({ ...manual, ready: false })).toBe('not-set-up');
  });
});

describe('1.22: a result that could not be sent is tried again by itself', () => {
  it('waits 1, 2, 5, then 10 minutes, and never longer', () => {
    expect(SEND_RETRY_MINUTES).toEqual([1, 2, 5, 10]);
    expect([1, 2, 3, 4, 5, 50].map(sendRetryDelay)).toEqual([60_000, 120_000, 300_000, 600_000, 600_000, 600_000]);
    expect(sendRetryDelay(0)).toBe(60_000);
  });
});

describe('1.22: the list the sheet feeds', () => {
  it('stays with the same sheet, starts over with a new one, and can be set', () => {
    const url = 'https://script.google.com/macros/s/abc/exec';
    expect(sheetListAfterSave(url, 'L1', url)).toBe('L1');
    expect(sheetListAfterSave(url, 'L1', url.replace('abc', 'xyz'))).toBe('');
    expect(sheetListAfterSave(url, 'L1', url, 'L2')).toBe('L2');
    expect(sheetListAfterSave('', '', url)).toBe('');
  });
});

describe('1.22: what the rep sees about the sheet', () => {
  it('shows nothing before anything happened', () => {
    expect(syncChip(EMPTY_SYNC)).toBeNull();
  });

  it('shows the time of the last read or send, quietly', () => {
    const read = syncOk(EMPTY_SYNC, 'read', NOW);
    expect(syncChip(read)).toMatchObject({ tone: 'ok', text: 'Sheet: read 14:05' });
    const sent = syncOk(read, 'send', NOW + 2 * 60_000);
    expect(syncChip(sent)).toMatchObject({ tone: 'ok', text: 'Sheet: sent 14:07' });
    expect(syncChip(sent)!.title).toContain('Last read from the sheet at 14:05. Last results sent at 14:07.');
  });

  it('shows results that are not sent in red, with when the dialer tries again', () => {
    let s = syncError(syncOk(EMPTY_SYNC, 'read', NOW), 'send', 'Could not reach Google Sheets.', NOW);
    s = { ...s, pending: 3, retryAt: NOW + 60_000 };
    expect(syncChip(s)).toMatchObject({ tone: 'err', text: 'Sheet: 3 not sent' });
    expect(syncLines(s)).toEqual([
      'Last read from the sheet at 14:05.',
      'No results sent since the dialer started.',
      '3 results waiting to be sent: the dialer tries again by itself at 14:06. They are safe in the dialer.',
      'Sending has not worked since 14:05: Could not reach Google Sheets.',
    ]);
  });

  it('keeps the time a problem started while it goes on, and clears it once the same thing works again', () => {
    const first = syncError(EMPTY_SYNC, 'send', 'offline', NOW);
    const later = syncError(first, 'send', 'still offline', NOW + 5 * 60_000);
    expect(later.errorSince).toBe(NOW);
    expect(later.error).toBe('still offline');
    // A read that works says nothing about sending.
    expect(syncOk(later, 'read', NOW + 6 * 60_000).error).toBe('still offline');
    const ok = syncOk(later, 'send', NOW + 7 * 60_000);
    expect([ok.error, ok.errorKind, ok.errorSince, ok.lastSentAt]).toEqual(['', '', 0, NOW + 7 * 60_000]);
    expect(syncChip(syncError(EMPTY_SYNC, 'read', 'offline', NOW))).toMatchObject({ tone: 'err', text: 'Sheet: not read' });
  });

  it('writes times as hours and minutes', () => {
    expect(clockTime(new Date(2026, 0, 2, 9, 3).getTime())).toBe('09:03');
  });
});

describe('1.22: messages about the sheet name places that exist', () => {
  it('points to Settings > Connections, which Simple view keeps', () => {
    const t = explainHttpError(404, '');
    expect(t).toContain('Settings > Connections > Google Sheet > Set up');
  });
});
