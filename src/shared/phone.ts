import { validatePhoneNumberLength } from 'libphonenumber-js/min';
import { countryCode } from './countries';

export interface CleanResult {
  number: string;
  warning: string;
}

function check(n: string): CleanResult {
  const len = n.replace(/\D/g, '').length;
  if (len < 8) return { number: n, warning: 'Number looks too short' };
  if (len > 15) return { number: n, warning: 'Number looks too long' };
  // Extra safety net on top of the rules below: the length is not possible for that country.
  try {
    const r = validatePhoneNumberLength(n);
    if (r === 'TOO_SHORT') return { number: n, warning: 'Number looks too short for this country' };
    if (r === 'TOO_LONG') return { number: n, warning: 'Number looks too long for this country' };
  } catch {
    /* libphonenumber could not judge it: keep the rule-based result */
  }
  return { number: n, warning: '' };
}

/**
 * Clean a phone number as entered into an E.164-style number.
 * @param raw            the number as entered
 * @param country        the lead's country (name, alias, ISO-2 or "+359")
 * @param defaultCountry Settings > Default country, used when the lead has none
 */
export function cleanNumber(raw: unknown, country?: unknown, defaultCountry?: unknown): CleanResult {
  let s = String(raw ?? '').trim();
  if (!s) return { number: '', warning: 'No number' };
  s = s.split(/\s*(?:ext\.?|extension|x|#)\s*\d+\s*$/i)[0]; // drop extensions like "x12"
  s = s.replace(/\(0\)/g, ''); // "+44 (0)20..." -> "+44 20..."
  const hadPlus = /^\s*\+/.test(s);
  let d = s.replace(/\D/g, '');
  if (!d) return { number: '', warning: 'No number' };
  if (hadPlus) return check('+' + d);
  if (d.startsWith('00')) return check('+' + d.slice(2));
  const code = countryCode(country) || countryCode(defaultCountry);
  if (!code) return { number: d, warning: 'No country code' };
  if (code === '36' && d.startsWith('06')) d = d.slice(2); // Hungary trunk 06
  else if (code === '7' && d.length === 11 && d[0] === '8') d = d.slice(1); // Russia, Kazakhstan trunk 8
  else if (d.startsWith('0') && code !== '39' && code !== '378') d = d.replace(/^0+/, ''); // trunk 0 (Italy, San Marino keep it)
  else if (!d.startsWith('0') && d.startsWith(code) && d.length >= code.length + 8) return check('+' + d); // has the code, just no "+"
  return check('+' + code + d);
}

/** A value that looks like a phone number: digits, spaces and + - ( ) . / with at least 6 digits. */
export function looksPhone(v: unknown): boolean {
  const s = String(v ?? '').trim();
  return /^[+\d\s\-().\/]+$/.test(s) && s.replace(/\D/g, '').length >= 6;
}

const DIAL_URI = /^(tel|callto|sip):\+?\d{4,15}$/;

/** Only tel:, callto: and sip: URIs with a plain number may be handed to the OS. */
export const isValidDialUri = (uri: unknown): uri is string => typeof uri === 'string' && DIAL_URI.test(uri);

export function buildDialUri(method: string, number: string): string {
  return `${method}:${number}`;
}

export interface DialResult extends CleanResult {
  /** Which of the lead's numbers is dialed. */
  source: 'mobile' | 'work' | '';
}

/** The number to dial for a lead: always the mobile when there is one, otherwise the work number. */
export function cleanDial(mobileRaw: unknown, workRaw: unknown, country?: unknown, defaultCountry?: unknown, preferWork = false): DialResult {
  if (preferWork) {
    // The rep (or the fallback rule) chose the work number. Without one, the mobile is still dialed.
    const w = cleanNumber(workRaw, country, defaultCountry);
    if (w.number) return { ...w, source: 'work' };
  }
  const m = cleanNumber(mobileRaw, country, defaultCountry);
  if (m.number) return { ...m, source: 'mobile' };
  const w = cleanNumber(workRaw, country, defaultCountry);
  if (w.number) return { ...w, source: 'work' };
  return { number: '', warning: 'No number', source: '' };
}

/** True when the lead has no mobile, so its work number is the one dialed. */
export const dialsWorkNumber = (l: { mobileRaw: string; workRaw: string; dialWork?: boolean }): boolean =>
  /\d/.test(l.workRaw) && (!!l.dialWork || !/\d/.test(l.mobileRaw));

/** The lead has a mobile and a work number, so the rep can choose which one is dialed. */
export const hasBothNumbers = (l: { mobileRaw: string; workRaw: string }): boolean => /\d/.test(l.mobileRaw) && /\d/.test(l.workRaw);

/**
 * Clean a stored lead's number again (the default country changed).
 * A number that already has its country code is never downgraded to one without.
 */
export function recleanLead<T extends { mobileRaw: string; workRaw: string; country: string; number: string; numberWarning: string; dialWork?: boolean }>(
  lead: T,
  defaultCountry: string,
): T {
  const { number, warning } = cleanDial(lead.mobileRaw, lead.workRaw, lead.country, defaultCountry, !!lead.dialWork);
  if (number === lead.number && warning === lead.numberWarning) return lead;
  if (lead.number.startsWith('+') && !number.startsWith('+')) return lead;
  return { ...lead, number, numberWarning: warning };
}
