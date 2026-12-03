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

/* ---------- A pitch written and improved by Claude ------------------------------------------- */

export const PITCH_BRIEF_MAX = 4000;

export interface WritePitchRequest {
  /** What the rep sells, to whom, and what they want from the call, in their own words. */
  brief: string;
  repName: string;
  /** The rep's standing instructions for Claude (tone, language). */
  rules: string;
}

const PITCH_FORMAT = `Format of the pitch, exactly:
- Plain text. Short section headings on their own line, each ending with a colon (for example "Opening:").
- Under a heading, either one or two short spoken sentences, or points that start with "- ".
- Mark the few words the rep must not miss with **two stars**.
- Where the person's details belong, write these placeholders exactly: {first name}, {company}, {job title}, {industry}, {my name}. Never invent a name or company.
- No commentary before or after the pitch.`;

const WRITE_GUIDE = `You write cold-call pitch scripts for a sales rep who calls businesses by phone. Write a pitch the rep can read aloud naturally.

Rules:
- Use only what the rep tells you about the offer. Never invent prices, numbers, customers, results or guarantees. Where a fact is missing, leave a short note in square brackets for the rep to fill in, for example [your main result].
- Sound like a person talking: short sentences, plain words, no buzzwords. The whole pitch should take under a minute to say.
- Sections, in this order: Opening, Why I am calling, Questions to ask, If they hesitate, Close. The opening asks permission to continue. The close asks for one clear next step.
- Write in the language of the rep's description.

${PITCH_FORMAT}`;

export function writePitchSystem(r: Pick<WritePitchRequest, 'repName' | 'rules'>): string {
  return [
    WRITE_GUIDE,
    r.rules.trim() ? `The rep's own instructions (these take priority over the rules above, except the format):\n${r.rules.trim()}` : '',
    r.repName.trim() ? `The rep's name is ${r.repName.trim()}. Use the placeholder {my name} for it.` : '',
  ].filter(Boolean).join('\n\n');
}

export const writePitchUser = (brief: string): string => `Write the pitch for this offer.\n\n<offer>\n${brief.trim().slice(0, PITCH_BRIEF_MAX)}\n</offer>`;

export interface ImprovePitchRequest {
  pitch: string;
  repName: string;
  rules: string;
  /** How calls with this pitch went. */
  stats: { calls: number; conversations: number; pitches: number; meetings: number; notInterested: number };
  /** What the rep wrote down on calls made with this pitch, newest first, each with its result. */
  notes: { status: string; note: string }[];
  /** What the rep wants changed, if anything. */
  wish: string;
}

/** Notes sent along with a pitch to improve: enough to see a pattern, not the whole history. */
export const IMPROVE_MAX_NOTES = 40;

const IMPROVE_GUIDE = `You improve a cold-call pitch script for a sales rep, using the rep's own results and call notes.

You are given the current pitch, how calls with it went, and notes the rep wrote during those calls. Find what holds the pitch back (for example an opening that gets cut off, a common objection that is not answered, a close that is too vague) and rewrite the pitch to fix it.

Rules:
- Keep the offer and every fact exactly as in the current pitch. Never invent prices, numbers, customers, results or guarantees.
- Change only what the results and notes give a reason to change, or what the rep asks for. Keep what works. Keep the placeholders ({first name}, {company}, {job title}, {industry}, {my name}) and the language of the pitch.
- When the notes show the same objection several times, add a short answer to it under "If they hesitate".
- With few calls or no notes, make only careful improvements to clarity and say that there is little to go on.

Output format, exactly:
1. A first part that starts with the line "Changes:" followed by two to four points starting with "- ", each one sentence saying what you changed and why, in plain words.
2. Then a line with only "---".
3. Then the full improved pitch.

${PITCH_FORMAT}`;

export function improvePitchSystem(r: Pick<ImprovePitchRequest, 'repName' | 'rules'>): string {
  return [
    IMPROVE_GUIDE,
    r.rules.trim() ? `The rep's own instructions (these take priority over the rules above, except the output format):\n${r.rules.trim()}` : '',
    r.repName.trim() ? `The rep's name is ${r.repName.trim()}.` : '',
  ].filter(Boolean).join('\n\n');
}

