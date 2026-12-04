import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../../src/main/db';
import { makeLead } from '../../src/shared/importer';
import { results, scriptResults, type ResultRow } from '../../src/shared/insights';
import { meetingStats, streak, streakText, type DayTotal } from '../../src/shared/streaks';
import { uid, type CallRecord } from '../../src/shared/types';

const DAY = 24 * 60 * 60 * 1000;
// Wednesday 2 December 2026, 15:00
const NOW = new Date(2026, 11, 2, 15).getTime();
const day = (daysAgo: number) => new Date(2026, 11, 2 - daysAgo).getTime();
const t = (daysAgo: number, calls: number, pitches = 0): DayTotal => ({ day: day(daysAgo), calls, pitches });
const NO_GOAL = { calls: 0, pitches: 0 };

describe('streaks and personal bests', () => {
  it('counts days in a row with calls, and today does not break it while it is open', () => {
    const s = streak([t(3, 5), t(2, 8), t(1, 4)], NO_GOAL, NOW);
    expect([s.days, s.todayCounts, s.atGoal]).toEqual([3, false, false]);
    expect(streakText(s)).toBe('3 days in a row');
    expect(streak([t(3, 5), t(2, 8), t(1, 4), t(0, 1)], NO_GOAL, NOW).days).toBe(4);
  });
  it('a missed working day ends it, a free weekend does not', () => {
    // Tuesday missed: only today counts.
    expect(streak([t(2, 5), t(0, 3)], NO_GOAL, NOW).days).toBe(1);
    // Friday, then Monday to Wednesday: the weekend (5 and 4 days ago) is stepped over.
    const s = streak([t(5, 9), t(2, 5), t(1, 5), t(0, 5)], NO_GOAL, NOW);
    expect(s.days).toBe(4);
    expect(s.longest).toBe(4);
  });
  it('with a daily goal only the days that reached it count', () => {
    const goals = { calls: 10, pitches: 2 };
    const s = streak([t(3, 12, 2), t(2, 10, 3), t(1, 10, 1), t(0, 11, 2)], goals, NOW);
    // Yesterday had the calls but not the pitches.
    expect([s.days, s.atGoal, s.todayCounts]).toEqual([1, true, true]);
    expect(s.longest).toBe(2);
    expect(streakText(s)).toBe('');
    expect(streakText(streak([t(2, 10, 2), t(1, 10, 2)], goals, NOW))).toBe('2 days in a row at goal');
  });
  it('knows the best day this month and ever, and when today beats them all', () => {
    const s = streak([t(40, 70), t(1, 30), t(0, 12)], NO_GOAL, NOW);
    expect(s.bestEver?.calls).toBe(70);
    expect(s.bestMonth?.calls).toBe(30);
    expect(s.recordToday).toBe(false);
    expect(streak([t(40, 70), t(0, 71)], NO_GOAL, NOW).recordToday).toBe(true);
    // A first day, or beating a day of a few calls, is not announced as a record.
    expect(streak([t(0, 50)], NO_GOAL, NOW).recordToday).toBe(false);
    expect(streak([t(1, 3), t(0, 50)], NO_GOAL, NOW).recordToday).toBe(false);
  });
  it('is empty without calls', () => {
    const s = streak([], NO_GOAL, NOW);
    expect([s.days, s.longest, s.bestEver, s.bestMonth, s.recordToday]).toEqual([0, 0, null, null, false]);
  });
});

describe('talk time', () => {
  const row = (status: string, durationSec: number, script = 'A', daysAgo = 1): ResultRow => ({ startedAt: NOW - daysAgo * DAY, durationSec, status, country: 'Germany', leadId: 'x', listName: 'Main', script });
  it('averages the length of conversations, not of unanswered calls', () => {
    const r = results([row('Pitched', 200), row('Callback', 100), row('No Answer', 25), row('Voicemail', 40)], 7, NOW);
    expect([r.conversations, r.convSec, r.avgConvSec, r.longestSec]).toEqual([2, 300, 150, 200]);
    expect(r.talkSec).toBe(365);
    expect(r.days.find((d) => d.calls)?.talkSec).toBe(300);
    expect(results([row('No Answer', 25)], 7, NOW).avgConvSec).toBe(0);
  });
  it('gives the average per pitch', () => {
    const s = scriptResults([row('Pitched', 240, 'A'), row('Not Interested', 60, 'A'), row('No Answer', 30, 'A'), row('Pitched', 90, 'B')]);
    expect(s.map((x) => [x.script, x.avgConvSec])).toEqual([['A', 150], ['B', 90]]);
  });
});

