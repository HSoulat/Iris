/**
 * The scheduling form's values, validation and request (feature 004, FR-015, FR-016). Kept
 * free of React so the rules are tested directly. Every date and time is studio wall time;
 * `toClassInput` turns them into instants with the studio time zone.
 */
import { instantToStudioWallTime, shiftDate, type AdminClass, type ClassInput, type ClassSeriesInput } from '@iris/api-client';

import { classInstants, DURATION_PRESETS, isoWeekday, MAX_DURATION, MIN_DURATION, mondayOf, studioToday } from './date-time';

/** The level classes get when none is chosen ("Tous niveaux"), seeded by the studio service. */
export const ALL_LEVELS_ID = '6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0002';
export const DEFAULT_CAPACITY = 10;
/** A weekly series has 2 to 52 classes (FR-025). */
export const MIN_SERIES_COUNT = 2;
export const MAX_SERIES_COUNT = 52;

export type DurationChoice = number | 'other';

export interface ClassFormValues {
  title: string;
  titleEn: string;
  description: string;
  descriptionEn: string;
  date: string | null;
  time: string | null;
  duration: DurationChoice;
  otherMinutes: string;
  teacherId: string;
  levelId: string;
  /** Null: "Aucun lieu". */
  locationId: string | null;
  capacity: string;
  price: string;
  /** "Répéter chaque semaine" (creating only). */
  repeat: boolean;
  /** Number of classes in the series, as typed. */
  count: string;
}

/** Form fields that can carry a message; server `field` names map onto them. */
export type FormField =
  | 'title'
  | 'date'
  | 'startsAt'
  | 'duration'
  | 'count'
  | 'teacherId'
  | 'levelId'
  | 'locationId'
  | 'capacity'
  | 'priceMinor';

export const FIELD_ORDER: FormField[] = [
  'title',
  'date',
  'startsAt',
  'duration',
  'count',
  'teacherId',
  'levelId',
  'locationId',
  'capacity',
  'priceMinor',
];

/** i18n keys of the messages, by field. */
export type FormErrors = Partial<Record<FormField, string>>;

export function initialValues(teacherId: string, prefill: { date?: string; time?: string } = {}): ClassFormValues {
  return {
    title: '',
    titleEn: '',
    description: '',
    descriptionEn: '',
    date: prefill.date ?? null,
    time: prefill.time ?? null,
    duration: 60,
    otherMinutes: '',
    teacherId,
    levelId: ALL_LEVELS_ID,
    locationId: null,
    capacity: String(DEFAULT_CAPACITY),
    price: '0',
    repeat: false,
    count: '10',
  };
}

/** The chosen duration in minutes, or null when "Other" holds no valid number. */
export function durationMinutes(values: ClassFormValues): number | null {
  if (values.duration !== 'other') return values.duration;
  const text = values.otherMinutes.trim();
  if (!/^\d+$/.test(text)) return null;
  const minutes = Number(text);
  return minutes >= MIN_DURATION && minutes <= MAX_DURATION ? minutes : null;
}

/** Minor units from a typed price ("15", "15,50", "15.5"); null when not a price ≥ 0. */
export function priceMinor(text: string, fractionDigits: number): number | null {
  const normalized = text.trim().replace(',', '.');
  if (normalized === '') return 0;
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const [, decimals = ''] = normalized.split('.');
  if (decimals.length > fractionDigits) return null;
  return Math.round(Number(normalized) * 10 ** fractionDigits);
}

