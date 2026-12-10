import { describe, expect, it } from 'vitest';
import { countryCode } from '../../src/shared/countries';
import { buildDialUri, cleanDial, cleanNumber, dialAfterEdit, dialsWorkNumber, isValidDialUri, looksPhone, sameNumber } from '../../src/shared/phone';

describe('cleanNumber: handoff section 8 table', () => {
  const cases: [string, string, string, string][] = [
    ['+359 88 412 7730', 'Bulgaria', '+359884127730', ''],
    ['0884127730', 'BG', '+359884127730', ''],
    ['359884127730', 'Bulgaria', '+359884127730', ''],
    ['(415) 555-2671', 'USA', '+14155552671', ''],
    ['06 30 123 4567', 'Hungary', '+36301234567', ''],
    ['8 916 123 45 67', 'Russia', '+79161234567', ''],
    ['06 6982 1234', 'Italy', '+390669821234', ''],
    ['070 123 456', '', '070123456', 'No country code'],
    ['070 123 456', 'Macedonia', '+38970123456', ''],
    ['+44 (0) 7700 900123', '', '+447700900123', ''],
    ['07700 900123 ext 12', 'United Kingdom', '+447700900123', ''],
    ['0049 30 1234567', 'Germany', '+49301234567', ''],
    ['12345', 'Germany', '+4912345', 'Number looks too short'],
  ];
  it.each(cases)('%s (%s) -> %s', (raw, country, number, warning) => {
    expect(cleanNumber(raw, country, '')).toEqual({ number, warning });
  });
});

describe('cleanNumber: other rules', () => {
  it('uses the default country when the lead has none', () => {
    expect(cleanNumber('070 123 456', '', 'North Macedonia')).toEqual({ number: '+38970123456', warning: '' });
  });
  it('prefers the lead country over the default', () => {
    expect(cleanNumber('0884127730', 'Bulgaria', 'Germany').number).toBe('+359884127730');
  });
  it('drops every extension style', () => {
    for (const ext of ['ext 12', 'ext. 12', 'extension 12', 'x12', '#12']) {
      expect(cleanNumber(`07700 900123 ${ext}`, 'UK', '').number).toBe('+447700900123');
    }
  });
  it('strips the Kazakhstan trunk 8 and keeps the San Marino 0', () => {
    expect(cleanNumber('8 701 123 45 67', 'Kazakhstan', '').number).toBe('+77011234567');
    expect(cleanNumber('0549 123456', 'San Marino', '').number).toBe('+3780549123456');
  });
  it('reports empty and too long numbers', () => {
    expect(cleanNumber('', 'Germany', '')).toEqual({ number: '', warning: 'No number' });
    expect(cleanNumber('n/a', 'Germany', '')).toEqual({ number: '', warning: 'No number' });
    expect(cleanNumber('+1234567890123456', '', '').warning).toBe('Number looks too long');
  });
  it('cleans the sample leads', () => {
    expect(cleanNumber('091 555 0101', 'Croatia', '').number).toBe('+385915550101');
    expect(cleanNumber('(064) 555-0199', 'Serbia', '').number).toBe('+381645550199');
    expect(cleanNumber('0040 722 555 010', 'Romania', '').number).toBe('+40722555010');
    expect(cleanNumber('69 4555 0123', 'Greece', '').number).toBe('+306945550123');
  });
});

describe('countryCode', () => {
  it.each([
    ['UK', '44'], ['England', '44'], ['Great Britain', '44'], ['USA', '1'], ['America', '1'], ['UAE', '971'],
    ['Macedonia', '389'], ['North Macedonia', '389'], ['MK', '389'], ['mk', '389'], ['Czech Republic', '420'],
    ['Türkiye', '90'], ['turkiye', '90'], ['Holland', '31'], ['The Netherlands', '31'], ['BiH', '387'],
    ['Bosnia & Herzegovina', '387'], ['  bulgaria ', '359'], ["Côte d'Ivoire", '225'], ['+359', '359'], ['359', '359'],
  ])('%s -> %s', (name, code) => {
    expect(countryCode(name)).toBe(code);
  });
  it('does not map NA, and returns empty for unknowns', () => {
    expect(countryCode('NA')).toBe('');
    expect(countryCode('Atlantis')).toBe('');
    expect(countryCode('')).toBe('');
    expect(countryCode('Namibia')).toBe('264');
  });
});

describe('dial URIs', () => {
  it('accepts only tel, callto and sip with a plain number', () => {
    expect(isValidDialUri(buildDialUri('tel', '+359884127730'))).toBe(true);
    expect(isValidDialUri('callto:+14155552671')).toBe(true);
    expect(isValidDialUri('sip:070123456')).toBe(true);
    for (const bad of ['http://evil.example', 'tel:+359 88', 'tel:123', 'file:///c:/x', 'tel:+3598841277301234567', 'tel:+35988;x=1', 'ms-settings:defaultapps', '', null, 42]) {
      expect(isValidDialUri(bad)).toBe(false);
    }
  });
  it('recognises phone-like values', () => {
    expect(looksPhone('+359 88 412 7730')).toBe(true);
    expect(looksPhone('(415) 555-2671')).toBe(true);
    expect(looksPhone('12345')).toBe(false);
    expect(looksPhone('Elena Petrova')).toBe(false);
    expect(looksPhone('Mobile')).toBe(false);
  });
});

