import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../../src/main/db';
import { briefSystem, cleanCoach, coachSystem, coachUser, type CoachRequest } from '../../src/shared/assist';
import type { PickupStats } from '../../src/shared/extras';
import type { HoursSettings } from '../../src/shared/hours';
import { makeLead } from '../../src/shared/importer';
import { results, type ResultRow } from '../../src/shared/insights';
import { dayPlan, pickupGrid, planWindow } from '../../src/shared/plan';
import { SessionEngine, type EngineHost } from '../../src/shared/session';
import { DEFAULT_SETTINGS, normalizeSettings, NO_REASONS, type CallRecord, type Lead } from '../../src/shared/types';

const DAY = 24 * 60 * 60 * 1000;
const at = (h: number, m = 0) => new Date(2026, 11, 2, h, m).getTime(); // Wednesday 2 December 2026
let n = 0;
const lead = (over: Partial<Lead> = {}): Lead => ({ ...makeLead({ name: 'Person ' + ++n, mobile: '+3897012' + String(1000 + n) }, 'L', n, ''), ...over });

describe('why people say no', () => {
  it('saves the reason with the call and in the notes', () => {
    const saved: CallRecord[] = [];
    const host: EngineHost = {
      settings: () => ({ ...DEFAULT_SETTINGS, retrySpread: false }),
      saveLeads: () => {}, deleteLeads: () => {}, addRecord: (r: CallRecord) => void saved.push(r), deleteRecords: () => {}, dial: () => {}, dialSource: () => 'uri', toast: () => {}, changed: () => {},
    } as unknown as EngineHost;
    const engine = new SessionEngine(host);
    const l = lead({ name: 'Ana' });
    engine.load('L', [l], []);
    engine.callLead(l.id);
    engine.setNotes('Spoke to her');
    engine.tag('Not Interested', { reason: 'Has a supplier' });
    expect(saved[0].reason).toBe('Has a supplier');
    // 1.22: a reason in the rep's own words keeps its capitals.
    expect(saved[0].note).toBe('Spoke to her | Reason: Has a supplier');
    expect(engine.leads[0].notes).toContain('Reason: Has a supplier');
  });
  it('counts the reasons in My results, most common first', () => {
    const row = (status: string, reason = ''): ResultRow => ({ startedAt: at(10) - DAY, durationSec: 30, status, country: 'Germany', leadId: 'x', listName: 'Main', script: '', reason });
    const r = results([row('Not Interested', 'No budget'), row('Not Interested', 'Bad timing'), row('Not Interested', 'No budget'), row('Not Interested'), row('No Answer', 'No budget')], 7, at(15));
    expect(r.reasons).toEqual([{ reason: 'No budget', count: 2 }, { reason: 'Bad timing', count: 1 }]);
    expect(r.noReason).toBe(1);
  });
  it('is asked unless switched off, and five reasons have a key', () => {
    expect(normalizeSettings({}).askReason).toBe(true);
    expect(normalizeSettings({ askReason: false }).askReason).toBe(false);
    expect(NO_REASONS).toHaveLength(5);
  });
});

