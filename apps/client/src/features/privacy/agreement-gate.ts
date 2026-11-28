/**
 * The agreement gate (FR-063): every service answers 428 while the signed-in student owes the
 * current end-user agreement. Any 428 sends the student to `/agreement`. This module has no
 * imports so the API wrappers and the session can both use it without a cycle.
 */
let handler: (() => void) | null = null;

/** The session registers how to mark "acceptance required". */
export function setAgreementRequiredHandler(next: (() => void) | null): void {
  handler = next;
}

export function notifyAgreementRequired(): void {
  handler?.();
}

/** Wrap a fetcher so a 428 response reports that the agreement must be accepted. */
export function onAgreementRequired(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetcher(input, init);
    if (response.status === 428) notifyAgreementRequired();
    return response;
  };
}

/** The screen the gate sends students to. */
export const AGREEMENT_ROUTE = '/agreement';
