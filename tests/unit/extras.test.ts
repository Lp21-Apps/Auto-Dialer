import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPickup, bestHours, colleagues, fillTemplate, leadHistory, MIN_SAMPLE, normalizeTemplates, pickupScore, pickupStats, smartOrder, wasAnswered,
} from '../../src/shared/extras';
import { buildLeads, importSummary, makeLead } from '../../src/shared/importer';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { DEFAULT_SETTINGS, normalizeSettings, type CallRecord, type Lead } from '../../src/shared/types';

const at = (h: number, d = 2) => new Date(2026, 11, d, h, 0).getTime();
const lead = (name: string, country: string, extra: Partial<Lead> = {}): Lead => ({ ...makeLead({ name, country, mobile: `+3598841${String(Math.abs(hash(name)) % 100000).padStart(5, '0')}` }, 'L', 1), ...extra });
function hash(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

describe('email templates', () => {
  it('fills in the lead and cuts a text that is too long for a mail link', () => {
    const l = lead('Elena Petrova', 'Bulgaria', { company: 'Balkan Freight', email: 'e@example.com' });
    const t = { id: 't', name: 'Follow-up', subject: 'For {company}', body: 'Hi {first name},\nthanks for the call.\n{my name}' };
    expect(fillTemplate(t, l, 'Filip')).toEqual({ subject: 'For Balkan Freight', body: 'Hi Elena,\nthanks for the call.\nFilip', cut: false });
    const long = fillTemplate({ ...t, body: 'x'.repeat(2000) }, l, '');
    expect(long.body).toHaveLength(1500);
    expect(long.cut).toBe(true);
  });
  it('drops broken entries when loading', () => {
    expect(normalizeTemplates([{ id: 'a', name: 'A', subject: 'S', body: 'B' }, { name: 'no id' }, null])).toEqual([{ id: 'a', name: 'A', subject: 'S', body: 'B' }]);
    expect(normalizeTemplates('nonsense')).toEqual([]);
  });
});

describe('best time to call', () => {
  it('counts a call as picked up unless nobody answered', () => {
    expect(['Pitched', 'Callback', 'Not Interested', 'Wrong Number'].map(wasAnswered)).toEqual([true, true, true, true]);
    expect(['No Answer', 'Voicemail'].map(wasAnswered)).toEqual([false, false]);
  });
  it('learns pickup rates per country and hour', () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, i) => ({ country: 'Bulgaria', startedAt: at(10), status: i < 8 ? 'Pitched' : 'No Answer' })),
      ...Array.from({ length: 10 }, (_, i) => ({ country: 'bulgaria', startedAt: at(15), status: i < 1 ? 'Pitched' : 'No Answer' })),
      ...Array.from({ length: 10 }, (_, i) => ({ country: 'Germany', startedAt: at(10), status: i < 2 ? 'Callback' : 'Voicemail' })),
    ];
    const stats = pickupStats(rows);
    expect(stats['bulgaria|10']).toEqual({ calls: 10, answered: 8 });
    expect(stats['bulgaria|15']).toEqual({ calls: 10, answered: 1 });
    expect(pickupScore(stats, 'Bulgaria', 10)).toBeGreaterThan(pickupScore(stats, 'Germany', 10));
    expect(pickupScore(stats, 'Bulgaria', 10)).toBeGreaterThan(pickupScore(stats, 'Bulgaria', 15));
    // No data for a country and hour: the overall rate is used, so it sits between the good and the bad.
    const unknown = pickupScore(stats, 'France', 10);
    expect(unknown).toBeCloseTo(11 / 30);
    expect(bestHours(stats, 'Bulgaria')).toEqual([{ hour: 10, rate: 0.8, calls: 10 }, { hour: 15, rate: 0.1, calls: 10 }]);
    expect(bestHours(stats, 'France')).toEqual([]);
  });
  it('does not let one lucky call decide', () => {
    const stats = pickupStats([
      { country: 'Lucky', startedAt: at(10), status: 'Pitched' },
      ...Array.from({ length: 40 }, (_, i) => ({ country: 'Steady', startedAt: at(10), status: i < 24 ? 'Pitched' : 'No Answer' })),
    ]);
    expect(MIN_SAMPLE).toBe(8);
    expect(pickupScore(stats, 'Steady', 10)).toBeCloseTo((24 + (25 / 41) * 8) / 48);
    expect(pickupScore(stats, 'Lucky', 10)).toBeLessThan(0.7); // one answered call is not treated as 100%
  });
  it('orders leads by their chance of picking up now, keeping the list order among equals', () => {
    const stats = pickupStats([
      ...Array.from({ length: 20 }, (_, i) => ({ country: 'Germany', startedAt: at(10), status: i < 16 ? 'Pitched' : 'No Answer' })),
      ...Array.from({ length: 20 }, (_, i) => ({ country: 'Bulgaria', startedAt: at(10), status: i < 2 ? 'Pitched' : 'No Answer' })),
    ]);
    const leads = [lead('B1', 'Bulgaria'), lead('G1', 'Germany'), lead('F1', 'France'), lead('B2', 'Bulgaria'), lead('G2', 'Germany')];
    expect(smartOrder(leads, stats, at(10)).map((l) => l.name)).toEqual(['G1', 'G2', 'F1', 'B1', 'B2']);
    expect(smartOrder(leads, stats, at(20)).map((l) => l.name)).toEqual(['B1', 'G1', 'F1', 'B2', 'G2']); // nothing known for 20:00
    const s2 = { ...stats };
    addPickup(s2, 'France', at(10), 'Pitched');
    expect(s2['france|10']).toEqual({ calls: 1, answered: 1 });
  });
  it('keeps the new settings in range', () => {
    expect(normalizeSettings({})).toMatchObject({ smartOrder: false, sheetAutoPullMin: 5 });
    expect(normalizeSettings({ sheetAutoPullMin: 0 }).sheetAutoPullMin).toBe(0);
    expect(normalizeSettings({ sheetAutoPullMin: 15, smartOrder: true })).toMatchObject({ smartOrder: true, sheetAutoPullMin: 15 });
    expect(normalizeSettings({ sheetAutoPullMin: 7 }).sheetAutoPullMin).toBe(5);
  });
});

