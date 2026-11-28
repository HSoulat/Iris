/**
 * The public header and footer (FR-007, FR-008, FR-037, FR-047; feature 005 FR-012, FR-022).
 *
 * Header: the studio logo (or name), the main menu in the owner's published order (feature
 * 005; feature 002's Home, Schedule, Teachers, News, then pages when no appearance is
 * published), then either "Sign in" or the personal menu link, and the appearance and language
 * controls side by side. Below 1024 px the links collapse into a menu button; from 1024 px the
 * links that do not fit go under "More", keeping their order. Below 1024 px the header row holds
 * 44 px icon shortcuts beside the menu button, chosen by `headerShortcuts` (feature 015, contracts
 * §1): My class, Buy a pass, My pass, then the personal menu or Sign in. The studio name shortens
 * with an ellipsis (a logo shows alone), the row stays empty until the session and the offer check
 * are known, and the open phone panel holds only the links and the appearance and language
 * controls; opening a sheet from the row closes the panel first. The menu renders only once the
 * published appearance has settled, so a hidden entry never flashes in.
 * Footer: the studio text, address, contact, and opening details as the owner's toggles allow
 * (feature 007; the address and contact show, hours do not, until a footer is published), the
 * owner's link columns and social links, the information pages in menu order (hidden ones left
 * out), and the legal pages, which are fixed (FR-087). The page scrolls inside the shell, so
 * switching theme or language re-renders in place and keeps the scroll position.
 * Feature 007 (FR-085 to FR-089): menu labels follow `resolveOwnerText`, external entries open in
 * a new tab, and the announcement line renders before the header as a named region (not a live
 * region) that the visitor can close for the rest of the browser session.
 *
 * `HeaderView` is presentational; the Appearance editor's preview renders it with the draft.
 */
import { Image } from 'expo-image';
import { Link, router, usePathname, type Href } from 'expo-router';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import MapPin from 'lucide-react-native/icons/map-pin';
import MenuIcon from 'lucide-react-native/icons/menu';
import X from 'lucide-react-native/icons/x';
import {
  memo,
  useRef,
  useState,
  type ElementRef,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  Platform,
  Pressable,
  Text as NativeText,
  ScrollView,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  publishedAssetUrl,
  type ColorRole,
  type Link as FooterLinkSpec,
  type LocalizedText,
} from '@iris/api-client';

import { useSession } from '../auth/current-user';
import { PersonalMenu } from '../auth/personal-menu';
import { MyPassButton, MyPassHost } from '../bookings/my-pass-panel';
import { MyClassButton } from '../teacher/my-class-button';
import { fitCount, footerPages, resolveNav, type NavEntry } from '../appearance/resolve-nav';
import { SOURCE_INFO, sourceLink } from '../about/source-info';
import { apiBaseUrl } from '../../config/api-base-url';
import { resolveOwnerText, useContentLanguages } from '../../i18n/content-languages';
import { useLocalized } from '../../i18n/localized-text';
import { PreferenceControls } from '../../preferences/controls';
import { Button } from '../../ui/button';
import { LinkPressable } from '../../ui/link-pressable';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { ExternalLink } from '../../ui/external-link';
import { Icon } from '../../ui/icon';
import { NAV_ICONS, NavIcon, type NavIconName } from '../../ui/nav-icons';
import { FOCUS_RING, FOOTER_LINK_FOCUS, LINK_FOCUS } from '../../ui/link-focus';
import { Separator } from '../../ui/separator';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { useStudioName } from '../appearance/published-appearance';
import { headerShortcuts, useHasPublishedOffer, type HeaderShortcut } from './header-shortcuts';
import { footerSwitches, openExternal, showFooterContact } from './contact';
import { StudioNameText } from '../appearance/studio-name';
import {
  announcementSignature,
  isClosed,
  isWithinDates,
  rememberClosed,
  studioToday,
} from './announcement-cookie';
import { PageLoadingProvider } from './page-loading';
import { RichText } from './rich-text';
import { usePublicStudio } from './studio-context';

export const WIDE_LAYOUT = 1024;

export type NavItem = {
  key: string;
  /** The destination's icon from the shared NAV_ICONS map (FR-064, FR-066). */
  icon: NavIconName;
  href: Href;
  label: ReactNode;
  match: (path: string) => boolean;
  /** External entries: the address (opens in a new tab) and the owner's label for it. */
  url?: string;
  externalLabel?: LocalizedText | null;
};

