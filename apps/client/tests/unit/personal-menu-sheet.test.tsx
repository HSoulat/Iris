import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import i18n from 'i18next';
import { PortalHost } from '@rn-primitives/portal';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { BackHandler, Platform } from 'react-native';
import type { CurrentUser } from '@iris/api-client';

// Feature 015 T009 (US2, FR-007 to FR-017): below 1024 px the personal menu is a sheet with a
// fixed title row and a scrolling list; from 1024 px it is the current dropdown. Both list
// `personalMenuItems(roles)`. Tests marked "T011" target the width switch and the icon-only
// trigger and stay red until T011; the others target the sheet itself (T010).
let mockWidth = 400;
const mockRouter = { push: jest.fn(), replace: jest.fn() };
const mockSignOut = jest.fn(async () => undefined);
const mockClearSession = jest.fn();

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 800, scale: 1, fontScale: 1 }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 16, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
  },
}));
jest.mock('../../src/features/auth/session', () => ({ signOut: () => mockSignOut() }));
jest.mock('../../src/features/auth/current-user', () => ({
  clearSession: () => mockClearSession(),
}));
// The dropdown primitive only mounts its content after measuring the trigger, which Jest cannot
// do; the dropdown's entries render inline (as in menu-icons.test.tsx).
jest.mock('../../src/ui/dropdown-menu', () => {
  const { Pressable, Text, View } =
    jest.requireActual<typeof import('react-native')>('react-native');
  const Inline = ({ children }: { children?: unknown }) => <View>{children as never}</View>;
  return {
    DropdownMenu: Inline,
    DropdownMenuTrigger: Inline,
    DropdownMenuContent: ({ children }: { children?: unknown }) => (
      <View testID="personal-dropdown">{children as never}</View>
    ),
    DropdownMenuLabel: ({ children }: { children?: unknown }) => <Text>{children as never}</Text>,
    DropdownMenuSeparator: Inline,
    DropdownMenuRadioGroup: Inline,
    DropdownMenuRadioItem: Inline,
    DropdownMenuItem: ({ children, onPress }: { children?: unknown; onPress?: () => void }) => (
      <Pressable accessibilityRole="menuitem" onPress={onPress}>
        {children as never}
      </Pressable>
    ),
  };
});

import {
  PersonalMenu,
  PersonalMenuSheet,
  personalMenuItems,
} from '../../src/features/auth/personal-menu';
import { initI18n } from '../../src/i18n';

const original = Platform.OS;

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => {
  jest.useFakeTimers();
  mockWidth = 400;
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  mockSignOut.mockClear();
  mockClearSession.mockClear();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
  Platform.OS = original;
});

function userWith(roles: string[], displayName = 'Camille'): CurrentUser {
  return { displayName, roles } as unknown as CurrentUser;
}

const ROLE_SETS: Array<[string, string[]]> = [
  ['a student', ['student']],
  ['a professor', ['professor']],
  ['an owner', ['owner']],
  ['a professor who is also a student', ['professor', 'student']],
];

async function renderSheet(roles: string[] = ['student'], extra: object = {}) {
  const onNavigate = jest.fn();
  await render(
    <>
      <PersonalMenuSheet user={userWith(roles)} onNavigate={onNavigate} {...extra} />
      <PortalHost />
    </>,
  );
  return { onNavigate };
}

async function openSheet() {
  await fireEvent.press(screen.getByTestId('header-personal-menu'));
}

function sheetKeys() {
  return screen
    .getAllByTestId(/^personal-menu-sheet-item-/)
    .map((node) => String(node.props.testID).replace('personal-menu-sheet-item-', ''));
}

