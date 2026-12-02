import { describe, expect, it } from 'vitest';
import { buildLeads, detectDelimiter, guessMapping, importSummary, parseDelimited } from '../../src/shared/importer';

const build = (text: string, existing: string[] = [], skipDuplicates = true) => {
  const rows = parseDelimited(text);
  const g = guessMapping(rows);
  return { rows, g, r: buildLeads(rows, { listId: 'L', hasHeader: g.hasHeader, map: g.map, skipDuplicates, existingNumbers: existing, startPosition: 1 }) };
};

describe('parseDelimited', () => {
  it('detects the delimiter from the first non-empty line', () => {
    expect(detectDelimiter('a\tb,c;d')).toBe('\t');
    expect(detectDelimiter('\n\na;b;c,d')).toBe(';');
    expect(detectDelimiter('a,b;c,d')).toBe(',');
    expect(detectDelimiter('a,b,c')).toBe(',');
  });
  it('strips a BOM, normalises line endings, trims cells and drops empty rows', () => {
    expect(parseDelimited('\uFEFFName, Mobile\r\n Ana ,123456\r\r\n,\n')).toEqual([['Name', 'Mobile'], ['Ana', '123456']]);
  });
  it('supports quoted fields with commas, "" escapes and newlines', () => {
    expect(parseDelimited('Name,Company\n"Kovač, Ana","Adria ""Cargo"" d.o.o."\n"Line one\nline two",X')).toEqual([
      ['Name', 'Company'],
      ['Kovač, Ana', 'Adria "Cargo" d.o.o.'],
      ['Line one\nline two', 'X'],
    ]);
  });
});

describe('guessMapping', () => {
  it('reads a header row by alias, ignoring case and punctuation', () => {
    const g = guessMapping([['Full Name', 'Organisation', 'Job-Title', 'COUNTRY', 'Phone No.', 'Remarks', 'Internal ID'], ['a', 'b', 'c', 'd', '123456', '', '']]);
    expect(g.hasHeader).toBe(true);
    expect(g.map).toEqual(['name', 'company', 'title', 'country', 'mobile', 'notes', 'ignore']);
  });
  it('does not treat a row with a phone number as a header', () => {
    expect(guessMapping([['Name', '+359 88 412 7730']]).hasHeader).toBe(false);
  });
  it('guesses columns from values when there is no header', () => {
    const rows = parseDelimited(
      'Elena Petrova\tBalkan Freight\tHead of Procurement\tBulgaria\t+359 88 412 7730\nMarko Jovanovski\tVardar Logistics\tOps\tNorth Macedonia\t070 123 456',
    );
    expect(guessMapping(rows)).toEqual({ hasHeader: false, map: ['name', 'company', 'title', 'country', 'mobile'] });
  });
  it('finds mobile, country and status columns in any order', () => {
    const rows = [
      ['+359884127730', 'Pitched', 'BG', 'Elena'],
      ['070 123 456', 'No Answer', 'MK', 'Marko'],
    ];
    expect(guessMapping(rows).map).toEqual(['mobile', 'status', 'country', 'name']);
  });
});

