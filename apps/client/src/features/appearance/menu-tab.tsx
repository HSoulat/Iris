/**
 * Menu tab (feature 005, US2; ui-contract § Menu tab): reorder and show or hide the public
 * main-menu entries. Home and Schedule are always visible (FR-011). Hiding only removes an
 * entry from the menus; its page stays reachable by direct link (FR-013).
 */
import type { LocalizedText, MenuEntry } from '@iris/api-client';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useLanguage } from '../../preferences/language';
import { Text } from '../../ui/text';
import { ReorderList } from './reorder-list';

function localizedText(value: LocalizedText, language: string): string {
  return (language === 'en' && value.en) || value.fr;
}

/** The entry's built-in name (feature 007): what an empty custom label falls back to. */
export function defaultEntryName(
  entry: MenuEntry,
  t: (key: string, options?: Record<string, unknown>) => string,
  language: string,
): string {
  if (entry.kind === 'page' && entry.page) return localizedText(entry.page.label, language);
  if (entry.kind === 'external') return entry.url || entry.id;
  return t(`nav.${entry.id}`);
}

type Row = MenuEntry & { key: string };

function withoutKey(row: Row): MenuEntry {
  const entry: Partial<Row> = { ...row };
  delete entry.key;
  return entry as MenuEntry;
}

export function MenuTab({
  menu,
  onChange,
  renderActions,
}: {
  menu: MenuEntry[];
  onChange: (menu: MenuEntry[]) => void;
  /** Extra controls at the end of a row, such as Remove on an external link. */
  renderActions?: (entry: MenuEntry) => ReactNode;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  // The list keys its rows; an entry is identified by its kind and id.
  const rows = menu.map((entry): Row => ({ ...entry, key: `${entry.kind}:${entry.id}` }));
  const label = (entry: MenuEntry) => {
    // A custom label (feature 007, FR-083) names the row; the buttons and announcements use it.
    const custom = entry.label && localizedText(entry.label, language);
    if (custom) return custom;
    if (entry.kind === 'page' && entry.page) {
      return t('branding.menu.pageLabel', { label: localizedText(entry.page.label, language) });
    }
    if (entry.kind === 'external')
      return (entry.label && localizedText(entry.label, language)) || entry.url || entry.id;
    return t(`nav.${entry.id}`);
  };
  return (
    <View className="gap-3">
      <Text className="text-muted">{t('branding.menu.help')}</Text>
      <ReorderList
        items={rows}
        label={label}
        listLabel={t('branding.menu.listLabel')}
        isLocked={(entry) => entry.locked}
        lockedNote={t('branding.menu.alwaysVisible')}
        renderActions={renderActions}
        onChange={(next) => onChange(next.map(withoutKey))}
      />
    </View>
  );
}
