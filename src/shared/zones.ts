import { COUNTRIES, normKey } from './countries';

/** The main time zone of each country, by ISO code. For a country with several zones it is the one most people live in. */
const ZONES: Record<string, string> = {
  AF: 'Asia/Kabul', AL: 'Europe/Tirane', DZ: 'Africa/Algiers', AD: 'Europe/Andorra', AO: 'Africa/Luanda', AR: 'America/Argentina/Buenos_Aires',
  AM: 'Asia/Yerevan', AU: 'Australia/Sydney', AT: 'Europe/Vienna', AZ: 'Asia/Baku', BH: 'Asia/Bahrain', BD: 'Asia/Dhaka', BY: 'Europe/Minsk',
  BE: 'Europe/Brussels', BZ: 'America/Belize', BJ: 'Africa/Porto-Novo', BT: 'Asia/Thimphu', BO: 'America/La_Paz', BA: 'Europe/Sarajevo',
  BW: 'Africa/Gaborone', BR: 'America/Sao_Paulo', BN: 'Asia/Brunei', BG: 'Europe/Sofia', BF: 'Africa/Ouagadougou', BI: 'Africa/Bujumbura',
  KH: 'Asia/Phnom_Penh', CM: 'Africa/Douala', CA: 'America/Toronto', CV: 'Atlantic/Cape_Verde', CF: 'Africa/Bangui', TD: 'Africa/Ndjamena',
  CL: 'America/Santiago', CN: 'Asia/Shanghai', CO: 'America/Bogota', KM: 'Indian/Comoro', CG: 'Africa/Brazzaville', CD: 'Africa/Kinshasa',
  CR: 'America/Costa_Rica', CI: 'Africa/Abidjan', HR: 'Europe/Zagreb', CU: 'America/Havana', CY: 'Asia/Nicosia', CZ: 'Europe/Prague',
  DK: 'Europe/Copenhagen', DJ: 'Africa/Djibouti', DO: 'America/Santo_Domingo', EC: 'America/Guayaquil', EG: 'Africa/Cairo', SV: 'America/El_Salvador',
  GQ: 'Africa/Malabo', ER: 'Africa/Asmara', EE: 'Europe/Tallinn', SZ: 'Africa/Mbabane', ET: 'Africa/Addis_Ababa', FJ: 'Pacific/Fiji',
  FI: 'Europe/Helsinki', FR: 'Europe/Paris', GA: 'Africa/Libreville', GM: 'Africa/Banjul', GE: 'Asia/Tbilisi', DE: 'Europe/Berlin', GH: 'Africa/Accra',
  GI: 'Europe/Gibraltar', GR: 'Europe/Athens', GL: 'America/Godthab', GT: 'America/Guatemala', GN: 'Africa/Conakry', GY: 'America/Guyana',
  HT: 'America/Port-au-Prince', HN: 'America/Tegucigalpa', HK: 'Asia/Hong_Kong', HU: 'Europe/Budapest', IS: 'Atlantic/Reykjavik', IN: 'Asia/Kolkata',
  ID: 'Asia/Jakarta', IR: 'Asia/Tehran', IQ: 'Asia/Baghdad', IE: 'Europe/Dublin', IL: 'Asia/Jerusalem', IT: 'Europe/Rome', JM: 'America/Jamaica',
  JP: 'Asia/Tokyo', JO: 'Asia/Amman', KZ: 'Asia/Almaty', KE: 'Africa/Nairobi', XK: 'Europe/Belgrade', KW: 'Asia/Kuwait', KG: 'Asia/Bishkek',
  LA: 'Asia/Vientiane', LV: 'Europe/Riga', LB: 'Asia/Beirut', LS: 'Africa/Maseru', LR: 'Africa/Monrovia', LY: 'Africa/Tripoli', LI: 'Europe/Vaduz',
  LT: 'Europe/Vilnius', LU: 'Europe/Luxembourg', MO: 'Asia/Macau', MG: 'Indian/Antananarivo', MW: 'Africa/Blantyre', MY: 'Asia/Kuala_Lumpur',
  MV: 'Indian/Maldives', ML: 'Africa/Bamako', MT: 'Europe/Malta', MR: 'Africa/Nouakchott', MU: 'Indian/Mauritius', MX: 'America/Mexico_City',
  MD: 'Europe/Chisinau', MC: 'Europe/Monaco', MN: 'Asia/Ulaanbaatar', ME: 'Europe/Podgorica', MA: 'Africa/Casablanca', MZ: 'Africa/Maputo',
  MM: 'Asia/Rangoon', NA: 'Africa/Windhoek', NP: 'Asia/Kathmandu', NL: 'Europe/Amsterdam', NZ: 'Pacific/Auckland', NI: 'America/Managua',
  NE: 'Africa/Niamey', NG: 'Africa/Lagos', KP: 'Asia/Pyongyang', MK: 'Europe/Skopje', NO: 'Europe/Oslo', OM: 'Asia/Muscat', PK: 'Asia/Karachi',
  PS: 'Asia/Gaza', PA: 'America/Panama', PG: 'Pacific/Port_Moresby', PY: 'America/Asuncion', PE: 'America/Lima', PH: 'Asia/Manila', PL: 'Europe/Warsaw',
  PT: 'Europe/Lisbon', PR: 'America/Puerto_Rico', QA: 'Asia/Qatar', RO: 'Europe/Bucharest', RU: 'Europe/Moscow', RW: 'Africa/Kigali',
  SM: 'Europe/San_Marino', SA: 'Asia/Riyadh', SN: 'Africa/Dakar', RS: 'Europe/Belgrade', SC: 'Indian/Mahe', SL: 'Africa/Freetown', SG: 'Asia/Singapore',
  SK: 'Europe/Bratislava', SI: 'Europe/Ljubljana', SO: 'Africa/Mogadishu', ZA: 'Africa/Johannesburg', KR: 'Asia/Seoul', SS: 'Africa/Juba',
  ES: 'Europe/Madrid', LK: 'Asia/Colombo', SD: 'Africa/Khartoum', SR: 'America/Paramaribo', SE: 'Europe/Stockholm', CH: 'Europe/Zurich',
  SY: 'Asia/Damascus', TW: 'Asia/Taipei', TJ: 'Asia/Dushanbe', TZ: 'Africa/Dar_es_Salaam', TH: 'Asia/Bangkok', TG: 'Africa/Lome',
  TT: 'America/Port_of_Spain', TN: 'Africa/Tunis', TR: 'Europe/Istanbul', TM: 'Asia/Ashgabat', UG: 'Africa/Kampala', UA: 'Europe/Kiev',
  AE: 'Asia/Dubai', GB: 'Europe/London', US: 'America/New_York', UY: 'America/Montevideo', UZ: 'Asia/Tashkent', VE: 'America/Caracas',
  VN: 'Asia/Ho_Chi_Minh', YE: 'Asia/Aden', ZM: 'Africa/Lusaka', ZW: 'Africa/Harare',
};