describe('buildLeads', () => {
  const PASTE = [
    'Name\tCompany\tJob Title\tCountry\tMobile',
    'Elena Petrova\tBalkan Freight Group\tHead of Procurement\tBulgaria\t+359 88 412 7730',
    'Marko Jovanovski\tVardar Logistics\tOperations Director\tNorth Macedonia\t070 123 456',
    'Ana Kovač\tAdria Cargo d.o.o.\tPurchasing Manager\tCroatia\t091 555 0101',
    'Elena Again\tBalkan Freight Group\tBuyer\tBulgaria\t0884127730',
    'No Phone\tNowhere Ltd\tCEO\tSerbia\t',
    'Stefan Nikolić\tDanube Trade\tCEO\tSerbia\t(064) 555-0199',
  ].join('\n');

  it('imports a pasted list with a header: 4 added, 1 duplicate, 1 without a number', () => {
    const { g, r } = build(PASTE);
    expect(g.hasHeader).toBe(true);
    expect(g.map).toEqual(['name', 'company', 'title', 'country', 'mobile']);
    expect(r).toMatchObject({ added: 4, duplicates: 1, noNumber: 1 });
    expect(r.leads.map((l) => l.number)).toEqual(['+359884127730', '+38970123456', '+385915550101', '+381645550199']);
    expect(r.leads.map((l) => l.position)).toEqual([1, 2, 3, 4]);
    expect(r.leads[0]).toMatchObject({ name: 'Elena Petrova', company: 'Balkan Freight Group', title: 'Head of Procurement', country: 'Bulgaria', mobileRaw: '+359 88 412 7730', status: 'Queued', attempts: 0, listId: 'L' });
    expect(importSummary(r)).toBe('Added 4 leads, skipped 1 duplicate, 1 without a number.');
  });
  it('skips numbers already in the list, unless the option is off', () => {
    expect(build(PASTE, ['+38970123456']).r).toMatchObject({ added: 3, duplicates: 2 });
    expect(build(PASTE, ['+38970123456'], false).r).toMatchObject({ added: 5, duplicates: 0 });
  });
  it('combines First name and Last name from a ";" separated paste', () => {
    const { g, r } = build('First name;Last name;Company;Country;Phone\nElena;Petrova;Balkan Freight;BG;0884127730\nMarko;;Vardar;MK;070123456');
    expect(g.map).toEqual(['first', 'last', 'company', 'country', 'mobile']);
    expect(r.leads.map((l) => l.name)).toEqual(['Elena Petrova', 'Marko']);
    expect(r.leads[0].number).toBe('+359884127730');
  });
  it('handles quoted CSV with commas in names', () => {
    const { r } = build('Name,Company,Mobile\n"Petrova, Elena","Balkan Freight, Ltd",+359884127730');
    expect(r.leads[0]).toMatchObject({ name: 'Petrova, Elena', company: 'Balkan Freight, Ltd', number: '+359884127730' });
  });
  it('reads Status, Calls and Retry Pending so an export can be imported back', () => {
    const { r } = build(
      'Name,Mobile,Status,Retry Pending,Calls,Notes\nA,+359884127730,No Answer,Yes,1,first try\nB,+359884127731,Pitched,Yes,2,\nC,+359884127732,queued,No,0,\nD,+359884127733,Something else,No,,',
    );
    expect(r.leads.map((l) => [l.status, l.pendingRetry, l.attempts, l.notes])).toEqual([
      ['No Answer', true, 1, 'first try'],
      ['Pitched', false, 2, ''], // only No Answer can be waiting for a retry
      ['Queued', false, 0, ''],
      ['Queued', false, 0, ''],
    ]);
  });
  it('words the result toast', () => {
    expect(importSummary({ added: 1, duplicates: 0, noNumber: 0 })).toBe('Added 1 lead.');
    expect(importSummary({ added: 0, duplicates: 2, noNumber: 3 })).toBe('Added 0 leads, skipped 2 duplicates, 3 without a number.');
  });
});

describe('CRM sheet layout', () => {
  const CRM = [
    'Timezone vs Skopje\tIndustry\tCountry\tCompany\tJob Title\tName\tMobile\tWork Number\tEmail\tLinkedIn\tNotes\tStatus / comment\tNext Call\tCall 1\tCall 2\tCall 3\tCall 4\tCall 5',
    '+1\tLogistics\tBulgaria\tBalkan Freight Group\tHead of Procurement\tElena Petrova\t+359 88 412 7730\t+359 2 555 0100\telena@example.com\tlinkedin.com/in/elena\tMet at the Sofia expo\tWarm lead\t2026-12-10\t\t\t\t\t',
    '-6\tRetail\tUSA\tAcme Stores\tBuyer\tJohn Smith\t(415) 555-2671\t\t\t\t\t\t\t\t\t\t\t',
  ].join('\n');

  it('maps the columns of the team CRM sheet and ignores the rest', () => {
    const { g, r } = build(CRM);
    expect(g.hasHeader).toBe(true);
    expect(g.map).toEqual([
      'timezone', 'industry', 'country', 'company', 'title', 'name', 'mobile', 'work', 'email', 'linkedin', 'notes',
      'status', 'nextCall', 'callDate', 'callDate', 'callDate', 'callDate', 'callDate',
    ]);
    expect(r.added).toBe(2);
    expect(r.leads[0]).toMatchObject({
      timezone: '+1', industry: 'Logistics', country: 'Bulgaria', company: 'Balkan Freight Group', title: 'Head of Procurement',
      name: 'Elena Petrova', number: '+359884127730', workRaw: '+359 2 555 0100', email: 'elena@example.com', linkedin: 'linkedin.com/in/elena', notes: 'Met at the Sofia expo', status: 'Queued', // "Warm lead" is not a result
      callbackAt: null, // the sheet's Next Call date is only used for a lead that is a Callback
    });
    expect(r.leads[1]).toMatchObject({ timezone: '-6', industry: 'Retail', name: 'John Smith', number: '+14155552671' });
  });
});

