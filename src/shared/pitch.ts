import type { Lead } from './types';

export interface PitchScript {
  id: string;
  name: string;
  text: string;
}

export interface PitchData {
  scripts: PitchScript[];
  activeId: string;
  /** What the rep says after the beep when a call goes to voicemail. */
  voicemail: string;
}

export const EMPTY_PITCH: PitchData = { scripts: [], activeId: '', voicemail: '' };

export function normalizePitch(input: unknown): PitchData {
  const d = (input && typeof input === 'object' ? input : {}) as Partial<PitchData>;
  const scripts = (Array.isArray(d.scripts) ? d.scripts : [])
    .filter((s) => s && typeof s.id === 'string')
    .map((s) => ({ id: s.id, name: String(s.name || 'Pitch').slice(0, 80), text: String(s.text || '').slice(0, 200_000) }));
  const activeId = scripts.some((s) => s.id === d.activeId) ? d.activeId! : scripts[0]?.id || '';
  return { scripts, activeId, voicemail: String(d.voicemail || '').slice(0, 4000) };
}

/**
 * Fill in the lead's details where the script says {name}, {first name}, {company}, {job title}, {country},
 * {industry} or {my name}. Unknown or empty placeholders are left as written.
 */
export function fillPitch(text: string, lead: Lead | null, repName = ''): string {
  if (!lead) return text;
  const values: Record<string, string> = {
    name: lead.name,
    'first name': lead.name.trim().split(/\s+/)[0] || '',
    company: lead.company,
    'job title': lead.title,
    title: lead.title,
    country: lead.country,
    industry: lead.industry,
    'my name': repName,
    rep: repName,
  };
  return text.replace(/\{([a-z ]{2,12})\}/gi, (whole, key: string) => values[key.trim().toLowerCase()] || whole);
}

/** Plain text of a Word document's main part (word/document.xml): one line per paragraph. */
export function docxXmlToText(xml: string): string {
  const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const paragraphs = xml.split(/<\/w:p>/).map((p) => {
    let out = '';
    for (const m of p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g)) {
      out += m[1] != null ? decode(m[1]) : m[0].startsWith('<w:tab') ? '\t' : '\n';
    }
    return out;
  });
  return paragraphs.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A LinkedIn link from the CRM cell, made safe to open. Empty when it is not a LinkedIn address. */
export function linkedinUrl(cell: unknown): string {
  const raw = String(cell ?? '').trim();
  if (!raw) return '';
  const withScheme = /^https?:\/\//i.test(raw) ? raw.replace(/^http:/i, 'https:') : 'https://' + raw.replace(/^\/+/, '');
  return /^https:\/\/([a-z0-9-]+\.)?linkedin\.com\/[^\s]*$/i.test(withScheme) ? withScheme : '';
}

export const isEmail = (s: unknown): s is string => typeof s === 'string' && /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(s.trim());
