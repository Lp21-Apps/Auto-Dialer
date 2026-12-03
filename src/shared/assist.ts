import { cleanTailored, type TailorLead } from './tailor';

/** Notes are kept short enough to read between two calls. */
export const TIDY_MAX_NOTES = 4000;

export interface TidyRequest {
  lead: TailorLead;
  /** What the rep typed or dictated during the call. */
  notes: string;
}

const TIDY_GUIDE = `You help a sales rep keep call notes. The rep typed or dictated rough notes during a phone call. Rewrite them as a short, clean record the rep can read in five seconds before the next call.

Rules:
- At most two short lines of summary, then one last line that starts with "Next: " and says the next step.
- Use only what the notes say. Never add facts, names, dates, prices or promises that are not in the notes. If the notes give no next step, write "Next: none agreed".
- Fix dictation mistakes and typing errors when the meaning is clear. Keep names, numbers, dates and times exactly as given.
- Write in the same language as the notes.
- Plain text only. No markdown, no bullet characters, no vertical bar character, no commentary before or after.`;

export const tidySystem = (): string => TIDY_GUIDE;

const leadLines = (lead: TailorLead): string => {
  const line = (label: string, value: string) => (String(value || '').trim() ? `${label}: ${String(value).trim()}` : '');
  return [line('Name', lead.name), line('Job title', lead.title), line('Company', lead.company), line('Industry', lead.industry), line('Country', lead.country)]
    .filter(Boolean)
    .join('\n');
};

export function tidyUser(r: TidyRequest): string {
  return `<lead>\n${leadLines(r.lead) || 'Nothing is known about this lead.'}\n</lead>\n\n<notes>\n${r.notes.trim().slice(0, TIDY_MAX_NOTES)}\n</notes>`;
}

/** Tidy what came back so it fits the notes box: notes are joined with " | ", so that character may not appear inside one. */
export function cleanTidied(text: string): string {
  return cleanTailored(text)
    .split('\n')
    .map((l) => l.replace(/\|/g, '/').replace(/^[-*•]\s+/, '').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, TIDY_MAX_NOTES);
}

export interface EmailDraftRequest {
  lead: TailorLead;
  repName: string;
  /** The rep's standing instructions for Claude (tone, language). */
  rules: string;
  /** One of the rep's own templates to follow, when one was picked. */
  template: { subject: string; body: string } | null;
}

const EMAIL_GUIDE = `You help a sales rep write a follow-up email right after a phone call. Write the email the rep will send to the person they just spoke to.

Rules:
- Base it on the rep's notes about the call. Refer to what was discussed and state the agreed next step, if there is one.
- Use only what you are told. Never invent facts about the person, their company, prices, dates or promises. Where the notes say little, keep the email short and general.
- If the rep gives a template, keep its offer, facts and tone, and adapt it to this person and this call.
- Short: a greeting, two to five sentences, a sign-off with the rep's name. No placeholders in brackets left for the rep to fill.
- Write in the language of the template when there is one, otherwise the language of the notes.
- Output format, exactly: a first line starting with "Subject: ", then an empty line, then the body as plain text. No markdown and no commentary.`;

export function emailSystem(r: Pick<EmailDraftRequest, 'repName' | 'rules' | 'template'>): string {
  return [
    EMAIL_GUIDE,
    r.rules.trim() ? `The rep's own instructions (these take priority over the rules above, except the output format):\n${r.rules.trim()}` : '',
    r.repName.trim() ? `The rep's name is ${r.repName.trim()}.` : '',
    r.template && (r.template.subject.trim() || r.template.body.trim())
      ? `The rep's template:\n<template>\nSubject: ${r.template.subject.trim()}\n\n${r.template.body.trim()}\n</template>`
      : '',
  ].filter(Boolean).join('\n\n');
}

export function emailUser(lead: TailorLead): string {
  const notes = String(lead.notes || '').trim();
  return `Write the follow-up email for this person.\n\n<lead>\n${leadLines(lead) || 'Nothing is known about this lead.'}\n</lead>\n\n<notes>\n${notes ? notes.slice(0, TIDY_MAX_NOTES) : 'No notes were taken.'}\n</notes>`;
}

export interface EmailDraft {
  subject: string;
  body: string;
}

/** Split the answer into subject and body. An answer without a subject line becomes the body, with a plain subject. */
export function parseEmailDraft(text: string): EmailDraft {
  const t = cleanTailored(text);
  const m = /^\s*subject:\s*(.*)\n?/i.exec(t);
  if (!m) return { subject: 'Following up on our call', body: t };
  return { subject: m[1].trim().slice(0, 300) || 'Following up on our call', body: t.slice(m[0].length).trim() };
}