describe('how a meeting went', () => {
  it('counts held, no-show and won, with the value of the deals', () => {
    const m = meetingStats([
      { outcome: 'held', amount: 0, meetingAt: 10 }, { outcome: 'won', amount: 5000, meetingAt: 11 }, { outcome: 'won', amount: 0, meetingAt: 12 },
      { outcome: 'noshow', amount: 0, meetingAt: 13 }, { outcome: 'skip', amount: 0, meetingAt: 14 }, { outcome: 'won', amount: 900, meetingAt: 1 },
    ], 5);
    expect(m).toEqual({ held: 3, noShow: 1, won: 2, value: 5000, showRate: 0.75 });
    expect(meetingStats([]).showRate).toBe(0);
  });
});

describe('in the database', () => {
  const open = () => new Store(join(mkdtempSync(join(tmpdir(), 'dialer-118-')), 'db.sqlite'));
  const rec = (leadId: string, listId: string, status: CallRecord['status'], startedAt: number): CallRecord =>
    ({ id: uid(), leadId, listId, startedAt, endedAt: startedAt + 60_000, durationSec: 60, status, note: 'a note', source: 'uri', script: 'A' });

  it('asks about a past meeting once, and keeps the answer', () => {
    const store = open();
    const listId = store.getLists()[0].id;
    const past = { ...makeLead({ name: 'Past', mobile: '+38970123456' }, listId, 1), status: 'Meeting Booked' as const, callbackAt: NOW - DAY };
    const ahead = { ...makeLead({ name: 'Ahead', mobile: '+38970123457' }, listId, 2), status: 'Meeting Booked' as const, callbackAt: NOW + DAY };
    const old = { ...makeLead({ name: 'Old', mobile: '+38970123458' }, listId, 3), status: 'Meeting Booked' as const, callbackAt: NOW - 60 * DAY };
    const callback = { ...makeLead({ name: 'Callback', mobile: '+38970123459' }, listId, 4), status: 'Callback' as const, callbackAt: NOW - DAY };
    store.saveLeads([past, ahead, old, callback]);
    expect(store.meetingsToClose(NOW).map((m) => m.name)).toEqual(['Past']);
    expect(store.setMeetingOutcome(past.id, past.callbackAt, 'nonsense', null, NOW)).toBe(false);
    expect(store.setMeetingOutcome('nobody', 1, 'held', null, NOW)).toBe(false);
    expect(store.setMeetingOutcome(past.id, past.callbackAt, 'won', 1200, NOW)).toBe(true);
    expect(store.meetingsToClose(NOW)).toEqual([]);
    expect(store.meetingOutcomes(0)).toEqual([{ outcome: 'won', amount: 1200, meetingAt: past.callbackAt }]);
    // Changing the answer replaces it. An amount only goes with a deal.
    store.setMeetingOutcome(past.id, past.callbackAt, 'noshow', 300, NOW);
    expect(store.meetingOutcomes(0)).toEqual([{ outcome: 'noshow', amount: 0, meetingAt: past.callbackAt }]);
    // A new meeting with the same person is asked about again.
    store.saveLeads([{ ...past, callbackAt: NOW - 3600_000 }]);
    expect(store.meetingsToClose(NOW).map((m) => m.name)).toEqual(['Past']);
    store.close();
  });

  it('keeps practice calls out of every number', () => {
    const store = open();
    const realId = store.getLists()[0].id;
    const practiceId = uid();
    store.saveList({ id: practiceId, name: 'Practice list', createdAt: NOW, archived: false, practice: true });
    const isPractice = (id: string) => !!store.getLists().find((l) => l.id === id)?.practice;
    expect([isPractice(realId), isPractice(practiceId)]).toEqual([false, true]);
    // Renaming a list keeps what it is.
    store.saveList({ id: practiceId, name: 'Practice', createdAt: NOW, archived: false });
    expect(isPractice(practiceId)).toBe(true);
    const real = makeLead({ name: 'Real', mobile: '+38970123456', country: 'Germany' }, realId, 1);
    const fake = { ...makeLead({ name: 'Fake', mobile: '+38970123457', country: 'Germany' }, practiceId, 1), status: 'Meeting Booked' as const, callbackAt: NOW - DAY, starred: true };
    store.saveLeads([real, fake]);
    store.addRecord(rec(real.id, realId, 'Pitched', NOW - DAY));
    store.addRecord(rec(fake.id, practiceId, 'Pitched', NOW - DAY));
    store.addRecord(rec(fake.id, practiceId, 'No Answer', NOW - 2 * DAY));
    expect(store.dayTotals()).toEqual([{ day: new Date(2026, 11, 1).getTime(), calls: 1, pitches: 1 }]);
    expect(store.resultRows(0)).toHaveLength(1);
    expect(store.recordsSince(0)).toHaveLength(1);
    expect(store.callStats()).toHaveLength(1);
    expect(store.notesSince(0)).toHaveLength(1);
    expect(store.scriptNotes('A')).toHaveLength(1);
    expect(store.agenda()).toEqual([]);
    expect(store.meetingsToClose(NOW)).toEqual([]);
    expect(store.starredIdle(NOW)).toEqual([]);
    // The practice list itself still shows its own calls.
    expect(store.loadList(practiceId).records).toHaveLength(2);
    store.close();
  });
});

