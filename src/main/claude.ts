import Anthropic from '@anthropic-ai/sdk';
import { app, net, safeStorage } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  briefSystem, briefUser, cleanBrief, cleanTidied, emailSystem, emailUser, improvePitchSystem, improvePitchUser, parseEmailDraft, parseImproved,
  tidySystem, tidyUser, writePitchSystem, writePitchUser,
  type BriefRequest, type EmailDraft, type EmailDraftRequest, type ImprovedPitch, type ImprovePitchRequest, type TidyRequest, type WritePitchRequest,
} from '../shared/assist';
import { cleanTailored, DEFAULT_TAILOR_MODEL, isTailorModel, tailorSystem, tailorUser, type TailorModel, type TailorRequest } from '../shared/tailor';

/** The Claude connection: the API key (encrypted with Windows' own protection) and the chosen model. */
interface Stored {
  key: string;
  encrypted: boolean;
  model: string;
}

export interface ClaudeConfig {
  hasKey: boolean;
  model: TailorModel;
}

const file = () => join(app.getPath('userData'), 'claude.json');

function load(): Stored {
  try {
    if (existsSync(file())) return { key: '', encrypted: false, model: DEFAULT_TAILOR_MODEL, ...JSON.parse(readFileSync(file(), 'utf8')) };
  } catch {
    /* start over */
  }
  return { key: '', encrypted: false, model: DEFAULT_TAILOR_MODEL };
}

function keyOf(s: Stored): string {
  if (!s.key) return '';
  try {
    const raw = Buffer.from(s.key, 'base64');
    return s.encrypted ? safeStorage.decryptString(raw) : raw.toString('utf8');
  } catch {
    return '';
  }
}

export function getClaudeConfig(): ClaudeConfig {
  const s = load();
  return { hasKey: !!keyOf(s), model: isTailorModel(s.model) ? s.model : DEFAULT_TAILOR_MODEL };
}

/** Save the model and, when given, a new key. `key: ''` removes the stored key; leaving it out keeps it. */
export function saveClaudeConfig(input: { key?: string; model?: string }): ClaudeConfig {
  const prev = load();
  const key = input.key === undefined ? keyOf(prev) : String(input.key).trim();
  const encrypted = safeStorage.isEncryptionAvailable();
  const stored: Stored = {
    key: key ? (encrypted ? safeStorage.encryptString(key) : Buffer.from(key, 'utf8')).toString('base64') : '',
    encrypted,
    model: isTailorModel(input.model) ? input.model : isTailorModel(prev.model) ? prev.model : DEFAULT_TAILOR_MODEL,
  };
  writeFileSync(file(), JSON.stringify(stored, null, 2));
  return getClaudeConfig();
}

/**
 * Send the SDK's request through Electron's network stack. The headers are copied into a plain object so they
 * pass through whatever kind of Headers object the SDK hands over.
 */
function electronFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  new Headers(init.headers as HeadersInit | undefined).forEach((value, name) => {
    headers[name] = value;
  });
  return net.fetch(String(input instanceof Request ? input.url : input), { ...init, headers }) as unknown as Promise<Response>;
}

function client(apiKey: string): Anthropic {
  return new Anthropic({
    apiKey,
    // Electron's network stack uses the Windows proxy settings, like the browser does.
    fetch: electronFetch as unknown as typeof fetch,
    // Tests point this at a stand-in server on this computer.
    baseURL: process.env.AUTO_DIALER_CLAUDE_TEST_URL || undefined,
    timeout: 120_000,
    maxRetries: 2,
  });
}

/** One question to Claude with the stored key and model. Returns the text of the answer. */
async function ask(q: { system: string; user: string; maxTokens: number; declined: string; tooLong: string }): Promise<string> {
  const s = load();
  const apiKey = keyOf(s);
  if (!apiKey) throw new Error('Add your Claude API key first (Pitch > Claude setup).');
  const model = isTailorModel(s.model) ? s.model : DEFAULT_TAILOR_MODEL;
  const params = {
    model,
    max_tokens: q.maxTokens,
    // A short piece of writing, wanted quickly while the rep is on the phone.
    output_config: { effort: 'low' as const },
    // The guidance (and for a pitch the rules and base script) is the same for every lead, so it can be served from cache.
    system: [{ type: 'text' as const, text: q.system, cache_control: { type: 'ephemeral' as const } }],
    messages: [{ role: 'user' as const, content: q.user }],
  };
  try {
    const c = client(apiKey);
    // If the model declines a request, let the API hand it to its standard fallback model instead of failing.
    // Claude Haiku 5.5 has no server-side fallback.
    const response =
      model === 'claude-haiku-5-5'
        ? await c.messages.create(params)
        : await c.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    if (response.stop_reason === 'refusal') throw new Error(q.declined);
    const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim();
    if (!text) throw new Error('Claude returned an empty answer. Try again.');
    if (response.stop_reason === 'max_tokens') throw new Error(q.tooLong);
    return text;
  } catch (e) {
    // Most specific first: what the rep can act on differs per kind of failure.
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Claude did not accept the API key. Check it in Pitch > Claude setup.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error('This API key is not allowed to use that model. Pick another model in Pitch > Claude setup.');
    if (e instanceof Anthropic.NotFoundError) throw new Error('That Claude model is not available for this key. Pick another model in Pitch > Claude setup.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Claude is busy or the account limit was reached. Wait a moment and try again.');
    if (e instanceof Anthropic.BadRequestError) throw new Error('Claude could not process the request: ' + e.message);
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Could not reach Claude. Check the internet connection, and that this computer may open api.anthropic.com.');
    if (e instanceof Anthropic.APIError) throw new Error(`Claude answered with an error (${e.status ?? 'unknown'}). Try again in a moment.`);
    throw e;
  }
}

