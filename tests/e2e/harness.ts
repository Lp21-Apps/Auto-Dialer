import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Launched {
  app: ElectronApplication;
  page: Page;
  /** Profile folder holding the database. Pass it to launch() again to reopen the same data. */
  userData: string;
  /** Every URI the app handed to the operating system, in order (the fake dialer). */
  dialed(): Promise<string[]>;
  /** Every shortcut the app pressed to hang up in Linkus (recorded, not really pressed). */
  hotkeys(): Promise<string[]>;
  /** Make the next native "Save" dialog answer with this path. */
  saveTo(path: string): Promise<void>;
  /** Make the next native "Open" dialog answer with this path. */
  openFrom(path: string): Promise<void>;
  close(): Promise<void>;
  /** Kill the process without a clean shutdown, like a crash or power cut. */
  crash(): Promise<void>;
}

export const newProfile = () => mkdtempSync(join(tmpdir(), 'auto-dialer-e2e-'));

// Most tests were written for retries at the end of the list, so a fresh profile starts with "another time of day" off.
export async function launch(userData = newProfile(), extraEnv: Record<string, string> = {}): Promise<Launched> {
  const app = await electron.launch({
    args: ['.', '--no-sandbox'],
    env: { ...process.env, AUTO_DIALER_USER_DATA: userData, AUTO_DIALER_FAKE_HOTKEYS: '1', AUTO_DIALER_SHEETS_TEST: '1', AUTO_DIALER_TEST_SETTINGS: '{"retrySpread":false,"askReason":false,"mobileFirst":false,"sheetAutoPullMin":0,"sheetAutoSend":false}', ...extraEnv, ELECTRON_RENDERER_URL: '' },
  });
  // Fake dialer: record what would be handed to Windows instead of opening Linkus.
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __dialed: string[] };
    g.__dialed = [];
    shell.openExternal = async (url: string) => {
      g.__dialed.push(url);
    };
    // Files the app asks Windows to open (a calendar appointment) are recorded the same way.
    shell.openPath = async (path: string) => {
      g.__dialed.push('open:' + path);
      return '';
    };
  });
  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="current-card"]');
  return {
    app,
    page,
    userData,
    dialed: () => app.evaluate(() => (globalThis as unknown as { __dialed: string[] }).__dialed.slice()),
    hotkeys: () => app.evaluate(() => ((globalThis as unknown as { __hotkeys?: string[] }).__hotkeys || []).slice()),
    saveTo: (path) =>
      app.evaluate(({ dialog }, p) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as unknown as typeof dialog.showSaveDialog;
      }, path),
    openFrom: (path) =>
      app.evaluate(({ dialog }, p) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as unknown as typeof dialog.showOpenDialog;
      }, path),
    close: async () => {
      // A call without a status would raise the "close anyway?" box: answer it.
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = (() => 1) as unknown as typeof dialog.showMessageBoxSync;
      });
      await app.close();
    },
    crash: async () => {
      const proc = app.process();
      const gone = new Promise((r) => proc.once('exit', r));
      // On Windows, kill the whole process tree: leftover helper processes keep the profile locked.
      if (process.platform === 'win32' && proc.pid) execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
      else proc.kill('SIGKILL');
      await gone;
      await new Promise((r) => setTimeout(r, process.platform === 'win32' ? 1500 : 200));
    },
  };
}

export const PASTE = [
  'Name\tCompany\tJob Title\tCountry\tMobile',
  'Elena Petrova\tBalkan Freight Group\tHead of Procurement\tBulgaria\t+359 88 412 7730',
  'Marko Jovanovski\tVardar Logistics\tOperations Director\tNorth Macedonia\t070 123 456',
  'Ana Kovač\tAdria Cargo d.o.o.\tPurchasing Manager\tCroatia\t091 555 0101',
  'Elena Again\tBalkan Freight Group\tBuyer\tBulgaria\t0884127730',
  'No Phone\tNowhere Ltd\tCEO\tSerbia\t',
  'Stefan Nikolić\tDanube Trade\tCEO\tSerbia\t(064) 555-0199',
].join('\n');

export const NUMBERS = {
  elena: 'tel:+359884127730',
  marko: 'tel:+38970123456',
  ana: 'tel:+385915550101',
  stefan: 'tel:+381645550199',
};

export async function pasteList(page: Page, text = PASTE): Promise<void> {
  await page.getByTestId('btn-add').click();
  await page.getByTestId('btn-paste').click();
  await page.getByTestId('paste-text').fill(text);
  await page.getByTestId('import-go').click();
  await expect(page.getByTestId('import-modal')).toHaveCount(0);
}

export const toastText = (page: Page) => page.getByTestId('toasts');
export const rows = (page: Page) => page.getByTestId('lead-row');
export const rowNames = (page: Page) => page.locator('[data-testid="lead-row"] .nm').allTextContents();
export const currentName = (page: Page) => page.getByTestId('current-name');
/** Press a hotkey with focus on the page, not in a text box. */
export async function key(page: Page, k: string): Promise<void> {
  await page.keyboard.press(k);
}

/** Choose something in the Filter menu above the list: a value of one of its boxes, or the "Warm first" tick. */
export async function filterBy(page: Page, id: string, value: string | boolean): Promise<void> {
  if (!(await page.getByTestId('filter-menu').isVisible())) await page.getByTestId('btn-filter').click();
  const el = page.getByTestId(id);
  if (typeof value === 'boolean') await el.setChecked(value);
  else await el.selectOption(value);
  await page.getByTestId('btn-filter').click();
  await expect(page.getByTestId('filter-menu')).toBeHidden();
}