describe('personal menu sheet (T010)', () => {
  it('opens a sheet with the title, a close button, and a list outside the title row', async () => {
    await renderSheet();
    expect(screen.queryByTestId('personal-menu-sheet')).toBeNull();
    await openSheet();
    expect(screen.getByTestId('personal-menu-sheet')).toBeTruthy();
    const title = screen.getByText(i18n.t('nav.mySpace'));
    const list = screen.getByTestId('personal-menu-sheet-list');
    // Fixed title row: the title is not inside the scrolling list (FR-008).
    expect(within(list).queryByText(i18n.t('nav.mySpace'))).toBeNull();
    expect(title).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('nav.closeMenu') })).toBeTruthy();
  });

  it.each(ROLE_SETS)(
    'lists exactly personalMenuItems(roles) in order for %s',
    async (_n, roles) => {
      await renderSheet(roles);
      await openSheet();
      expect(sheetKeys()).toEqual(personalMenuItems(roles).map((item) => item.key));
    },
  );

  it('gives every entry and the close button a touch target of at least 44 px (FR-013)', async () => {
    await renderSheet(['owner']);
    await openSheet();
    for (const node of screen.getAllByTestId(/^personal-menu-sheet-item-/)) {
      expect(String(node.props.className)).toContain('min-h-11');
    }
    expect(screen.getByTestId('personal-menu-sheet-signout').props.className).toContain('min-h-11');
    const close = screen.getByRole('button', { name: i18n.t('nav.closeMenu') });
    expect(String(close.props.className)).toMatch(/h-11 w-11|min-h-11/);
  });

  it('keeps its content clear of the top and bottom insets (FR-014)', async () => {
    await renderSheet();
    await openSheet();
    expect(screen.getByTestId('personal-menu-sheet-overlay').props.style).toMatchObject({
      paddingTop: 24,
    });
    expect(screen.getByTestId('personal-menu-sheet').props.style).toMatchObject({
      paddingBottom: 16,
    });
  });

  it('closes and navigates when an entry is chosen', async () => {
    const { onNavigate } = await renderSheet(['student']);
    await openSheet();
    await fireEvent.press(screen.getByTestId('personal-menu-sheet-item-passes'));
    expect(mockRouter.push).toHaveBeenCalledWith('/passes');
    expect(onNavigate).toHaveBeenCalled();
    expect(screen.queryByTestId('personal-menu-sheet')).toBeNull();
  });

  it('signs out, clears the session, goes home, and closes', async () => {
    const { onNavigate } = await renderSheet(['student']);
    await openSheet();
    await fireEvent.press(screen.getByTestId('personal-menu-sheet-signout'));
    expect(mockSignOut).toHaveBeenCalled();
    expect(mockClearSession).toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
    expect(onNavigate).toHaveBeenCalled();
    expect(screen.queryByTestId('personal-menu-sheet')).toBeNull();
  });

  it('closes with the close button', async () => {
    await renderSheet();
    await openSheet();
    await fireEvent.press(screen.getByRole('button', { name: i18n.t('nav.closeMenu') }));
    expect(screen.queryByTestId('personal-menu-sheet')).toBeNull();
  });

  it('closes with an outside press (native overlay press)', async () => {
    await renderSheet();
    await openSheet();
    await fireEvent.press(screen.getByTestId('personal-menu-sheet-overlay'));
    expect(screen.queryByTestId('personal-menu-sheet')).toBeNull();
  });

  it('closes on the Android back action (the same onOpenChange path as Escape on web)', async () => {
    Platform.OS = 'android';
    const handlers: Array<() => boolean> = [];
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, cb) => {
      handlers.push(cb);
      return { remove: jest.fn() };
    });
    await renderSheet();
    await openSheet();
    expect(handlers).toHaveLength(1);
    await act(async () => {
      handlers[handlers.length - 1]();
    });
    expect(screen.queryByTestId('personal-menu-sheet')).toBeNull();
    // Escape on the web is handled by the Radix primitive; Playwright covers it (feature 015 e2e).
  });

  it('shows the appearance group only when showAppearance is set', async () => {
    await renderSheet(['owner'], { showAppearance: true });
    await openSheet();
    expect(screen.getByText(i18n.t('appearance.label'))).toBeTruthy();
  });

  it('has no appearance group by default', async () => {
    await renderSheet(['owner']);
    await openSheet();
    expect(screen.queryByText(i18n.t('appearance.label'))).toBeNull();
  });
});

describe('personal menu width switch (T011)', () => {
  async function renderMenu(roles: string[]) {
    await render(
      <>
        <PersonalMenu user={userWith(roles)} />
        <PortalHost />
      </>,
    );
  }

  it('renders the sheet below 1024 px', async () => {
    mockWidth = 1023;
    await renderMenu(['student']);
    await fireEvent.press(screen.getByTestId('header-personal-menu'));
    expect(screen.getByTestId('personal-menu-sheet')).toBeTruthy();
    expect(screen.queryByTestId('personal-dropdown')).toBeNull();
  });

  it.each(ROLE_SETS)(
    'renders the dropdown from 1024 px with the same entries for %s',
    async (_n, roles) => {
      mockWidth = 1024;
      await renderMenu(roles);
      expect(screen.queryByTestId('personal-menu-sheet')).toBeNull();
      const names = screen
        .getAllByRole('menuitem')
        .map((node) => within(node).getByText(/./).props.children);
      expect(names).toEqual([
        ...personalMenuItems(roles).map((item) => i18n.t(`menu.${item.key}`)),
        i18n.t('menu.signOut'),
      ]);
    },
  );

  it('closes an open sheet when the width becomes wide', async () => {
    mockWidth = 600;
    const view = await render(
      <>
        <PersonalMenu user={userWith(['student'])} />
        <PortalHost />
      </>,
    );
    await fireEvent.press(screen.getByTestId('header-personal-menu'));
    expect(screen.getByTestId('personal-menu-sheet')).toBeTruthy();
    mockWidth = 1280;
    await view.rerender(
      <>
        <PersonalMenu user={userWith(['student'])} />
        <PortalHost />
      </>,
    );
    expect(screen.queryByTestId('personal-menu-sheet')).toBeNull();
    // It does not come back when the window narrows again.
    mockWidth = 600;
    await view.rerender(
      <>
        <PersonalMenu user={userWith(['student'])} />
        <PortalHost />
      </>,
    );
    expect(screen.queryByTestId('personal-menu-sheet')).toBeNull();
  });

  it('has an icon-only trigger with the person in its accessible name, not widened by a long name', async () => {
    mockWidth = 320;
    const name = 'A'.repeat(40);
    await render(
      <>
        <PersonalMenu user={userWith(['student'], name)} />
        <PortalHost />
      </>,
    );
    const trigger = screen.getByTestId('header-personal-menu');
    expect(trigger.props.accessibilityLabel ?? trigger.props['aria-label']).toBe(
      i18n.t('header.personalMenu', { name }),
    );
    expect(screen.queryByText(name)).toBeNull();
    expect(String(trigger.props.className)).toContain('w-[44px]');
  });
});