export function improvePitchUser(r: ImprovePitchRequest): string {
  const s = r.stats;
  const notes = r.notes
    .filter((n) => String(n.note || '').trim())
    .slice(0, IMPROVE_MAX_NOTES)
    .map((n) => `- [${n.status}] ${String(n.note).replace(/\s+/g, ' ').trim().slice(0, 300)}`);
  return [
    `<current_pitch>\n${r.pitch.trim()}\n</current_pitch>`,
    `<results>\nCalls: ${s.calls}\nConversations: ${s.conversations}\nPitched or meeting booked: ${s.pitches}\nMeetings booked: ${s.meetings}\nNot interested: ${s.notInterested}\n</results>`,
    `<call_notes>\n${notes.length ? notes.join('\n') : 'No notes were written on these calls.'}\n</call_notes>`,
    r.wish.trim() ? `<rep_asks>\n${r.wish.trim().slice(0, 1000)}\n</rep_asks>` : '',
  ].filter(Boolean).join('\n\n');
}

export interface ImprovedPitch {
  /** What was changed and why, one point per line. */
  changes: string[];
  pitch: string;
}

/** Split the answer into the list of changes and the pitch. Without the dividing line, everything is the pitch. */
export function parseImproved(text: string): ImprovedPitch {
  const t = cleanTailored(text);
  const m = /\n\s*-{3,}\s*\n/.exec(t);
  if (!m) return { changes: [], pitch: t.replace(/^changes:\s*\n/i, '').trim() };
  const changes = t.slice(0, m.index).split('\n').map((l) => l.replace(/^changes:\s*/i, '').replace(/^[-*•]\s+/, '').trim()).filter(Boolean).slice(0, 6);
  return { changes, pitch: t.slice(m.index + m[0].length).trim() };
}

/* ---------- A brief before the call --------------------------------------------------------------- */

export interface BriefRequest {
  lead: TailorLead;
  /** Past calls to this lead, newest first. */
  history: { at: number; status: string; note: string }[];
  /** When the next call was agreed for, if it was. */
  callbackAt: number | null;
  now: number;
}

export const BRIEF_MAX_CALLS = 12;

const BRIEF_GUIDE = `You brief a sales rep seconds before they phone someone they have called before. From the history of earlier calls and the rep's notes, write exactly three short lines:

Last time: what happened on the most recent contact, in one sentence.
They care about: what this person seems to want or worry about, in one sentence. If the notes do not say, write "not clear yet".
Open with: one sentence the rep can say to pick the conversation up naturally.

Rules:
- Use only what the history and notes say. Never invent facts, names, prices, dates or promises.
- Each line under 25 words. Keep the three labels exactly as written above, in that order.
- Write the text after the labels in the language of the notes.
- Plain text only, no markdown, no commentary.`;

export const briefSystem = (): string => BRIEF_GUIDE;

export function briefUser(r: BriefRequest): string {
  const day = (t: number) => {
    const d = new Date(t);
    const days = Math.max(0, Math.round((r.now - t) / 86_400_000));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} (${days === 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago'})`;
  };
  const calls = r.history.slice(0, BRIEF_MAX_CALLS).map((h) => `- ${day(h.at)}: ${h.status}${String(h.note || '').trim() ? '. Note: ' + String(h.note).replace(/\s+/g, ' ').trim().slice(0, 400) : ''}`);
  const notes = String(r.lead.notes || '').trim();
  return [
    `<lead>\n${leadLines(r.lead) || 'Nothing is known about this lead.'}\n</lead>`,
    `<earlier_calls>\n${calls.length ? calls.join('\n') : 'No earlier calls are recorded.'}\n</earlier_calls>`,
    `<all_notes>\n${notes ? notes.slice(0, TIDY_MAX_NOTES) : 'No notes.'}\n</all_notes>`,
    r.callbackAt ? `The next call was agreed for ${day(r.callbackAt).replace(/ \(.*$/, '')}.` : '',
  ].filter(Boolean).join('\n\n');
}

/** Keep the three lines of a brief, whatever else came back. */
export function cleanBrief(text: string): string {
  return cleanTailored(text).split('\n').map((l) => l.replace(/^[-*•]\s+/, '').replace(/\*\*/g, '').trim()).filter(Boolean).slice(0, 4).join('\n').slice(0, 900);
}
