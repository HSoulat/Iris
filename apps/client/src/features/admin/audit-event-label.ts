/**
 * The label of an audit event in the security log. Events with a translation (feature 005
 * `security.events.*`, feature 007 `rework.admin.security.events.*`) show it; any other event
 * type shows a generic translated label, never the technical dotted name.
 */
import type { TFunction } from 'i18next';

export function auditEventLabel(
  eventType: string,
  t: TFunction,
  exists: (key: string) => boolean,
): string {
  for (const key of [`security.events.${eventType}`, `rework.admin.security.events.${eventType}`]) {
    if (exists(key)) return t(key);
  }
  return t('rework.admin.security.events.unknown');
}