const FIXED_ROUTES = {
  home: { href: '/', match: (p: string) => p === '/' },
  schedule: {
    href: '/schedule',
    match: (p: string) => p.startsWith('/schedule') || p.startsWith('/classes'),
  },
  teachers: { href: '/teachers', match: (p: string) => p.startsWith('/teachers') },
  news: { href: '/news', match: (p: string) => p.startsWith('/news') },
  pricing: { href: '/pricing', match: (p: string) => p.startsWith('/pricing') },
} as const;

/**
 * The owner's text for a language, or null when there is none (FR-089a): see `resolveOwnerText`.
 * `defaultText` is the built-in label an empty English text falls back to.
 */
function useOwnerText(
  value: LocalizedText | null | undefined,
  defaultText?: string,
): string | null {
  const { i18n } = useTranslation();
  const languages = useContentLanguages();
  if (!value) return null;
  return resolveOwnerText(value, defaultText, i18n.language === 'en' ? 'en' : 'fr', languages);
}

/** An owner label with a fallback shown when the owner's text leaves nothing to show. */
function OwnerLabel({
  value,
  defaultText,
  fallback,
}: {
  value: LocalizedText;
  defaultText?: string;
  fallback: ReactNode;
}) {
  const text = useOwnerText(value, defaultText);
  return text === null ? <>{fallback}</> : <Text>{text}</Text>;
}

/** What an external entry shows when the owner gave it no label. */
function addressText(url: string): string {
  return url.replace(/^(https:\/\/|mailto:|tel:)/, '');
}

/** Nav items for resolved entries; fixed labels come from `nav.*`, unless the owner renamed them. */
export function navItems(entries: NavEntry[], t: (key: string) => string): NavItem[] {
  return entries.map((entry) => {
    if (entry.kind === 'fixed') {
      const route = FIXED_ROUTES[entry.key];
      const fallback = t(`nav.${entry.key}`);
      return {
        key: entry.key,
        icon: entry.key,
        href: route.href as Href,
        label: entry.customLabel ? (
          <OwnerLabel value={entry.customLabel} defaultText={fallback} fallback={fallback} />
        ) : (
          fallback
        ),
        match: route.match,
      };
    }
    if (entry.kind === 'external') {
      return {
        key: entry.key,
        icon: 'external-link' as const,
        href: entry.url as Href,
        url: entry.url,
        externalLabel: entry.label,
        label: entry.label ? (
          <OwnerLabel value={entry.label} fallback={addressText(entry.url)} />
        ) : (
          addressText(entry.url)
        ),
        match: () => false,
      };
    }
    const title = <PageLabel title={entry.label} />;
    return {
      key: entry.key,
      icon: 'page' as const,
      href: { pathname: '/pages/[slug]', params: { slug: entry.slug } },
      label: entry.customLabel ? <OwnerLabel value={entry.customLabel} fallback={title} /> : title,
      match: (p: string) => p === `/pages/${entry.slug}`,
    };
  });
}

/** One entry under "More"; external ones also announce that they open outside the app. */
function OverflowItem({ item }: { item: NavItem }) {
  const { t } = useTranslation();
  const external = useOwnerText(item.externalLabel);
  const name = item.url
    ? `${external ?? addressText(item.url)}, ${t('common.opensExternally')}`
    : undefined;
  return (
    <DropdownMenuItem
      accessibilityLabel={name}
      onPress={() => (item.url ? openExternal(item.url) : router.push(item.href))}
    >
      <NavIcon name={item.icon} label={item.key} className="text-ink" />
      <Text>{item.label}</Text>
    </DropdownMenuItem>
  );
}

function useNavItems(): NavItem[] {
  const { t } = useTranslation();
  const { pages, appearance } = usePublicStudio();
  return navItems(resolveNav(appearance, pages), t);
}

/**
 * A custom page's title inside a link label. A plain React Native Text, so it inherits the
 * colour and font of the label around it (header ink, footer ink) instead of the body ink.
 */
export function PageLabel({ title }: { title: LocalizedText }) {
  const localized = useLocalized(title);
  return <NativeText {...({ lang: localized.lang } as object)}>{localized.text}</NativeText>;
}

