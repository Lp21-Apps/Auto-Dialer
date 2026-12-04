import { createServer, type Server } from 'node:http';
import { runInNewContext } from 'node:vm';

/**
 * A stand-in for a Google Sheet with the connection script installed. It runs the real script text against a small
 * imitation of the Apps Script services, so the tests exercise exactly what the rep pastes into their sheet.
 */
export class FakeSheet {
  grid: string[][];
  /** The script as pasted by the rep. */
  script = '';
  requests = 0;
  /** Background color of each row, as the script painted it ('' = none). */
  colors: string[] = [];
  private server: Server | null = null;

  constructor(rows: string[][], readonly name = 'Team CRM', readonly tab = 'Leads') {
    this.grid = rows.map((r) => r.slice());
  }

  private cell(row: number, col: number, value: unknown): void {
    while (this.grid.length < row) this.grid.push([]);
    while (this.grid[row - 1].length < col) this.grid[row - 1].push('');
    this.grid[row - 1][col - 1] = String(value ?? '').replace(/^'/, ''); // a leading apostrophe marks plain text in Sheets
  }

  /** Run one request through the script, the way Google would call doPost. */
  call(body: unknown): Record<string, unknown> {
    if (!this.script) return { ok: false, error: 'No script installed' };
    this.requests++;
    const width = this.grid.reduce((m, r) => Math.max(m, r.length), 0);
    const sheet = {
      getName: () => this.tab,
      getDataRange: () => ({ getDisplayValues: () => this.grid.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')) }),
      getLastRow: () => this.grid.length,
      getRange: (row: number, col: number, nRows = 1) => ({
        getBackgrounds: () => Array.from({ length: nRows }, (_, i) => [this.colors[row + i - 1] || '#ffffff']),
        setBackground: (c: string | null) => { this.colors[row - 1] = c || ''; },
        setValue: (v: unknown) => this.cell(row, col, v),
        setValues: (vals: unknown[][]) => vals.forEach((rv, i) => rv.forEach((v, j) => this.cell(row + i, col + j, v))),
      }),
    };
    const out = runInNewContext(this.script + '\n;doPost(e)', {
      e: { postData: { contents: JSON.stringify(body) } },
      SpreadsheetApp: { getActiveSpreadsheet: () => ({ getName: () => this.name, getSheets: () => [sheet], getSheetByName: (n: string) => (n === this.tab ? sheet : null) }) },
      LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
      ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text: string) => ({ text, setMimeType() { return this; } }) },
    }) as { text: string };
    return JSON.parse(out.text);
  }

  /** Serve the script over HTTP on this computer, like the deployed web app. Returns its address. */
  async listen(): Promise<string> {
    this.server = createServer((req, res) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => {
        let answer: unknown;
        try {
          answer = this.call(JSON.parse(data || '{}'));
        } catch (e) {
          answer = { ok: false, error: String(e) };
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r));
    const addr = this.server.address();
    return `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/exec`;
  }

  async close(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
