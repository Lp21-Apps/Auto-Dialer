import { normKey } from './countries';
import { parseOffset } from './hours';
import { statusLabel } from './statuses';
import type { Lead } from './types';

/** Columns the list can be sorted by. */
export type SortKey = 'timezone' | 'industry' | 'country' | 'company' | 'title' | 'name' | 'status' | 'calls';

export interface ListView {
  sort: { key: SortKey; dir: 'asc' | 'desc' } | null;
  /** Only leads from this country ('' = all). */
  country: string;
  /** Only leads in this industry ('' = all). */
  industry: string;
  /** Only leads whose notes carry this quick-note phrase ('' = all). */
  tag: string;
  /** Call the warm leads first (when no column sort is chosen). */
  warmFirst: boolean;
}

export const DEFAULT_VIEW: ListView = { sort: null, country: '', industry: '', tag: '', warmFirst: false };

/** A value used when the cell is empty, so it can still be picked in the filter. */
export const BLANK = '(blank)';

const groupOf = (value: string): string => normKey(value) || normKey(BLANK);

/** Does the lead belong to the chosen country and industry? */
export function inView(l: Lead, v: Pick<ListView, 'country' | 'industry'> & { tag?: string }): boolean {
  if (v.country && groupOf(l.country) !== groupOf(v.country)) return false;
  if (v.industry && groupOf(l.industry) !== groupOf(v.industry)) return false;
  if (v.tag && !normKey(l.notes).includes(normKey(v.tag))) return false;
  return true;
}

export const isNarrowed = (v: ListView): boolean => !!v.country || !!v.industry || !!v.tag;

/** The distinct values of a column with how many leads have each, most common first. */
export function distinct(leads: Lead[], field: 'country' | 'industry'): { value: string; count: number }[] {
  const m = new Map<string, { value: string; count: number }>();
  for (const l of leads) {
    const value = l[field].trim() || BLANK;
    const e = m.get(groupOf(value));
    if (e) e.count++;
    else m.set(groupOf(value), { value, count: 1 });
  }
  return [...m.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

function keyOf(l: Lead, key: SortKey): string | number {
  switch (key) {
    case 'timezone': return parseOffset(l.timezone) ?? 0;
    case 'calls': return l.attempts || 0;
    case 'status': return statusLabel(l).toLowerCase();
    default: return normKey(l[key]);
  }
}

/** Compare two leads for the chosen sort. Equal values keep their list order. Empty text goes last. */
export function compareLeads(sort: NonNullable<ListView['sort']>): (a: Lead, b: Lead) => number {
  const sign = sort.dir === 'asc' ? 1 : -1;
  return (a, b) => {
    const ka = keyOf(a, sort.key);
    const kb = keyOf(b, sort.key);
    let c = 0;
    if (typeof ka === 'number' && typeof kb === 'number') c = ka - kb;
    else if (ka === '' || kb === '') c = ka === kb ? 0 : ka === '' ? sign : -sign; // blanks last either way
    else c = String(ka).localeCompare(String(kb), undefined, { numeric: true });
    return c * sign || a.position - b.position;
  };
}

/** The leads of the view, in the order shown: narrowed by country and industry, then sorted. */
export function arrange(leads: Lead[], v: ListView): Lead[] {
  const pool = isNarrowed(v) ? leads.filter((l) => inView(l, v)) : leads;
  return v.sort ? [...pool].sort(compareLeads(v.sort)) : pool;
}

/** Click a header: ascending, then descending, then back to the list order. */
export function nextSort(current: ListView['sort'], key: SortKey): ListView['sort'] {
  if (!current || current.key !== key) return { key, dir: 'asc' };
  return current.dir === 'asc' ? { key, dir: 'desc' } : null;
}

/** "Logistics in Germany" */
export function describeView(v: ListView): string {
  const where = [v.industry, v.country].filter(Boolean).join(' in ');
  return [where, v.tag ? `noted "${v.tag}"` : ''].filter(Boolean).join(', ');
}
