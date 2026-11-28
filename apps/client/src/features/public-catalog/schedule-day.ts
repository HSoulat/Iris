/**
 * Pure helpers for the schedule's selected day (feature 010, FR-004, FR-005). The day is a
 * studio-local `YYYY-MM-DD` kept in the page address next to the week's Monday. Calendar
 * arithmetic goes through the api-client period helpers, so daylight-saving changes never
 * move a weekday.
 */
import { shiftDate, startOfStudioDay } from '@iris/api-client';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `date` is a real calendar date inside the week starting on `monday`. */
function inWeek(date: string, monday: string): boolean {
  // ISO dates compare chronologically as strings; shiftDate throws on impossible dates.
  try {
    return (
      ISO_DATE.test(date) &&
      shiftDate(date, 0) === date &&
      date >= monday &&
      date <= shiftDate(monday, 6)
    );
  } catch {
    return false;
  }
}

/** Today when it falls in the shown week, otherwise that week's Monday. */
export function defaultDay(monday: string, today: string): string {
  return inWeek(today, monday) ? today : monday;
}

/** The `day` parameter if it is a date of the shown week, otherwise `defaultDay`. */
export function resolveDay(day: string | undefined, monday: string, today: string): string {
  return day !== undefined && inWeek(day, monday) ? day : defaultDay(monday, today);
}

/**
 * Move to the previous or next week on the same weekday (research R2 calls this
 * `shiftDate(day, ±7)`; this is that call under the name the tasks use).
 */
export function shiftWeekKeepingWeekday(day: string, days: 7 | -7): string {
  return shiftDate(day, days);
}

/** The classes that start on the studio-local `day`, in their original order. */
export function classesOnDay<T extends { startsAt: string }>(
  items: readonly T[],
  day: string,
  timeZone: string,
): T[] {
  const from = startOfStudioDay(day, timeZone).getTime();
  const to = startOfStudioDay(shiftDate(day, 1), timeZone).getTime();
  return items.filter((item) => {
    const start = new Date(item.startsAt).getTime();
    return start >= from && start < to;
  });
}

/**
 * The day to show after a week change (T141): `day` when it has classes, else the next day of
 * `days` with classes, else the earliest such day, else `day` (an empty week stays as it is).
 */
export function landingDay(
  day: string,
  days: readonly string[],
  withClasses: ReadonlySet<string>,
): string {
  if (withClasses.has(day)) return day;
  return (
    days.find((d) => d > day && withClasses.has(d)) ?? days.find((d) => withClasses.has(d)) ?? day
  );
}