/**
 * Ink of the header's nav icons (FR-022b): the `menu-icon` role when the header colour is the
 * neutral one (the icons then take the studio colour), else the header ink, which is readable
 * on the coloured header.
 */
export function navIconInk(headerColor: ColorRole | undefined): string {
  return (headerColor ?? 'neutral') === 'neutral' ? 'text-menu-icon' : 'text-header-ink';
}

function NavLink({
  item,
  onPress,
  block,
}: {
  item: NavItem;
  onPress?: () => void;
  block?: boolean;
}) {
  const pathname = usePathname();
  const { appearance } = usePublicStudio();
  const iconInk = navIconInk(appearance?.headerColor);
  const external = useOwnerText(item.externalLabel);
  if (item.url) {
    return (
      <ExternalLink
        href={item.url}
        label={external ?? addressText(item.url)}
        textClassName="text-header-ink"
        icon={item.icon}
        iconClassName={iconInk}
        className={cn('min-h-11 justify-center px-2 py-2', block && 'py-3')}
      />
    );
  }
  const current = item.match(pathname);
  // The current page gets a bar in the header ink, under the link in the header row and at its
  // start in the phone menu, so it reads at a glance whatever header colours the studio picked.
  return (
    <Link href={item.href} asChild onPress={onPress}>
      <LinkPressable
        accessibilityRole="link"
        aria-current={current ? 'page' : undefined}
        className={cn(
          'relative min-h-11 flex-row items-center gap-2 px-2 py-2',
          block && 'py-3',
          LINK_FOCUS,
        )}
      >
        <NavIcon name={item.icon} label={item.key} size="dense" className={iconInk} />
        <Text className={cn('text-header-ink', current && 'font-sans-semibold')}>{item.label}</Text>
        {current ? (
          <View
            testID={`nav-current-${item.key}`}
            aria-hidden
            className={cn(
              'bg-header-ink absolute rounded-full',
              block ? 'bottom-2 left-0 top-2 w-[3px]' : '-bottom-0.5 left-2 right-2 h-[3px]',
            )}
          />
        ) : null}
      </LinkPressable>
    </Link>
  );
}

function SignInButton({ onPress, iconOnly = false }: { onPress?: () => void; iconOnly?: boolean }) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const returnTo = pathname && pathname !== '/sign-in' ? pathname : '/';
  return (
    <Link href={{ pathname: '/sign-in', params: { returnTo } }} asChild onPress={onPress}>
      <Button
        testID="header-sign-in"
        size={iconOnly ? 'touchIcon' : 'touch'}
        className={iconOnly ? 'h-[44px] w-[44px] px-0' : undefined}
        accessibilityRole="link"
        accessibilityLabel={iconOnly ? t('nav.signIn') : undefined}
      >
        {iconOnly ? (
          <Icon as={NAV_ICONS['sign-in']} className="size-5" />
        ) : (
          <Text>{t('nav.signIn')}</Text>
        )}
      </Button>
    </Link>
  );
}

function BuyPassButton({ onPress }: { onPress?: () => void }) {
  const { t } = useTranslation();
  return (
    <Link href="/pricing" asChild onPress={onPress}>
      <Button
        testID="header-buy-pass"
        variant="outline"
        size="touchIcon"
        className="h-[44px] w-[44px] px-0"
        accessibilityRole="link"
        accessibilityLabel={t('header.buyPass')}
      >
        <Icon as={NAV_ICONS.pricing} className="size-5" />
      </Button>
    </Link>
  );
}

/** The wide header's account action: the dropdown menu or "Sign in". */
function AccountAction() {
  const session = useSession();
  if (session.status === 'signed-in') return <PersonalMenu user={session.user} />;
  return <SignInButton />;
}

/** One phone header shortcut; `onPress` closes the open phone panel first (contracts §1). */
function ShortcutButton({ kind, onPress }: { kind: HeaderShortcut; onPress?: () => void }) {
  const session = useSession();
  switch (kind) {
    case 'myClass':
      return <MyClassButton onPress={onPress} />;
    case 'buyPass':
      return <BuyPassButton onPress={onPress} />;
    case 'myPass':
      return <MyPassButton onPress={onPress} />;
    case 'personalMenu':
      return session.status === 'signed-in' ? (
        <PersonalMenu user={session.user} onOpen={onPress} onNavigate={onPress} />
      ) : null;
    case 'signIn':
      return <SignInButton onPress={onPress} iconOnly />;
  }
}

