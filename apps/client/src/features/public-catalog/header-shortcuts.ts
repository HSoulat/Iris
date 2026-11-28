/**
 * Header shortcuts of the public header (feature 015). This module holds the shared
 * published-offer check and `headerShortcuts()`, the one pure function that decides which
 * phone header shortcuts show, and in which order. Its truth table is
 * specified by feature 015 (phone menu fit). The menu button is always shown and
 * is not part of the list. While the session or the offer check is unknown the list is empty,
 * so the row renders once, without layout shift (FR-021). Visibility is a convenience only:
 * the services enforce access.
 */
import { useCatalogResource } from './use-catalog-resource';

/**
 * Whether at least one pass offer is published: 'unknown' while loading, and false on error
 * (no "Buy a pass" shortcut). One public `listPassOffers` call, shared by the hero and header.
 */
export function useHasPublishedOffer(): 'unknown' | boolean {
  const offers = useCatalogResource((client, signal) => client.listPassOffers(signal), []);
  if (offers.status === 'loading') return 'unknown';
  if (offers.status === 'error') return false;
  return offers.data.items.some((o) => o.status === 'published');
}

export type HeaderShortcut = 'myClass' | 'buyPass' | 'myPass' | 'personalMenu' | 'signIn';

type ShortcutSession =
  | { status: 'unknown' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; user: { roles: readonly string[] } };

/** The shortcuts to show, in display order (contracts §1). Empty while a state is unknown. */
export function headerShortcuts(
  session: ShortcutSession,
  hasPublishedOffer: 'unknown' | boolean,
): HeaderShortcut[] {
  if (session.status === 'unknown' || hasPublishedOffer === 'unknown') return [];
  if (session.status === 'signed-out') {
    return hasPublishedOffer ? ['buyPass', 'signIn'] : ['signIn'];
  }
  const { roles } = session.user;
  const student = roles.includes('student');
  const keys: HeaderShortcut[] = [];
  if (roles.includes('professor')) keys.push('myClass');
  if (student && hasPublishedOffer) keys.push('buyPass');
  if (student) keys.push('myPass');
  keys.push('personalMenu');
  return keys;
}