describe('history and colleagues', () => {
  it('lists earlier calls newest first, with calls from before the import', () => {
    const l = lead('Elena', 'Bulgaria', { priorCalls: [at(9, 1)] });
    const rec = (id: string, t: number, status: CallRecord['status'], note = ''): CallRecord => ({ id, leadId: l.id, listId: 'L', startedAt: t, endedAt: t, durationSec: 40, status, note, source: 'uri', userName: 'Filip' });
    const h = leadHistory(l, [rec('a', at(10), 'No Answer'), rec('b', at(14), 'Pitched', 'Wants a demo'), { ...rec('c', at(11), 'Pitched'), leadId: 'someone else' }]);
    expect(h.map((x) => [x.status, x.note])).toEqual([['Pitched', 'Wants a demo'], ['No Answer', ''], ['Call', 'Before the import']]);
  });
  it('finds other people at the same company, whatever the capitals', () => {
    const a = lead('Elena', 'Bulgaria', { company: 'Balkan Freight' });
    const b = lead('Ivan', 'Bulgaria', { company: 'BALKAN FREIGHT' });
    const c = lead('Maria', 'Bulgaria', { company: 'Other' });
    const d = lead('Nobody', 'Bulgaria', { company: '' });
    expect(colleagues(a, [a, b, c, d]).map((l) => l.name)).toEqual(['Ivan']);
    expect(colleagues(d, [a, b, c, d])).toEqual([]);
  });
});

describe('do-not-call list on import', () => {
  it('leaves blocked numbers out and says so', () => {
    const rows = [['Name', 'Mobile'], ['A', '+359884127730'], ['B', '+359884127731'], ['C', '+359884127732']];
    const r = buildLeads(rows, { listId: 'L', hasHeader: true, map: ['name', 'mobile'], skipDuplicates: true, existingNumbers: [], startPosition: 1, blocked: new Set(['+359884127731']) });
    expect(r.leads.map((l) => l.name)).toEqual(['A', 'C']);
    expect(r.blocked).toBe(1);
    expect(importSummary(r)).toBe('Added 2 leads, 1 on the do-not-call list.');
    expect(importSummary({ added: 1, duplicates: 0, noNumber: 0, elsewhere: 2 })).toBe('Added 1 lead, 2 already in another list.');
  });
});

