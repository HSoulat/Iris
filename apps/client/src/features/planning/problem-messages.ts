/**
 * Turn a planning problem from the API into a translated message and the form field it belongs
 * to (feature 004, research §8). The server's English `detail` is never shown: the stable
 * `code` picks `planning.errors.<code>`, and unknown codes fall back to
 * `planning.errors.generic`.
 */
import { ApiError } from '@iris/api-client';
import type { TFunction } from 'i18next';

/** Every code the planning endpoints return (contracts/openapi-additions.yaml `Problem`). */
export const PROBLEM_CODES = [
  'class.title_required',
  'class.start_in_past',
  'class.end_before_start',
  'class.duration_too_long',
  'class.capacity_too_low',
  'class.capacity_below_reservations',
  'class.price_negative',
  'class.level_inactive',
  'class.location_inactive',
  'class.teacher_inactive',
  'class.teacher_not_allowed',
  'class.stale_version',
  'class.not_scheduled',
  'series.count_out_of_range',
  'series.nonexistent_local_time',
  'series.changed_since_proposal',
  'series.scope_not_allowed',
  'location.name_required',
  'location.name_taken',
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

const KNOWN = new Set<string>(PROBLEM_CODES);

/** The i18n key for a problem code: `class.start_in_past` → `planning.errors.class.start_in_past`. */
export function problemKey(code: string | undefined): string {
  return code && KNOWN.has(code) ? `planning.errors.${code}` : 'planning.errors.generic';
}

/** `{ field, message }` for an error thrown by a planning call; `field` is null for banners. */
export function problemMessage(error: unknown, t: TFunction): { field: string | null; message: string } {
  if (error instanceof ApiError) {
    return { field: error.field ?? null, message: t(problemKey(error.code)) };
  }
  return { field: null, message: t('planning.errors.generic') };
}
