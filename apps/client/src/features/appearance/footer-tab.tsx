/**
 * Footer tab (feature 007, US12; ui-contract § Appearance): the studio text (the same rich-text
 * editor as pages and news, FR-086), up to three columns of up to eight links, social links
 * from a fixed list, and the address, contact, and hours switches.
 *
 * - The terms, privacy, "Source code", and "About" links are always in the public footer and
 *   cannot be removed or renamed (FR-087). They are drawn here greyed with a lock icon and are
 *   never part of the footer that is sent: the studio refuses those keys (`locked_entry`).
 * - A link goes to another site (label in both languages, 40 characters at most, and an
 *   address), to a published page of the site, or to a built-in page (Home, Schedule, Teachers,
 *   News); page and built-in links are named after their target, as in the studio's link shapes.
 *   Every link's target can be changed in place.
 * - Columns and links move with "Move up" and "Move down" buttons named after the item
 *   (FR-087a), through the shared `ReorderList`.
 * - Refusals from the studio (`problem`) show under the field they name (FR-089).
 */
import type { Footer, FooterColumn, Link, LocalizedText, SocialNetwork } from '@iris/api-client';
import Lock from 'lucide-react-native/icons/lock';
import X from 'lucide-react-native/icons/x';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useContentLanguages } from '../../i18n/content-languages';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Label } from '../../ui/label';
import { Switch } from '../../ui/switch';
import { Text } from '../../ui/text';
import { RichTextEditor } from '../rich-text/editor';
import { FieldError, LocalizedFields, TextField } from './localized-fields';
import { messageAt, type FieldProblem } from './problem-messages';
import { ReorderList } from './reorder-list';
import { footerSwitches } from '../public-catalog/contact';

export const FOOTER_COLUMNS_MAX = 3;
export const FOOTER_LINKS_MAX = 8;
export const FOOTER_SOCIAL_MAX = 8;
export const SOCIAL_NETWORKS: readonly SocialNetwork[] = [
  'instagram',
  'facebook',
  'youtube',
  'tiktok',
  'linkedin',
  'whatsapp',
];

/** The links the public footer always draws; the keys are the studio's refused footer keys. */
const LOCKED_LINKS = [
  { id: 'terms', label: 'footer.terms' },
  { id: 'privacy', label: 'footer.privacy' },
  { id: 'source-code', label: 'footer.sourceCode' },
  { id: 'about', label: 'footer.about' },
] as const;
const LOCKED_KEYS = ['lockedLinks', 'terms', 'privacy', 'sourceCode', 'about'];

const EMPTY_TEXT: LocalizedText = { fr: '', en: null };

function pick(value: LocalizedText, language: string, showEnglish: boolean): string {
  return (language === 'en' && showEnglish && value.en) || value.fr;
}

/** A published page a footer link can point to. */
export interface PageOption {
  id: string;
  label: LocalizedText;
}

const ROUTES = ['home', 'schedule', 'teachers', 'news', 'pricing'] as const;