/** Countries that span several time zones: the time worked out for them is the main zone's, and is shown as "about". */
const WIDE = new Set(['US', 'CA', 'RU', 'AU', 'BR', 'MX', 'ID', 'KZ', 'CD', 'MN', 'GL']);

const isoOf = (entry: string[]): string => entry[2] || (entry[1] === 'Namibia' ? 'NA' : '');
const BY_NAME = new Map<string, string>();
const BY_CODE = new Map<string, string>();
for (const c of COUNTRIES) {
  const iso = isoOf(c);
  if (!iso) continue;
  for (const n of c.slice(1)) if (!BY_NAME.has(normKey(n))) BY_NAME.set(normKey(n), iso);
  // Several countries share +1 and +7: the first in the list would be a guess, so the biggest one is named below.
  if (!BY_CODE.has(c[0])) BY_CODE.set(c[0], iso);
}
BY_NAME.set('namibia', 'NA');
BY_CODE.set('1', 'US');
BY_CODE.set('7', 'RU');

export const ZONE_CODES = Object.keys(ZONES);
export const zoneName = (iso: string): string => ZONES[iso] || '';

/** The ISO code of a lead's country: from the country cell, or else from the dialing code of its number. */
export function isoFor(country: unknown, number: unknown): { iso: string; guessed: boolean } | null {
  const byName = BY_NAME.get(normKey(country));
  if (byName) return { iso: byName, guessed: false };
  const digits = String(number ?? '').trim();
  if (!digits.startsWith('+')) return null;
  for (let len = 4; len >= 1; len--) {
    const iso = BY_CODE.get(digits.slice(1, 1 + len));
    // +1 and +7 cover several countries.
    if (iso) return { iso, guessed: len === 1 };
  }
  return null;
}

const formats = new Map<string, Intl.DateTimeFormat>();
/** Minutes a time zone is ahead of UTC at a moment. Null when the computer does not know the zone. */
export function utcOffsetMin(zone: string, now: number): number | null {
  try {
    let f = formats.get(zone);
    if (!f) formats.set(zone, (f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })));
    const p: Record<string, number> = {};
    for (const part of f.formatToParts(new Date(now))) if (part.type !== 'literal') p[part.type] = +part.value;
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute);
    return Math.round((wall - Math.floor(now / 60_000) * 60_000) / 60_000);
  } catch {
    return null;
  }
}

/**
 * How many minutes a lead is ahead of the rep, worked out from the lead's country (or the dialing code of the number).
 * `approx` is set when the country has several time zones or was guessed from a shared dialing code.
 */
export function autoOffset(country: unknown, number: unknown, now = Date.now()): { minutes: number; approx: boolean; iso: string } | null {
  const found = isoFor(country, number);
  const zone = found ? ZONES[found.iso] : '';
  if (!found || !zone) return null;
  const there = utcOffsetMin(zone, now);
  if (there == null) return null;
  const here = -new Date(now).getTimezoneOffset();
  return { minutes: there - here, approx: found.guessed || WIDE.has(found.iso), iso: found.iso };
}
