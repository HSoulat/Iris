/**
 * Web sign-in (feature 014). The browser leaves the app for the identity provider through the
 * start route; these helpers build that address and recognize the two problems that ask for a
 * fresh sign-in.
 */
import { ApiError } from './public-catalog';

export type WebSignInMode = 'sign-in' | 'register' | 'reauthenticate';

/** 403: the action needs a recent multi-factor sign-in. */
export const RECENT_MFA_REQUIRED = 'auth.recent_mfa_required';
/** 401: the email change needs a sign-in newer than 15 minutes. */
export const REAUTHENTICATION_REQUIRED = 'auth.reauthentication_required';

/** The start route, for example `/api/v1/auth/sign-in?mode=sign-in&returnTo=%2Fbookings`. */
export function webSignInUrl(baseUrl: string, mode: WebSignInMode, returnTo: string): string {
  const root = new URL(baseUrl);
  const query = new URLSearchParams({ mode, returnTo });
  return `${root.origin}${root.pathname.replace(/\/+$/, '')}/api/v1/auth/sign-in?${query}`;
}

/** Whether a failed request means "sign in again" rather than a plain refusal. */
export function isReverificationRequired(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    ((error.status === 403 && error.code === RECENT_MFA_REQUIRED) ||
      (error.status === 401 && error.code === REAUTHENTICATION_REQUIRED))
  );
}

/** The same check on a raw response (the body is read from a clone, so callers can still read it). */
export async function responseNeedsReverification(response: Response): Promise<boolean> {
  if (response.status !== 403 && response.status !== 401) return false;
  try {
    const problem = (await response.clone().json()) as { code?: unknown };
    return (
      (response.status === 403 && problem.code === RECENT_MFA_REQUIRED) ||
      (response.status === 401 && problem.code === REAUTHENTICATION_REQUIRED)
    );
  } catch {
    return false;
  }
}
