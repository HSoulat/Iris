/**
 * Studio wall-clock helpers for the planning pickers (feature 004, research §1–2). Dates are
 * ISO calendar dates ("2026-10-14") and times are 24-hour "HH:MM" strings, both in the studio
 * time zone. Instants are made only when talking to the API, through `@iris/api-client`.
 */
import { shiftDate, studioLocalDate, studioWallTimeToInstant } from '@iris/api-client';

/** Minutes between time options and the step every start time snaps to. */
export const TIME_STEP_MINUTES = 5;
/** Duration presets offered before "Other" (contracts/ui-contract.md, form item 2). */
export const DURATION_PRESETS = [45, 60, 75, 90] as const;
export const MIN_DURATION = 5;
export const MAX_DURATION = 720;

const pad = (value: number) => String(value).padStart(2, '0');

/** "00:00", "00:05" … "23:55". */
export function timeOptions(step = TIME_STEP_MINUTES): string[] {
  const options: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += step) {
    options.push(`${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`);
  }
  return options;
}

/**
 * Read a typed time: "18:30", "18.30", "1830", "18h30", "18 h 30", "18h", or "9". Returns
 * "HH:MM", or null when it is not a valid time on the 5-minute grid.
 */
export function parseTypedTime(raw: string): string | null {
  const text = raw.trim().toLowerCase().replace(/\s+/g, '');
  const match = /^(\d{1,2})(?:[:.h]?(\d{2}))?h?$/.exec(text);
  if (!match) return null;
  // "1830" arrives as hours "18" and minutes "30" through the optional separator.
  const hours = Number(match[1]);
  const minutes = match[2] === undefined ? 0 : Number(match[2]);
  if (hours > 23 || minutes > 59 || minutes % TIME_STEP_MINUTES !== 0) return null;
  return `${pad(hours)}:${pad(minutes)}`;
}

/** Read a typed date "14/10/2026", "14.10.2026" or "2026-10-14"; null when not a real date. */
export function parseTypedDate(raw: string): string | null {
  const text = raw.trim();
  let year: number;
  let month: number;
  let day: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else if (dmy) {
    [day, month, year] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3])];
  } else {
    return null;
  }
  const value = new Date(Date.UTC(year, month - 1, day));
  if (value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) {
    return null;
  }
  return value.toISOString().slice(0, 10);
}

/** "14/10/2026" for the typed date field. */
export function formatTypedDate(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
}

/** ISO weekday, Monday 1 … Sunday 7, of a calendar date. */
export function isoWeekday(date: string): number {
  return ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
}

/** The Monday of the week holding `date`. */
export function mondayOf(date: string): string {
  return shiftDate(date, 1 - isoWeekday(date));
}

/**
 * The days shown for a month, Monday first: whole weeks from the Monday on or before the 1st
 * to the Sunday on or after the last day. `inMonth` is false for the padding days.
 */
export function monthGrid(year: number, month: number): Array<{ date: string; inMonth: boolean }> {
  const first = `${year}-${pad(month)}-01`;
  const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const days: Array<{ date: string; inMonth: boolean }> = [];
  for (let date = mondayOf(first); date <= shiftDate(mondayOf(last), 6); date = shiftDate(date, 1)) {
    days.push({ date, inMonth: date.slice(0, 7) === first.slice(0, 7) });
  }
  return days;
}

/** Today's date in the studio time zone. */
export function studioToday(timeZone: string, now: Date = new Date()): string {
  return studioLocalDate(now, timeZone);
}

/** Add minutes to a wall-clock time; returns the end time and how many days it moved. */
export function addMinutes(time: string, minutes: number): { time: string; dayOffset: number } {
  const [hours, mins] = time.split(':').map(Number);
  const total = hours * 60 + mins + minutes;
  const dayOffset = Math.floor(total / (24 * 60));
  const inDay = total - dayOffset * 24 * 60;
  return { time: `${pad(Math.floor(inDay / 60))}:${pad(inDay % 60)}`, dayOffset };
}

/**
 * The class instants for a studio date, start time and duration. The end is the start plus
 * the real duration, so a class across a DST change still lasts as long as chosen. Null when
 * the start does not exist that day (spring-forward gap).
 */
export function classInstants(
  date: string,
  time: string,
  durationMinutes: number,
  timeZone: string,
): { startsAt: Date; endsAt: Date } | null {
  const start = studioWallTimeToInstant(date, time, timeZone);
  if (!('instant' in start)) return null;
  return {
    startsAt: start.instant,
    endsAt: new Date(start.instant.getTime() + durationMinutes * 60_000),
  };
}
