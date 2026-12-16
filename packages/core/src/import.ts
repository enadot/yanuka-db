/**
 * CSV import: header auto-detection and row → ContactInput conversion.
 *
 * Pure logic, no I/O — the desktop screen feeds it a parsed file and a
 * (possibly user-corrected) column mapping, and imports the results through
 * `ContactsRepository.createContact` like any other create. That boundary is
 * what makes the whole flow testable here and identical against the in-memory
 * repository and SQLite.
 *
 * The product priority "מידע לא הולך לאיבוד" decides every ambiguity:
 * - only a missing name fails a row, because nothing can be stored without it;
 * - a phone is stored exactly as written (the schema is permissive by design);
 * - a malformed email is demoted to a notes line rather than failing the row;
 * - unmapped ambiguity is the user's call in the mapping UI, not silent.
 */

import type { ContactInput } from '@yanuka/validation';
import { ContactInputSchema } from '@yanuka/validation';
import { collapseWhitespace } from '@yanuka/utils';

/** What a CSV column can be imported as. */
export const IMPORT_TARGETS = [
  'ignore',
  'displayName',
  'firstName',
  'lastName',
  'prefix',
  'phone',
  'email',
  'city',
  'country',
  'address',
  'profession',
  'role',
  'organization',
  'notes',
  'reasonForSaving',
  'source',
  'introducedBy',
] as const;
export type ImportTarget = (typeof IMPORT_TARGETS)[number];

export const IMPORT_TARGET_LABELS: Record<ImportTarget, string> = {
  ignore: 'התעלם',
  displayName: 'שם מלא',
  firstName: 'שם פרטי',
  lastName: 'שם משפחה',
  prefix: 'תואר (לפני השם)',
  phone: 'טלפון',
  email: 'אימייל',
  city: 'עיר',
  country: 'ארץ / מדינה',
  address: 'כתובת',
  profession: 'מקצוע',
  role: 'תפקיד',
  organization: 'ארגון / מוסד',
  notes: 'הערות',
  reasonForSaving: 'נשמר בגלל',
  source: 'מקור',
  introducedBy: 'הכיר בינינו',
};

/**
 * Keyword table for header auto-detection, most specific first.
 *
 * Covers the headers Google Contacts, Outlook (English and Hebrew) and
 * hand-made Hebrew Excel sheets actually produce. Matching is
 * case-insensitive substring — "Phone 1 - Value" and "Mobile Phone" both hit
 * `phone`. Detection is a convenience: whatever it gets wrong, the user
 * corrects in the mapping UI before anything is written.
 */
const EXACT_HEADERS: Array<[ImportTarget, string[]]> = [
  ['displayName', ['name', 'full name', 'display name', 'שם', 'שם מלא', 'שם תצוגה']],
];

const HEADER_KEYWORDS: Array<[ImportTarget, string[]]> = [
  ['prefix', ['name prefix', 'קידומת', 'תואר']],
  ['firstName', ['first name', 'given name', 'שם פרטי']],
  ['lastName', ['last name', 'family name', 'surname', 'שם משפחה']],
  ['email', ['e-mail', 'email', 'אימייל', 'דוא"ל', 'דואל', 'מייל']],
  ['phone', ['phone', 'mobile', 'טלפון', 'נייד', 'פלאפון', 'סלולרי', 'פקס']],
  ['city', ['city', 'עיר', 'ישוב', 'יישוב']],
  ['country', ['country', 'ארץ', 'מדינה']],
  ['address', ['address', 'street', 'כתובת', 'רחוב']],
  ['profession', ['profession', 'occupation', 'מקצוע', 'עיסוק', 'תחום', 'אפיון']],
  ['role', ['job title', 'תפקיד']],
  ['organization', ['organization', 'company', 'ארגון', 'מוסד', 'חברה', 'ישיבה', 'קהילה']],
  ['reasonForSaving', ['reason', 'סיבה', 'נשמר בגלל']],
  ['notes', ['notes', 'note', 'comments', 'הערות', 'הערה', 'אמצעי קשר']],
  ['source', ['source', 'מקור']],
  ['introducedBy', ['introduced', 'referred', 'ממליץ', 'המליץ', 'הכיר']],
];

/**
 * Suggest a target for every header. Unrecognized headers map to `ignore`.
 *
 * Exact names are tried before keywords so Google's "Name Prefix" and
 * "Organization 1 - Name" do not land on `displayName` via the substring
 * "name". Google's "… - Type" columns describe the value beside them
 * ("Mobile", "Home") and are never data, so they are ignored outright.
 */