describe('mobile and work numbers', () => {
  const run = (text: string) => build('Name,Country,Mobile,Work Number\n' + text).r;
  it('always dials the mobile when both are entered', () => {
    const l = run('Both,Bulgaria,0884127730,02 555 0100').leads[0];
    expect(l).toMatchObject({ number: '+359884127730', mobileRaw: '0884127730', workRaw: '02 555 0100' });
  });
  it('dials the work number when it is the only one', () => {
    const l = run('Work only,Bulgaria,,02 555 0100').leads[0];
    expect(l).toMatchObject({ number: '+35925550100', mobileRaw: '', workRaw: '02 555 0100' });
  });
  it('falls back to the work number when the mobile cell has no digits', () => {
    expect(run('Dash,Bulgaria,n/a,02 555 0100').leads[0].number).toBe('+35925550100');
  });
  it('skips a row with neither number', () => {
    expect(run('Nobody,Bulgaria,,')).toMatchObject({ added: 0, noNumber: 1 });
  });
  it('guesses a second phone column and an email column without a header', () => {
    const rows = [
      ['Elena', '+359884127730', '+35925550100', 'elena@example.com'],
      ['Marko', '+38970123456', '+38925550100', 'marko@example.com'],
    ];
    expect(guessMapping(rows).map).toEqual(['name', 'mobile', 'work', 'email']);
  });
});

describe('list size limit', () => {
  it('leaves out rows beyond the room left in the list', () => {
    const rows = Array.from({ length: 12 }, (_, i) => [`Lead ${i}`, `+35988400${String(1000 + i)}`]);
    const r = buildLeads(rows, { listId: 'L', hasHeader: false, map: ['name', 'mobile'], skipDuplicates: true, existingNumbers: [], startPosition: 1, room: 10 });
    expect(r).toMatchObject({ added: 10, overLimit: 2 });
    expect(importSummary(r)).toBe('Added 10 leads. 2 left out: a list holds up to 9,999 leads. Put the rest in a new list.');
  });
});

