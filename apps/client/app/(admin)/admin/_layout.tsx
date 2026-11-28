/**
 * The admin area (FR-022 to FR-024, 007 FR-002 to FR-004). From 1024 px a sidebar of
 * `min(20vw, 240px)` that collapses to a 64 px icon rail (the choice is kept on the device);
 * below that a header button opens the menu as a sheet over the page, which stays mounted; the
 * phone header keeps the studio name on one line beside the icon-only personal menu and the menu
 * button (015), and the sheet closes when the layout turns wide. The
 * menu is grouped (`menu.ts`) and the current section is marked `aria-current="page"`.
 * Only owners and professors get here; anyone else goes home, and a signed-out visitor goes to
 * sign-in and comes back. Every screen is wrapped in the section guard.
 */
import * as DialogPrimitive from '@rn-primitives/dialog';
import {
  Link,
  Navigator,
  Redirect,
  Slot,
  useGlobalSearchParams,
  usePathname,
  type Href,
} from 'expo-router';
import MenuIcon from 'lucide-react-native/icons/menu';
import PanelLeftClose from 'lucide-react-native/icons/panel-left-close';
import PanelLeftOpen from 'lucide-react-native/icons/panel-left-open';
import X from 'lucide-react-native/icons/x';
import { memo, useEffect, useRef, useState, type Ref, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSession } from '../../../src/features/auth/current-user';
import { returnToFor } from '../../../src/features/auth/return-to';
import { PersonalMenu } from '../../../src/features/auth/personal-menu';
import { AccessEnded } from '../../../src/features/admin/access-ended';
import { SectionGuard } from '../../../src/features/admin/guard';
import {
  adminRoleOf,
  groupedSections,
  sectionForPath,
  type AdminRole,
} from '../../../src/features/admin/menu';
import { WIDE_LAYOUT } from '../../../src/features/public-catalog/public-shell';
import { useStudioName } from '../../../src/features/appearance/published-appearance';
import { StudioNameText } from '../../../src/features/appearance/studio-name';
import { usePublicStudio } from '../../../src/features/public-catalog/studio-context';
import {
  loadAdminMenu,
  setAdminMenuCollapsed,
  useAdminMenuCollapsed,
} from '../../../src/preferences/admin-menu';
import { Button } from '../../../src/ui/button';
import { LinkPressable } from '../../../src/ui/link-pressable';
import { DialogOverlay, DialogPortal } from '../../../src/ui/dialog';
import { Icon } from '../../../src/ui/icon';
import { NavIcon, type NavIconName } from '../../../src/ui/nav-icons';
import { LoadingSkeleton } from '../../../src/ui/states';
import { Text } from '../../../src/ui/text';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../src/ui/tooltip';
import { cn } from '../../../src/ui/utils';

const RAIL_WIDTH = 64;

const ITEM_FOCUS = Platform.select({
  web: 'hover:bg-divider focus-visible:outline-2 focus-visible:outline-primary',
});

type FocusRef = Ref<View>;

