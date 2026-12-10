import { describe, expect, it } from 'vitest';
import { backdropCloses, reasonEscape, unsaved } from '../../src/shared/dialogs';
import { buildLeads, cleanTitle, guessMapping, makeLead } from '../../src/shared/importer';
import { scrub } from '../../src/shared/insights';
import { isEmail, mailtoLink } from '../../src/shared/pitch';

describe('dialogs keep what was typed', () => {
  it('tells a changed form from an untouched one', () => {
    const start = { name: 'Elena', notes: '', status: 'Queued' };
    expect(unsaved(start, { ...start })).toBe(false);
    expect(unsaved(start, { ...start, notes: 'Call after 3' })).toBe(true);
    expect(unsaved([{ id: 'a', title: 'Too expensive', answer: '' }], [{ id: 'a', title: 'Too expensive', answer: 'We save you' }])).toBe(true);
    expect(unsaved([], [])).toBe(false);
  });

  it('a click beside a dialog closes it only when nothing is typed, and never on the scroll bar', () => {
    const at = { x: 20, y: 20, width: 1000, height: 700 };
    expect(backdropCloses({ ...at, dirty: false })).toBe(true);
    expect(backdropCloses({ ...at, dirty: true })).toBe(false);
    // The backdrop's own scroll bar is right of its inner width (or below its inner height).
    expect(backdropCloses({ ...at, x: 1005, dirty: false })).toBe(false);
    expect(backdropCloses({ ...at, y: 705, dirty: false })).toBe(false);
  });

  it('Esc in the own reason box clears the text first, and closes only when it is empty', () => {
    expect(reasonEscape('Already uses a competitor')).toBe('clear');
    expect(reasonEscape('')).toBe('close');
  });
});

describe('a list without a header row', () => {
  it('leaves a second email column out of the job title', () => {
    const rows = [
      ['Elena Petrova', 'Balkan Freight', '+359884127730', '+35925550100', 'elena@balkan.example', 'elena.p@gmail.com'],
      ['Marko Jovanovski', 'Vardar Logistics', '+38970123456', '+38925550100', 'marko@vardar.example', 'marko.j@gmail.com'],
    ];
    expect(guessMapping(rows).map).toEqual(['name', 'company', 'mobile', 'work', 'email', 'ignore']);
  });

  it('leaves a third phone column and a second LinkedIn column out of the job title', () => {
    const rows = [
      ['Elena Petrova', '+359884127730', '+35925550100', '+359884999000', 'Balkan Freight', 'linkedin.com/in/elena', 'linkedin.com/in/elena-2'],
      ['Marko Jovanovski', '+38970123456', '+38925550100', '+38978999000', 'Vardar Logistics', 'linkedin.com/in/marko', 'linkedin.com/in/marko-2'],
    ];
    expect(guessMapping(rows).map).toEqual(['name', 'mobile', 'work', 'ignore', 'company', 'linkedin', 'ignore']);
  });

  it('still fills name, company, job title and notes from plain text columns', () => {
    const rows = [
      ['Elena Petrova', 'Balkan Freight', 'Head of Procurement', 'Met at the fair', '+359884127730'],
      ['Marko Jovanovski', 'Vardar Logistics', 'Ops', 'Wants prices', '070 123 456'],
    ];
    expect(guessMapping(rows).map).toEqual(['name', 'company', 'title', 'notes', 'mobile']);
  });

  it('never keeps a phone number or an email address as the job title of a lead', () => {
    expect(cleanTitle('+389 78 999 000')).toBe('');
    expect(cleanTitle(' ana.private@gmail.com ')).toBe('');
    expect(cleanTitle(' Head of Sales ')).toBe('Head of Sales');
    expect(cleanTitle('CEO 2020-2024')).toBe('CEO 2020-2024');
    expect(makeLead({ name: 'Ana', mobile: '070 123 456', title: 'ana.private@gmail.com' }, 'L', 1, 'North Macedonia').title).toBe('');
    const r = buildLeads([['Ana', '070 123 456', '+38978999000']], {
      listId: 'L', hasHeader: false, map: ['name', 'mobile', 'title'], skipDuplicates: true, existingNumbers: [], startPosition: 1, defaultCountry: 'North Macedonia',
    });
    expect(r.leads[0].title).toBe('');
  });
});

describe('scrub takes out numbers written with slashes', () => {
  it('removes the local ways of writing a number', () => {
    for (const n of ['070/123/456', '070/123-456', '02/3111-222', '+389(0)70/123/456', '12.34.56.78'])
      expect(scrub(`call back on ${n} please`)).toBe('call back on [number] please');
  });

  it('keeps dates and times readable', () => {
    for (const d of ['10/12/2026', '10.12.2026', '10/12/26', '2026-12-03 10:15', '10/12/2026 14:30', 'at 10:15:30'])
      expect(scrub(`met ${d} ok`)).toBe(`met ${d} ok`);
  });

  it('does not let a date protect a number written right after it', () => {
    expect(scrub('10/12/2026 070 123 456')).toBe('10/12/2026 [number]');
    expect(scrub('2026-12-03 070 123 456')).toBe('2026-12-03 [number]');
    expect(scrub('10.12.2026 070 123 456')).toBe('10.12.2026 [number]');
  });
});

describe('email addresses from a list', () => {
  it('refuses addresses that would add recipients or garble the email', () => {
    for (const bad of ['ana@acme.mk?bcc=boss%40other.com', 'a@b.com?bcc=c%40d.com', 'a@b.com&cc=x@y.com', 'mailto:a@b.com', 'a@b.com;c@d.com', 'a@b.com,c@d.com', 'a#b@c.com'])
      expect(isEmail(bad)).toBe(false);
  });

  it('accepts plain addresses, with + and letters from other alphabets', () => {
    for (const ok of ['ana.k+sales@acme.mk', 'elena@example.com', 'ана@пример.мк', ' marko@vardar.example ']) expect(isEmail(ok)).toBe(true);
  });

  it('builds the mailto: link from the encoded address', () => {
    expect(mailtoLink('elena@example.com')).toBe('mailto:elena@example.com');
    expect(mailtoLink(' ana.k+sales@acme.mk ')).toBe('mailto:ana.k%2Bsales@acme.mk');
  });
});
