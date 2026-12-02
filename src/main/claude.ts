import Anthropic from '@anthropic-ai/sdk';
import { app, net, safeStorage } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** Ask Claude to adapt the rep's pitch to one lead. Returns the tailored script as plain text. */
export async function tailorPitch(req: TailorRequest): Promise<string> {
  const s = load();
  const apiKey = keyOf(s);
  if (!apiKey) throw new Error('Add your Claude API key first (Pitch > Claude setup).');
  const model = isTailorModel(s.model) ? s.model : DEFAULT_TAILOR_MODEL;
  const pitch = String(req.pitch || '').trim();
  if (!pitch) throw new Error('Write your pitch first: there is nothing to tailor yet.');

  const params = {
    model,
    max_tokens: 16000,
    // A short rewrite, wanted quickly while the rep is on the phone.
    output_config: { effort: 'low' as const },
    // The guidance, rules and base pitch are the same for every lead, so they can be served from cache.
    system: [{ type: 'text' as const, text: tailorSystem({ pitch, rules: String(req.rules || ''), repName: String(req.repName || '') }), cache_control: { type: 'ephemeral' as const } }],
    messages: [{ role: 'user' as const, content: tailorUser(req.lead) }],
  };
  try {
    const c = client(apiKey);
    // If the model declines a request, let the API hand it to its standard fallback model instead of failing.
    // Claude Haiku 5.5 has no server-side fallback.
    const response =
      model === 'claude-haiku-5-5'
        ? await c.messages.create(params)
        : await c.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    if (response.stop_reason === 'refusal') throw new Error('Claude declined to write this pitch. Check the pitch and your instructions for anything it might object to.');
    const text = cleanTailored(response.content.map((b) => (b.type === 'text' ? b.text : '')).join(''));
    if (!text) throw new Error('Claude returned an empty answer. Try again.');
    if (response.stop_reason === 'max_tokens') throw new Error('The answer was cut off because it was too long. Shorten the pitch and try again.');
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