/** Ask Claude to adapt the rep's pitch to one lead. Returns the tailored script as plain text. */
export async function tailorPitch(req: TailorRequest): Promise<string> {
  const pitch = String(req.pitch || '').trim();
  if (!pitch && getClaudeConfig().hasKey) throw new Error('Write your pitch first: there is nothing to tailor yet.');
  const text = cleanTailored(
    await ask({
      system: tailorSystem({ pitch, rules: String(req.rules || ''), repName: String(req.repName || '') }),
      user: tailorUser(req.lead),
      maxTokens: 16000,
      declined: 'Claude declined to write this pitch. Check the pitch and your instructions for anything it might object to.',
      tooLong: 'The answer was cut off because it was too long. Shorten the pitch and try again.',
    }),
  );
  if (!text) throw new Error('Claude returned an empty answer. Try again.');
  return text;
}

/** Ask Claude to turn rough call notes into a short record with a next step. */
export async function tidyNotes(req: TidyRequest): Promise<string> {
  if (!String(req.notes || '').trim()) throw new Error('Write or dictate a note first: there is nothing to tidy yet.');
  const text = cleanTidied(
    await ask({
      system: tidySystem(),
      user: tidyUser(req),
      maxTokens: 2000,
      declined: 'Claude declined to rewrite these notes.',
      tooLong: 'The answer was cut off. Shorten the notes and try again.',
    }),
  );
  if (!text) throw new Error('Claude returned an empty answer. Try again.');
  return text;
}

/** Ask Claude to draft a follow-up email from the notes about a call. */
export async function draftEmail(req: EmailDraftRequest): Promise<EmailDraft> {
  const draft = parseEmailDraft(
    await ask({
      system: emailSystem({ repName: String(req.repName || ''), rules: String(req.rules || ''), template: req.template }),
      user: emailUser(req.lead),
      maxTokens: 4000,
      declined: 'Claude declined to write this email.',
      tooLong: 'The answer was cut off because it was too long. Try again.',
    }),
  );
  if (!draft.body) throw new Error('Claude returned an empty answer. Try again.');
  return draft;
}

/** Ask Claude to write a first pitch from the rep's description of what they sell. */
export async function writePitch(req: WritePitchRequest): Promise<string> {
  if (!String(req.brief || '').trim()) throw new Error('Say in a few words what you sell and to whom first.');
  const text = cleanTailored(
    await ask({
      system: writePitchSystem({ repName: String(req.repName || ''), rules: String(req.rules || '') }),
      user: writePitchUser(String(req.brief)),
      maxTokens: 8000,
      declined: 'Claude declined to write this pitch. Check your description for anything it might object to.',
      tooLong: 'The answer was cut off because it was too long. Try again with a shorter description.',
    }),
  );
  if (!text) throw new Error('Claude returned an empty answer. Try again.');
  return text;
}

/** Ask Claude to improve a pitch from the rep's own results and call notes. */
export async function improvePitch(req: ImprovePitchRequest): Promise<ImprovedPitch> {
  if (!String(req.pitch || '').trim()) throw new Error('Write your pitch first: there is nothing to improve yet.');
  const improved = parseImproved(
    await ask({
      system: improvePitchSystem({ repName: String(req.repName || ''), rules: String(req.rules || '') }),
      user: improvePitchUser(req),
      maxTokens: 16000,
      declined: 'Claude declined to rewrite this pitch. Check the pitch and your notes for anything it might object to.',
      tooLong: 'The answer was cut off because it was too long. Shorten the pitch and try again.',
    }),
  );
  if (!improved.pitch) throw new Error('Claude returned an empty answer. Try again.');
  return improved;
}

/** Ask Claude for three lines to read before calling someone again. */
export async function briefLead(req: BriefRequest): Promise<string> {
  const text = cleanBrief(
    await ask({
      system: briefSystem(),
      user: briefUser(req),
      maxTokens: 1500,
      declined: 'Claude declined to write this brief.',
      tooLong: 'The answer was cut off. Try again.',
    }),
  );
  if (!text) throw new Error('Claude returned an empty answer. Try again.');
  return text;
}
