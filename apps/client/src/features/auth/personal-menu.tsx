/**
 * The signed-in person's menu in the header (FR-016, FR-037). Phones (below the 1024 px wide
 * layout) get a sheet opened from an icon-only button; wide screens keep the dropdown. Both list
 * `personalMenuItems(roles)`. For students, My bookings, My waitlist, My passes, Notification preferences, My profile, My account, and Sign out; owners and
 * professors get Administration instead of the student entries. The appearance and language
 * controls stay beside it in the public header, so the menu repeats the Appearance group only
 * when `showAppearance` is set (the admin header has no such control; T188).
 */
import * as DialogPrimitive from '@rn-primitives/dialog';
import { router, type Href } from 'expo-router';
import CircleUser from 'lucide-react-native/icons/circle-user';
import X from 'lucide-react-native/icons/x';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { CurrentUser } from '@iris/api-client';

import { Button } from '../../ui/button';
import { DialogOverlay, DialogPortal } from '../../ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { Icon } from '../../ui/icon';
import { NavIcon, type NavIconName } from '../../ui/nav-icons';
import { Text } from '../../ui/text';
import {
  APPEARANCES,
  setAppearance,
  useAppearance,
  type Appearance,
} from '../../preferences/appearance';
import { WIDE_LAYOUT } from '../public-catalog/public-shell';
import { clearSession } from './current-user';
import { signOut } from './session';

/** NAV_ICONS key of each entry (the student "bookings" entry is My bookings). */
const ENTRY_ICONS: Record<string, NavIconName> = {
  admin: 'admin',
  profile: 'profile',
  account: 'account',
  bookings: 'my-bookings',
  waitlist: 'waitlist',
  passes: 'passes',
  notifications: 'notifications',
};

/** The student entries of the personal menu, in FR-016 order (sign-out follows). */
export const STUDENT_ITEMS: Array<{ key: string; href: Href }> = [
  { key: 'bookings', href: '/bookings' },
  { key: 'waitlist', href: '/waitlist' },
  { key: 'passes', href: '/passes' },
  { key: 'notifications', href: '/account/notifications' },
  { key: 'profile', href: '/account/profile' },
  { key: 'account', href: '/account' },
];

/** Whether the roles include the student role (the personal menu's student entries). */
export function hasStudentRole(roles: readonly string[]): boolean {
  return roles.includes('student');
}

/**
 * The entries above the appearance slot, in the 007 contract order (FR-019: none twice). Staff
 * get Administration and their own My account (`/admin/account`, which covers the student
 * account too), then My bookings, My waitlist and My passes if they are also students.
 */
export function personalMenuItems(roles: readonly string[]): Array<{ key: string; href: Href }> {
  const student = hasStudentRole(roles);
  if (!roles.includes('owner') && !roles.includes('professor')) {
    return student ? STUDENT_ITEMS : [];
  }
  const items: Array<{ key: string; href: Href }> = [
    { key: 'admin', href: '/admin' as Href },
    { key: 'profile', href: '/admin/account/profile' as Href },
    { key: 'account', href: '/admin/account' as Href },
  ];
  if (student) {
    const shared = ['bookings', 'waitlist', 'passes'];
    items.push(...STUDENT_ITEMS.filter((i) => shared.includes(i.key)));
  }
  return items;
}

/**
 * The phone presentation (feature 015 T010, FR-007 to FR-016): a bottom sheet on the dialog
 * primitives with a fixed title row and close button above a scrolling list, clear of the safe
 * area insets. Focus moves to the first entry on open and back to the trigger on close; Escape,
 * the Android back action, an outside press, and the close button all close it. It lists the
 * same entries as the dropdown, and an entry closes it before navigating.
 */
