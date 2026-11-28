/**
 * Translated messages for the privacy and agreement problems (FR-059 to FR-063). The server's
 * English `detail` is never shown: the stable `code` picks `privacy.errors.<code>`; unknown
 * codes and network failures fall back to `privacy.errors.generic`.
 */
import { ApiError, PRIVACY_PROBLEM_CODES } from '@iris/api-client';
import type { TFunction } from 'i18next';

const KNOWN = new Set<string>(PRIVACY_PROBLEM_CODES);

export function problemKey(code: string | undefined): string {
  return code && KNOWN.has(code) ? `privacy.errors.${code}` : 'privacy.errors.generic';
}

export function privacyProblemMessage(error: unknown, t: TFunction): string {
  return t(problemKey(error instanceof ApiError ? error.code : undefined));
}

/** The error is a 428: the student owes the current agreement. */
export function isAgreementRequired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 428;
}

/** The deletion phrase the server expects for each interface language. */
export function deletionPhrase(language: string): string {
  return language === 'en' ? 'DELETE' : 'SUPPRIMER';
}