/** The phone header row's shortcuts. Empty (no layout shift) while the session or offers load. */
function PhoneShortcuts({ onPress }: { onPress?: () => void }) {
  const shortcuts = headerShortcuts(useSession(), useHasPublishedOffer());
  return (
    <>
      {shortcuts.map((kind) => (
        <ShortcutButton key={kind} kind={kind} onPress={onPress} />
      ))}
    </>
  );
}

export interface HeaderViewProps {
  studioName: string;
  /** The logo URL; the studio name is its text alternative (FR-022). */
  logoUrl?: string | null;
  items: NavItem[];
  wide: boolean;
  /** Render one link; the live header uses router links, the preview inert labels. */
  renderItem: (item: NavItem, options: { block?: boolean; onPress?: () => void }) => ReactNode;
  /** Preference controls and the account action, live header only. */
  actions?: (options: { onPress?: () => void }) => ReactNode;
  /** Shown beside the menu button below 1024 px instead of inside the menu (the student's
   * "Mes séances" button, so it stays one tap away on a phone). `onPress` closes the open menu,
   * so what the button opens (the My pass sheet) is not left in front of the menu. */
  pinned?: (options: { onPress?: () => void }) => ReactNode;
  /** Whether the menu may render yet (the published appearance has settled). */
  menuReady?: boolean;
  /** Start with the phone menu open (preview). */
  initiallyOpen?: boolean;
  /** The brand links home on the live site; the preview leaves it inert. */
  homeHref?: Href;
  /** The first header item, so closing the announcement can move focus here. */
  brandRef?: Ref<ElementRef<typeof LinkPressable>>;
  /** The studio data finished loading, so a missing name shows no skeleton (T150). */
  nameSettled?: boolean;
}

