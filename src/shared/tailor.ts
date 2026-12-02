import type { Lead } from './types';

/** The Claude models offered for tailoring, most capable first. The first is the default. */
export const TAILOR_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (best quality)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (faster, cheaper)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest, cheapest)' },
] as const;
export type TailorModel = (typeof TAILOR_MODELS)[number]['id'];
export const DEFAULT_TAILOR_MODEL: TailorModel = 'claude-opus-5-5';
export const isTailorModel = (m: unknown): m is TailorModel => TAILOR_MODELS.some((x) => x.id === m);

/** What is known about the lead and may be shared to write the pitch. Phone numbers and email are left out on purpose. */
export interface TailorLead {
  name: string;
  company: string;
  title: string;
  industry: string;
  country: string;
  notes: string;
}

export const tailorLead = (l: Lead): TailorLead => ({
  name: l.name, company: l.company, title: l.title, industry: l.industry, country: l.country, notes: l.notes,
});

export interface TailorRequest {
  /** The rep's own pitch, the base to adapt. */
  pitch: string;
  /** The rep's standing instructions for tailoring (tone, what never to change, language). */
  rules: string;
  repName: string;
  lead: TailorLead;
}

const GUIDE = `You help a sales rep prepare for a phone call. The rep has a pitch script they wrote and are about to call one specific person. Rewrite the script so it fits that person, and return only the rewritten script, ready to be read aloud during the call.

How to tailor it:
- Keep the rep's offer, facts, prices, structure and length. This is their pitch, adapted, not a new one. Keep any branches such as "IF YES" or "IF BUSY".
- Make it sound relevant to this person's role, company, industry and country: the opening, the reason for the call, and the examples are the parts worth adapting.
- Use only what you are told about the lead. Do not invent facts about the person or their company, such as their size, clients, news or problems. Where you know nothing specific, stay general for their industry and role.
- If the rep's notes about the lead mention something from an earlier contact, weave it in naturally.
- It will be spoken, so write short, natural sentences. Fill in every placeholder such as {first name} or {company} with the lead's details.
- Write in the same language as the rep's script unless the rep's instructions say otherwise.
- Plain text only: no markdown, no headings you were not given, no commentary before or after the script.`;

/** The stable part of the request: the guidance, the rep's rules and the base pitch. The same for every lead. */
export function tailorSystem(r: Pick<TailorRequest, 'pitch' | 'rules' | 'repName'>): string {
  return [
    GUIDE,
    r.rules.trim() ? `The rep's own instructions (these take priority over the guidance above):\n${r.rules.trim()}` : '',
    r.repName.trim() ? `The rep's name is ${r.repName.trim()}.` : '',
    `The rep's script:\n<script>\n${r.pitch.trim()}\n</script>`,
  ].filter(Boolean).join('\n\n');
}

/** The part that changes per lead. */
export function tailorUser(lead: TailorLead): string {
  const line = (label: string, value: string) => (value.trim() ? `${label}: ${value.trim()}` : '');
  const details = [
    line('Name', lead.name), line('Job title', lead.title), line('Company', lead.company), line('Industry', lead.industry),
    line('Country', lead.country), line('Notes from earlier contact', lead.notes),
  ].filter(Boolean).join('\n');
  return `Tailor the script for this person.\n\n<lead>\n${details || 'Nothing is known about this lead beyond the script.'}\n</lead>`;
}

/** One self-contained prompt for pasting into a Claude chat by hand (the way without an API key). */
export function tailorClipboardPrompt(r: TailorRequest): string {
  return `${tailorSystem(r)}\n\n${tailorUser(r.lead)}`;
}

/** Tidy what came back: models and chat windows sometimes wrap the script in quotes, fences or a lead-in line. */
export function cleanTailored(text: string): string {
  let t = String(text || '').replace(/\r\n?/g, '\n').trim();
  t = t.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();
  t = t.replace(/^<script>\n?/i, '').replace(/\n?<\/script>$/i, '').trim();
  return t;
}