export function suggestMapping(headers: string[]): ImportTarget[] {
  return headers.map((header) => {
    const normalized = header.trim().toLowerCase();
    if (normalized === '' || normalized === 'type' || normalized.includes(' - type')) {
      return 'ignore';
    }
    for (const [target, names] of EXACT_HEADERS) {
      if (names.includes(normalized)) {
        return target;
      }
    }
    for (const [target, keywords] of HEADER_KEYWORDS) {
      if (keywords.some((keyword) => normalized.includes(keyword))) {
        return target;
      }
    }
    return 'ignore';
  });
}

export interface ImportRowResult {
  /** 1-based data row number, as a person counting rows in Excel would. */
  row: number;
  input: ContactInput | null;
  /** Human-readable reason when `input` is null. */
  error: string | null;
}

/**
 * Values that old spreadsheets use to say "empty" — a drop-down's default,
 * not information. Treated as a blank cell so `לא ידוע` never becomes a role.
 */
const PLACEHOLDER_VALUES = new Set(['לא ידוע', 'לא הוגדר', 'לא הוגדרה', 'לא ידועה', '-', '?']);

/** Hebrew country names (and common spellings) to ISO codes. */
const COUNTRY_ALIASES: Record<string, string> = {
  ישראל: 'IL',
  'ארץ ישראל': 'IL',
  'ארה"ב': 'US',
  'ארה״ב': 'US',
  אמריקה: 'US',
  'ארצות הברית': 'US',
  צרפת: 'FR',
  בלגיה: 'BE',
  אנגליה: 'GB',
  בריטניה: 'GB',
  קנדה: 'CA',
  אוסטרליה: 'AU',
  ארגנטינה: 'AR',
  רוסיה: 'RU',
  אוקראינה: 'UA',
  שווייץ: 'CH',
  שוויץ: 'CH',
  'דרום אפריקה': 'ZA',
  ברזיל: 'BR',
  מקסיקו: 'MX',
  איטליה: 'IT',
  גרמניה: 'DE',
  הולנד: 'NL',
  אוסטריה: 'AT',
  ספרד: 'ES',
  הונגריה: 'HU',
  פנמה: 'PA',
  אורוגוואי: 'UY',
  "צ'ילה": 'CL',
  צילה: 'CL',
  שוודיה: 'SE',
  פולין: 'PL',
  ונצואלה: 'VE',
  וונצואלה: 'VE',
  טורקיה: 'TR',
  תאילנד: 'TH',
  סוריה: 'SY',
  יוון: 'GR',
  מלזיה: 'MY',
  "ג'ורג'יה": 'GE',
  גאורגיה: 'GE',
  תוניסיה: 'TN',
  מרוקו: 'MA',
  קולומביה: 'CO',
  פרו: 'PE',
  הודו: 'IN',
};

/**
 * Cities, states and neighborhoods that old sheets wrote in a "country"
 * column. The country is inferred and the place is kept as the city.
 */
const PLACE_COUNTRIES: Record<string, string> = {
  'ניו יורק': 'US',
  ברוקלין: 'US',
  פלטבוש: 'US',
  מיאמי: 'US',
  לייקווד: 'US',
  ליקווד: 'US',
  "לוס אנג'לס": 'US',
  "ניו ג'רסי": 'US',
  "ניו ג'רזי": 'US',
  טקסס: 'US',
  שיקגו: 'US',
  בולטימור: 'US',
  מונסי: 'US',
  לונדון: 'GB',
  "מנצ'סטר": 'GB',
  פריז: 'FR',
  ליון: 'FR',
  מרסיי: 'FR',
  רומא: 'IT',
  מילאנו: 'IT',
  מוסקבה: 'RU',
  אומן: 'UA',
  טורונטו: 'CA',
  מונטריאול: 'CA',
  ווינא: 'AT',
  וינה: 'AT',
  "ג'רבה": 'TN',
  אנטוורפן: 'BE',
  ציריך: 'CH',
  "ז'נבה": 'CH',
  'בואנוס איירס': 'AR',
};

/**
 * Resolve a free-text "country" cell: a known country gives its code; a known
 * foreign place gives its country and stays as the city; anything else (an
 * Israeli town, a typo) is returned as unresolved so the caller keeps it.
 */