describe('importing again updates leads already in the list', () => {
  const HEAD = 'Timezone vs Skopje,Industry,Country,Company,Job Title,Name,Mobile,Work Number,Email,Notes\n';
  const first = () => build(HEAD + '+1,Logistics,Bulgaria,Balkan Freight,Buyer,Elena Petrova,0884127730,,,Met at the expo\n0,Retail,Bulgaria,Shop Ltd,Owner,Work Only,,02 555 0200,,').r.leads;
  const again = (text: string, existingLeads: ReturnType<typeof first>) => {
    const rows = parseDelimited(HEAD + text);
    const g = guessMapping(rows);
    return buildLeads(rows, { listId: 'L', hasHeader: true, map: g.map, skipDuplicates: true, existingNumbers: existingLeads.map((l) => l.number), existingLeads, startPosition: 10 });
  };

  it('refreshes the details and keeps the progress', () => {
    const leads = first();
    const called = { ...leads[0], status: 'No Answer' as const, attempts: 3, pendingRetry: true, lastCalledAt: 5000, notes: 'Met at the expo | called twice' };
    const r = again('+2,Freight,Bulgaria,Balkan Freight Group,Head of Procurement,Elena P. Petrova,0884127730,02 555 0100,elena@example.com,Met at the expo', [called, leads[1]]);
    expect(r).toMatchObject({ added: 0, updated: 1, unchanged: 0, duplicates: 0 });
    expect(r.updates[0]).toMatchObject({
      id: called.id, timezone: '+2', industry: 'Freight', company: 'Balkan Freight Group', title: 'Head of Procurement', name: 'Elena P. Petrova',
      workRaw: '02 555 0100', email: 'elena@example.com', number: '+359884127730',
      status: 'No Answer', attempts: 3, pendingRetry: true, lastCalledAt: 5000, notes: 'Met at the expo | called twice', position: called.position,
    });
    expect(importSummary(r)).toBe('Added 0 leads, updated 1 already in the list.');
  });
  it('does not erase details with empty cells, and reports leads that are already up to date', () => {
    const leads = first();
    const r = again(',,Bulgaria,,,,0884127730,,,', leads);
    expect(r).toMatchObject({ added: 0, updated: 0, unchanged: 1 });
    expect(importSummary(r)).toBe('Added 0 leads, 1 already up to date.');
  });
  it('adds a new note once', () => {
    const leads = first();
    const r = again(',,Bulgaria,,,,0884127730,,,Wants a demo in January', leads);
    expect(r.updates[0].notes).toBe('Met at the expo | Wants a demo in January');
    expect(again(',,Bulgaria,,,,0884127730,,,Wants a demo in January', [r.updates[0], leads[1]])).toMatchObject({ updated: 0, unchanged: 1 });
  });
  it('finds a work-number lead again when the CRM now has a mobile, and switches it to the mobile', () => {
    const leads = first();
    const r = again('0,Retail,Bulgaria,Shop Ltd,Owner,Work Only,0884 555 111,02 555 0200,,', leads);
    expect(r).toMatchObject({ added: 0, updated: 1 });
    expect(r.updates[0]).toMatchObject({ id: leads[1].id, mobileRaw: '0884 555 111', number: '+359884555111', workRaw: '02 555 0200' });
  });
  it('adds new people and updates known ones in the same import; a repeated row is a duplicate', () => {
    const leads = first();
    const r = again('+1,Logistics,Bulgaria,Balkan Freight,Senior Buyer,Elena Petrova,0884127730,,,\n+1,Logistics,Bulgaria,Balkan Freight,Buyer,Elena Petrova,0884127730,,,\n0,IT,Bulgaria,New Co,CEO,New Person,0884 999 000,,,', leads);
    expect(r).toMatchObject({ added: 1, updated: 1, duplicates: 1 });
    expect(r.updates[0].title).toBe('Senior Buyer');
    expect(r.leads[0]).toMatchObject({ name: 'New Person', position: 10 });
    expect(importSummary(r)).toBe('Added 1 lead, updated 1 already in the list, skipped 1 duplicate.');
  });
});