/** One menu entry. The full label is its accessible name and shows in a tooltip. */
function MenuEntry({
  label,
  icon,
  href,
  active = false,
  rail,
  tooltip = true,
  onNavigate,
  entryRef,
}: {
  label: string;
  icon: NavIconName;
  href: string;
  active?: boolean;
  rail: boolean;
  /** Off in the sheet: its labels are visible, and a tooltip that opens when the sheet moves
   * focus to the current entry would take the first Escape (it is the topmost layer). */
  tooltip?: boolean;
  onNavigate?: () => void;
  entryRef?: FocusRef;
}) {
  // The tooltip shows the full label on hover and keyboard focus (web) and on a long press
  // (touch and native). The trigger wraps the link in a plain View so its own tap handling
  // never competes with the link's navigation; the long press opens it through the trigger ref.
  const trigger = useRef<{ open?: () => void }>(null);
  const link = (
    <Link href={href as Href} asChild onPress={onNavigate}>
      <LinkPressable
        ref={entryRef}
        accessibilityRole="link"
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        onLongPress={() => trigger.current?.open?.()}
        className={cn(
          'flex-row items-center gap-3 rounded-md',
          rail ? 'size-11 justify-center' : 'px-3 py-2.5',
          active && 'bg-primary',
          ITEM_FOCUS,
        )}
      >
        {/* The link carries the name (also in the rail), so the icon is decorative. */}
        <NavIcon
          name={icon}
          label={label}
          className={cn('shrink-0', active ? 'text-on-primary' : 'text-menu-icon')}
        />
        {rail ? null : (
          <Text
            numberOfLines={2}
            className={cn('flex-1', active ? 'text-on-primary font-sans-semibold' : 'text-ink')}
          >
            {label}
          </Text>
        )}
      </LinkPressable>
    </Link>
  );
  // Without the tooltip the entry is a plain link (the sheet: see `MenuSheet`).
  if (!tooltip) return link;
  return (
    <Tooltip>
      {/* The web trigger forces role="button" onto its child (and drops a `role` given here), and
          react-native-web would then render a real <button> around the link. The slot lets the
          child's props win, so the wrapper below resets `role` itself and stays a plain div. */}
      <TooltipTrigger asChild>
        <View
          ref={trigger as unknown as Ref<View>}
          role={undefined}
          aria-expanded={undefined}
          aria-disabled={undefined}
          accessibilityState={undefined}
        >
          {link}
        </View>
      </TooltipTrigger>
      <TooltipContent side="right">
        <Text>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The grouped menu. Expanded, each group has a visible heading; as a rail the headings give way
 * to 1 px dividers and each group keeps its name for assistive technology. `focusRef` goes to the
 * current entry, or the first one, so the sheet can move focus there when it opens.
 */
function AdminMenu({
  role,
  rail = false,
  tooltips = true,
  onNavigate,
  focusRef,
}: {
  role: AdminRole;
  rail?: boolean;
  tooltips?: boolean;
  onNavigate?: () => void;
  focusRef?: FocusRef;
}) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const groups = groupedSections(role);
  const current = sectionForPath(pathname)?.id;
  const focusId = current ?? groups[0]?.sections[0]?.id;
  return (
    <View role="navigation" aria-label={t('admin.menu.label')} className="gap-1">
      {groups.map((group, index) => (
        <View key={group.group} role="group" aria-label={t(group.label)} className="gap-1">
          {rail && index > 0 ? (
            <View testID="admin-menu-divider" className="bg-divider my-2 h-px" />
          ) : null}
          {rail ? null : (
            <Text className="text-muted mt-3 px-3 text-xs font-sans-semibold uppercase">
              {t(group.label)}
            </Text>
          )}
          <View className={cn('gap-1', rail && 'items-center')}>
            {group.sections.map((section) => (
              <MenuEntry
                key={section.id}
                label={t(section.label)}
                icon={section.icon}
                href={section.route}
                active={section.id === current}
                rail={rail}
                tooltip={tooltips}
                onNavigate={onNavigate}
                entryRef={section.id === focusId ? focusRef : undefined}
              />
            ))}
          </View>
        </View>
      ))}
      <View className={cn('mt-4', rail && 'items-center')}>
        <MenuEntry
          label={t('admin.menu.publicSite')}
          icon="home"
          href="/"
          rail={rail}
          tooltip={tooltips}
          onNavigate={onNavigate}
        />
      </View>
    </View>
  );
}

/**
 * The wide-screen sidebar, or the 64 px rail when collapsed. Memoized: the layout re-renders on
 * every route change and the menu must not redraw for it (FR-079).
 */
const Sidebar = memo(function Sidebar({ role, name }: { role: AdminRole; name: string }) {
  const { t } = useTranslation();
  const collapsed = useAdminMenuCollapsed();
  useEffect(() => {
    void loadAdminMenu();
  }, []);
  const width = collapsed
    ? RAIL_WIDTH
    : Platform.OS === 'web'
      ? ('min(20vw, 240px)' as unknown as number)
      : 240;
  return (
    <View testID="admin-sidebar" style={{ width }} className="bg-card border-divider border-r">
      <ScrollView style={{ minHeight: 0 }} contentContainerClassName="gap-4 p-3">
        <View className={cn('flex-row items-center', collapsed ? 'justify-center' : 'gap-2')}>
          <Button
            variant="ghost"
            size="icon"
            onPress={() => setAdminMenuCollapsed(!collapsed)}
            aria-label={collapsed ? t('admin.menu.expand') : t('admin.menu.collapse')}
            aria-expanded={!collapsed}
          >
            <Icon as={collapsed ? PanelLeftOpen : PanelLeftClose} className="text-ink size-5" />
          </Button>
          {collapsed ? null : (
            <View className="flex-1">
              <StudioNameText
                name={name}
                numberOfLines={1}
                className="font-display text-primary text-2xl"
              />
            </View>
          )}
        </View>
        <AdminMenu role={role} rail={collapsed} />
      </ScrollView>
    </View>
  );
});

/** The signed-in person's menu (My account, role switch, sign out). Reads the session itself so
 * the memoized headers around it do not redraw on a route change (FR-079). */
function AdminPersonalMenu() {
  const session = useSession();
  return session.status === 'signed-in' ? (
    <PersonalMenu user={session.user} showAppearance />
  ) : null;
}

/** The phone and tablet header with the menu button. Memoized like the sidebar (FR-079). */
const PhoneHeader = memo(function PhoneHeader({
  name,
  open,
  onOpenChange,
  menuButtonRef,
}: {
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  menuButtonRef: RefObject<View | null>;
}) {
  const { t } = useTranslation();
  return (
    <View
      role="banner"
      className="bg-header-bg border-divider flex-row items-center gap-2 border-b px-4 py-3"
    >
      {/* One line with an ellipsis: a long name never pushes the buttons off the row (FR-001). */}
      <View className="min-w-0 flex-1">
        <StudioNameText
          name={name}
          numberOfLines={1}
          className="font-display text-header-ink text-2xl"
        />
      </View>
      <View className="shrink-0 flex-row items-center gap-2">
        <AdminPersonalMenu />
        <Button
          // `Button` types its ref as the Pressable component, but it is the View.
          ref={menuButtonRef as never}
          variant="ghost"
          size="icon"
          onPress={() => onOpenChange(true)}
          aria-label={t('nav.openMenu')}
          aria-expanded={open}
          aria-haspopup="dialog"
        >
          <Icon as={MenuIcon} className="text-header-ink size-6" />
        </Button>
      </View>
    </View>
  );
});

/**
 * The phone and tablet menu: a modal bottom sheet over the page, full width and as tall as its
 * content up to the screen, the same presentation as the personal menu sheet (the owner asked for
 * one menu style). The title and close button stay fixed above the scrolling list (FR-004), and
 * the top and bottom safe-area insets keep both clear of the notch and the gesture bar (FR-014).
 * Escape, a tap outside, the close button, and Android back (handled by the dialog primitive)
 * close it. Focus goes to the current entry on open and back to the menu button on close. The
 * layout closes it when the screen turns wide (see `AdminShell`).
 */
function MenuSheet({
  role,
  name,
  open,
  onOpenChange,
  menuButtonRef,
}: {
  role: AdminRole;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  menuButtonRef: RefObject<View | null>;
}) {
  const { t } = useTranslation();
  const entryRef = useRef<View>(null);
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <DialogOverlay
          testID="admin-menu-overlay"
          className="items-stretch justify-end p-0"
          style={{ paddingTop: insets.top }}
          // On the web the overlay closes the sheet itself; here a tap on it is a tap outside.
          onPress={Platform.OS === 'web' ? undefined : () => onOpenChange(false)}
        >
          <DialogPrimitive.Content
            testID="admin-menu-sheet"
            aria-label={t('admin.menu.label')}
            className="bg-card border-divider w-full max-w-full flex-shrink flex-col rounded-t-lg border-t"
            style={{
              // Leave a band of the overlay visible above the sheet: it is the tap-outside target.
              maxHeight: Math.round((windowHeight - insets.top) * 0.85),
              paddingBottom: insets.bottom,
            }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              (entryRef.current as { focus?: () => void } | null)?.focus?.();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (menuButtonRef.current as { focus?: () => void } | null)?.focus?.();
            }}
          >
            <View className="border-divider flex-row items-center justify-between gap-2 border-b px-4 py-1">
              <DialogPrimitive.Title
                testID="admin-menu-sheet-title"
                numberOfLines={1}
                className="text-ink font-sans-semibold flex-1 text-lg"
              >
                {name}
              </DialogPrimitive.Title>
              <Button
                variant="ghost"
                size="touchIcon"
                onPress={() => onOpenChange(false)}
                aria-label={t('nav.closeMenu')}
              >
                <Icon as={X} className="text-ink size-6" />
              </Button>
            </View>
            <ScrollView contentContainerClassName="gap-4 p-3">
              <AdminMenu
                role={role}
                tooltips={false}
                onNavigate={() => onOpenChange(false)}
                focusRef={entryRef}
              />
            </ScrollView>
          </DialogPrimitive.Content>
        </DialogOverlay>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}

