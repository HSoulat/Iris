/**
 * Re-verification (feature 014): a `403 auth.recent_mfa_required` from any service asks the
 * person to confirm who they are. The dialog host registers here, so the API wrappers can open
 * it without importing UI code.
 */
import { responseNeedsReverification } from '@iris/api-client';

let handler: (() => void) | null = null;

export function setReverificationHandler(next: (() => void) | null): void {
  handler = next;
}

export function notifyReverificationRequired(): void {
  handler?.();
}

/** Wrap a fetcher so a recent-MFA refusal opens the "Confirm it's you" dialog. */
export function onReverificationRequired(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetcher(input, init);
    if (response.status === 403 && (await responseNeedsReverification(response))) {
      notifyReverificationRequired();
    }
    return response;
  };
}