describe('recognising the same person when the number changed', () => {
  const HEAD = 'Country,Company,Job Title,Name,Mobile,Work Number,Email\n';
  const list = (text: string) => build(HEAD + text).r.leads;
  const again = (text: string, existingLeads: ReturnType<typeof list>) => {
    const rows = parseDelimited(HEAD + text);
    const g = guessMapping(rows);
    return buildLeads(rows, { listId: 'L', hasHeader: true, map: g.map, skipDuplicates: true, existingNumbers: [], existingLeads, startPosition: 10 });
  };
  const base = () => list('Bulgaria,Balkan Freight,Buyer,Elena Petrova,0884127730,02 555 0100,elena@balkan.example\nBulgaria,Balkan Freight,CEO,Ivan Ivanov,,02 555 0100,info@balkan.example');

  it('new mobile in the CRM: found by name, company and country, and the list gets the new number', () => {
    const leads = base();
    const called = { ...leads[0], status: 'Voicemail' as const, attempts: 2, pendingRetry: true };
    const r = again('Bulgaria,Balkan Freight,Buyer,Elena Petrova,0884 999 111,02 555 0100,elena@balkan.example', [called, leads[1]]);
    expect(r).toMatchObject({ added: 0, updated: 1 });
    expect(r.updates[0]).toMatchObject({ id: called.id, mobileRaw: '0884 999 111', number: '+359884999111', status: 'Voicemail', attempts: 2, pendingRetry: true });
  });
  it('new work number for a lead without a mobile: the dialed number changes', () => {
    const leads = base();
    const r = again('Bulgaria,Balkan Freight,CEO,Ivan Ivanov,,02 555 0999,info@balkan.example', leads);
    expect(r.updates[0]).toMatchObject({ id: leads[1].id, workRaw: '02 555 0999', number: '+35925550999' });
  });
  it('name and number both changed: found by email', () => {
    const leads = base();
    const r = again('Bulgaria,Balkan Freight Group,Buyer,Elena Petrova-Georgieva,0884 999 222,,elena@balkan.example', leads);
    expect(r).toMatchObject({ added: 0, updated: 1 });
    expect(r.updates[0]).toMatchObject({ id: leads[0].id, name: 'Elena Petrova-Georgieva', company: 'Balkan Freight Group', number: '+359884999222' });
  });
  it('name changed, same mobile: found by mobile', () => {
    const leads = base();
    const r = again('Bulgaria,Other Co,Buyer,E. Georgieva,0884127730,,', leads);
    expect(r.updates[0]).toMatchObject({ id: leads[0].id, name: 'E. Georgieva', company: 'Other Co' });
  });
  it('a colleague on the same work number or shared email is a different person', () => {
    const leads = base();
    const r = again('Bulgaria,Balkan Freight,Assistant,Maria Dimitrova,,02 555 0100,info@balkan.example', leads);
    expect(r).toMatchObject({ added: 1, updated: 0, unchanged: 0, duplicates: 0 });
    expect(r.leads[0]).toMatchObject({ name: 'Maria Dimitrova', number: '+35925550100' });
  });
  it('colleagues without mobiles on one switchboard number are all imported the first time', () => {
    const r = build(HEAD + 'Bulgaria,Shop,Owner,Ana Aneva,,02 555 0300,\nBulgaria,Shop,Clerk,Boris Borisov,,02 555 0300,\nBulgaria,Shop,Owner,Ana Aneva,,02 555 0300,').r;
    expect(r).toMatchObject({ added: 2, duplicates: 1 });
  });
  it('a Wrong Number lead is queued again when the CRM brings a new number, and only then', () => {
    const leads = base();
    const wrong = { ...leads[0], status: 'Wrong Number' as const, attempts: 1 };
    const same = again('Bulgaria,Balkan Freight,Senior Buyer,Elena Petrova,0884127730,02 555 0100,elena@balkan.example', [wrong, leads[1]]);
    expect(same.updates[0]).toMatchObject({ title: 'Senior Buyer', status: 'Wrong Number' });
    const fixed = again('Bulgaria,Balkan Freight,Buyer,Elena Petrova,0884 999 333,02 555 0100,elena@balkan.example', [wrong, leads[1]]);
    expect(fixed.updates[0]).toMatchObject({ number: '+359884999333', status: 'Queued', attempts: 1 });
  });
});

describe('shared numbers and first names', () => {
  it('two people with the same first name on one switchboard number stay separate', () => {
    const r = build('Country,Company,Name,Mobile,Work Number\nBulgaria,Shop,Ivan Petrov,,02 555 0300\nBulgaria,Shop,Ivan Georgiev,,02 555 0300').r;
    expect(r).toMatchObject({ added: 2, duplicates: 0 });
  });
});