export function FooterTab({
  footer,
  pages,
  onChange,
  problem,
}: {
  footer: Footer | null;
  pages: PageOption[];
  onChange: (footer: Footer) => void;
  problem: FieldProblem | null;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const showEnglish = useContentLanguages().includes('en');
  const current: Footer = footer ?? {};
  const columns = current.columns ?? [];
  const social = current.social ?? [];
  const [title, setTitle] = useState<LocalizedText>(EMPTY_TEXT);
  const [network, setNetwork] = useState<SocialNetwork>('instagram');
  const [socialUrl, setSocialUrl] = useState('');
  const [editing, setEditing] = useState<{
    index: number;
    network: SocialNetwork;
    url: string;
    invalid: boolean;
  } | null>(null);

  // The switches start from the public footer's defaults; a change stores all three explicitly.
  const switches = footerSwitches(footer);
  const update = (patch: Partial<Footer>) =>
    onChange({ ...(footer ? {} : switches), ...current, ...patch });
  const columnName = (column: FooterColumn, index: number) =>
    pick(column.title, language, showEnglish) ||
    t('branding.footer.untitledColumn', { n: index + 1 });
  const lockedRefused =
    problem?.field && LOCKED_KEYS.some((key) => problem.field === `footer.${key}`)
      ? t('branding.footer.lockedRefused')
      : null;

  return (
    <View className="gap-6">
      <View className="gap-2">
        <Text variant="h3">{t('branding.footer.textTitle')}</Text>
        <Text className="text-muted">{t('branding.footer.textHelp')}</Text>
        <RichTextEditor
          testID="footer-text"
          guard={false}
          value={{ fr: current.text?.fr ?? '', en: current.text?.en ?? '' }}
          onChange={(text) => update({ text })}
        />
        <FieldError message={messageAt(problem, 'footer.text', t)} />
      </View>

      <View className="gap-3">
        <Text variant="h3">{t('branding.footer.columnsTitle')}</Text>
        <Text className="text-muted">{t('branding.footer.columnsHelp')}</Text>
        {columns.length > 0 ? (
          <ReorderList
            noun="column"
            items={columns.map((column, index) => ({ column, index, key: `column-${index}` }))}
            label={(item) => columnName(item.column, item.index)}
            listLabel={t('branding.footer.columnsList')}
            onChange={(next) => update({ columns: next.map((item) => item.column) })}
            renderActions={(item) => (
              <Button
                variant="ghost"
                size="icon"
                accessibilityLabel={t('branding.footer.removeColumn', {
                  label: columnName(item.column, item.index),
                })}
                onPress={() => update({ columns: columns.filter((_, at) => at !== item.index) })}
              >
                <Icon as={X} className="text-ink size-4" />
              </Button>
            )}
          />
        ) : null}
        <FieldError message={messageAt(problem, 'footer.columns', t, true)} />
        {columns.map((column, index) => (
          <ColumnCard
            key={index}
            index={index}
            column={column}
            pages={pages}
            name={columnName(column, index)}
            problem={problem}
            onChange={(next) =>
              update({ columns: columns.map((c, at) => (at === index ? next : c)) })
            }
          />
        ))}
        <LocalizedFields
          label={t('branding.footer.newColumnTitle')}
          value={title}
          onChange={setTitle}
        />
        {columns.length >= FOOTER_COLUMNS_MAX ? (
          <Text className="text-muted">{t('branding.footer.columnsFull')}</Text>
        ) : null}
        <Button
          variant="outline"
          className="self-start"
          disabled={columns.length >= FOOTER_COLUMNS_MAX || !title.fr.trim()}
          onPress={() => {
            update({
              columns: [
                ...columns,
                { title: { fr: title.fr.trim(), en: title.en?.trim() || null }, links: [] },
              ],
            });
            setTitle(EMPTY_TEXT);
          }}
        >
          <Text>{t('branding.footer.addColumn')}</Text>
        </Button>
      </View>

      <View className="gap-3">
        <Text variant="h3">{t('branding.footer.socialTitle')}</Text>
        <Text className="text-muted">{t('branding.footer.socialHelp')}</Text>
        {social.map((item, index) => {
          const name = t(`publicChrome.social.${item.network}`);
          const edit = editing?.index === index ? editing : null;
          const saveEdit = () => {
            if (!edit) return;
            const url = edit.url.trim();
            if (!url || !url.startsWith('https://')) {
              setEditing({ ...edit, invalid: true });
              return;
            }
            update({
              social: social.map((other, at) =>
                at === index ? { ...other, network: edit.network, url } : other,
              ),
            });
            setEditing(null);
          };
          return (
            <View key={`${item.network}-${index}`} className="gap-1">
              {edit ? (
                <View className="gap-2">
                  <View
                    className="flex-row flex-wrap gap-2"
                    role="group"
                    aria-label={t('branding.footer.network')}
                  >
                    {SOCIAL_NETWORKS.map((option) => (
                      <Button
                        key={option}
                        size="sm"
                        variant={edit.network === option ? 'default' : 'outline'}
                        aria-pressed={edit.network === option}
                        onPress={() => setEditing({ ...edit, network: option })}
                      >
                        <Text>{t(`publicChrome.social.${option}`)}</Text>
                      </Button>
                    ))}
                  </View>
                  <TextField
                    label={t('branding.footer.socialUrlFor', { label: name })}
                    value={edit.url}
                    onChange={(url) => setEditing({ ...edit, url, invalid: false })}
                    keyboardType="url"
                    hint={t('branding.footer.socialUrlHint')}
                    error={edit.invalid ? t('branding.footer.socialUrlInvalid') : undefined}
                  />
                  <View className="flex-row gap-2">
                    <Button size="sm" onPress={saveEdit}>
                      <Text>{t('branding.footer.socialSave')}</Text>
                    </Button>
                    <Button size="sm" variant="outline" onPress={() => setEditing(null)}>
                      <Text>{t('branding.footer.socialCancel')}</Text>
                    </Button>
                  </View>
                </View>
              ) : (
                <View className="flex-row items-center gap-2">
                  <View className="flex-1">
                    <Text className="font-sans-semibold">{name}</Text>
                    <Text className="text-muted">{item.url}</Text>
                  </View>
                  <Switch
                    checked={item.enabled !== false}
                    onCheckedChange={(value) =>
                      update({
                        social: social.map((other, at) =>
                          at === index ? { ...other, enabled: value } : other,
                        ),
                      })
                    }
                    accessibilityLabel={t('branding.footer.socialShowFor', { label: name })}
                  />
                  <Label>{t('branding.footer.socialShow')}</Label>
                  <Button
                    variant="outline"
                    size="sm"
                    accessibilityLabel={t('branding.footer.editSocial', { label: name })}
                    onPress={() =>
                      setEditing({ index, network: item.network, url: item.url, invalid: false })
                    }
                  >
                    <Text>{t('branding.footer.socialEdit')}</Text>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    accessibilityLabel={t('branding.footer.removeSocial', { label: name })}
                    onPress={() => update({ social: social.filter((_, at) => at !== index) })}
                  >
                    <Icon as={X} className="text-ink size-4" />
                  </Button>
                </View>
              )}
              <FieldError message={messageAt(problem, `footer.social[${index}]`, t)} />
            </View>
          );
        })}
        <FieldError message={messageAt(problem, 'footer.social', t, true)} />
        <View
          className="flex-row flex-wrap gap-2"
          role="group"
          aria-label={t('branding.footer.network')}
        >
          {SOCIAL_NETWORKS.map((name) => (
            <Button
              key={name}
              size="sm"
              variant={network === name ? 'default' : 'outline'}
              aria-pressed={network === name}
              onPress={() => setNetwork(name)}
            >
              <Text>{t(`publicChrome.social.${name}`)}</Text>
            </Button>
          ))}
        </View>
        <TextField
          label={t('branding.footer.socialUrl')}
          value={socialUrl}
          onChange={setSocialUrl}
          keyboardType="url"
          hint={t('branding.footer.socialUrlHint')}
        />
        {social.length >= FOOTER_SOCIAL_MAX ? (
          <Text className="text-muted">{t('branding.footer.socialFull')}</Text>
        ) : null}
        <Button
          variant="outline"
          className="self-start"
          disabled={social.length >= FOOTER_SOCIAL_MAX || !socialUrl.trim()}
          onPress={() => {
            update({ social: [...social, { network, url: socialUrl.trim() }] });
            setSocialUrl('');
          }}
        >
          <Text>{t('branding.footer.addSocial')}</Text>
        </Button>
      </View>

      <View className="gap-3">
        <Text variant="h3">{t('branding.footer.profileTitle')}</Text>
        {(
          [
            ['showAddress', 'branding.footer.showAddress'],
            ['showContact', 'branding.footer.showContact'],
            ['showHours', 'branding.footer.showHours'],
          ] as const
        ).map(([key, text]) => (
          <View key={key} className="flex-row items-center gap-3">
            <Switch
              checked={switches[key]}
              onCheckedChange={(value) => update({ [key]: value } as Partial<Footer>)}
              accessibilityLabel={t(text)}
            />
            <Label>{t(text)}</Label>
          </View>
        ))}
      </View>

      <View className="gap-2">
        <Text variant="h3">{t('branding.footer.lockedTitle')}</Text>
        <Text className="text-muted">{t('branding.footer.lockedHelp')}</Text>
        {LOCKED_LINKS.map((link) => (
          <View
            key={link.id}
            testID={`footer-locked-${link.id}`}
            className="bg-card border-divider flex-row items-center gap-2 rounded-card border p-3 opacity-60"
          >
            <View testID={`footer-locked-${link.id}-lock`}>
              <Icon as={Lock} className="text-muted size-4" />
            </View>
            <Text className="text-muted">{t(link.label)}</Text>
          </View>
        ))}
        <FieldError message={lockedRefused} />
      </View>
    </View>
  );
}

function ColumnCard({
  index,
  column,
  pages,
  name,
  problem,
  onChange,
}: {
  index: number;
  column: FooterColumn;
  pages: PageOption[];
  name: string;
  problem: FieldProblem | null;
  onChange: (column: FooterColumn) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const showEnglish = useContentLanguages().includes('en');
  const [label, setLabel] = useState<LocalizedText>(EMPTY_TEXT);
  const [url, setUrl] = useState('');
  const path = `footer.columns[${index}]`;
  const linkName = (link: Link): string => {
    if (link.kind === 'external') return pick(link.label, language, showEnglish);
    if (link.kind === 'route') return t(`nav.${link.route}`);
    const page = pages.find((option) => option.id === link.pageId);
    return page ? pick(page.label, language, showEnglish) : t('branding.footer.pageLink');
  };
  const full = column.links.length >= FOOTER_LINKS_MAX;
  const setLinkAt = (at: number, link: Link) =>
    setLinks(column.links.map((other, position) => (position === at ? link : other)));
  const items = column.links.map((link, at) => ({ link, key: `link-${at}` }));
  const setLinks = (links: Link[]) => onChange({ ...column, links });

  return (
    <View className="bg-card border-divider gap-3 rounded-card border p-3">
      <Text variant="h4">{name}</Text>
      <LocalizedFields
        label={t('branding.footer.columnTitleFor', { column: name })}
        value={column.title}
        onChange={(next) => onChange({ ...column, title: next })}
        error={messageAt(problem, `${path}.title`, t)}
      />
      {items.length > 0 ? (
        <ReorderList
          noun="link"
          items={items}
          label={(item) => linkName(item.link)}
          listLabel={t('branding.footer.linksList', { column: name })}
          onChange={(next) => setLinks(next.map((item) => item.link))}
          renderActions={(item) => (
            <Button
              variant="ghost"
              size="icon"
              accessibilityLabel={t('branding.footer.removeLink', { label: linkName(item.link) })}
              onPress={() => setLinks(column.links.filter((link) => link !== item.link))}
            >
              <Icon as={X} className="text-ink size-4" />
            </Button>
          )}
        />
      ) : null}
      <FieldError message={messageAt(problem, `${path}.links`, t, true)} />
      {column.links.map((link, at) => {
        const message = messageAt(problem, `${path}.links[${at}]`, t);
        return message ? (
          <FieldError
            key={`error-${at}`}
            message={t('branding.footer.linkError', { label: linkName(link), message })}
          />
        ) : null;
      })}
      {column.links.map((link, at) => {
        const target = (text: string) =>
          t('branding.footer.targetOf', { n: at + 1, column: name, target: text });
        if (link.kind === 'external') {
          return (
            <View key={`edit-${at}`} className="gap-2">
              <LocalizedFields
                label={t('branding.footer.linkLabelOf', { n: at + 1, column: name })}
                value={link.label}
                onChange={(next) => setLinkAt(at, { ...link, label: next })}
              />
              <TextField
                label={t('branding.footer.linkUrlOf', { n: at + 1, column: name })}
                value={link.url}
                onChange={(value) => setLinkAt(at, { ...link, url: value.trim() })}
                keyboardType="url"
              />
            </View>
          );
        }
        return (
          <View
            key={`edit-${at}`}
            role="group"
            aria-label={t('branding.footer.targetGroup', { n: at + 1, column: name })}
            className="flex-row flex-wrap gap-2"
          >
            {link.kind === 'page'
              ? pages.map((page) => {
                  const text = pick(page.label, language, showEnglish);
                  return (
                    <Button
                      key={page.id}
                      size="sm"
                      variant={link.pageId === page.id ? 'default' : 'outline'}
                      aria-pressed={link.pageId === page.id}
                      accessibilityLabel={target(text)}
                      onPress={() => setLinkAt(at, { kind: 'page', pageId: page.id })}
                    >
                      <Text>{text}</Text>
                    </Button>
                  );
                })
              : ROUTES.map((route) => (
                  <Button
                    key={route}
                    size="sm"
                    variant={link.route === route ? 'default' : 'outline'}
                    aria-pressed={link.route === route}
                    accessibilityLabel={target(t(`nav.${route}`))}
                    onPress={() => setLinkAt(at, { kind: 'route', route })}
                  >
                    <Text>{t(`nav.${route}`)}</Text>
                  </Button>
                ))}
          </View>
        );
      })}
      <Text className="font-sans-semibold">{t('branding.footer.addTitle', { column: name })}</Text>
      <View className="flex-row flex-wrap gap-2">
        {pages.map((page) => {
          const text = pick(page.label, language, showEnglish);
          return (
            <Button
              key={page.id}
              size="sm"
              variant="outline"
              disabled={full}
              accessibilityLabel={t('branding.footer.addPageTo', { page: text, column: name })}
              onPress={() => setLinks([...column.links, { kind: 'page', pageId: page.id }])}
            >
              <Text>{text}</Text>
            </Button>
          );
        })}
        {ROUTES.map((route) => (
          <Button
            key={route}
            size="sm"
            variant="outline"
            disabled={full}
            accessibilityLabel={t('branding.footer.addRouteTo', {
              route: t(`nav.${route}`),
              column: name,
            })}
            onPress={() => setLinks([...column.links, { kind: 'route', route }])}
          >
            <Text>{t(`nav.${route}`)}</Text>
          </Button>
        ))}
      </View>
      <LocalizedFields
        label={t('branding.footer.newLinkLabelIn', { column: name })}
        value={label}
        onChange={setLabel}
      />
      <TextField
        label={t('branding.footer.newLinkUrlIn', { column: name })}
        value={url}
        onChange={setUrl}
        keyboardType="url"
        hint={t('branding.header.urlHint')}
      />
      {column.links.length >= FOOTER_LINKS_MAX ? (
        <Text className="text-muted">{t('branding.footer.linksFull')}</Text>
      ) : null}
      <Button
        variant="outline"
        className="self-start"
        disabled={column.links.length >= FOOTER_LINKS_MAX || !label.fr.trim() || !url.trim()}
        onPress={() => {
          setLinks([
            ...column.links,
            {
              kind: 'external',
              url: url.trim(),
              label: { fr: label.fr.trim(), en: label.en?.trim() || null },
            },
          ]);
          setLabel(EMPTY_TEXT);
          setUrl('');
        }}
        accessibilityLabel={t('branding.footer.addLinkTo', { column: name })}
      >
        <Text>{t('branding.footer.addLink')}</Text>
      </Button>
    </View>
  );
}
