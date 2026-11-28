/**
 * Sanitized rich text from the studio (pages, news, presentation introduction, teacher bios),
 * rendered natively from the allowlist (feature 007, FR-027): headings, bold and italic, lists,
 * links, and uploaded images. The server already strips everything outside the allowlist and the
 * converter turns anything left over into plain text; text with no markup at all falls back to
 * paragraphs. External links open in a new tab (web) with "opens in a new tab" for assistive
 * technology and `rel="noopener noreferrer"`. Images go through `Photo` with the alternative
 * text stored in the language being shown. Localized values follow FR-052: English when the
 * interface is English and English exists, otherwise French tagged "French only".
 */
import { useTranslation } from 'react-i18next';
import * as Linking from 'expo-linking';
import type { ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { mediaUrl, type LocalizedText as LocalizedValue } from '@iris/api-client';

import { apiBaseUrl } from '../../config/api-base-url';
import { useContentLanguages } from '../../i18n/content-languages';
import { useLocalized } from '../../i18n/localized-text';
import { Photo, photoSources } from '../../ui/photo';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { MapBlockView } from './map-block';
import { richTextBlocks, type RichBlock, type RichInline } from '../rich-text/convert';

const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

/** Paragraphs of plain text from allowlisted HTML. */
export function htmlParagraphs(html: string): string[] {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|blockquote)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/g, (entity) => ENTITIES[entity] ?? entity)
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

const MARKUP = /<\/?[a-z][^>]*>/i;

const isExternal = (href: string) => /^https?:\/\//i.test(href);

function RichLink({ href, children, label }: { href: string; children: ReactNode; label: string }) {
  const { t } = useTranslation();
  const external = isExternal(href);
  const name = external ? `${label}, ${t('richText.opensInNewTab')}` : label;
  const props: Record<string, unknown> =
    Platform.OS === 'web'
      ? {
          href,
          ...(external ? { hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } } : {}),
        }
      : {
          onPress: () => {
            if (href.startsWith('/')) {
              void import('expo-router').then(({ router }) => router.push(href as never));
            } else {
              void Linking.openURL(href);
            }
          },
        };
  return (
    <Text
      role="link"
      accessibilityLabel={name}
      aria-label={name}
      className="text-primary underline"
      {...props}
    >
      {children}
    </Text>
  );
}

function imageUrl(mediaId: string, width: 480 | 960 | 1600): string {
  const baseUrl = apiBaseUrl();
  return baseUrl
    ? mediaUrl(baseUrl, mediaId, width)
    : `/api/v1/media/${encodeURIComponent(mediaId)}/${width}`;
}

function plainText(nodes: RichInline[]): string {
  return nodes
    .map((node) =>
      node.t === 'text'
        ? node.v
        : node.t === 'br'
          ? '\n'
          : node.t === 'img'
            ? ''
            : plainText(node.c),
    )
    .join('');
}

function inlineNodes(nodes: RichInline[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.t) {
      case 'text':
        return node.v;
      case 'br':
        return '\n';
      case 'strong':
        return (
          <Text key={index} className="font-sans-semibold">
            {inlineNodes(node.c)}
          </Text>
        );
      case 'em':
        return (
          <Text key={index} className="italic">
            {inlineNodes(node.c)}
          </Text>
        );
      case 'a':
        return (
          <RichLink key={index} href={node.href} label={plainText(node.c)}>
            {inlineNodes(node.c)}
          </RichLink>
        );
      default:
        return null;
    }
  });
}

/** Text runs and images of one block: images leave the text flow and stand on their own. */
function InlineContent({ nodes }: { nodes: RichInline[] }) {
  const groups: Array<RichInline[] | Extract<RichInline, { t: 'img' }>> = [];
  for (const node of nodes) {
    const last = groups[groups.length - 1];
    if (node.t === 'img') groups.push(node);
    else if (Array.isArray(last)) last.push(node);
    else groups.push([node]);
  }
  return (
    <>
      {groups.map((group, index) =>
        Array.isArray(group) ? (
          <Text key={index} className="leading-7">
            {inlineNodes(group)}
          </Text>
        ) : (
          <Photo
            key={index}
            alt={group.alt}
            sources={photoSources((width) => imageUrl(group.id, width))}
          />
        ),
      )}
    </>
  );
}

function Block({ block }: { block: RichBlock }) {
  switch (block.t) {
    case 'h2':
      return (
        <Text variant="h3" aria-level="2">
          {inlineNodes(block.c)}
        </Text>
      );
    case 'h3':
      return (
        <Text variant="h4" aria-level="3">
          {inlineNodes(block.c)}
        </Text>
      );
    case 'ul':
    case 'ol':
      return (
        <View role="list" testID="rich-list" className="gap-1">
          {block.items.map((item, index) => (
            <View key={index} role="listitem" testID="rich-list-item" className="flex-row gap-2">
              <Text aria-hidden className="leading-7">
                {block.t === 'ol' ? `${index + 1}.` : '•'}
              </Text>
              <Text className="flex-1 leading-7">{inlineNodes(item)}</Text>
            </View>
          ))}
        </View>
      );
    case 'map':
      return <MapBlockView block={block} />;
    default:
      return <InlineContent nodes={block.c} />;
  }
}

/** The blocks of a stored value: allowlisted HTML natively, anything unmarked as paragraphs. */
function RichBlocks({ html }: { html: string }) {
  if (!MARKUP.test(html)) {
    return (
      <>
        {htmlParagraphs(html).map((paragraph, index) => (
          <Text key={index} className="leading-7">
            {paragraph}
          </Text>
        ))}
      </>
    );
  }
  return (
    <>
      {richTextBlocks(html).map((block, index) => (
        <Block key={index} block={block} />
      ))}
    </>
  );
}

/**
 * `language` forces the language shown (the editor preview); otherwise the interface language
 * decides.
 */
export function RichText({
  value,
  className,
  language,
}: {
  value: LocalizedValue;
  className?: string;
  language?: 'fr' | 'en';
}) {
  const { t } = useTranslation();
  const interfaceChoice = useLocalized(value);
  const showEnglish = useContentLanguages().includes('en');
  const localized =
    language === undefined
      ? interfaceChoice
      : language === 'en' && value.en && value.en.trim()
        ? { text: value.en, lang: 'en' as const, isFallback: false }
        : { text: value.fr, lang: 'fr' as const, isFallback: language === 'en' };
  return (
    <View className={cn('gap-3', className)} {...({ lang: localized.lang } as object)}>
      <RichBlocks html={localized.text} />
      {localized.isFallback && showEnglish ? (
        <Text variant="muted" className="font-sans-semibold">
          {t('common.frenchOnly')}
        </Text>
      ) : null}
    </View>
  );
}
