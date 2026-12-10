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

/**
 * Two cleaned numbers are the same phone. Also when one was written without its country code
 * ("0884127730" and "+359884127730"), so the same number in another format never counts as a new number.
 */
export function sameNumber(a: unknown, b: unknown): boolean {
  const da = String(a ?? '').replace(/\D/g, '').replace(/^0+/, '');
  const db = String(b ?? '').replace(/\D/g, '').replace(/^0+/, '');
  if (!da || !db) return false;
  if (da === db) return true;
  const [short, long] = da.length <= db.length ? [da, db] : [db, da];
  // The longer one is the shorter one with a country code (1 to 3 digits) in front.
  return short.length >= 7 && long.length - short.length <= 3 && long.endsWith(short);
}

export interface NumbersEdit {
  mobileRaw: string;
  workRaw: string;
  country: string;
}

export interface EditDial extends DialResult {
  /** The lead dials its work number although it has a mobile. */
  dialWork: boolean;
  /** A different mobile was given (not the same one written another way). */
  mobileChanged: boolean;
  /** The work number was given, taken away or changed (not just written another way). */
  workChanged: boolean;
}

/**
 * The number a lead dials after its mobile or work number was edited: by hand in Edit, or by an import or the sheet.
 *  - A new mobile is dialed, even when the lead was on its work number: that number was never called.
 *  - A Wrong Number lead whose mobile stayed the same and that got a new work number is switched to the work number.
 *  - Otherwise the lead keeps its choice of the work number while it has a mobile and a work number.
 * @param blocked numbers on the do-not-call list: a Wrong Number lead is not switched to one of them.
 */
export function dialAfterEdit(
  lead: { mobileRaw: string; workRaw: string; country: string; number: string; status?: string; dialWork?: boolean },
  edit: NumbersEdit,
  defaultCountry?: unknown,
  blocked?: (number: string) => boolean,
): EditDial {
  const cleaned = (raw: string, country: string) => (/\d/.test(raw) ? cleanNumber(raw, country, defaultCountry).number : '');
  const differs = (a: string, b: string) => a !== b && !(a && b && sameNumber(a, b));
  const newMobile = cleaned(edit.mobileRaw, edit.country);
  const mobileChanged = !!newMobile && differs(newMobile, cleaned(lead.mobileRaw, lead.country));
  const workChanged = differs(cleaned(edit.workRaw, edit.country), cleaned(lead.workRaw, lead.country));
  let viaWork = !!lead.dialWork && !mobileChanged;
  let dial = cleanDial(edit.mobileRaw, edit.workRaw, edit.country, defaultCountry, viaWork);
  if (lead.status === 'Wrong Number' && !mobileChanged && workChanged && dial.source !== 'work' && sameNumber(dial.number, lead.number)) {
    // The mobile was the wrong one and a work number was given: that is the number to try now.
    const work = cleanDial(edit.mobileRaw, edit.workRaw, edit.country, defaultCountry, true);
    if (work.source === 'work' && work.number && !sameNumber(work.number, lead.number) && !blocked?.(work.number)) {
      dial = work;
      viaWork = true;
    }
  }
  return { ...dial, dialWork: viaWork && dial.source === 'work' && /\d/.test(edit.mobileRaw), mobileChanged, workChanged };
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