describe('do-not-call and snooze in the session', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 2, 10, 0, 0));
  });
  afterEach(() => vi.useRealTimers());

  function rig() {
    const blocked = new Set<string>();
    const toasts: string[] = [];
    const dialed: string[] = [];
    const host: EngineHost = {
      settings: () => ({ ...DEFAULT_SETTINGS, maxAttempts: 2, retrySpread: false }), dial: async (n) => { dialed.push(n); }, dialSource: () => 'uri', toast: (m) => toasts.push(m),
      saveLeads: () => {}, deleteLeads: () => {}, clearList: () => {}, addRecord: () => {}, deleteRecords: () => {}, deleteRecordsForList: () => {}, changed: () => {},
      isBlocked: (l) => blocked.has(l.number), block: (l) => { blocked.add(l.number); }, unblock: (l) => { blocked.delete(l.number); },
    };
    const engine = new SessionEngine(host);
    const leads = ['Elena', 'Ivan', 'Maria'].map((n, i) => makeLead({ name: n, mobile: `+35988412773${i}` }, 'L', i + 1));
    engine.load('L', leads, []);
    return { engine, blocked, toasts, dialed };
  }

  it('Not Interested and Wrong Number put the number on the list; undo and editing take it off', () => {
    const { engine: e, blocked } = rig();
    e.start();
    e.tag('Not Interested'); // Elena
    e.tag('Wrong Number'); // Ivan
    expect([...blocked]).toEqual(['+359884127730', '+359884127731']);
    e.undo();
    expect([...blocked]).toEqual(['+359884127730']);
    e.tag('Pitched'); // Ivan after all: not blocked
    expect([...blocked]).toEqual(['+359884127730']);
    const elena = e.leads.find((l) => l.name === 'Elena')!;
    const edit = { name: elena.name, company: '', title: '', country: '', timezone: '', industry: '', workRaw: '', email: '', mobileRaw: elena.mobileRaw, notes: '', pendingRetry: false };
    e.updateLead(elena.id, { ...edit, status: 'Queued' }); // brought back by hand
    expect([...blocked]).toEqual([]);
    e.updateLead(elena.id, { ...edit, status: 'Wrong Number' }); // removed by hand
    expect([...blocked]).toEqual(['+359884127730']);
  });
  it('a blocked number is never dialed by the session, even when the lead is still Queued', () => {
    const { engine: e, blocked, dialed, toasts } = rig();
    blocked.add('+359884127730'); // Elena, blocked from another list
    e.start();
    expect(e.current?.name).toBe('Ivan');
    e.tag('Pitched');
    e.tag('Pitched'); // Maria
    expect(e.state.running).toBe(false);
    expect(dialed).toEqual(['+359884127731', '+359884127732']);
    expect(toasts.at(-1)).toBe('List complete.');
  });
  it('snooze puts a lead aside without logging a call, and it comes back by itself', () => {
    const { engine: e, dialed, toasts } = rig();
    e.start(); // Elena is being called
    const until = Date.now() + 3 * 86400000;
    e.snooze(e.current!.id, until);
    const elena = e.leads.find((l) => l.name === 'Elena')!;
    expect(elena).toMatchObject({ status: 'Queued', holdUntil: until, attempts: 0 });
    expect(e.records).toEqual([]);
    expect(toasts).toContain('Elena snoozed until 2026-12-05.');
    expect(e.current?.name).toBe('Ivan'); // the session moved on
    e.snooze(e.leads.find((l) => l.name === 'Maria')!.id, until); // a lead that is not on the call
    e.tag('Pitched');
    expect(e.state.running).toBe(false);
    expect(dialed).toHaveLength(2);
    e.snooze(elena.id, Date.now() - 1000); // a date in the past is ignored
    expect(e.leads.find((l) => l.name === 'Elena')!.holdUntil).toBe(until);
    vi.setSystemTime(new Date(until + 1000));
    expect(e.releaseExpiredHolds()).toBe(2);
    e.start();
    expect(e.current?.name).toBe('Elena');
  });
});
