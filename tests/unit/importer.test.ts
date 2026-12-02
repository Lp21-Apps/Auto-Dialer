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