function AdminShell() {
  const session = useSession();
  const pathname = usePathname();
  const params = useGlobalSearchParams<Record<string, string>>();
  const { width } = useWindowDimensions();
  const { studio } = usePublicStudio();
  const name = useStudioName(studio?.name);
  const [open, setOpen] = useState(false);
  const menuButtonRef = useRef<View>(null);
  // Once this screen has shown the administration, losing the role or the session means the
  // access ended mid-session (T115) rather than that the visitor never had it.
  const hadAccess = useRef(false);
  const wide = width >= WIDE_LAYOUT;
  // The sheet unmounts on a wide layout; reset `open` so it does not come back open on a narrow
  // one (US4 scenario 2).
  useEffect(() => {
    if (wide) setOpen(false);
  }, [wide]);

  if (session.status === 'unknown')
    return <LoadingSkeleton count={3} shape="card" className="p-6" />;
  const role = session.status === 'signed-in' ? adminRoleOf(session.user.roles) : null;
  if (role) hadAccess.current = true;
  else if (hadAccess.current) return <AccessEnded />;
  if (session.status === 'signed-out') {
    return (
      <Redirect
        href={{ pathname: '/sign-in', params: { returnTo: returnToFor(pathname, params) } }}
      />
    );
  }
  if (!role) return <Redirect href="/" />;
  // The page (`Slot`) keeps its place in the tree at every width, so a resize or the sheet
  // opening never remounts it or loses its state.
  return (
    <View className="bg-surface flex-1 flex-row">
      {wide ? <Sidebar role={role} name={name} /> : null}
      <View className="flex-1">
        {wide ? (
          <View
            role="banner"
            className="bg-header-bg border-divider flex-row items-center justify-end border-b px-4 py-2"
          >
            <AdminPersonalMenu />
          </View>
        ) : (
          <PhoneHeader
            name={name}
            open={open}
            onOpenChange={setOpen}
            menuButtonRef={menuButtonRef}
          />
        )}
        <ScrollView className="flex-1" contentContainerClassName="min-h-full">
          <View role="main" className="mx-auto w-full max-w-6xl gap-6 p-4 lg:p-8">
            <SectionGuard role={role}>
              <Slot />
            </SectionGuard>
          </View>
        </ScrollView>
      </View>
      {!wide ? (
        <MenuSheet
          role={role}
          name={name}
          open={open}
          onOpenChange={setOpen}
          menuButtonRef={menuButtonRef}
        />
      ) : null}
    </View>
  );
}

/**
 * The `Navigator` stays mounted whatever the shell renders. A navigator that unmounts (the
 * loading state, a redirect, the owner-only notice) loses the requested route: the router then
 * reports the layout's own address, so a deep link ends on Overview and a sign-in redirect
 * returns to `/admin`.
 */
export default function AdminLayout() {
  return (
    <Navigator>
      <AdminShell />
    </Navigator>
  );
}
