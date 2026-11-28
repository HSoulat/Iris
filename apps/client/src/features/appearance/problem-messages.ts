/**
 * Turn an appearance problem from the API into a translated message (feature 005). The
 * server's English `detail` is never shown: the stable `code` picks
 * `branding.errors.<code without the "appearance." prefix>`; unknown codes and network
 * failures fall back to `branding.errors.generic`.
 */
import { APPEARANCE_PROBLEM_CODES, ApiError } from '@iris/api-client';
import type { TFunction } from 'i18next';

const KNOWN = new Set<string>(APPEARANCE_PROBLEM_CODES);

/** `appearance.image_too_large` → `branding.errors.image_too_large`. */
export function problemKey(code: string | undefined): string {
  return code && KNOWN.has(code)
    ? `branding.errors.${code.replace('appearance.', '')}`
    : 'branding.errors.generic';
}

export function problemCode(error: unknown): string | undefined {
  return error instanceof ApiError ? error.code : undefined;
}

export function problemMessage(error: unknown, t: TFunction): string {
  return t(problemKey(problemCode(error)));
}

/** A refused field of the last draft save: the problem `code` and the `field` path it names. */
export interface FieldProblem {
  code?: string;
  field?: string;
}

/**
 * The translated message for `problem` when its field is `path` (the same path, or with `exact` unset
 * a path below it, such as `menu[2].label` for `menu[2].label.fr`); otherwise null. Feature 007
 * renders it right under the field (FR-089).
 */
export function messageAt(
  problem: FieldProblem | null,
  path: string,
  t: TFunction,
  exact = false,
): string | null {
  const field = problem?.field;
  if (!field || !(field === path || (!exact && field.startsWith(`${path}.`)))) return null;
  return t(problemKey(problem?.code));
}