describe('the CRM sheet with call history', () => {
  const HEAD = 'Country,Name,Mobile,LinkedIn,Status / comment,Next Call,Call 1,Call 2,Call 3,Call 4,Call 5\n';
  it('counts the calls already made from the Call 1 to Call 5 dates', () => {
    const { g, r } = build(HEAD + 'Bulgaria,Elena,0884127730,linkedin.com/in/elena,No Answer,,12/1/2026,12/2/2026,11/28/2026,,\nBulgaria,New One,0884127731,,,,,,,,\nBulgaria,Later,0884127732,,Callback,12/4/2026 14:30,12/2/2026,,,,');
    expect(g.map.slice(3)).toEqual(['linkedin', 'status', 'nextCall', 'callDate', 'callDate', 'callDate', 'callDate', 'callDate']);
    const d = (m: number, day: number, h = 0, min = 0) => new Date(2026, m - 1, day, h, min).getTime();
    expect(r.leads[0]).toMatchObject({ name: 'Elena', status: 'No Answer', attempts: 3, linkedin: 'linkedin.com/in/elena', priorCalls: [d(11, 28), d(12, 1), d(12, 2)], lastCalledAt: d(12, 2) });
    expect(r.leads[1]).toMatchObject({ name: 'New One', status: 'Queued', attempts: 0, priorCalls: [], lastCalledAt: null });
    expect(r.leads[2]).toMatchObject({ status: 'Callback', callbackAt: d(12, 4, 14, 30), attempts: 1 });
  });
  it('a CRM-layout export imports back with the same statuses and call counts', async () => {
    const { crmRows, CRM_COLS, toTsv } = await import('../../src/shared/exporter');
    const first = build(HEAD + 'Bulgaria,Elena,0884127730,linkedin.com/in/elena,Pitched,12/9/2026 10:00,12/1/2026,12/2/2026,,,').r.leads;
    const back = build(toTsv(CRM_COLS, crmRows(first, []))).r.leads;
    expect(back[0]).toMatchObject({ name: 'Elena', status: 'Pitched', attempts: 2, linkedin: 'linkedin.com/in/elena', callbackAt: first[0].callbackAt, priorCalls: first[0].priorCalls });
  });
  it('reads both date styles', async () => {
    const { parseStamp } = await import('../../src/shared/importer');
    expect(parseStamp('12/2/2026')).toBe(new Date(2026, 11, 2).getTime());
    expect(parseStamp('2026-12-02 14:30')).toBe(new Date(2026, 11, 2, 14, 30).getTime());
    expect(parseStamp('12/2/2026 9:05')).toBe(new Date(2026, 11, 2, 9, 5).getTime());
    for (const bad of ['', 'soon', '13/45/2026', 'Warm lead']) expect(parseStamp(bad)).toBeNull();
  });
});

describe('statuses written with a comment, and call history from the CRM', () => {
  const HEAD = 'Country,Name,Mobile,Status / comment,Call 1,Call 2,Call 3,Call 4,Call 5\n';
  it('reads the result at the start of a Status / comment cell', async () => {
    const { parseStatus } = await import('../../src/shared/statuses');
    expect(parseStatus('No Answer - try the CEO')).toBe('No Answer');
    expect(parseStatus('pitched: wants a demo')).toBe('Pitched');
    expect(parseStatus('Not Interested (too small)')).toBe('Not Interested');
    expect(parseStatus('Warm lead')).toBeNull();
    expect(parseStatus('Pitchedx')).toBeNull();
    expect(parseStatus('No Answering machine')).toBeNull();
  });
  it('a lead that did not answer in the CRM is still to be called, and five calls start the two-week rest', () => {
    const d = (daysAgo: number) => { const x = new Date(Date.now() - daysAgo * 86400000); return `${x.getMonth() + 1}/${x.getDate()}/${x.getFullYear()}`; };
    const r = build(HEAD + [
      `Bulgaria,Two Calls,0884127730,No Answer - gatekeeper,${d(3)},${d(2)},,,`,
      `Bulgaria,Five Recent,0884127731,Voicemail,${d(9)},${d(8)},${d(7)},${d(6)},${d(5)}`,
      `Bulgaria,Five Old,0884127732,No Answer,${d(40)},${d(39)},${d(38)},${d(37)},${d(36)}`,
      `Bulgaria,Was Pitched,0884127733,Pitched,${d(4)},,,,`,
    ].join('\n')).r.leads;
    expect(r[0]).toMatchObject({ status: 'No Answer', attempts: 2, pendingRetry: true, holdUntil: null });
    expect(r[1]).toMatchObject({ status: 'Voicemail', attempts: 5, pendingRetry: false });
    expect(r[1].holdUntil).toBe(r[1].lastCalledAt! + 14 * 86400000); // resting until two weeks after the fifth call
    expect(r[2]).toMatchObject({ status: 'No Answer', attempts: 5, pendingRetry: true, holdUntil: null }); // the rest is over
    expect(r[3]).toMatchObject({ status: 'Pitched', attempts: 1, pendingRetry: false, holdUntil: null });
  });
});
