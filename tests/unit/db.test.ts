import Database from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertDialerDatabase, Store } from '../../src/main/db';
import { makeLead } from '../../src/shared/importer';

const tmpDb = () => join(mkdtempSync(join(tmpdir(), 'auto-dialer-db-')), 'auto-next-dialer.db');

/** The database exactly as version 1.0.0 created it. */
function createV1(file: string): void {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE leads (
      id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE, position REAL NOT NULL,
      name TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '',
      mobile_raw TEXT NOT NULL DEFAULT '', number TEXT NOT NULL DEFAULT '', number_warning TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Queued', prev_status TEXT, pending_retry INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '', last_called_at INTEGER, total_call_seconds INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    CREATE INDEX leads_list ON leads(list_id, position);
    CREATE TABLE call_records (
      id TEXT PRIMARY KEY, lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE, list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
      started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, duration_sec INTEGER NOT NULL, status TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'uri', user_name TEXT);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    PRAGMA user_version = 1;
    INSERT INTO lists VALUES ('L1', 'Sofia event', 1000, 0);
    INSERT INTO leads (id, list_id, position, name, company, title, country, mobile_raw, number, status, prev_status, pending_retry, attempts, notes, last_called_at, total_call_seconds, created_at)
      VALUES ('a', 'L1', 1, 'Elena Petrova', 'Balkan Freight', 'Buyer', 'Bulgaria', '0884127730', '+359884127730', 'Pitched', NULL, 0, 2, 'Wants agenda', 5000, 95, 1000),
             ('b', 'L1', 2, 'Marko', '', '', 'MK', '070123456', '+38970123456', 'Calling', 'No Answer', 1, 1, '', 4000, 20, 1000);
    INSERT INTO call_records VALUES ('r1', 'a', 'L1', 4900, 5000, 75, 'Pitched', 'Wants agenda', 'uri', 'Filip');
    INSERT INTO settings VALUES ('settings', '{"dialMethod":"tel","maxAttempts":2,"defaultCountry":"North Macedonia","repName":"Filip","setupDismissed":true}');
    INSERT INTO settings VALUES ('activeListId', 'L1');
  `);
  db.close();
}

describe('database', () => {
  it('upgrades a version 1.0 database without losing anything', () => {
    const file = tmpDb();
    createV1(file);
    const store = new Store(file);
    expect(store.getActiveListId()).toBe('L1');
    expect(store.getLists()).toMatchObject([{ id: 'L1', name: 'Sofia event', leadCount: 2 }]);
    expect(store.getSettings()).toMatchObject({ maxAttempts: 2, defaultCountry: 'North Macedonia', repName: 'Filip', setupDismissed: true });
    const { leads, records } = store.loadList('L1');
    expect(leads[0]).toMatchObject({
      name: 'Elena Petrova', company: 'Balkan Freight', number: '+359884127730', status: 'Pitched', attempts: 2, notes: 'Wants agenda',
      lastCalledAt: 5000, totalCallSeconds: 95, timezone: '', industry: '', workRaw: '', email: '', holdUntil: null, callbackAt: null, linkedin: '', priorCalls: [],
    });
    // A lead that was mid-call when the app closed goes back to its previous status.
    expect(leads[1]).toMatchObject({ name: 'Marko', status: 'No Answer', prevStatus: null, pendingRetry: true });
    expect(records).toMatchObject([{ id: 'r1', leadId: 'a', status: 'Pitched', durationSec: 75, userName: 'Filip' }]);

    // The new fields can be saved and read back.
    store.saveLeads([{ ...leads[0], timezone: '+1', industry: 'Logistics', workRaw: '02 555 0100', email: 'e@example.com', holdUntil: 9000, callbackAt: 12000, linkedin: 'linkedin.com/in/e', priorCalls: [1000, 2000] }]);
    expect(store.loadList('L1').leads[0]).toMatchObject({ timezone: '+1', industry: 'Logistics', workRaw: '02 555 0100', email: 'e@example.com', holdUntil: 9000, callbackAt: 12000, linkedin: 'linkedin.com/in/e', priorCalls: [1000, 2000] });
    store.setJson('pitch', { scripts: [{ id: 'p', name: 'Main', text: 'Hi {first name}' }], activeId: 'p' });
    expect(store.getJson('pitch')).toEqual({ scripts: [{ id: 'p', name: 'Main', text: 'Hi {first name}' }], activeId: 'p' });
    store.close();

    // Opening it again does not run the upgrade twice.
    const again = new Store(file);
    expect(again.loadList('L1').leads).toHaveLength(2);
    again.close();
    expect(() => assertDialerDatabase(file)).not.toThrow();
  });

  it('creates a new database, stores leads and re-cleans numbers when the default country changes', () => {
    const store = new Store(tmpDb());
    const listId = store.getActiveListId();
    const both = makeLead({ name: 'Both', mobile: '070 123 456', work: '02 555 0100' }, listId, 1);
    const work = makeLead({ name: 'Work', work: '02 555 0200' }, listId, 2);
    store.saveLeads([both, work]);
    expect(store.loadList(listId).leads.map((l) => l.number)).toEqual(['070123456', '025550200']);
    store.saveSettings({ ...store.getSettings(), defaultCountry: 'North Macedonia' });
    expect(store.loadList(listId).leads.map((l) => [l.number, l.numberWarning])).toEqual([['+38970123456', ''], ['+38925550200', '']]);
    store.clearList(listId);
    expect(store.loadList(listId).leads).toEqual([]);
    store.close();
  });

  it('refuses files that are not a dialer backup', () => {
    const file = tmpDb();
    const db = new Database(file);
    db.exec('CREATE TABLE something (id TEXT)');
    db.close();
    expect(() => assertDialerDatabase(file)).toThrow('not an Auto-Next Dialer backup');
  });
});

describe('database upgrade from 1.1 and 1.2', () => {
  it('adds the callback time to a version 2 database', () => {
    const file = tmpDb();
    createV1(file);
    const db = new Database(file);
    db.exec(`ALTER TABLE leads ADD COLUMN timezone TEXT NOT NULL DEFAULT '';
             ALTER TABLE leads ADD COLUMN industry TEXT NOT NULL DEFAULT '';
             ALTER TABLE leads ADD COLUMN work_raw TEXT NOT NULL DEFAULT '';
             ALTER TABLE leads ADD COLUMN email TEXT NOT NULL DEFAULT '';
             ALTER TABLE leads ADD COLUMN hold_until INTEGER;
             UPDATE leads SET industry = 'Logistics', hold_until = 7777 WHERE id = 'a';
             PRAGMA user_version = 2;`);
    db.close();
    const store = new Store(file);
    const { leads } = store.loadList('L1');
    expect(leads[0]).toMatchObject({ name: 'Elena Petrova', industry: 'Logistics', holdUntil: 7777, callbackAt: null });
    store.saveLeads([{ ...leads[0], status: 'Callback', callbackAt: 99000 }]);
    expect(store.loadList('L1').leads[0]).toMatchObject({ status: 'Callback', callbackAt: 99000 });
    store.close();
  });
});

describe('tailored pitches', () => {
  it('are kept per lead, replaced when written again, and go away with the lead', () => {
    const store = new Store(tmpDb());
    const listId = store.getActiveListId();
    const a = makeLead({ name: 'A', mobile: '+359884127730' }, listId, 1);
    const b = makeLead({ name: 'B', mobile: '+359884127731' }, listId, 2);
    store.saveLeads([a, b]);
    expect(store.getTailored(a.id)).toBeNull();
    store.saveTailored(a.id, 'Hi A, first version');
    store.saveTailored(a.id, 'Hi A, second version');
    store.saveTailored(b.id, 'Hi B');
    expect(store.getTailored(a.id)?.text).toBe('Hi A, second version');
    store.deleteTailored(b.id);
    expect(store.getTailored(b.id)).toBeNull();
    store.deleteLeads([a.id]);
    expect(store.getTailored(a.id)).toBeNull();
    store.close();
  });
  it('are added by the upgrade from an older database', () => {
    const file = tmpDb();
    createV1(file);
    const store = new Store(file);
    store.saveTailored('a', 'Hi Elena');
    expect(store.getTailored('a')?.text).toBe('Hi Elena');
    store.close();
  });
});