export function PersonalMenuSheet({
  user,
  onNavigate,
  onOpen,
  showAppearance = false,
}: {
  user: CurrentUser;
  onNavigate?: () => void;
  /** Runs when the sheet opens, so the phone header can close its menu first. */
  onOpen?: () => void;
  showAppearance?: boolean;
}) {
  const { t } = useTranslation();
  const appearance = useAppearance();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<View>(null);
  const firstEntryRef = useRef<View>(null);
  const items = personalMenuItems(user.roles);
  const go = (href: Href) => {
    setOpen(false);
    onNavigate?.();
    router.push(href);
  };
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onOpen?.();
      }}
    >
      <DialogPrimitive.Trigger ref={triggerRef} asChild>
        <Button
          testID="header-personal-menu"
          variant="outline"
          size="touchIcon"
          className="h-[44px] w-[44px] px-0"
          aria-label={t('header.personalMenu', { name: user.displayName || t('menu.label') })}
        >
          <Icon as={CircleUser} className="size-5" />
        </Button>
      </DialogPrimitive.Trigger>
      <DialogPortal>
        <DialogOverlay
          testID="personal-menu-sheet-overlay"
          className="items-stretch justify-end p-0"
          style={{ paddingTop: insets.top }}
          // On the web the overlay closes the sheet itself; here a tap on it is a tap outside.
          onPress={Platform.OS === 'web' ? undefined : () => setOpen(false)}
        >
          <DialogPrimitive.Content
            testID="personal-menu-sheet"
            aria-label={t('nav.mySpace')}
            className="bg-card border-divider w-full max-w-full flex-shrink flex-col rounded-t-lg border-t"
            style={{ paddingBottom: insets.bottom }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              (firstEntryRef.current as { focus?: () => void } | null)?.focus?.();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (triggerRef.current as { focus?: () => void } | null)?.focus?.();
            }}
          >
            <View className="border-divider flex-row items-center justify-between gap-2 border-b px-4 py-1">
              <DialogPrimitive.Title className="text-ink font-sans-semibold flex-1 text-lg">
                {t('nav.mySpace')}
              </DialogPrimitive.Title>
              <Button
                variant="ghost"
                size="touchIcon"
                onPress={() => setOpen(false)}
                aria-label={t('nav.closeMenu')}
              >
                <Icon as={X} className="text-ink size-6" />
              </Button>
            </View>
            <ScrollView testID="personal-menu-sheet-list" contentContainerClassName="p-2">
              {items.map((item, index) => (
                <Button
                  key={item.key}
                  ref={(index === 0 ? firstEntryRef : undefined) as never}
                  testID={`personal-menu-sheet-item-${item.key}`}
                  variant="ghost"
                  size="touch"
                  className="min-h-11 min-w-11 justify-start gap-3"
                  onPress={() => go(item.href)}
                >
                  <NavIcon
                    name={ENTRY_ICONS[item.key] ?? 'page'}
                    label={t(`menu.${item.key}`)}
                    className="text-menu-icon"
                  />
                  <Text>{t(`menu.${item.key}`)}</Text>
                </Button>
              ))}
              {showAppearance ? (
                <View className="border-divider mt-2 gap-1 border-t pt-2">
                  <Text className="text-muted px-4 py-1 text-sm">{t('appearance.label')}</Text>
                  {APPEARANCES.map((option) => (
                    <Button
                      key={option}
                      variant={appearance === option ? 'secondary' : 'ghost'}
                      size="touch"
                      className="min-h-11 min-w-11 justify-start"
                      role="radio"
                      aria-checked={appearance === option}
                      onPress={() => setAppearance(option as Appearance)}
                    >
                      <Text>{t(`appearance.${option}`)}</Text>
                    </Button>
                  ))}
                </View>
              ) : null}
              <View className="border-divider mt-2 border-t pt-2">
                <Button
                  testID="personal-menu-sheet-signout"
                  variant="ghost"
                  size="touch"
                  className="min-h-11 min-w-11 justify-start gap-3"
                  onPress={async () => {
                    setOpen(false);
                    await signOut();
                    clearSession();
                    onNavigate?.();
                    router.replace('/');
                  }}
                >
                  <NavIcon name="sign-out" label={t('menu.signOut')} className="text-menu-icon" />
                  <Text>{t('menu.signOut')}</Text>
                </Button>
              </View>
            </ScrollView>
          </DialogPrimitive.Content>
        </DialogOverlay>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}

/**
 * The personal menu: a bottom sheet with an icon-only trigger below `WIDE_LAYOUT` (phones), the
 * anchored dropdown from `WIDE_LAYOUT` up (FR-017). The two presentations are different
 * components, so a width change that crosses the breakpoint unmounts the open one and closes it
 * (data-model "State transitions") while the page underneath stays mounted.
 */
export function PersonalMenu(props: {
  user: CurrentUser;
  onNavigate?: () => void;
  onOpen?: () => void;
  showAppearance?: boolean;
}) {
  const { width } = useWindowDimensions();
  return width < WIDE_LAYOUT ? (
    <PersonalMenuSheet {...props} />
  ) : (
    <PersonalMenuDropdown {...props} />
  );
}

function PersonalMenuDropdown({
  user,
  onNavigate,
  showAppearance = false,
}: {
  user: CurrentUser;
  onNavigate?: () => void;
  showAppearance?: boolean;
}) {
  const { t } = useTranslation();
  const appearance = useAppearance();
  const go = (href: Href) => {
    onNavigate?.();
    router.push(href);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="touch" aria-label={t('menu.label')}>
          <Icon as={CircleUser} className="size-4" />
          <Text>{user.displayName || t('menu.label')}</Text>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-60" align="end">
        <DropdownMenuLabel>{t('menu.label')}</DropdownMenuLabel>
        {personalMenuItems(user.roles).map((item) => (
          <DropdownMenuItem key={item.key} onPress={() => go(item.href)}>
            <NavIcon
              name={ENTRY_ICONS[item.key] ?? 'page'}
              label={t(`menu.${item.key}`)}
              className="text-menu-icon"
            />
            <Text>{t(`menu.${item.key}`)}</Text>
          </DropdownMenuItem>
        ))}
        {showAppearance ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t('appearance.label')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={appearance}
              onValueChange={(value) => setAppearance(value as Appearance)}
            >
              {APPEARANCES.map((option) => (
                <DropdownMenuRadioItem key={option} value={option}>
                  <Text>{t(`appearance.${option}`)}</Text>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onPress={async () => {
            await signOut();
            clearSession();
            onNavigate?.();
            router.replace('/');
          }}
        >
          <NavIcon name="sign-out" label={t('menu.signOut')} className="text-menu-icon" />
          <Text>{t('menu.signOut')}</Text>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
