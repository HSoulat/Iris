/**
 * Turn a presentation, profile, or media problem into a translated message (FR-029, FR-030).
 * The server's English `detail` is never shown: the stable `code` picks
 * `studioProfile.errors.<code with "." as "_">`; unknown codes and network failures fall back
 * to `studioProfile.errors.generic`.
 */
import { ApiError, PRESENTATION_PROBLEM_CODES } from '@iris/api-client';
import type { TFunction } from 'i18next';

const KNOWN = new Set<string>(PRESENTATION_PROBLEM_CODES);

/** Feature 007 (FR-029, FR-082a): one stale-draft code for every content save. */
export const VERSION_CONFLICT = 'content_version_conflict';

export function problemCode(error: unknown): string | undefined {
  return error instanceof ApiError ? error.code : undefined;
}

export function isVersionConflict(error: unknown): boolean {
  return problemCode(error) === VERSION_CONFLICT;
}

/** The field a 422 names, e.g. `homeTitle` (FR-094). */
export function problemField(error: unknown): string | undefined {
  return error instanceof ApiError ? error.field : undefined;
}

export function problemKey(code: string | undefined): string {
  return code && KNOWN.has(code)
    ? `studioProfile.errors.${code.replace('.', '_')}`
    : 'studioProfile.errors.generic';
}

export function problemMessage(error: unknown, t: TFunction): string {
  return t(problemKey(problemCode(error)));
}
