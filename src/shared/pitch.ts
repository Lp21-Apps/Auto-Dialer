import type { Lead } from './types';

export interface PitchScript {
  id: string;
  name: string;
  text: string;
  /** How many calls this pitch had when the rep last looked at improving it. */
  reviewedCalls?: number;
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
    .map((s) => ({
      id: s.id, name: String(s.name || 'Pitch').slice(0, 80), text: String(s.text || '').slice(0, 200_000),
      ...(Number(s.reviewedCalls) > 0 ? { reviewedCalls: Math.round(Number(s.reviewedCalls)) } : {}),
    }));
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

/**
 * A plain email address. Characters that mean something in a mailto: link (? & # % = , ; : / \\) are not allowed,
 * so an imported cell such as "ana@acme.mk?bcc=boss%40other.com" cannot add hidden recipients or garble the email.
 * Letters from any alphabet, + and . still pass.
 */
export const isEmail = (s: unknown): s is string =>
  typeof s === 'string' && /^[^\s@<>"'?&#%=,;:/\\]+@[^\s@<>"'?&#%=,;:/\\]+\.[\p{L}]{2,}$/iu.test(s.trim());

/** The mailto: link for an address that passed isEmail. Encoded as well, so nothing in it is read as a link part. */
export const mailtoLink = (address: string): string => 'mailto:' + encodeURIComponent(address.trim()).replace(/%40/g, '@');

/* ---------- Reading view ------------------------------------------------------------ */

export interface PitchBlock {
  /** h: a heading, li: a point in a list, p: a line of text, gap: an empty line. */
  kind: 'h' | 'li' | 'p' | 'gap';
  text: string;
}

/**
 * Split a pitch into the pieces the reading view shows: headings stand out, points are indented, empty lines give air.
 * A heading is a line that starts with #, a short line that ends with a colon, or a short line in capitals.
 */
export function pitchBlocks(text: string): PitchBlock[] {
  return String(text || '').replace(/\r\n?/g, '\n').split('\n').map((raw): PitchBlock => {
    const line = raw.trimEnd();
    const t = line.trim();
    if (!t) return { kind: 'gap', text: '' };
    if (/^#{1,6}\s*\S/.test(t)) return { kind: 'h', text: t.replace(/^#{1,6}\s*/, '') };
    if (/^([-*•–]|\d{1,2}[.)])\s+\S/.test(t)) return { kind: 'li', text: t };
    const letters = t.replace(/[^\p{L}]/gu, '');
    const short = t.length <= 60;
    if (short && /:$/.test(t) && !/[.!?]/.test(t.slice(0, -1))) return { kind: 'h', text: t };
    if (short && letters.length >= 3 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return { kind: 'h', text: t };
    return { kind: 'p', text: line };
  });
}

export interface PitchPart {
  text: string;
  /** b: written as **bold**. hit: one of the lead's own details (name, company). */
  mark: '' | 'b' | 'hit';
}

/** Cut a line into plain text, **bold** text and the lead's own details, so the eye finds them while talking. */
export function pitchParts(line: string, highlights: string[] = []): PitchPart[] {
  const words = [...new Set(highlights.map((h) => h.trim()).filter((h) => h.length >= 3))].sort((a, b) => b.length - a.length);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hit = words.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${words.map(esc).join('|')})(?![\\p{L}\\p{N}])`, 'giu') : null;
  const out: PitchPart[] = [];
  const plain = (text: string, mark: '' | 'b') => {
    if (!text) return;
    if (!hit) return void out.push({ text, mark });
    let last = 0;
    for (const m of text.matchAll(hit)) {
      if (m.index! > last) out.push({ text: text.slice(last, m.index), mark });
      out.push({ text: m[0], mark: 'hit' });
      last = m.index! + m[0].length;
    }
    if (last < text.length) out.push({ text: text.slice(last), mark });
  };
  let last = 0;
  for (const m of line.matchAll(/\*\*([^*\n]+)\*\*/g)) {
    plain(line.slice(last, m.index), '');
    plain(m[1], 'b');
    last = m.index! + m[0].length;
  }
  plain(line.slice(last), '');
  return out;
}

/** The lead's details worth marking in a pitch: first name, full name and company. */
export function pitchHighlights(lead: Lead | null): string[] {
  if (!lead) return [];
  return [lead.name, lead.name.trim().split(/\s+/)[0] || '', lead.company];
}

/** The text of one PowerPoint slide (the XML inside a .pptx): one line per paragraph. */
export function pptxSlideXmlToText(xml: string): string {
  const unesc = (t: string) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const lines: string[] = [];
  for (const para of xml.match(/<a:p[ >][\s\S]*?<\/a:p>/g) || []) {
    const text = (para.match(/<a:t(?: [^>]*)?>([\s\S]*?)<\/a:t>/g) || []).map((t) => unesc(t.replace(/<[^>]+>/g, ''))).join('');
    if (text.trim()) lines.push(text.trim());
  }
  return lines.join('\n');
}

/** One voicemail out of the Voicemail text, when it is written as several under headings. */
export interface VoicemailPart { label: string; text: string }

/**
 * The voicemail text cut into its messages. A message starts at a heading on its own line that ends with a colon and
 * has the word "voicemail" in it ("First voicemail:", "Second voicemail:", "Last voicemail:"). Text with fewer than
 * two such headings is one message: an empty list is returned.
 */
export function splitVoicemails(text: string): VoicemailPart[] {
  const out: VoicemailPart[] = [];
  let cur: { label: string; lines: string[] } | null = null;
  for (const line of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const m = /^\s*(?:\*\*)?([^:\n]{0,40}\bvoice\s?mail\b[^:\n]{0,20}):(?:\*\*)?\s*$/i.exec(line);
    if (m) {
      if (cur) out.push({ label: cur.label, text: cur.lines.join('\n').trim() });
      cur = { label: m[1].trim(), lines: [] };
    } else if (cur) cur.lines.push(line);
    else if (line.trim()) return []; // text before the first heading: the rep wrote it their own way
  }
  if (cur) out.push({ label: cur.label, text: cur.lines.join('\n').trim() });
  const full = out.filter((p) => p.text);
  return full.length >= 2 ? full : [];
}

/**
 * Which voicemail fits this lead: the first one on the first call, the next on the next, the last from then on.
 * `callsBefore` is how many calls were made to the lead before this one.
 */
export function voicemailFor(parts: VoicemailPart[], callsBefore: number): number {
  if (!parts.length) return -1;
  return Math.min(Math.max(0, Math.floor(callsBefore) || 0), parts.length - 1);
}
