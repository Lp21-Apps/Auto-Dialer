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
  /** Every cell the script wrote, as [row, col], in order. */
  writes: [number, number][] = [];
  /** How many calls the script made to paint rows (one per color with script version 3). */
  backgroundCalls = 0;
  /** Make the sheet itself fail, the way a Spreadsheet service error or a lock timeout throws in Apps Script. */
  failWith = '';
  /** Answer the HTTP server with this page instead of running the script (Google's error page, or a sign-in page). */
  htmlAnswer = '';
  private server: Server | null = null;

  constructor(rows: string[][], readonly name = 'Team CRM', readonly tab = 'Leads') {
    this.grid = rows.map((r) => r.slice());
  }

  private cell(row: number, col: number, value: unknown): void {
    while (this.grid.length < row) this.grid.push([]);
    while (this.grid[row - 1].length < col) this.grid[row - 1].push('');
    this.grid[row - 1][col - 1] = String(value ?? '').replace(/^'/, ''); // a leading apostrophe marks plain text in Sheets
    this.writes.push([row, col]);
  }

  /** 'A5:R5' or 'B7' to the row numbers it covers. */
  private static rowsOf(a1: string): number[] {
    const m = /^[A-Z]+(\d+)(?::[A-Z]+(\d+))?$/.exec(a1);
    if (!m) throw new Error('Bad range ' + a1);
    const a = +m[1], b = m[2] ? +m[2] : a;
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }

  private static letters(col: number): string {
    let s = '';
    for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  }

  /** Run one request through the script, the way Google would call doPost. */
  call(body: unknown): Record<string, unknown> {
    if (!this.script) return { ok: false, error: 'No script installed' };
    this.requests++;
    const width = this.grid.reduce((m, r) => Math.max(m, r.length), 0);
    const fail = () => { if (this.failWith) throw new Error(this.failWith); };
    const paint = (rows: number[], c: string | null) => { this.backgroundCalls++; for (const r of rows) this.colors[r - 1] = c || ''; };
    const sheet = {
      getName: () => this.tab,
      getDataRange: () => { fail(); return { getDisplayValues: () => this.grid.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')) }; },
      getLastRow: () => this.grid.length,
      getRange: (at: number | string, col = 1, nRows = 1, nCols = 1) => {
        if (typeof at === 'string') {
          const rs = FakeSheet.rowsOf(at);
          return { setBackground: (c: string | null) => paint(rs, c) };
        }
        const row = at;
        return {
          getA1Notation: () => FakeSheet.letters(col) + row + (nRows > 1 || nCols > 1 ? ':' + FakeSheet.letters(col + nCols - 1) + (row + nRows - 1) : ''),
          getBackgrounds: () => Array.from({ length: nRows }, (_, i) => [this.colors[row + i - 1] || '#ffffff']),
          setBackground: (c: string | null) => paint(Array.from({ length: nRows }, (_, i) => row + i), c),
          setValue: (v: unknown) => this.cell(row, col, v),
          setValues: (vals: unknown[][]) => {
            if (vals.length !== nRows || vals.some((rv) => rv.length !== nCols)) throw new Error('The number of rows in the data does not match the number of rows in the range.');
            vals.forEach((rv, i) => rv.forEach((v, j) => this.cell(row + i, col + j, v)));
          },
        };
      },
      getRangeList: (a1s: string[]) => ({ setBackground: (c: string | null) => paint(a1s.flatMap((a) => FakeSheet.rowsOf(a)), c) }),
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
        if (this.htmlAnswer) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(this.htmlAnswer);
          return;
        }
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