export function resolveCountry(value: string): { country: string | null; place: string | null } {
  const clean = value.replace(/\s+/g, ' ').trim();
  const code = COUNTRY_ALIASES[clean];
  if (code) return { country: code, place: null };
  const placeCountry = PLACE_COUNTRIES[clean];
  if (placeCountry) return { country: placeCountry, place: clean };
  if (/^[A-Za-z]{2}$/.test(clean)) return { country: clean.toUpperCase(), place: null };
  return { country: null, place: clean };
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Convert one CSV row into a validated ContactInput.
 *
 * `fallbackSource` fills the `source` field when the file has no mapped source
 * column — the screen passes the file name, so every imported contact records
 * where it came from.
 */
export function buildContactInput(
  cells: string[],
  mapping: ImportTarget[],
  fallbackSource?: string,
): { input: ContactInput | null; error: string | null } {
  const single: Partial<Record<ImportTarget, string>> = {};
  const phones: string[] = [];
  const emails: string[] = [];
  const noteLines: string[] = [];
  // Places found in a "country" column; they fill the city once the whole
  // row is read, so a real city column always wins.
  const places: string[] = [];

  mapping.forEach((target, index) => {
    const value = collapseWhitespace(cells[index] ?? '');
    if (value === '' || target === 'ignore' || PLACEHOLDER_VALUES.has(value)) {
      return;
    }
    if (target === 'phone') {
      phones.push(value);
    } else if (target === 'email') {
      if (EMAIL_SHAPE.test(value)) {
        emails.push(value);
      } else {
        noteLines.push(`אימייל (כפי שנכתב): ${value}`);
      }
    } else if (target === 'notes') {
      noteLines.push(value);
    } else if (target === 'country') {
      const resolved = resolveCountry(value);
      if (resolved.country && single.country === undefined) {
        single.country = resolved.country;
      }
      if (resolved.place) {
        places.push(resolved.place);
      }
    } else if (target === 'organization') {
      noteLines.push(`ארגון: ${value}`);
    } else if (single[target] === undefined) {
      single[target] = value;
    } else {
      // Two columns mapped to one scalar field: keep the first, save the rest.
      noteLines.push(`${IMPORT_TARGET_LABELS[target]}: ${value}`);
    }
  });

  for (const place of places) {
    if (single.city === undefined) {
      single.city = place;
    } else if (place !== single.city) {
      noteLines.push(`ארץ מגורים (כפי שנכתב): ${place}`);
    }
  }

  // A row with a number or an email but no name is still someone: "the
  // scribe whose number is 058…" is exactly the record this archive keeps.
  // It gets a placeholder name that says what is known, and nothing is
  // dropped. Only a row with nothing at all is skipped.
  const named = collapseWhitespace(
    single.displayName ??
      [single.prefix, single.firstName, single.lastName].filter(Boolean).join(' '),
  );
  const hint = single.profession ?? single.role ?? single.city ?? phones[0] ?? emails[0];
  const displayName =
    named !== '' ? named : hint ? `ללא שם · ${hint}` : noteLines.length > 0 ? 'ללא שם' : '';
  if (displayName === '') {
    return { input: null, error: 'שורה ריקה — אין בה שם, טלפון או פרט אחר' };
  }

  const candidate = {
    displayName,
    firstName: single.firstName ?? null,
    lastName: single.lastName ?? null,
    prefix: single.prefix ?? null,
    city: single.city ?? null,
    country: single.country ?? null,
    address: single.address ?? null,
    profession: single.profession ?? null,
    role: single.role ?? null,
    notes: noteLines.length > 0 ? noteLines.join('\n') : null,
    reasonForSaving: single.reasonForSaving ?? null,
    source: single.source ?? fallbackSource ?? null,
    introducedBy: single.introducedBy ?? null,
    phones: phones.map((raw, index) => ({ raw, isPrimary: index === 0 })),
    emails: emails.map((address, index) => ({ address, isPrimary: index === 0 })),
  };

  const parsed = ContactInputSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { input: null, error: `${first?.path.join('.')}: ${first?.message}` };
  }
  return { input: parsed.data, error: null };
}

/** Convert every row, keeping failures alongside successes for the summary. */
export function buildImportPlan(
  rows: string[][],
  mapping: ImportTarget[],
  fallbackSource?: string,
): ImportRowResult[] {
  return rows.map((cells, index) => {
    const { input, error } = buildContactInput(cells, mapping, fallbackSource);
    return { row: index + 1, input, error };
  });
}
