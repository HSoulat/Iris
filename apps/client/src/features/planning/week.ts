/**
 * The Planning week (feature 004, US2; contracts/ui-contract.md "Week view"): seven
 * Monday-first studio days, wall-clock 15-minute slots from 06:00 to 23:00, and the placement
 * of classes into at most three side-by-side lanes. Everything is in studio wall time, so a
 * DST day still has 68 slots and no repeated or missing one.
 */
import { instantToStudioWallTime, shiftDate, startOfStudioDay, type AdminClass } from '@iris/api-client';

import { mondayOf } from './date-time';

export const FIRST_HOUR = 6;
export const LAST_HOUR = 23;
export const SLOT_MINUTES = 15;
export const MAX_LANES = 3;

/** The seven days of the week holding `date`, and its instant window `[from, to)`. */
export function visibleWeek(date: string, timeZone: string): { days: string[]; from: string; to: string } {
  const monday = mondayOf(date);
  return {
    days: Array.from({ length: 7 }, (_, index) => shiftDate(monday, index)),
    from: startOfStudioDay(monday, timeZone).toISOString(),
    to: startOfStudioDay(shiftDate(monday, 7), timeZone).toISOString(),
  };
}

const pad = (value: number) => String(value).padStart(2, '0');

/** "06:00", "06:15" … "22:45": 68 slots, the same on every day. */
export function daySlots(): string[] {
  const slots: string[] = [];
  for (let minutes = FIRST_HOUR * 60; minutes < LAST_HOUR * 60; minutes += SLOT_MINUTES) {
    slots.push(`${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`);
  }
  return slots;
}

/** Minutes since local midnight of a wall-clock "HH:MM". */
export function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

export interface PlacedClass {
  item: AdminClass;
  /** 0 … MAX_LANES - 1. */
  lane: number;
  /** How many lanes the overlapping group uses, for the block width. */
  lanes: number;
  /** Wall-clock minutes from local midnight, clamped to the visible hours. */
  start: number;
  end: number;
}

export interface DayPlacement {
  placed: PlacedClass[];
  /** Classes beyond the third lane, shown as "+N" (opens the day in the list). */
  overflow: AdminClass[];
  /** Starting before 06:00 or from 23:00, shown as edge markers. */
  before: AdminClass[];
  after: AdminClass[];
}

/** The studio date and wall-clock minutes of a class's start and end. */
function wallSpan(item: AdminClass, timeZone: string) {
  const start = instantToStudioWallTime(item.startsAt, timeZone);
  const end = instantToStudioWallTime(item.endsAt, timeZone);
  const endMinutes = end.date === start.date ? minutesOf(end.time) : 24 * 60;
  return { date: start.date, start: minutesOf(start.time), end: endMinutes };
}

/** Wall-clock minutes from local midnight at which a class starts. */
export function wallStartMinutes(item: AdminClass, timeZone: string): number {
  return minutesOf(instantToStudioWallTime(item.startsAt, timeZone).time);
}

/** The classes of one studio day. */
export function classesOn(day: string, classes: AdminClass[], timeZone: string): AdminClass[] {
  return classes.filter((item) => instantToStudioWallTime(item.startsAt, timeZone).date === day);
}

/**
 * Place a day's classes: overlapping classes share up to three lanes; a fourth goes to
 * `overflow`. Classes outside 06:00–23:00 go to the edge buckets.
 */
export function placeClasses(day: string, classes: AdminClass[], timeZone: string): DayPlacement {
  const result: DayPlacement = { placed: [], overflow: [], before: [], after: [] };
  const visible: Array<{ item: AdminClass; start: number; end: number }> = [];
  for (const item of classes) {
    const span = wallSpan(item, timeZone);
    if (span.date !== day) continue;
    if (span.start < FIRST_HOUR * 60) result.before.push(item);
    else if (span.start >= LAST_HOUR * 60) result.after.push(item);
    else visible.push({ item, start: span.start, end: Math.min(Math.max(span.end, span.start + SLOT_MINUTES), LAST_HOUR * 60) });
  }
  visible.sort((a, b) => a.start - b.start || a.end - b.end || a.item.id.localeCompare(b.item.id));

  // Groups of transitively overlapping classes share one lane count.
  let group: PlacedClass[] = [];
  let groupEnd = -1;
  let laneEnds: number[] = [];
  const closeGroup = () => {
    const used = Math.max(1, ...group.map((placed) => placed.lane + 1));
    for (const placed of group) placed.lanes = used;
    result.placed.push(...group);
    group = [];
    laneEnds = [];
  };
  for (const entry of visible) {
    if (entry.start >= groupEnd && group.length > 0) closeGroup();
    const lane = laneEnds.findIndex((end) => end <= entry.start);
    const chosen = lane === -1 ? laneEnds.length : lane;
    if (chosen >= MAX_LANES) {
      result.overflow.push(entry.item);
    } else {
      laneEnds[chosen] = entry.end;
      group.push({ item: entry.item, lane: chosen, lanes: 1, start: entry.start, end: entry.end });
    }
    groupEnd = Math.max(groupEnd, entry.end);
  }
  if (group.length > 0) closeGroup();
  return result;
}
