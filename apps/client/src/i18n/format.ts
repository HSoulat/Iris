/**
 * Date, time, and money formatting for the interface language, always in the studio time zone
 * (FR-049, research §1 and §12). Raw `Intl` joins date and time with "à"/"at" and writes French
 * times as "18:30", so dates and times are assembled from `formatToParts`:
 * "lundi 14 octobre, 18 h 30" and "Monday 14 October, 6:30 pm".
 */

export type Language = 'fr' | 'en';

const LOCALES: Record<Language, string> = { fr: 'fr-FR', en: 'en-GB' };

type Instant = Date | string | number;

function toDate(value: Instant): Date {
  return value instanceof Date ? value : new Date(value);
}

function parts(
  value: Instant,
  language: Language,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
) {
  const result: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of new Intl.DateTimeFormat(LOCALES[language], {
    timeZone,
    ...options,
  }).formatToParts(toDate(value))) {
    result[part.type] = part.value;
  }
  return result;
}

/** "lundi 14 octobre" / "Monday 14 October". */
export function formatDate(value: Instant, language: Language, timeZone: string): string {
  const p = parts(value, language, timeZone, { weekday: 'long', day: 'numeric', month: 'long' });
  return `${p.weekday} ${p.day} ${p.month}`;
}

/** "mardi" / "Tuesday": the weekday in the studio time zone (series badges, feature 004). */
export function formatWeekday(value: Instant, language: Language, timeZone: string): string {
  return parts(value, language, timeZone, { weekday: 'long' }).weekday ?? '';
}

/** "lun." / "Mon": the short weekday in the studio time zone (day strip, feature 010). */
export function formatWeekdayShort(value: Instant, language: Language, timeZone: string): string {
  return parts(value, language, timeZone, { weekday: 'short' }).weekday ?? '';
}

/** "18 h 30" / "6:30 pm". */
export function formatTime(value: Instant, language: Language, timeZone: string): string {
  if (language === 'fr') {
    const p = parts(value, 'fr', timeZone, {
      hour: 'numeric',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    return `${Number(p.hour)} h ${p.minute}`;
  }
  const p = parts(value, 'en', timeZone, { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${Number(p.hour)}:${p.minute} ${(p.dayPeriod ?? '').toLowerCase()}`;
}

/** "lundi 14 octobre, 18 h 30" / "Monday 14 October, 6:30 pm". */
export function formatDateTime(value: Instant, language: Language, timeZone: string): string {
  return `${formatDate(value, language, timeZone)}, ${formatTime(value, language, timeZone)}`;
}

/** The studio time zone's name at that instant, e.g. "Central European Time". */
export function formatTimeZoneName(value: Instant, language: Language, timeZone: string): string {
  return parts(value, language, timeZone, { timeZoneName: 'longGeneric' }).timeZoneName ?? timeZone;
}

/** "15,00 €" / "€15.00" from an amount in minor units. Spaces become no-break spaces. */
export function formatMoney(minor: number, currency: string, language: Language): string {
  const format = new Intl.NumberFormat(LOCALES[language], { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format
    .format(minor / 10 ** digits)
    .replace(/[\u202f\u00a0 ]/g, '\u00a0')
    .replace('\u2212', '-');
}

/** "mar. 14 oct." / "Tue 14 Oct" (Planning day headers and list rows, feature 004). */
export function formatShortDate(value: Instant, language: Language, timeZone: string): string {
  const p = parts(value, language, timeZone, { weekday: 'short', day: 'numeric', month: 'short' });
  return `${p.weekday} ${p.day} ${p.month}`;
}

/**
 * A week's range from two studio calendar dates (inclusive): "13 – 19 oct. 2026" /
 * "13–19 Oct 2026", with the month (and year) repeated only when they differ:
 * "27 oct. – 2 nov. 2026", "28 déc. 2026 – 3 janv. 2027".
 */
export function formatWeekRange(firstDate: string, lastDate: string, language: Language): string {
  // Calendar dates carry no zone: read them at UTC noon so no offset can move the day.
  const day = (date: string) =>
    parts(`${date}T12:00:00Z`, language, 'UTC', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  const a = day(firstDate);
  const b = day(lastDate);
  const dash = language === 'fr' ? ' – ' : '–';
  if (a.year !== b.year) return `${a.day} ${a.month} ${a.year} – ${b.day} ${b.month} ${b.year}`;
  if (a.month !== b.month) return `${a.day} ${a.month} – ${b.day} ${b.month} ${b.year}`;
  return `${a.day}${dash}${b.day} ${b.month} ${b.year}`;
}

/** "45 min", "1 h", "1 h 15" / "1 h 15 min" for a class length in minutes. */
export function formatDuration(minutes: number, language: Language): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  if (rest === 0) return `${hours} h`;
  return language === 'fr'
    ? `${hours} h ${String(rest).padStart(2, '0')}`
    : `${hours} h ${rest} min`;
}

/** "72 %" / "72%" for a 0–1 ratio. */
export function formatPercent(ratio: number, language: Language): string {
  return new Intl.NumberFormat(LOCALES[language], { style: 'percent', maximumFractionDigits: 0 })
    .format(ratio)
    .replace(/[\u202f\u00a0 ]/g, '\u00a0');
}

/** "1 mars" / "1 March": a day and month without weekday or year (voucher validity, feature 007). */
export function formatDayMonth(value: Instant, language: Language, timeZone: string): string {
  const p = parts(value, language, timeZone, { day: 'numeric', month: 'long' });
  return `${p.day} ${p.month}`;
}

/** "1 décembre 2026" / "1 December 2026": a calendar date with its year (pass expiry). */
export function formatDayMonthYear(value: Instant, language: Language, timeZone: string): string {
  const p = parts(value, language, timeZone, { day: 'numeric', month: 'long', year: 'numeric' });
  return `${p.day} ${p.month} ${p.year}`;
}

/** "1": the day of the month alone, for the start of a range inside one month. */
export function formatDayOfMonth(value: Instant, language: Language, timeZone: string): string {
  return parts(value, language, timeZone, { day: 'numeric' }).day ?? '';
}
