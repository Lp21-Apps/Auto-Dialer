import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { currentName, key, launch, newProfile, pasteList, toastText } from './harness';

interface Seen {
  path: string;
  apiKey: string;
  beta: string;
  body: { model: string; system: { text: string }[]; messages: { content: string }[]; fallbacks?: unknown; output_config?: { effort?: string }; max_tokens: number };
}

/** A stand-in for the Claude API: records each request and answers with a pitch that names the lead. The SDK sends the key as a bearer token. */
async function fakeClaude() {
  const seen: Seen[] = [];
  let failWith = 0;
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const body = JSON.parse(data || '{}');
      seen.push({ path: req.url || '', apiKey: String(req.headers['x-api-key'] || req.headers.authorization || '').replace(/^Bearer /, ''), beta: String(req.headers['anthropic-beta'] || ''), body });
      if (failWith) {
        res.writeHead(failWith, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: failWith === 401 ? 'authentication_error' : 'api_error', message: 'nope' } }));
        return;
      }
      const name = /Name: (.+)/.exec(body.messages?.[0]?.content || '')?.[1] || 'there';
      const industry = /Industry: (.+)/.exec(body.messages?.[0]?.content || '')?.[1] || 'your industry';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text: `Hi ${name.split(' ')[0]}, a pitch about ${industry}, written for ${name}.` }],
        usage: { input_tokens: 10, output_tokens: 10 },
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`,
    seen,
    fail: (status: number) => { failWith = status; },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

const LEADS = [
  'Industry\tCountry\tCompany\tJob Title\tName\tMobile\tEmail\tNotes',
  'Logistics\tBulgaria\tBalkan Freight\tHead of Procurement\tElena Petrova\t0884127730\telena@example.com\tMet at the expo',
  'Retail\tBulgaria\tShop Ltd\tOwner\tIvan Ivanov\t0884127731\tivan@example.com\t',
  'Transport\tBulgaria\tTrucks AD\tCEO\tMaria Koleva\t0884127732\t\t',
].join('\n');
const PITCH = 'Hi {first name}, we help {industry} companies cut freight costs.';

test('tailored pitch: without an API key (copy prompt, paste result) and with one (button and automatic)', async () => {
  const claude = await fakeClaude();
  const profile = newProfile();
  let a = await launch(profile, { AUTO_DIALER_CLAUDE_TEST_URL: claude.url });
  let { page } = a;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const read = () => page.getByTestId('pitch-read');
  try {
    await pasteList(page, LEADS);
    await key(page, 't');
    await page.getByTestId('pitch-text').fill(PITCH);
    await page.getByTestId('pitch-edit').click(); // Done
    await expect(page.getByTestId('tailor-bar')).toContainText('For Elena Petrova'); // the lead coming up next

    // --- Without an API key ---
    await page.getByTestId('tailor-copy').click();
    await expect(toastText(page)).toContainText('Prompt copied');
    const prompt = await a.app.evaluate(({ clipboard }) => clipboard.readText());
    expect(prompt).toContain(PITCH);
    expect(prompt).toContain('Name: Elena Petrova');
    expect(prompt).toContain('Notes from earlier contact: Met at the expo');
    expect(prompt).not.toContain('0884127730');
    expect(prompt).not.toContain('elena@example.com');
    // Pasting while the clipboard still holds the prompt is caught.
    await page.getByTestId('tailor-paste').click();
    await expect(toastText(page)).toContainText('The clipboard still holds the prompt');
    await expect(read()).toHaveAttribute('data-version', 'script');
    // The answer copied from the chat.
    await a.app.evaluate(({ clipboard }) => clipboard.writeText('```\nHi Elena, pasted from my Claude chat.\n```'));
    await page.getByTestId('tailor-paste').click();
    await expect(read()).toHaveText('Hi Elena, pasted from my Claude chat.');
    await expect(read()).toHaveAttribute('data-version', 'tailored');
    await page.getByTestId('view-script').click();
    await expect(read()).toHaveText(PITCH); // the rep's own script is untouched
    await page.getByTestId('view-tailored').click();
    await page.getByTestId('tailor-clear').click();
    await expect(read()).toHaveAttribute('data-version', 'script');
    expect(claude.seen).toHaveLength(0); // nothing was sent anywhere

    // --- With an API key ---
    await page.getByTestId('tailor-claude').click(); // no key yet: opens the setup
    await expect(page.getByTestId('claude-modal')).toBeVisible();
    await page.getByTestId('claude-key').fill('sk-ant-test-key');
    await page.getByTestId('claude-rules').fill('Keep it under one minute.');
    await page.getByTestId('claude-save').click();
    await expect(page.getByTestId('claude-modal')).toHaveCount(0);

    await page.getByTestId('tailor-claude').click();
    await expect(read()).toHaveText('Hi Elena, a pitch about Logistics, written for Elena Petrova.');
    await expect(toastText(page)).toContainText('Pitch tailored for Elena Petrova.');
    expect(claude.seen).toHaveLength(1);
    const first = claude.seen[0];
    expect(first.path).toContain('/v1/messages');
    expect(first.apiKey).toBe('sk-ant-test-key');
    expect(first.body.model).toBe('claude-opus-5-5');
    expect(first.body.fallbacks).toBe('default');
    expect(first.beta).toContain('server-side-fallback-2026-07-01');
    expect(first.body.output_config?.effort).toBe('low');
    expect(first.body.system[0].text).toContain(PITCH);
    expect(first.body.system[0].text).toContain('Keep it under one minute.');
    expect(first.body.messages[0].content).toContain('Name: Elena Petrova');
    expect(JSON.stringify(first.body)).not.toContain('0884127730');
    expect(JSON.stringify(first.body)).not.toContain('elena@example.com');
    // The key never comes back to the page.
    expect(JSON.stringify(await page.evaluate(() => window.api.claudeGetConfig()))).toBe('{"hasKey":true,"model":"claude-opus-5-5"}');

    // A cheaper model, and automatic tailoring.
    await page.getByTestId('tailor-setup').click();
    await expect(page.getByTestId('claude-key')).toHaveAttribute('placeholder', /A key is saved/);
    await page.getByTestId('claude-model').selectOption('claude-haiku-5-5');
    await page.getByTestId('claude-auto').check();
    await page.getByTestId('claude-save').click();
    await page.locator('body').click({ position: { x: 5, y: 5 } });

    await key(page, 'p'); // Elena is called: hers exists already, Ivan's (next up) is prepared in the background
    await expect(currentName(page)).toHaveText('Elena Petrova');
    await expect(read()).toHaveText('Hi Elena, a pitch about Logistics, written for Elena Petrova.');
    await expect.poll(() => claude.seen.length).toBe(2);
    expect(claude.seen[1].body.messages[0].content).toContain('Name: Ivan Ivanov');
    expect(claude.seen[1].body.model).toBe('claude-haiku-5-5');
    expect(claude.seen[1].body.fallbacks).toBeUndefined(); // Haiku has no server-side fallback
    await key(page, '4'); // Not Interested: Ivan comes up with his pitch ready, Maria's is prepared
    await expect(currentName(page)).toHaveText('Ivan Ivanov');
    await expect(read()).toHaveText('Hi Ivan, a pitch about Retail, written for Ivan Ivanov.');
    await expect.poll(() => claude.seen.length).toBe(3);
    await page.waitForTimeout(300);

    // A rejected key gives a clear message, and the old pitch stays.
    claude.fail(401);
    await page.getByTestId('tailor-claude').click();
    await expect(toastText(page)).toContainText('Claude did not accept the API key');
    await expect(read()).toHaveText('Hi Ivan, a pitch about Retail, written for Ivan Ivanov.');
    await a.close();

    // Tailored pitches are kept with the lead after a restart, and are not written again.
    const before = claude.seen.length;
    a = await launch(profile, { AUTO_DIALER_CLAUDE_TEST_URL: claude.url });
    page = a.page;
    await expect(page.getByTestId('tailor-bar')).toContainText('For Ivan Ivanov');
    await expect(page.getByTestId('pitch-read')).toHaveText('Hi Ivan, a pitch about Retail, written for Ivan Ivanov.');
    expect(claude.seen.length).toBe(before);
    expect(errors).toEqual([]);
  } finally {
    await a.close();
    await claude.close();
  }
});