describe('plan my day', () => {
  const HOURS: HoursSettings = { callingHours: false, callFrom: '09:00', callTo: '17:00', skipWeekends: false };
  it('gives each country its window in the rep\'s time, open ones first', () => {
    const leads = [
      lead({ country: 'Germany', timezone: '0' }), lead({ country: 'Germany', timezone: '0' }),
      lead({ country: 'United States', timezone: '-6' }),
      lead({ country: 'Japan', timezone: '+8' }),
      lead({ country: 'Germany', timezone: '0', status: 'Not Interested' }), // not to call
    ];
    const plan = dayPlan(leads, HOURS, {}, at(10));
    expect(plan.map((r) => [r.country, r.leads, planWindow(r)])).toEqual([
      ['Germany', 2, 'now to 17:00'],
      ['United States', 1, '15:00 to 23:00'],
      ['Japan', 1, 'closed for today'],
    ]);
    expect(plan[0].openNow).toBe(true);
    expect(plan[0].bestHour).toBeNull();
  });
  it('names the hour a country picks up best, with enough calls behind it', () => {
    const stats: PickupStats = { 'germany|11': { calls: 10, answered: 2 }, 'germany|14': { calls: 10, answered: 6 }, 'germany|16': { calls: 3, answered: 3 }, 'germany|8': { calls: 20, answered: 20 } };
    const [g] = dayPlan([lead({ country: 'Germany', timezone: '0' })], HOURS, stats, at(10));
    expect([g.bestHour, g.bestRate]).toEqual([14, 0.6]); // 16:00 has too few calls, 08:00 is over
  });
  it('tells two time zones of one country apart, and has nothing to say for an empty list', () => {
    const plan = dayPlan([lead({ country: 'United States', timezone: '-6' }), lead({ country: 'United States', timezone: '-9' })], HOURS, {}, at(10));
    expect(plan.map((r) => r.country).sort()).toEqual(['United States (-6h)', 'United States (-9h)']);
    expect(dayPlan([], HOURS, {}, at(10))).toEqual([]);
  });
});

describe('when people pick up', () => {
  it('lays the calls out by country and hour', () => {
    const stats: PickupStats = { 'germany|9': { calls: 4, answered: 1 }, 'germany|11': { calls: 2, answered: 2 }, 'north macedonia|10': { calls: 10, answered: 5 }, '-|10': { calls: 1, answered: 0 } };
    const g = pickupGrid(stats);
    expect(g.hours).toEqual([9, 10, 11]);
    expect(g.rows.map((r) => [r.country, r.calls])).toEqual([['North Macedonia', 10], ['Germany', 6], ['No country', 1]]);
    expect(g.rows[1].cells).toEqual([{ calls: 4, rate: 0.25 }, null, { calls: 2, rate: 1 }]);
    expect(pickupGrid({})).toEqual({ hours: [], rows: [] });
    expect(pickupGrid(stats, 1).rows).toHaveLength(1);
  });
});

describe('the coach', () => {
  const req: CoachRequest = {
    days: 7, stats: { calls: 40, conversations: 10, pitches: 4, meetings: 1, talkMinutes: 95 }, prev: { calls: 30, conversations: 9, pitches: 5 },
    bestHours: [{ hour: 10, calls: 12, rate: 0.5 }], countries: [{ country: 'Germany', calls: 25, rate: 0.2, pitches: 2 }],
    industries: [{ industry: 'Logistics', calls: 30, rate: 0.3, pitches: 4, meetings: 1 }], reasons: [{ reason: 'Has a supplier', count: 5 }],
    notes: [{ status: 'Not Interested', note: 'happy  with\ncurrent supplier' }], repName: 'Filip', rules: '',
  };
  it('sends the numbers and the notes, and nothing about who was called', () => {
    const u = coachUser(req);
    expect(u).toContain('Calls: 40 (the 7 days before: 30)');
    expect(u).toContain('Picked up: 10 (25%; before: 9)');
    expect(u).toContain('- 10:00, 50% picked up of 12 calls');
    expect(u).toContain('- Germany: 25 calls, 20% picked up, 2 pitched');
    expect(u).toContain('- Logistics: 30 calls, 30% picked up, 4 pitched, 1 meetings');
    expect(u).toContain('- Has a supplier: 5');
    expect(u).toContain('- Not Interested: happy with current supplier');
    expect(coachUser({ ...req, notes: [], reasons: [] })).toContain('No notes were written.');
    expect(coachSystem(req)).toContain('exactly three things to change');
    expect(coachSystem(req)).toContain("The rep's name is Filip.");
  });
  it('tidies the answer to three points', () => {
    const raw = '1. **Change:** call earlier\nWhy: 50% at 10:00\nTry: start at 9\n\n- Change: b\nWhy: c\nTry: d\n\nChange: e\nWhy: f\nTry: g\n\nChange: one too many';
    expect(cleanCoach(raw)).toBe('Change: call earlier\nWhy: 50% at 10:00\nTry: start at 9\n\nChange: b\nWhy: c\nTry: d\n\nChange: e\nWhy: f\nTry: g');
  });
  it('the brief before a call now names the next step', () => {
    expect(briefSystem()).toContain('Next step:');
    expect(briefSystem()).toContain('exactly four short lines');
  });
});

