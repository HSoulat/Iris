/**
 * Live preview of the draft appearance (feature 005, FR-016; research §13).
 *
 * Each frame renders the draft through Uniwind's `ScopedTheme` (light or dark) and
 * `ScopedVariables` (the draft's 13 colour tokens plus the colour roles of its intensity), so the rest of the admin screen keeps the
 * published colours. It shows the header and menu, the home-page section order, a class card,
 * buttons, a form field with an error, and the status badges (with icons, FR-041). Feature 010
 * (FR-022b) adds a page-title band, a section band and a highlighted card, so the effect of the
 * colour intensity shows before publishing. Feature 007
 * adds a student screen sample, an admin screen sample, and the footer: its text, columns,
 * social links, and the always-present legal, "Source code", and "About" links (FR-086, FR-087).
 *
 * From 1024 px both themes are shown side by side; below, a Light / Dark switch picks one.
 * The Phone (360 px) / Desktop (1280 px) switch sets the frame width; a desktop frame wider than
 * the space is scaled down, never scrolled sideways. The preview contains no links, so nothing
 * in it navigates away from the editor.
 */
import type { Footer, HomeSectionKey, MenuEntry, ThemeTokens } from '@iris/api-client';
import Clock from 'lucide-react-native/icons/clock';
import Lock from 'lucide-react-native/icons/lock';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWindowDimensions, View } from 'react-native';
import { ScopedTheme, ScopedVariables } from 'uniwind';

import { RichText } from '../public-catalog/rich-text';
import { HeaderView, navItems, type NavItem } from '../public-catalog/public-shell';
import { AvailabilityBadge } from '../../ui/availability-badge';
import { useContentLanguages } from '../../i18n/content-languages';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { StatusBadge } from '../../ui/status-badge';
import { Text } from '../../ui/text';
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group';
import { cssVariables } from './published-appearance';
import { resolveNav } from './resolve-nav';

export const PHONE_WIDTH = 360;
export const DESKTOP_WIDTH = 1280;
const WIDE_SCREEN = 1024;

type Theme = 'light' | 'dark';
type Device = 'phone' | 'desktop';

export interface PreviewProps {
  tokens: ThemeTokens;
  menu: MenuEntry[];
  /** Visible sections in order. */
  sections: HomeSectionKey[];
  logoUrl: string | null;
  studioName: string;
  /** Feature 007: the draft footer; null or absent = the built-in footer. */
  footer?: Footer | null;
  /** Width available to the preview panel. */
  availableWidth?: number;
}

const SECTION_TITLES: Partial<Record<HomeSectionKey, string>> = {
  next_class: 'home.nextClass',
  upcoming_classes: 'home.nextClasses',
  teachers: 'home.teachers',
  news: 'home.news',
  pricing: 'nav.pricing',
};

const LOCKED_FOOTER_LINKS = ['footer.terms', 'footer.privacy', 'footer.sourceCode', 'footer.about'];