/** How many decimals a currency uses (EUR 2, JPY 0). */
export function currencyDigits(currency: string): number {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/**
 * Every client-side problem, as i18n keys by field. `now` decides what is in the past; the
 * server checks the same rules and its answer wins.
 */
export function validate(
  values: ClassFormValues,
  context: {
    timeZone: string;
    currency: string;
    now?: Date;
    /** When editing: an unchanged start is not re-checked against the clock. */
    keepStart?: { date: string | null; time: string | null };
  },
): FormErrors {
  const errors: FormErrors = {};
  if (!values.title.trim()) errors.title = 'planning.errors.class.title_required';
  if (!values.date) errors.date = 'planning.validation.dateRequired';
  if (!values.time) errors.startsAt = 'planning.validation.startRequired';
  const minutes = durationMinutes(values);
  if (minutes === null) errors.duration = 'planning.validation.durationInvalid';
  if (values.date && values.time) {
    const instants = classInstants(values.date, values.time, minutes ?? 0, context.timeZone);
    if (instants === null) {
      errors.startsAt = 'planning.errors.series.nonexistent_local_time';
    } else if (
      !(context.keepStart && context.keepStart.date === values.date && context.keepStart.time === values.time) &&
      instants.startsAt.getTime() <= (context.now ?? new Date()).getTime()
    ) {
      errors.startsAt = 'planning.errors.class.start_in_past';
    }
  }
  if (!/^\d+$/.test(values.capacity.trim()) || Number(values.capacity) < 1) {
    errors.capacity = 'planning.validation.capacityInvalid';
  }
  if (priceMinor(values.price, currencyDigits(context.currency)) === null) {
    errors.priceMinor = 'planning.validation.priceInvalid';
  }
  if (values.repeat && seriesCount(values) === null) errors.count = 'planning.errors.series.count_out_of_range';
  return errors;
}

/** The first field with a message, in form order (focus goes there on submit). */
export function firstInvalid(errors: FormErrors): FormField | null {
  return FIELD_ORDER.find((field) => errors[field]) ?? null;
}

/** The series length when "Répéter chaque semaine" holds a whole number from 2 to 52. */
export function seriesCount(values: ClassFormValues): number | null {
  const text = values.count.trim();
  if (!/^\d+$/.test(text)) return null;
  const count = Number(text);
  return count >= MIN_SERIES_COUNT && count <= MAX_SERIES_COUNT ? count : null;
}

/**
 * The `previewClassSeries` / `createClassSeries` body, or null while the schedule or count is
 * incomplete. The server generates the dates in the studio time zone from the first one.
 */
export function toSeriesInput(values: ClassFormValues, context: { currency: string }): ClassSeriesInput | null {
  const minutes = durationMinutes(values);
  const count = seriesCount(values);
  const price = priceMinor(values.price, currencyDigits(context.currency));
  const capacity = Number(values.capacity);
  if (!values.date || !values.time || !minutes || !count || price === null || !(capacity >= 1)) return null;
  const input: ClassSeriesInput = {
    title: values.title.trim(),
    teacherId: values.teacherId,
    levelId: values.levelId,
    locationId: values.locationId,
    capacity,
    priceMinor: price,
    firstDate: values.date,
    startTime: values.time,
    durationMinutes: minutes,
    count,
  };
  if (values.titleEn.trim()) input.titleEn = values.titleEn.trim();
  if (values.description.trim()) input.description = values.description.trim();
  if (values.descriptionEn.trim()) input.descriptionEn = values.descriptionEn.trim();
  return input;
}

/** The `createClass` body for valid values. */
export function toClassInput(values: ClassFormValues, context: { timeZone: string; currency: string }): ClassInput {
  const minutes = durationMinutes(values);
  const instants = values.date && values.time && minutes ? classInstants(values.date, values.time, minutes, context.timeZone) : null;
  const price = priceMinor(values.price, currencyDigits(context.currency));
  if (!instants || price === null) throw new RangeError('toClassInput needs validated values');
  const input: ClassInput = {
    title: values.title.trim(),
    teacherId: values.teacherId,
    levelId: values.levelId,
    startsAt: instants.startsAt.toISOString(),
    endsAt: instants.endsAt.toISOString(),
    locationId: values.locationId,
    capacity: Number(values.capacity),
    priceMinor: price,
  };
  if (values.titleEn.trim()) input.titleEn = values.titleEn.trim();
  if (values.description.trim()) input.description = values.description.trim();
  if (values.descriptionEn.trim()) input.descriptionEn = values.descriptionEn.trim();
  return input;
}

/** Price in major units for the price field ("15", "15,5" → "15.5"). */
function priceText(minor: number, currency: string): string {
  return String(minor / 10 ** currencyDigits(currency));
}

/**
 * Form values for an existing class (editing, and duplicating with `keepSchedule: false`).
 * The duration is a preset when it matches one, otherwise "Other".
 */
export function valuesFromClass(
  item: AdminClass,
  context: { timeZone: string; currency: string },
  options: { keepSchedule?: boolean } = {},
): ClassFormValues {
  const start = instantToStudioWallTime(item.startsAt, context.timeZone);
  const minutes = Math.round((Date.parse(item.endsAt) - Date.parse(item.startsAt)) / 60_000);
  const preset = (DURATION_PRESETS as readonly number[]).includes(minutes);
  const keep = options.keepSchedule ?? true;
  return {
    title: item.title.fr,
    titleEn: item.title.en ?? '',
    description: item.description?.fr ?? '',
    descriptionEn: item.description?.en ?? '',
    date: keep ? start.date : null,
    time: start.time,
    duration: preset ? minutes : 'other',
    otherMinutes: preset ? '' : String(minutes),
    teacherId: item.teacherId,
    levelId: item.level?.id ?? ALL_LEVELS_ID,
    locationId: item.locationId,
    capacity: String(item.capacity),
    price: priceText(item.priceMinor ?? 0, context.currency),
    repeat: false,
    count: '10',
  };
}

/**
 * Form values to duplicate a class (FR-019): every attribute is copied and the time is kept;
 * the date becomes the same weekday of next week. A professor duplicating another class
 * stays its teacher. Retired levels and inactive locations are handled by the form once its
 * option lists are loaded (see `duplicateFallbacks`).
 */
export function duplicateValues(
  item: AdminClass,
  context: { timeZone: string; currency: string; now?: Date },
  user: { id: string; role: 'owner' | 'professor' },
): ClassFormValues {
  const values = valuesFromClass(item, context);
  const weekday = isoWeekday(instantToStudioWallTime(item.startsAt, context.timeZone).date);
  const nextMonday = shiftDate(mondayOf(studioToday(context.timeZone, context.now)), 7);
  return {
    ...values,
    date: shiftDate(nextMonday, weekday - 1),
    teacherId: user.role === 'owner' ? values.teacherId : user.id,
  };
}

/**
 * Replace a duplicated level or location that can no longer be chosen: a retired level falls
 * back to "Tous niveaux" and an inactive location is cleared. Returns the note keys to show.
 */
export function duplicateFallbacks(
  values: ClassFormValues,
  active: { levelIds: string[]; locationIds: string[] },
): { values: ClassFormValues; notes: string[] } {
  const notes: string[] = [];
  let next = values;
  if (!active.levelIds.includes(values.levelId)) {
    next = { ...next, levelId: ALL_LEVELS_ID };
    notes.push('planning.duplicate.levelRetired');
  }
  if (values.locationId && !active.locationIds.includes(values.locationId)) {
    next = { ...next, locationId: null };
    notes.push('planning.duplicate.locationInactive');
  }
  return { values: next, notes };
}

/**
 * A single-class edit as a "this and following classes" change: a new date, start, or
 * duration becomes the series rule (weekday, wall-clock start, minutes) read from the edited
 * class in the studio time zone, so the server moves every following class by that rule.
 */
export function toSeriesChanges(
  changes: Partial<ClassInput>,
  input: ClassInput,
  timeZone: string,
): Record<string, unknown> {
  const { startsAt, endsAt, ...rest } = changes;
  const result: Record<string, unknown> = { ...rest };
  if (startsAt !== undefined || endsAt !== undefined) {
    const start = instantToStudioWallTime(input.startsAt, timeZone);
    result.weekday = isoWeekday(start.date);
    result.startTime = start.time;
    result.durationMinutes = Math.round((Date.parse(input.endsAt) - Date.parse(input.startsAt)) / 60_000);
  }
  return result;
}

const TEXT_FIELDS = new Set<keyof ClassInput>(['titleEn', 'description', 'descriptionEn']);

/** Only the fields that differ, for `updateClass` (an empty object means nothing changed). */
export function changedFields(before: ClassInput, after: ClassInput): Partial<ClassInput> {
  const changes: Partial<ClassInput> = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof ClassInput>;
  for (const key of keys) {
    const was = before[key] ?? (TEXT_FIELDS.has(key) ? '' : null);
    const now = after[key] ?? (TEXT_FIELDS.has(key) ? '' : null);
    if (was !== now) (changes as Record<string, unknown>)[key] = after[key] ?? (key === 'locationId' ? null : '');
  }
  return changes;
}