describe('several leads at once, and what the database keeps', () => {
  it('moves leads with their history, finds quiet starred leads, and keeps the reason', () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), 'auto-dialer-117-')), 'auto-next-dialer.db'));
    const from = store.getLists()[0].id;
    store.saveList({ id: 'other', name: 'Other', createdAt: 1, archived: false });
    const now = Date.now();
    const a = { ...makeLead({ name: 'A', mobile: '+38970111111' }, from, 1), starred: true, createdAt: now - 20 * DAY };
    const b = { ...makeLead({ name: 'B', mobile: '+38970111112' }, from, 2), starred: true, createdAt: now - 20 * DAY, lastCalledAt: now - DAY };
    const c = { ...makeLead({ name: 'C', mobile: '+38970111113' }, from, 3), starred: true, createdAt: now - 20 * DAY, status: 'Not Interested' as const };
    const d = { ...makeLead({ name: 'D', mobile: '+38970111114' }, from, 4), createdAt: now - 20 * DAY };
    store.saveLeads([a, b, c, d]);
    store.addRecord({ id: 'r1', leadId: c.id, listId: from, startedAt: now - 1000, endedAt: now, durationSec: 1, status: 'Not Interested', note: 'Reason: no budget', source: 'uri', reason: 'No budget' });

    // Starred and quiet for a week: only A. B was called yesterday, C is out, D has no star.
    expect(store.starredIdle(now - 7 * DAY).map((x) => x.name)).toEqual(['A']);
    expect(store.starredIdle(now).map((x) => x.name)).toEqual(['A', 'B']);

    expect(store.loadList(from).records[0].reason).toBe('No budget');
    expect(store.resultRows(0)[0].reason).toBe('No budget');
    expect(store.notesSince(0)).toEqual([{ status: 'Not Interested', note: 'Reason: no budget' }]);

    expect(store.moveLeads([c.id, d.id, 'nobody'], from, 'other')).toEqual({ moved: 2 });
    expect(store.loadList(from).leads.map((l) => l.name)).toEqual(['A', 'B']);
    const other = store.loadList('other');
    expect(other.leads.map((l) => [l.name, l.position])).toEqual([['C', 1], ['D', 2]]);
    expect(other.records.map((r) => r.id)).toEqual(['r1']); // the history went along
    expect(store.moveLeads([a.id], from, from)).toEqual({ moved: 0 });
    expect(store.moveLeads([a.id], from, 'no-such-list')).toEqual({ moved: 0 });
    // Undo puts them back where they were.
    expect(store.unarchiveLeads([{ id: c.id, position: 3 }, { id: d.id, position: 4 }], from)).toBe(2);
    expect(store.loadList(from).leads.map((l) => l.name)).toEqual(['A', 'B', 'C', 'D']);
    store.close();
  });
  it('keeps the column layout and the other new settings in range', () => {
    const s = normalizeSettings({ columnOrder: ['name', 'bogus', 'company', 'name'], columnWidths: { name: 9999, email: 10, status: 100, notes: 'x' }, starDays: 500, backupFolder: 5 } as never);
    expect(s.columnOrder).toEqual(['name', 'company']);
    expect(s.columnWidths).toEqual({ name: 600, email: 50 });
    expect(s.starDays).toBe(90);
    expect(s.backupFolder).toBe('');
    expect(normalizeSettings({}).starDays).toBe(7);
  });
});
