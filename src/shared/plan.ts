import { normKey } from './countries';
import { MIN_SAMPLE, pickupKey, type PickupStats } from './extras';
import { inCallingHours, offsetText, zoneOf, type HoursSettings } from './hours';
import { isOpen } from './statuses';
import type { Lead } from './types';

/* ---------- Plan my day ------------------------------------------------------------------ */

/** One line of the day plan: a country (and time difference) with leads still to call. */
export interface PlanRow {
  country: string;
  /** Leads still to call there. */
  leads: number;
  /** When their calling hours are open today, in the rep's own time. Null: not at all for the rest of today. */
  from: number | null;
  to: number | null;
  /** The hour of the rep's day inside that window when this country picks up best, with the rate. Null: not enough calls yet. */
  bestHour: number | null;
  bestRate: number | null;
  /** Open at this moment. */
  openNow: boolean;
}

const STEP = 15 * 60_000;

/**
 * Which countries to call when, for the rest of today. A country's window is when its people are inside calling
 * hours (the hours from Settings, also when the rep has not switched "calling hours" on). The best hour comes from
 * the rep's own calls and is only given with enough of them.
 */
export function dayPlan(leads: Lead[], s: HoursSettings, stats: PickupStats, now = Date.now()): PlanRow[] {
  const hours: HoursSettings = { ...s, callingHours: true };
  const groups = new Map<string, { sample: Lead; country: string; count: number; minutes: number | null }>();
  for (const l of leads) {
    if (!isOpen(l) || l.holdUntil != null) continue;
    const minutes = zoneOf(l, now).minutes;
    const key = (normKey(l.country) || '-') + '|' + minutes;
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { sample: l, country: l.country.trim() || 'No country', count: 1, minutes });
  }
  // Two time zones in one country (the United States) get the difference in their name.
  const perCountry = new Map<string, number>();
  for (const g of groups.values()) perCountry.set(g.country, (perCountry.get(g.country) || 0) + 1);
  const end = new Date(now);
  end.setHours(24, 0, 0, 0);
  const rows: PlanRow[] = [];
  for (const g of groups.values()) {
    let from: number | null = null;
    let to: number | null = null;
    for (let t = Math.ceil(now / STEP) * STEP; t < end.getTime(); t += STEP) {
      if (!inCallingHours(g.sample, hours, t)) {
        if (from != null) break;
        continue;
      }
      if (from == null) from = t;
      to = t + STEP;
    }
    const openNow = inCallingHours(g.sample, hours, now);
    if (openNow) from = now;
    let bestHour: number | null = null;
    let bestRate: number | null = null;
    if (from != null && to != null) {
      for (let h = new Date(from).getHours(); h <= new Date(to - 1).getHours(); h++) {
        const c = stats[pickupKey(g.country === 'No country' ? '' : g.country, h)];
        if (!c || c.calls < MIN_SAMPLE) continue;
        const rate = c.answered / c.calls;
        if (bestRate == null || rate > bestRate) {
          bestRate = rate;
          bestHour = h;
        }
      }
    }
    const name = (perCountry.get(g.country) || 0) > 1 && g.minutes != null ? `${g.country} (${offsetText(g.minutes)}h)` : g.country;
    rows.push({ country: name, leads: g.count, from, to, bestHour, bestRate, openNow });
  }
  // Open now first, then by when they open, the ones closed for today last. More leads first among equals.
  const rank = (r: PlanRow) => (r.from == null ? Infinity : r.openNow ? 0 : r.from);
  return rows.sort((a, b) => rank(a) - rank(b) || (a.to ?? 0) - (b.to ?? 0) || b.leads - a.leads || a.country.localeCompare(b.country));
}

const hm = (t: number) => `${String(new Date(t).getHours()).padStart(2, '0')}:${String(new Date(t).getMinutes()).padStart(2, '0')}`;
/** "now to 16:00", "14:00 to 18:00", or "closed for today". */
export function planWindow(r: PlanRow): string {
  if (r.from == null || r.to == null) return 'closed for today';
  const to = hm(r.to) === '00:00' ? 'midnight' : hm(r.to);
  return r.openNow ? `now to ${to}` : `${hm(r.from)} to ${to}`;
}

/* ---------- Best hours chart ---------------------------------------------------------------- */

export interface PickupGrid {
  /** Hours of the rep's day, in order. */
  hours: number[];
  rows: { country: string; calls: number; cells: ({ calls: number; rate: number } | null)[] }[];
}

/** Countries down, hours across: how often people picked up. The countries with the most calls, at most `max`. */
export function pickupGrid(stats: PickupStats, max = 8): PickupGrid {
  const by = new Map<string, Map<number, { calls: number; answered: number }>>();
  let lo = 24;
  let hi = -1;
  for (const [k, c] of Object.entries(stats)) {
    const i = k.lastIndexOf('|');
    const hour = Number(k.slice(i + 1));
    if (!c.calls || !(hour >= 0 && hour < 24)) continue;
    const country = k.slice(0, i);
    if (!by.has(country)) by.set(country, new Map());
    by.get(country)!.set(hour, c);
    lo = Math.min(lo, hour);
    hi = Math.max(hi, hour);
  }
  if (hi < 0) return { hours: [], rows: [] };
  const hours = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  const title = (k: string) => (k === '-' ? 'No country' : k.replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase()));
  const rows = [...by.entries()]
    .map(([k, cells]) => ({
      country: title(k),
      calls: [...cells.values()].reduce((n, c) => n + c.calls, 0),
      cells: hours.map((h) => {
        const c = cells.get(h);
        return c ? { calls: c.calls, rate: c.answered / c.calls } : null;
      }),
    }))
    .sort((a, b) => b.calls - a.calls || a.country.localeCompare(b.country))
    .slice(0, max);
  return { hours, rows };
}
