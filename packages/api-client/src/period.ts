/**
 * Studio-local reporting periods (FR-026, FR-068): ISO calendar dates in the studio time zone,
 * both inclusive. Each transaction is placed by its own recorded local date, so a later
 * time-zone change never moves past entries. The server applies the same limits (422).
 */

export interface StudioPeriod {
  fromDate: string;
  toDate: string;
}

export type PeriodKind = 'week' | 'month' | 'custom';

export const MAX_PERIOD_DAYS = 366;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/** Today's (or any instant's) calendar date in the studio time zone, as YYYY-MM-DD. */
export function studioLocalDate(instant: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// Calendar arithmetic on plain dates uses UTC midnight, which has no DST.
function parse(date: string): Date {
  const match = ISO_DATE.exec(date);
  if (!match) throw new RangeError(`Not an ISO date: ${date}`);
  const value = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (value.toISOString().slice(0, 10) !== date) throw new RangeError(`Not a calendar date: ${date}`);
  return value;
}

function format(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function studioPeriod(
  kind: PeriodKind,
  today: Date,
  timeZone: string,
  custom?: StudioPeriod,
): StudioPeriod {
  if (kind === 'custom') {
    if (!custom) throw new RangeError('A custom period needs fromDate and toDate');
    const from = parse(custom.fromDate);
    const to = parse(custom.toDate);
    const days = (to.getTime() - from.getTime()) / DAY_MS + 1;
    if (days < 1) throw new RangeError('fromDate must not be after toDate');
    if (days > MAX_PERIOD_DAYS) throw new RangeError(`A period covers at most ${MAX_PERIOD_DAYS} days`);
    return { fromDate: custom.fromDate, toDate: custom.toDate };
  }
  const local = parse(studioLocalDate(today, timeZone));
  if (kind === 'week') {
    // getUTCDay: Sunday 0 … Saturday 6; weeks run Monday to Sunday.
    const monday = addDays(local, -((local.getUTCDay() + 6) % 7));
    return { fromDate: format(monday), toDate: format(addDays(monday, 6)) };
  }
  const first = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1));
  const last = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0));
  return { fromDate: format(first), toDate: format(last) };
}

/** Shift an ISO calendar date by whole days (negative to go back). */
export function shiftDate(date: string, days: number): string {
  return format(addDays(parse(date), days));
}

/** The zone's offset (local wall-clock reading minus the instant) at `instant`, in ms. */
const ZONE_FORMATS = new Map<string, Intl.DateTimeFormat>();

// Building a formatter is far slower than using one; Planning converts hundreds of slots.
function zoneFormat(timeZone: string): Intl.DateTimeFormat {
  let format = ZONE_FORMATS.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    ZONE_FORMATS.set(timeZone, format);
  }
  return format;
}

function zoneOffsetAt(instant: number, timeZone: string): number {
  const p = Object.fromEntries(
    zoneFormat(timeZone)
      .formatToParts(new Date(instant))
      .map((part) => [part.type, part.value]),
  );
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return wall - instant;
}

/** The instant at which `date` begins in `timeZone` (midnight local, DST-aware). */
export function startOfStudioDay(date: string, timeZone: string): Date {
  const midnightUtc = parse(date).getTime();
  // Two passes settle the offset even when midnight is near a DST change.
  let guess = midnightUtc - zoneOffsetAt(midnightUtc, timeZone);
  guess = midnightUtc - zoneOffsetAt(guess, timeZone);
  return new Date(guess);
}

const WALL_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MINUTE_MS = 60_000;

/**
 * Convert a studio wall-clock date and time ("2026-10-14", "18:00") to an instant.
 *
 * A time skipped by the spring-forward change returns `{ error: 'nonexistent' }`. A time
 * repeated by the autumn change resolves to its first occurrence (summer time), matching
 * the server's `fold=0`. Malformed input throws a `RangeError`.
 */
export function studioWallTimeToInstant(
  date: string,
  time: string,
  timeZone: string,
): { instant: Date } | { error: 'nonexistent' } {
  const match = WALL_TIME.exec(time);
  if (!match) throw new RangeError(`Not a 24-hour time: ${time}`);
  const wall = parse(date).getTime() + (Number(match[1]) * 60 + Number(match[2])) * MINUTE_MS;
  // Candidate instants for the wall time under each offset seen around it; keep those
  // that read back as the same wall time, earliest first (the first occurrence).
  const offsets = new Set([
    zoneOffsetAt(wall - DAY_MS, timeZone),
    zoneOffsetAt(wall + DAY_MS, timeZone),
  ]);
  const matches = [...offsets]
    .map((offset) => wall - offset)
    .filter((instant) => instant + zoneOffsetAt(instant, timeZone) === wall)
    .sort((a, b) => a - b);
  return matches.length > 0 ? { instant: new Date(matches[0]) } : { error: 'nonexistent' };
}

/** The studio wall-clock date and time ("YYYY-MM-DD", "HH:MM") of an instant. */
export function instantToStudioWallTime(
  instant: Date | string,
  timeZone: string,
): { date: string; time: string } {
  const at = new Date(instant).getTime();
  const wall = new Date(at + zoneOffsetAt(at, timeZone));
  return { date: format(wall), time: wall.toISOString().slice(11, 16) };
}