describe('cleanDial: mobile first, work number as the fallback', () => {
  it('picks the mobile when both exist', () => {
    expect(cleanDial('0884127730', '02 555 0100', 'Bulgaria', '')).toEqual({ number: '+359884127730', warning: '', source: 'mobile' });
  });
  it('picks the work number when there is no mobile', () => {
    expect(cleanDial('', '02 555 0100', 'Bulgaria', '')).toMatchObject({ number: '+35925550100', source: 'work' });
    expect(cleanDial('-', '02 555 0100', 'Bulgaria', '')).toMatchObject({ source: 'work' });
  });
  it('reports no number when both are empty', () => {
    expect(cleanDial('', '', 'Bulgaria', '')).toEqual({ number: '', warning: 'No number', source: '' });
  });
  it('knows which leads dial the work number', () => {
    expect(dialsWorkNumber({ mobileRaw: '', workRaw: '02 555 0100' })).toBe(true);
    expect(dialsWorkNumber({ mobileRaw: '0884127730', workRaw: '02 555 0100' })).toBe(false);
    expect(dialsWorkNumber({ mobileRaw: '', workRaw: '' })).toBe(false);
  });
});

describe('hang-up shortcut', () => {
  it('parses shortcuts into SendKeys notation', async () => {
    const { parseHotkey, isSafeSendKeys } = await import('../../src/shared/hotkey');
    expect(parseHotkey('Ctrl+Shift+F')).toEqual({ label: 'Ctrl+Shift+F', sendKeys: '^+f' });
    expect(parseHotkey(' ctrl + shift + f ')).toEqual({ label: 'Ctrl+Shift+F', sendKeys: '^+f' });
    expect(parseHotkey('Alt+F9')).toEqual({ label: 'Alt+F9', sendKeys: '%{F9}' });
    expect(parseHotkey('F12')).toEqual({ label: 'F12', sendKeys: '{F12}' });
    expect(parseHotkey('Control+Alt+3')?.sendKeys).toBe('^%3');
    for (const bad of ['', 'F', 'Shift+F', 'Ctrl+', 'Ctrl+Shift', 'Ctrl+F+G', 'Ctrl+Enter', "Ctrl+'; calc", 'Ctrl+{F5}', 'F25']) {
      expect(parseHotkey(bad)).toBeNull();
    }
    expect(isSafeSendKeys('^+f')).toBe(true);
    expect(isSafeSendKeys('%{F9}')).toBe(true);
    for (const bad of ["^+f'); calc", '{ENTER}', '^+fg', '', 'calc', '^+F', null]) expect(isSafeSendKeys(bad)).toBe(false);
  });
});

describe('1.22: comparing cleaned numbers', () => {
  it('sameNumber: one number written two ways is the same, two numbers are not', () => {
    expect(sameNumber('+359884127730', '+359884127730')).toBe(true);
    expect(sameNumber('0884127730', '+359884127730')).toBe(true); // no country code on one of them
    expect(sameNumber('025550100', '+35925550100')).toBe(true);
    expect(sameNumber('+359884127730', '+359884127731')).toBe(false);
    expect(sameNumber('+35925550100', '+35925550101')).toBe(false);
    expect(sameNumber('', '')).toBe(false);
    expect(sameNumber('+359884127730', '')).toBe(false);
    expect(sameNumber('127730', '+359884127730')).toBe(false); // too short to tell
  });
  const lead = { mobileRaw: '0884127730', workRaw: '02 555 0100', country: 'Bulgaria', number: '+35925550100', dialWork: true, status: 'Queued' };
  it('dialAfterEdit: a new mobile is dialed even on a lead that was on its work number', () => {
    expect(dialAfterEdit(lead, { ...lead, mobileRaw: '0884 999 999' })).toMatchObject({ number: '+359884999999', source: 'mobile', dialWork: false, mobileChanged: true, workChanged: false });
  });
  it('dialAfterEdit: the same mobile in another format keeps the work number', () => {
    expect(dialAfterEdit(lead, { ...lead, mobileRaw: '+359 88 412 7730' })).toMatchObject({ number: '+35925550100', source: 'work', dialWork: true, mobileChanged: false });
    expect(dialAfterEdit(lead, { ...lead, workRaw: '+359 2 555 0100' }).workChanged).toBe(false);
  });
  it('dialAfterEdit: a Wrong Number lead with the same mobile and a new work number moves to the work number, unless it is blocked', () => {
    const wrong = { mobileRaw: '0884127730', workRaw: '', country: 'Bulgaria', number: '+359884127730', status: 'Wrong Number' };
    expect(dialAfterEdit(wrong, { ...wrong, workRaw: '02 555 0100' })).toMatchObject({ number: '+35925550100', source: 'work', dialWork: true, workChanged: true });
    expect(dialAfterEdit(wrong, { ...wrong, workRaw: '02 555 0100' }, '', (n) => n === '+35925550100')).toMatchObject({ number: '+359884127730', source: 'mobile', dialWork: false });
    // Not when the work number is the wrong mobile itself.
    expect(dialAfterEdit(wrong, { ...wrong, workRaw: '+359 884 127 730' })).toMatchObject({ source: 'mobile', dialWork: false });
  });
});