/** The footer as the public site draws it, from the draft; nothing in it is a link. */
function FooterSample({ footer }: { footer?: Footer | null }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const showEnglish = useContentLanguages().includes('en');
  const text = (value: { fr: string; en: string | null }) =>
    (language === 'en' && showEnglish && value.en) || value.fr;
  return (
    <View
      role="group"
      aria-label={t('branding.footer.preview.footer')}
      className="bg-footer-bg border-divider gap-3 border-t p-4"
    >
      {footer?.text && (footer.text.fr || footer.text.en) ? (
        <RichText value={{ fr: footer.text.fr ?? '', en: footer.text.en ?? null }} />
      ) : null}
      {(footer?.columns ?? []).map((column, index) => (
        <View key={index} className="gap-1">
          <Text className="text-footer-ink font-sans-semibold">{text(column.title)}</Text>
          {column.links.map((link, at) => (
            <Text key={at} className="text-footer-ink underline">
              {link.kind === 'external'
                ? text(link.label)
                : link.kind === 'route'
                  ? t(`nav.${link.route}`)
                  : t('branding.footer.pageLink')}
            </Text>
          ))}
        </View>
      ))}
      {(footer?.social ?? []).length > 0 ? (
        <View className="flex-row flex-wrap gap-x-4">
          {(footer?.social ?? []).map((item, index) => (
            <Text key={index} className="text-footer-ink underline">
              {t(`publicChrome.social.${item.network}`)}
            </Text>
          ))}
        </View>
      ) : null}
      <View className="flex-row flex-wrap gap-x-4">
        {LOCKED_FOOTER_LINKS.map((key) => (
          <View key={key} className="flex-row items-center gap-1">
            <Icon as={Lock} className="text-footer-ink size-3" />
            <Text className="text-footer-ink">{t(key)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function Frame({
  theme,
  device,
  width,
  ...props
}: PreviewProps & { theme: Theme; device: Device; width: number }) {
  const { t } = useTranslation();
  const frameWidth = device === 'phone' ? PHONE_WIDTH : DESKTOP_WIDTH;
  const scale = Math.min(1, width / frameWidth);
  const items: NavItem[] = navItems(
    resolveNav(
      {
        isDefault: false,
        version: 0,
        tokens: props.tokens,
        menu: props.menu,
        homeSections: [],
        logo: null,
        hasIcon: false,
      },
      [],
    ),
    t,
  );
  return (
    <View
      role="group"
      aria-label={t('branding.preview.label', {
        theme: t(`appearance.${theme}`),
        width: t(`branding.preview.${device}`),
      })}
      style={{
        width: frameWidth * scale,
        height: (device === 'phone' ? 720 : 760) * scale,
        overflow: 'hidden',
      }}
    >
      <View
        style={{
          width: frameWidth,
          transform: [{ scale }],
          transformOrigin: 'top left',
        }}
      >
        <ScopedTheme theme={theme}>
          <ScopedVariables variables={cssVariables(props.tokens, theme)}>
            <View className="bg-surface border-divider overflow-hidden rounded-card border">
              <HeaderView
                studioName={props.studioName}
                logoUrl={props.logoUrl}
                items={items}
                wide={device === 'desktop'}
                initiallyOpen={device === 'phone'}
                renderItem={(item, { block }) => (
                  <View className={block ? 'px-2 py-3' : 'px-2 py-2'}>
                    <Text
                      className={
                        item.key === 'home' ? 'text-primary font-sans-semibold' : 'text-ink'
                      }
                    >
                      {item.label}
                    </Text>
                  </View>
                )}
              />
              <View
                testID="preview-page-title-band"
                className="bg-page-header-bg border-divider border-b p-4"
              >
                <Text className="font-display text-ink text-2xl">
                  {t('branding.preview.pageTitle')}
                </Text>
              </View>
              <View className="gap-4 p-4">
                <View className="bg-card border-divider gap-2 rounded-card border p-4">
                  <Text className="font-display text-primary text-3xl">{props.studioName}</Text>
                  <Text className="text-muted">{t('branding.preview.introduction')}</Text>
                  <Button disabled className="self-start opacity-100">
                    <Text>{t('home.findClass')}</Text>
                  </Button>
                </View>
                {props.sections.flatMap((key) => {
                  const title = SECTION_TITLES[key];
                  return title
                    ? [
                        <Text key={key} className="font-display text-ink text-xl">
                          {t(title)}
                        </Text>,
                      ]
                    : [];
                })}
                <View
                  testID="preview-section-band"
                  className="bg-section-bg border-divider gap-1 border-y p-4"
                >
                  <Text className="font-display text-ink text-xl">
                    {t('branding.preview.sectionBand')}
                  </Text>
                  <Text className="text-muted">{t('branding.preview.sectionBandHint')}</Text>
                </View>
                <View
                  testID="preview-highlight-card"
                  className="bg-card-highlight border-divider gap-1 rounded-card border p-4"
                >
                  <Text className="font-display text-xl">
                    {t('branding.preview.highlightCard')}
                  </Text>
                  <Text className="text-muted">{t('branding.preview.highlightCardHint')}</Text>
                </View>
                <View className="bg-card border-divider gap-2 rounded-card border p-4">
                  <Text className="font-display text-xl">{t('branding.preview.classTitle')}</Text>
                  <View className="flex-row items-center gap-2">
                    <Icon as={Clock} className="text-muted size-4" />
                    <Text className="text-muted">{t('branding.preview.classTime')}</Text>
                  </View>
                  <AvailabilityBadge remaining={2} capacity={10} />
                </View>
                <View className="flex-row flex-wrap gap-2">
                  <Button disabled className="opacity-100">
                    <Text>{t('branding.preview.primary')}</Text>
                  </Button>
                  <Button variant="outline" disabled className="opacity-100">
                    <Text>{t('branding.preview.secondary')}</Text>
                  </Button>
                  <Button variant="destructive" disabled className="opacity-100">
                    <Text>{t('branding.preview.destructive')}</Text>
                  </Button>
                </View>
                <View className="gap-1.5">
                  <Label nativeID={`preview-${theme}-${device}-email`}>
                    {t('branding.preview.field')}
                  </Label>
                  <Input
                    aria-labelledby={`preview-${theme}-${device}-email`}
                    aria-invalid
                    value="marie@"
                    editable={false}
                    className="opacity-100"
                  />
                  <Text className="text-danger text-sm">{t('branding.preview.fieldError')}</Text>
                </View>
                <View
                  role="group"
                  aria-label={t('branding.footer.preview.student')}
                  className="bg-card border-divider gap-2 rounded-card border p-4"
                >
                  <Text className="font-display text-xl">
                    {t('branding.footer.preview.studentHeading')}
                  </Text>
                  <Text>{t('branding.footer.preview.studentClass')}</Text>
                  <Text className="text-muted">{t('branding.footer.preview.studentTime')}</Text>
                  <StatusBadge tone="success" label={t('branding.preview.success')} />
                </View>
                <View
                  role="group"
                  aria-label={t('branding.footer.preview.admin')}
                  className="bg-card border-divider gap-2 rounded-card border p-4"
                >
                  <Text className="font-display text-xl">
                    {t('branding.footer.preview.adminHeading')}
                  </Text>
                  <View className="border-divider flex-row items-center justify-between border-b pb-2">
                    <Text>{t('branding.footer.preview.adminRow')}</Text>
                    <StatusBadge tone="success" label={t('branding.footer.preview.adminStatus')} />
                  </View>
                  <Button size="sm" disabled className="self-start opacity-100">
                    <Text>{t('branding.preview.primary')}</Text>
                  </Button>
                </View>
                <View className="flex-row flex-wrap gap-2">
                  <StatusBadge tone="success" label={t('branding.preview.success')} />
                  <StatusBadge tone="warning" label={t('branding.preview.warning')} />
                  <StatusBadge tone="danger" label={t('branding.preview.danger')} />
                </View>
              </View>
              <FooterSample footer={props.footer} />
            </View>
          </ScopedVariables>
        </ScopedTheme>
      </View>
    </View>
  );
}

export function AppearancePreview(props: PreviewProps) {
  const { t } = useTranslation();
  const { width: windowWidth } = useWindowDimensions();
  const [theme, setTheme] = useState<Theme>('light');
  const [device, setDevice] = useState<Device>('desktop');
  const sideBySide = windowWidth >= WIDE_SCREEN;
  const available = props.availableWidth ?? Math.min(windowWidth - 32, 640);
  const themes: Theme[] = sideBySide ? ['light', 'dark'] : [theme];
  const frameWidth = sideBySide ? (available - 16) / 2 : available;

  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap items-center gap-3">
        {!sideBySide ? (
          <ToggleGroup
            type="single"
            value={theme}
            onValueChange={(value) => value && setTheme(value as Theme)}
            aria-label={t('appearance.label')}
          >
            <ToggleGroupItem value="light" aria-label={t('appearance.light')}>
              <Text>{t('appearance.light')}</Text>
            </ToggleGroupItem>
            <ToggleGroupItem value="dark" aria-label={t('appearance.dark')}>
              <Text>{t('appearance.dark')}</Text>
            </ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        <ToggleGroup
          type="single"
          value={device}
          onValueChange={(value) => value && setDevice(value as Device)}
          aria-label={t('branding.preview.size')}
        >
          <ToggleGroupItem value="phone" aria-label={t('branding.preview.phone')}>
            <Text>{t('branding.preview.phone')}</Text>
          </ToggleGroupItem>
          <ToggleGroupItem value="desktop" aria-label={t('branding.preview.desktop')}>
            <Text>{t('branding.preview.desktop')}</Text>
          </ToggleGroupItem>
        </ToggleGroup>
      </View>
      <View className="flex-row flex-wrap gap-4">
        {themes.map((name) => (
          <Frame key={name} {...props} theme={name} device={device} width={frameWidth} />
        ))}
      </View>
    </View>
  );
}