/** The presentational header shared by the public site and the Appearance preview. */
export function HeaderView({
  studioName,
  logoUrl,
  items,
  wide,
  renderItem,
  actions,
  pinned,
  menuReady = true,
  initiallyOpen = false,
  homeHref,
  brandRef,
  nameSettled = false,
}: HeaderViewProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(initiallyOpen);
  const [available, setAvailable] = useState<number | null>(null);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const close = () => setOpen(false);
  const measured = items.every((item) => widths[item.key] !== undefined) && available !== null;
  const shown = measured
    ? fitCount(
        items.map((item) => widths[item.key]),
        available,
      )
    : items.length;
  const overflow = items.slice(shown);

  const brand = logoUrl ? (
    <Image
      source={{ uri: logoUrl }}
      alt={studioName}
      accessibilityLabel={studioName}
      contentFit="contain"
      style={{ height: 40, width: 120 }}
    />
  ) : (
    <StudioNameText
      name={studioName}
      settled={nameSettled}
      numberOfLines={1}
      className="font-display text-header-ink min-w-0 flex-1 text-2xl"
    />
  );
  // At 200% text on a 320 px screen the studio name is wider than the space left beside the menu
  // button: the brand shrinks and its name wraps instead of pushing the page sideways (FR-003).

  return (
    <View testID="site-header" role="banner" className="bg-header-bg border-divider border-b">
      <View className="mx-auto w-full max-w-6xl flex-row items-center justify-between gap-3 px-4 py-3">
        {homeHref ? (
          <Link href={homeHref} asChild>
            <LinkPressable
              ref={brandRef}
              testID="header-brand"
              accessibilityRole="link"
              accessibilityLabel={studioName || t('nav.home')}
              className={cn(
                'min-h-11 min-w-0 shrink justify-center',
                !wide && 'flex-1',
                LINK_FOCUS,
              )}
            >
              {brand}
            </LinkPressable>
          </Link>
        ) : (
          <View className={cn('min-w-0 shrink', !wide && 'flex-1')}>{brand}</View>
        )}
        {wide && menuReady ? (
          <View
            role="navigation"
            aria-label={t('nav.main')}
            className="flex-1 flex-row items-center gap-1 overflow-hidden"
            onLayout={(event) => setAvailable(event.nativeEvent.layout.width)}
          >
            {/* Invisible copy used to measure each link once; never focusable or announced. */}
            <View
              aria-hidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
              className="absolute left-0 top-0 flex-row opacity-0"
            >
              {items.map((item) => (
                <View
                  key={item.key}
                  className="flex-row items-center gap-2 px-2 py-2"
                  onLayout={(event) => {
                    const width = event.nativeEvent.layout.width;
                    setWidths((current) =>
                      current[item.key] === width ? current : { ...current, [item.key]: width },
                    );
                  }}
                >
                  <NavIcon name={item.icon} label={item.key} size="dense" />
                  <Text>{item.label}</Text>
                </View>
              ))}
            </View>
            {items.slice(0, shown).map((item) => (
              <View key={item.key}>{renderItem(item, {})}</View>
            ))}
            {overflow.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="touch">
                    <Text>{t('nav.more')}</Text>
                    <Icon as={ChevronDown} className="text-header-ink size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {overflow.map((item) => (
                    <OverflowItem key={item.key} item={item} />
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </View>
        ) : null}
        <View className={cn('shrink-0 flex-row items-center', wide ? 'gap-2' : 'gap-1')}>
          {wide ? (
            actions?.({})
          ) : (
            <>
              {pinned?.({ onPress: close })}
              <Button
                variant="ghost"
                size="touchIcon"
                // A fixed 44 px target: in rem it would double with 200 % text and push the
                // shortcuts off a 320 px row (FR-020).
                className="h-[44px] w-[44px]"
                onPress={() => setOpen((value) => !value)}
                accessibilityLabel={open ? t('nav.closeMenu') : t('nav.openMenu')}
                aria-expanded={open}
              >
                <Icon as={open ? X : MenuIcon} className="text-header-ink size-6" />
              </Button>
            </>
          )}
        </View>
      </View>
      {!wide && open ? (
        <View
          role="navigation"
          aria-label={t('nav.main')}
          className="border-divider gap-1 border-t px-4 pb-4 pt-2"
        >
          {menuReady
            ? items.map((item) => (
                <View key={item.key}>{renderItem(item, { block: true, onPress: close })}</View>
              ))
            : null}
          {actions ? (
            <>
              <Separator className="my-2" />
              <View className="flex-row flex-wrap items-center justify-between gap-3">
                {actions({ onPress: close })}
              </View>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Memoized: the group layout re-renders on every route change, the header must not (FR-079). */
const Header = memo(function Header({
  brandRef,
}: {
  brandRef: Ref<ElementRef<typeof LinkPressable>>;
}) {
  const { width } = useWindowDimensions();
  const wide = width >= WIDE_LAYOUT;
  const { studio, appearance, appearanceSettled, loaded } = usePublicStudio();
  const studioName = useStudioName(studio?.name);
  const items = useNavItems();
  const baseUrl = apiBaseUrl();
  const logoUrl =
    appearance?.logo && baseUrl ? publishedAssetUrl(baseUrl, appearance.logo.id) : null;
  return (
    <HeaderView
      studioName={studioName}
      nameSettled={loaded}
      logoUrl={logoUrl}
      items={items}
      wide={wide}
      menuReady={appearanceSettled}
      homeHref="/"
      brandRef={brandRef}
      renderItem={(item, options) => <NavLink item={item} {...options} />}
      pinned={({ onPress }) => <PhoneShortcuts onPress={onPress} />}
      actions={() => (
        <>
          <PreferenceControls />
          {wide ? (
            <>
              <MyClassButton />
              <MyPassButton />
              <AccountAction />
            </>
          ) : null}
        </>
      )}
    />
  );
});

const Footer = memo(function Footer() {
  const { t } = useTranslation();
  const { studio, presentation, pages, appearance } = usePublicStudio();
  const studioName = useStudioName(studio?.name);
  const info = presentation?.practicalInfo;
  const directions = useLocalized(info?.directions ?? { fr: '', en: null });
  const hours = useLocalized(info?.openingNotes ?? { fr: '', en: null });
  const config = appearance?.footer ?? null;
  // Without a published footer the profile shows as before (address, contact), not the hours.
  const { showAddress, showHours } = footerSwitches(config);
  const showContact = showFooterContact(appearance);
  const columns = config?.columns ?? [];
  const social = (config?.social ?? []).filter((item) => item.enabled !== false);
  // Explore: the visible fixed routes of the menu (not Home), then About.
  const explore = navItems(
    resolveNav(appearance, pages).filter((entry) => entry.kind === 'fixed' && entry.key !== 'home'),
    t,
  );
  const showDirections = showAddress && !!directions.text;
  const showHoursText = showHours && !!hours.text;
  const mapAddress = showAddress ? (info?.address ?? '') : '';
  const year = new Date().getFullYear();
  return (
    <View role="contentinfo" className="bg-footer-bg border-divider mt-12 border-t">
      <View className="mx-auto w-full max-w-6xl flex-row flex-wrap gap-8 px-4 py-8">
        <View testID="footer-section-studio" className="min-w-64 flex-1 gap-1">
          <StudioNameText
            name={studioName}
            className="font-display text-footer-ink text-xl"
            skeletonClassName="h-7 w-28"
          />
          {config?.text?.fr?.trim() ? (
            <RichText value={config.text} className="text-footer-ink" />
          ) : null}
          {showAddress && info?.address ? (
            <Text className="text-footer-ink">{info.address}</Text>
          ) : null}
          {showContact && info?.phone ? (
            <Text className="text-footer-ink">{info.phone}</Text>
          ) : null}
          {showContact && info?.email ? (
            <Text className="text-footer-ink">{info.email}</Text>
          ) : null}
          {social.length > 0 ? (
            <View
              role="group"
              aria-label={t('publicChrome.social.label')}
              className="flex-row flex-wrap gap-x-4"
            >
              {social.map((item) => (
                <ExternalLink
                  key={item.network}
                  testID={`footer-social-${item.network}`}
                  href={item.url}
                  label={t(`publicChrome.social.${item.network}`)}
                  textClassName="text-footer-ink underline"
                  icon={item.network}
                  iconClassName="text-footer-ink"
                  focusClassName={FOOTER_LINK_FOCUS}
                />
              ))}
            </View>
          ) : null}
          {showDirections || showHoursText || !!mapAddress ? (
            <View testID="footer-section-hours" className="mt-4 gap-1">
              <Text role="heading" aria-level={2} className="text-footer-ink font-sans-semibold">
                {t('footer.sections.hours')}
              </Text>
              {showHoursText ? (
                <Text className="text-footer-ink" {...({ lang: hours.lang } as object)}>
                  {hours.text}
                </Text>
              ) : null}
              {showDirections ? (
                <Text className="text-footer-ink" {...({ lang: directions.lang } as object)}>
                  {directions.text}
                </Text>
              ) : null}
              {mapAddress ? (
                <Button
                  testID="footer-directions"
                  variant="outline"
                  size="lg"
                  role="link"
                  accessibilityLabel={`${t('footer.directions')}, ${t('common.opensExternally')}`}
                  className={cn(
                    'border-footer-ink min-h-11 self-start bg-transparent',
                    FOOTER_LINK_FOCUS,
                  )}
                  onPress={() =>
                    openExternal(
                      `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(mapAddress)}`,
                    )
                  }
                >
                  <Icon as={MapPin} className="text-footer-ink size-4" />
                  <Text className="text-footer-ink">{t('footer.directions')}</Text>
                </Button>
              ) : null}
            </View>
          ) : null}
        </View>
        <View testID="footer-section-explore" className="min-w-48 gap-1">
          <Text role="heading" aria-level={2} className="text-footer-ink font-sans-semibold">
            {t('footer.sections.explore')}
          </Text>
          {explore.map((item) => (
            <Link key={item.key} href={item.href} asChild>
              <LinkPressable
                accessibilityRole="link"
                testID={`footer-explore-${item.key}`}
                className={cn('min-h-11 justify-center', FOOTER_LINK_FOCUS)}
              >
                <Text className="text-footer-ink underline">{item.label}</Text>
              </LinkPressable>
            </Link>
          ))}
        </View>
        {columns.map((column, index) => (
          <FooterColumnView key={index} column={column} testID={`footer-column-${index}`} />
        ))}
        <View testID="footer-section-information" className="min-w-48 gap-1">
          <Text role="heading" aria-level={2} className="text-footer-ink font-sans-semibold">
            {t('footer.sections.information')}
          </Text>
          {footerPages(appearance, pages).map((page) => (
            <Link
              key={page.id}
              href={{ pathname: '/pages/[slug]', params: { slug: page.slug } }}
              asChild
            >
              <LinkPressable
                accessibilityRole="link"
                className={cn('min-h-11 justify-center', FOOTER_LINK_FOCUS)}
              >
                <Text className="text-footer-ink underline">
                  <PageLabel title={page.title} />
                </Text>
              </LinkPressable>
            </Link>
          ))}
          <FooterLink href="/legal/terms" label={t('footer.terms')} />
          <FooterLink href="/legal/privacy" label={t('footer.privacy')} />
          <FooterLink href="/legal/cancellation" label={t('footer.cancellation')} />
        </View>
      </View>
      <View testID="footer-bottom" className="border-divider border-t">
        <View className="mx-auto w-full max-w-6xl px-4 py-4">
          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
            <Text className="text-footer-ink text-sm">
              {t('footer.bottom', { year, studio: studioName })}
            </Text>
            <Text aria-hidden className="text-footer-ink text-sm">
              ·
            </Text>
            <FooterLink testID="footer-about" href="/about" label={t('footer.about')} small />
            <Text aria-hidden className="text-footer-ink text-sm">
              ·
            </Text>
            {/* Feature 006: fixed entries, outside footerPages() so the appearance cannot hide them. */}
            <ExternalLink
              testID="footer-source-code"
              href={sourceLink(SOURCE_INFO)}
              label={t('footer.sourceCode')}
              // On web this is a raw <a>, which defaults to a row flexbox while RN views default to a
              // column: `flex-col` makes `justify-center` centre it vertically like the About link.
              className="flex min-h-11 flex-col justify-center"
              textClassName="text-footer-ink text-sm underline"
            />
          </View>
        </View>
      </View>
    </View>
  );
});

function FooterColumnView({
  column,
  testID,
}: {
  column: { title: LocalizedText; links: FooterLinkSpec[] };
  testID: string;
}) {
  const title = useLocalized(column.title);
  return (
    <View testID={testID} className="min-w-48 gap-1">
      <Text className="text-footer-ink font-sans-semibold" {...({ lang: title.lang } as object)}>
        {title.text}
      </Text>
      {column.links.map((link, index) => (
        <FooterColumnLink key={index} link={link} />
      ))}
    </View>
  );
}

function FooterColumnLink({ link }: { link: FooterLinkSpec }) {
  const { t } = useTranslation();
  const { pages } = usePublicStudio();
  const external = useOwnerText(link.kind === 'external' ? link.label : null);
  if (link.kind === 'external') {
    return (
      <ExternalLink
        href={link.url}
        label={external ?? addressText(link.url)}
        textClassName="text-footer-ink underline"
        focusClassName={FOOTER_LINK_FOCUS}
      />
    );
  }
  if (link.kind === 'route') {
    return <FooterLink href={FIXED_ROUTES[link.route].href} label={t(`nav.${link.route}`)} />;
  }
  const page = pages.find((candidate) => candidate.id === link.pageId);
  if (!page) return null;
  return (
    <Link href={{ pathname: '/pages/[slug]', params: { slug: page.slug } }} asChild>
      <LinkPressable accessibilityRole="link" className={cn('py-1', FOOTER_LINK_FOCUS)}>
        <Text className="text-footer-ink underline">
          <PageLabel title={page.title} />
        </Text>
      </LinkPressable>
    </Link>
  );
}

function FooterLink({
  href,
  label,
  testID,
  small,
}: {
  href: Href;
  label: string;
  testID?: string;
  small?: boolean;
}) {
  return (
    <Link href={href} asChild>
      <LinkPressable
        accessibilityRole="link"
        testID={testID}
        className={cn('min-h-11 justify-center', FOOTER_LINK_FOCUS)}
      >
        <Text className={cn('text-footer-ink underline', small && 'text-sm')}>{label}</Text>
      </LinkPressable>
    </Link>
  );
}

/**
 * The announcement line (FR-085): first in reading and focus order, a named region that is not a
 * live region. Shown only between its dates in the studio time zone, and not after the visitor
 * closed this exact announcement (see `announcement-cookie.ts`). With cookies blocked the close
 * lasts for this page view only.
 */
function AnnouncementBar({ onClosed }: { onClosed: () => void }) {
  const { t } = useTranslation();
  const { appearance, appearanceSettled, timeZone } = usePublicStudio();
  const announcement = appearance?.announcement ?? null;
  const text = useLocalized(announcement?.text ?? { fr: '', en: null });
  const [closedHere, setClosedHere] = useState<string | null>(null);
  if (!announcement || !appearanceSettled || !text.text.trim()) return null;
  if (!isWithinDates(announcement, studioToday(timeZone))) return null;
  const signature = announcementSignature(announcement);
  if (closedHere === signature || isClosed(signature)) return null;
  const url = announcement.url;
  const message = (
    <Text className="text-header-ink" {...({ lang: text.lang } as object)}>
      {text.text}
    </Text>
  );
  return (
    <View
      role="region"
      aria-label={t('publicChrome.announcement.region')}
      testID="announcement"
      className="bg-header-bg border-divider border-b"
    >
      <View className="mx-auto w-full max-w-6xl flex-row items-center justify-between gap-3 px-4 py-2">
        <View className="flex-1">
          {url && url.startsWith('/') ? (
            <Link href={url as Href} asChild>
              <LinkPressable accessibilityRole="link" className={cn('py-1', LINK_FOCUS)}>
                <Text className="text-header-ink underline" {...({ lang: text.lang } as object)}>
                  {text.text}
                </Text>
              </LinkPressable>
            </Link>
          ) : url ? (
            <ExternalLink href={url} label={text.text} textClassName="text-header-ink underline" />
          ) : (
            message
          )}
        </View>
        <Button
          variant="ghost"
          size="touchIcon"
          testID="announcement-close"
          accessibilityLabel={t('publicChrome.announcement.close')}
          onPress={() => {
            rememberClosed(signature);
            setClosedHere(signature);
            onClosed();
          }}
        >
          <Icon as={X} className="text-header-ink size-5" />
        </Button>
      </View>
    </View>
  );
}

/**
 * « Skip to content » (T164): the first tab stop, hidden until focused, then moves focus to the
 * main region. On web the region gets `tabindex=-1` so it can take focus.
 * Hidden it is also transparent and not a pointer target: its translation parks it over the
 * environment banner, where it would overlap the banner's links (axe target-size).
 */
function SkipLink({ mainRef }: { mainRef: RefObject<ElementRef<typeof View> | null> }) {
  const { t } = useTranslation();
  return (
    <Pressable
      role="link"
      testID="skip-to-content"
      accessibilityLabel={t('nav.skipToContent')}
      onPress={() => {
        const main = mainRef.current as unknown as {
          setAttribute?: (name: string, value: string) => void;
          focus?: () => void;
        } | null;
        main?.setAttribute?.('tabindex', '-1');
        main?.focus?.();
      }}
      className={cn(
        'bg-surface absolute left-2 top-2 z-50 rounded-md px-4 py-2',
        Platform.select({
          web: `pointer-events-none -translate-y-[200%] opacity-0 focus-visible:pointer-events-auto focus-visible:translate-y-0 focus-visible:opacity-100 ${FOCUS_RING}`,
        }),
      )}
    >
      <Text>{t('nav.skipToContent')}</Text>
    </Pressable>
  );
}

/**
 * Announcement, header, scrolling content, and footer around every public screen. The main
 * region fills the scroll content (`flex-1` in `min-h-full grow`), so a short page keeps the
 * footer at the bottom of the window without a blank zone. The footer is not rendered while a
 * screen reports loading (`usePublicPageLoading`, T142); it mounts once the page has loaded, and
 * a newly inserted node is not a layout shift (CLS, SC-006). `mt-12` keeps content off it. It also
 * waits for the studio data and the published appearance: its address, links and columns come
 * from them, so a footer shown earlier grows when they arrive and shifts (T156, T157).
 */
export function PublicShell({ children }: { children: ReactNode }) {
  const brandRef = useRef<ElementRef<typeof LinkPressable>>(null);
  const { loaded, appearanceSettled } = usePublicStudio();
  const studioReady = loaded && appearanceSettled;
  const mainRef = useRef<ElementRef<typeof View>>(null);
  return (
    <View className="bg-surface flex-1">
      <SkipLink mainRef={mainRef} />
      <AnnouncementBar onClosed={() => brandRef.current?.focus()} />
      <Header brandRef={brandRef} />
      <MyPassHost />
      <PageLoadingProvider>
        {(footerReady) => (
          <ScrollView className="flex-1" contentContainerClassName="min-h-full grow">
            <View
              ref={mainRef}
              nativeID="main-content"
              role="main"
              testID="public-main"
              className="w-full flex-1"
            >
              {children}
            </View>
            {footerReady && studioReady ? <Footer /> : null}
          </ScrollView>
        )}
      </PageLoadingProvider>
    </View>
  );
}
