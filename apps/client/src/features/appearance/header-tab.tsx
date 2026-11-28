/**
 * Header tab (feature 007, US12; ui-contract § Appearance): the main-menu entries in the 005
 * order with their visibility and a custom label each (FR-083), up to six external links
 * (FR-084), and the announcement line (FR-085).
 *
 * - Home and Schedule keep their place in the list and stay visible (FR-087); only their label
 *   can change. An empty label falls back to the built-in name in the language shown.
 * - Entries move with "Move up" and "Move down" buttons named after the entry (FR-087a).
 * - Refusals from the studio (`problem`) show under the field they name (FR-089).
 * - The announcement is removed when its text, link, and dates are all empty. Its dates are
 *   studio-local `YYYY-MM-DD`; the public shell does the comparison in the studio time zone.
 */
import type { Announcement, LocalizedText, MenuEntry } from '@iris/api-client';
import X from 'lucide-react-native/icons/x';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Text } from '../../ui/text';
import { FieldError, isBlank, LocalizedFields, TextField } from './localized-fields';
import { defaultEntryName, MenuTab } from './menu-tab';
import { messageAt, type FieldProblem } from './problem-messages';

export const EXTERNAL_LINKS_MAX = 6;

/** A random v4-style id for a new external entry (the studio only checks that it is a uuid). */
export function newId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const digit = Math.floor(Math.random() * 16);
    return (char === 'x' ? digit : (digit & 0x3) | 0x8).toString(16);
  });
}

/** The label to store: null when both languages are empty (back to the built-in name). */
function storedLabel(label: LocalizedText): LocalizedText | null {
  return isBlank(label) ? null : label;
}

export function HeaderTab({
  menu,
  onMenuChange,
  announcement,
  onAnnouncementChange,
  problem,
}: {
  menu: MenuEntry[];
  onMenuChange: (menu: MenuEntry[]) => void;
  announcement: Announcement | null;
  onAnnouncementChange: (announcement: Announcement | null) => void;
  problem: FieldProblem | null;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const [label, setLabel] = useState<LocalizedText>({ fr: '', en: null });
  const [url, setUrl] = useState('');
  const externals = menu.filter((entry) => entry.kind === 'external').length;
  const full = externals >= EXTERNAL_LINKS_MAX;

  const setEntry = (index: number, patch: Partial<MenuEntry>) =>
    onMenuChange(menu.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));

  const add = () => {
    onMenuChange([
      ...menu,
      {
        kind: 'external',
        id: newId(),
        visible: true,
        locked: false,
        url: url.trim(),
        label: { fr: label.fr.trim(), en: label.en?.trim() || null },
      },
    ]);
    setLabel({ fr: '', en: null });
    setUrl('');
  };

  const entryError = (entry: MenuEntry, index: number): string | null => {
    const path = `menu[${index}]`;
    return (
      messageAt(problem, `${path}.label`, t) ??
      (entry.kind === 'external' ? messageAt(problem, `${path}.url`, t) : null) ??
      messageAt(problem, `${path}.visible`, t) ??
      messageAt(problem, path, t, true)
    );
  };

  const announcementName = t('branding.header.announcement.text');
  const emit = (patch: Partial<Announcement>) => {
    const next = {
      text: announcement?.text ?? { fr: '', en: null },
      url: announcement?.url ?? null,
      startsOn: announcement?.startsOn ?? null,
      endsOn: announcement?.endsOn ?? null,
      ...patch,
    };
    onAnnouncementChange(
      isBlank(next.text) && !next.url && !next.startsOn && !next.endsOn ? null : next,
    );
  };

  return (
    <View className="gap-6">
      <View className="gap-3">
        <Text variant="h3">{t('branding.header.menuTitle')}</Text>
        <MenuTab
          menu={menu}
          onChange={onMenuChange}
          renderActions={(entry) =>
            entry.kind === 'external' ? (
              <Button
                variant="ghost"
                size="icon"
                accessibilityLabel={t('branding.header.remove', {
                  label: (entry.label && entry.label.fr) || entry.url || entry.id,
                })}
                onPress={() =>
                  onMenuChange(
                    menu.filter((other) => !(other.kind === entry.kind && other.id === entry.id)),
                  )
                }
              >
                <Icon as={X} className="text-ink size-4" />
              </Button>
            ) : null
          }
        />
        <FieldError message={messageAt(problem, 'menu', t, true)} />
      </View>

      <View className="gap-3">
        <Text variant="h3">{t('branding.header.labelsTitle')}</Text>
        <Text className="text-muted">{t('branding.header.labelsHelp')}</Text>
        {menu.map((entry, index) => (
          <LocalizedFields
            key={`${entry.kind}:${entry.id}`}
            label={t('branding.header.labelFor', { entry: defaultEntryName(entry, t, language) })}
            value={entry.label ?? { fr: '', en: null }}
            onChange={(next) =>
              setEntry(index, { label: entry.kind === 'external' ? next : storedLabel(next) })
            }
            error={entryError(entry, index)}
          />
        ))}
      </View>

      <View className="gap-3">
        <Text variant="h3">{t('branding.header.externalTitle')}</Text>
        <Text className="text-muted">{t('branding.header.externalHelp')}</Text>
        <LocalizedFields label={t('branding.header.newLabel')} value={label} onChange={setLabel} />
        <TextField
          label={t('branding.header.newUrl')}
          value={url}
          onChange={setUrl}
          keyboardType="url"
          hint={t('branding.header.urlHint')}
        />
        {full ? <Text className="text-muted">{t('branding.header.externalFull')}</Text> : null}
        <Button
          variant="outline"
          className="self-start"
          disabled={full || !label.fr.trim() || !url.trim()}
          onPress={add}
        >
          <Text>{t('branding.header.add')}</Text>
        </Button>
      </View>

      <View className="gap-3">
        <Text variant="h3">{t('branding.header.announcement.title')}</Text>
        <Text className="text-muted">{t('branding.header.announcement.help')}</Text>
        <LocalizedFields
          label={announcementName}
          value={announcement?.text ?? { fr: '', en: null }}
          onChange={(text) => emit({ text })}
          error={messageAt(problem, 'announcement.text', t)}
          hint={t('branding.header.announcement.textHint')}
        />
        <TextField
          label={t('branding.header.announcement.link')}
          value={announcement?.url ?? ''}
          onChange={(value) => emit({ url: value.trim() || null })}
          keyboardType="url"
          hint={t('branding.header.announcement.linkHint')}
          error={messageAt(problem, 'announcement.url', t)}
        />
        <TextField
          label={t('branding.header.announcement.startsOn')}
          value={announcement?.startsOn ?? ''}
          onChange={(value) => emit({ startsOn: value.trim() || null })}
          hint={t('branding.header.announcement.datesHint')}
          error={messageAt(problem, 'announcement.startsOn', t)}
        />
        <TextField
          label={t('branding.header.announcement.endsOn')}
          value={announcement?.endsOn ?? ''}
          onChange={(value) => emit({ endsOn: value.trim() || null })}
          error={messageAt(problem, 'announcement.endsOn', t)}
        />
      </View>
    </View>
  );
}
