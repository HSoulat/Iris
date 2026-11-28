/**
 * Number of classes a teacher gives in the current studio week (FR-039): only `scheduled`
 * classes count, and the week runs from Monday 00:00 to the next Monday 00:00, studio time.
 */
import { shiftDate, startOfStudioDay, studioPeriod } from '@iris/api-client';

/** ISO bounds of the studio week containing `now`; `to` is exclusive. */
export function studioWeekWindow(now: Date, timeZone: string): { from: string; to: string } {
  const monday = studioPeriod('week', now, timeZone).fromDate;
  return {
    from: startOfStudioDay(monday, timeZone).toISOString(),
    to: startOfStudioDay(shiftDate(monday, 7), timeZone).toISOString(),
  };
}

export function classesThisWeekByTeacher(
  items: { teacherId: string; startsAt: string; status: string }[],
  now: Date,
  timeZone: string,
): Record<string, number> {
  const { from, to } = studioWeekWindow(now, timeZone);
  const start = Date.parse(from);
  const end = Date.parse(to);
  const counts: Record<string, number> = {};
  for (const item of items) {
    const at = Date.parse(item.startsAt);
    if (item.status !== 'scheduled' || at < start || at >= end) continue;
    counts[item.teacherId] = (counts[item.teacherId] ?? 0) + 1;
  }
  return counts;
}
