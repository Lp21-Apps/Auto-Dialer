import { normKey } from './countries';
import { fillPitch } from './pitch';
import { dialsWorkNumber, hasBothNumbers } from './phone';
import { statusDef } from './statuses';
import type { CallRecord, Lead } from './types';

/* ---------- Email templates ------------------------------------------------- */

export interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
}

export function normalizeTemplates(input: unknown): EmailTemplate[] {
  return (Array.isArray(input) ? input : [])
    .filter((t) => t && typeof t.id === 'string')
    .map((t) => ({
      id: t.id,
      name: String(t.name || 'Template').slice(0, 80),
      subject: String(t.subject || '').slice(0, 300),
      body: String(t.body || '').slice(0, 20_000),
    }));
}

/** Mail programs on Windows refuse very long links, so the body is cut to fit and the rep is told. */
export const MAILTO_BODY_LIMIT = 1500;

/** The subject and body of a template with the lead's details filled in ({first name}, {company}...). */
export function fillTemplate(t: EmailTemplate, lead: Lead, repName: string): { subject: string; body: string; cut: boolean } {
  const subject = fillPitch(t.subject, lead, repName);
  const full = fillPitch(t.body, lead, repName);
  return { subject, body: full.slice(0, MAILTO_BODY_LIMIT), cut: full.length > MAILTO_BODY_LIMIT };
}

/* ---------- Best time to call ---------------------------------------------- */

/** How calls to one country went at one hour of the rep's day. */
export interface PickupCell {
  calls: number;
  /** Calls where someone picked up (any result but a retryable one such as No Answer or Voicemail). */
  answered: number;
}
export type PickupStats = Record<string, PickupCell>;

export const pickupKey = (country: string, hour: number): string => `${normKey(country) || '-'}|${hour}`;
export const wasAnswered = (status: string): boolean => !statusDef(status)?.retryable;

export function addPickup(stats: PickupStats, country: string, startedAt: number, status: string): void {
  const k = pickupKey(country, new Date(startedAt).getHours());
  const c = stats[k] || (stats[k] = { calls: 0, answered: 0 });
  c.calls++;
  if (wasAnswered(status)) c.answered++;
}

export function pickupStats(rows: { country: string; startedAt: number; status: string }[]): PickupStats {
  const stats: PickupStats = {};
  for (const r of rows) addPickup(stats, r.country, r.startedAt, r.status);
  return stats;
}

/** Calls needed for a country and hour before its own pickup rate is trusted over the overall one. */
export const MIN_SAMPLE = 8;

/**
 * How likely a call to this country is to be picked up at this hour, from the rep's own results.
 * With few calls for that country and hour it leans toward the overall rate, so a lucky first call does not decide the order.
 */
export function pickupScore(stats: PickupStats, country: string, hour: number): number {
  let calls = 0;
  let answered = 0;
  for (const c of Object.values(stats)) {
    calls += c.calls;
    answered += c.answered;
  }
  const overall = calls ? answered / calls : 0.5;
  const cell = stats[pickupKey(country, hour)];
  if (!cell) return overall;
  return (cell.answered + overall * MIN_SAMPLE) / (cell.calls + MIN_SAMPLE);
}

/**
 * The same for aiming a retry, but only where the rep has real numbers: an hour with fewer than MIN_SAMPLE calls
 * counts as the overall rate, so retries are not moved around on a guess.
 */
export function provenPickup(stats: PickupStats, country: string, hour: number): number {
  const cell = stats[pickupKey(country, hour)];
  return pickupScore(stats, country, cell && cell.calls >= MIN_SAMPLE ? hour : -1);
}

/** Order leads so those most likely to pick up right now come first. Equal chances keep their order. */
export function smartOrder(leads: Lead[], stats: PickupStats, now = Date.now()): Lead[] {
  const hour = new Date(now).getHours();
  const score = new Map<string, number>();
  const of = (l: Lead) => {
    const k = normKey(l.country);
    let s = score.get(k);
    if (s === undefined) score.set(k, (s = pickupScore(stats, l.country, hour)));
    return s;
  };
  return leads
    .map((l, i) => ({ l, i, s: of(l) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.l);
}

/** The best hours of the day for one country, for showing to the rep: at most three, only with enough calls. */
export function bestHours(stats: PickupStats, country: string): { hour: number; rate: number; calls: number }[] {
  const prefix = (normKey(country) || '-') + '|';
  return Object.entries(stats)
    .filter(([k, c]) => k.startsWith(prefix) && c.calls >= MIN_SAMPLE)
    .map(([k, c]) => ({ hour: +k.slice(prefix.length), rate: c.answered / c.calls, calls: c.calls }))
    .sort((a, b) => b.rate - a.rate || b.calls - a.calls)
    .slice(0, 3);
}

/* ---------- History and company ------------------------------------------------ */

export interface HistoryItem {
  at: number;
  /** A result, or "Call" for a call made before the lead was imported. */
  status: string;
  durationSec: number;
  note: string;
  rep: string;
}

/** Everything known about past calls to a lead, newest first. */
export function leadHistory(lead: Lead, records: CallRecord[]): HistoryItem[] {
  const own = records
    .filter((r) => r.leadId === lead.id)
    .map((r) => ({ at: r.endedAt, status: r.status as string, durationSec: r.durationSec, note: r.note, rep: r.userName || '' }));
  const earlier = (lead.priorCalls || []).map((at) => ({ at, status: 'Call', durationSec: 0, note: 'Before the import', rep: '' }));
  return [...own, ...earlier].sort((a, b) => b.at - a.at);
}

/**
 * Leads whose mobile was marked a wrong number and that now dial their work number instead. A Wrong Number on the work
 * number removes the lead, so a Wrong Number in the history of a lead on its work number was about the mobile.
 */
export function wrongMobileIds(leads: Lead[], records: CallRecord[]): Set<string> {
  const wrong = new Set(records.filter((r) => r.status === 'Wrong Number').map((r) => r.leadId));
  return new Set(leads.filter((l) => wrong.has(l.id) && hasBothNumbers(l) && dialsWorkNumber(l)).map((l) => l.id));
}

/** Other people at the same company in this list. */
export function colleagues(lead: Lead, leads: Lead[]): Lead[] {
  const key = normKey(lead.company);
  if (!key) return [];
  return leads.filter((l) => l.id !== lead.id && normKey(l.company) === key);
}

/* ---------- Do-not-call list ------------------------------------------------------ */

export interface DncEntry {
  number: string;
  name: string;
  reason: string;
  addedAt: number;
}

/** A lead found in another list during an import. */
export interface Elsewhere {
  number: string;
  name: string;
  listName: string;
  status: string;
}