import { pipeline, pipelineStage, weekProgress, weekStart, type PipelineRow } from '../../src/shared/pipeline';
import { normalizeSettings } from '../../src/shared/types';

describe('pipeline', () => {
  const row = (name: string, status: string, over: Partial<PipelineRow> = {}): PipelineRow =>
    ({ id: name, listId: 'L', listName: 'Main', name, company: '', number: '', status, callbackAt: null, lastCalledAt: null, outcome: '', amount: 0, ...over });
  it('puts everyone in a stage and adds up the deals', () => {
    const p = pipeline([
      row('Later', 'Pitched', { callbackAt: 200 }), row('Sooner', 'Pitched', { callbackAt: 100 }), row('No date', 'Pitched'),
      row('Booked', 'Meeting Booked', { callbackAt: 300 }), row('Missed', 'Meeting Booked', { callbackAt: 50, outcome: 'noshow' }), row('Skipped', 'Meeting Booked', { callbackAt: 60, outcome: 'skip' }),
      row('Held', 'Meeting Booked', { callbackAt: 70, outcome: 'held' }),
      row('Small', 'Meeting Booked', { callbackAt: 80, outcome: 'won', amount: 500 }), row('Big', 'Meeting Booked', { callbackAt: 90, outcome: 'won', amount: 4000 }),
    ]);
    expect(p.stages.pitched.map((i) => i.name)).toEqual(['Sooner', 'Later', 'No date']);
    expect(p.stages.booked.map((i) => [i.name, i.noShow])).toEqual([['Missed', true], ['Skipped', false], ['Booked', false]]);
    expect(p.stages.held.map((i) => i.name)).toEqual(['Held']);
    expect(p.stages.won.map((i) => i.name)).toEqual(['Big', 'Small']);
    expect([p.value, p.total]).toEqual([4500, 9]);
    // An outcome only counts for a meeting: a pitched lead stays Pitched.
    expect(pipelineStage({ status: 'Pitched', outcome: 'won' })).toBe('pitched');
  });
  it('reads from every real list, with the outcome of the meeting that is set now', () => {
    const store = new Store(join(mkdtempSync(join(tmpdir(), 'dialer-119-')), 'db.sqlite'));
    const listId = store.getLists()[0].id;
    const practiceId = uid();
    store.saveList({ id: practiceId, name: 'Practice list', createdAt: NOW, archived: false, practice: true });
    const mk = (name: string, n: number, status: 'Pitched' | 'Meeting Booked' | 'Queued', list = listId, callbackAt: number | null = null) =>
      ({ ...makeLead({ name, mobile: '+3897012345' + n }, list, n), status, callbackAt });
    const held = mk('Held', 1, 'Meeting Booked', listId, NOW - DAY);
    store.saveLeads([held, mk('Pitched', 2, 'Pitched'), mk('Queued', 3, 'Queued'), mk('Practice', 4, 'Pitched', practiceId)]);
    store.setMeetingOutcome(held.id, NOW - DAY, 'held', null, NOW);
    expect(store.pipelineRows().map((r) => [r.name, r.outcome]).sort()).toEqual([['Held', 'held'], ['Pitched', '']]);
    // A new meeting with the same person starts again as booked.
    store.saveLeads([{ ...held, callbackAt: NOW + DAY }]);
    expect(store.pipelineRows().find((r) => r.name === 'Held')?.outcome).toBe('');
    store.close();
  });
});

describe('weekly goal', () => {
  it('counts Monday to Sunday and says what is needed per day', () => {
    // NOW is Wednesday 2 December 2026; the week began on Monday 30 November.
    expect(new Date(weekStart(NOW)).getDate()).toBe(30);
    const w = weekProgress([t(3, 99, 9), t(2, 40, 3), t(1, 30, 2), t(0, 10, 1)], 200, NOW);
    expect(w).toEqual({ calls: 80, pitches: 6, daysLeft: 3, perDay: 40 });
    expect(weekProgress([t(0, 250)], 200, NOW).perDay).toBe(0);
    expect(weekProgress([], 0, NOW)).toEqual({ calls: 0, pitches: 0, daysLeft: 3, perDay: 0 });
    // On Sunday the week is the one that began six days before, and no working day is left.
    const sunday = new Date(2026, 11, 6, 15).getTime();
    expect(new Date(weekStart(sunday)).getDate()).toBe(30);
    expect(weekProgress([], 100, sunday)).toMatchObject({ daysLeft: 0, perDay: 100 });
  });
  it('is off by default and kept within bounds', () => {
    expect(normalizeSettings({})).toMatchObject({ goalWeekCalls: 0, goalWeekPitches: 0 });
    expect(normalizeSettings({ goalWeekCalls: 99999, goalWeekPitches: -4 })).toMatchObject({ goalWeekCalls: 9999, goalWeekPitches: 0 });
  });
});
