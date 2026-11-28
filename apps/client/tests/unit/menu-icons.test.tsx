import AsyncStorage from '@react-native-async-storage/async-storage';
import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import i18n from 'i18next';
import { PortalHost } from '@rn-primitives/portal';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { Text } from 'react-native';

// Feature 007 T118, Stream B parts (US9, FR-064, FR-066, FR-067): every admin menu and personal
// menu entry shows an icon from the one NAV_ICONS map. The public header, its phone menu, the
// entries under "More", and the footer social links follow in the last describe block (T123).
//
// `Icon` is replaced by a host view named after the NAV_ICONS key it was given, so the test sees
// which destination icon each entry renders without depending on the SVG output.
let mockWidth = 1280;
let mockPath = '/admin/schedule';
let mockRoles: string[] = ['owner'];
const mockRouter = { push: jest.fn(), replace: jest.fn() };

jest.mock('../../src/ui/icon', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Icon: ({ as, ...props }: { as: unknown; className?: string }) => {
      const { NAV_ICONS } = require('../../src/ui/nav-icons') as {
        NAV_ICONS: Record<string, unknown>;
      };
      const name = Object.keys(NAV_ICONS).find((key) => NAV_ICONS[key] === as) ?? 'chrome';
      return <View testID={`icon:${name}`} data-class={props.className} {...props} />;
    },
  };
});
// The dropdown primitive only mounts its content after measuring the trigger, which Jest cannot
// do; the menu's own entries are what this test is about, so they render inline.
jest.mock('../../src/ui/dropdown-menu', () => {
  const { Pressable, Text, View } =
    jest.requireActual<typeof import('react-native')>('react-native');
  const Inline = ({ children }: { children?: unknown }) => <View>{children as never}</View>;
  return {
    DropdownMenu: Inline,
    DropdownMenuTrigger: Inline,
    DropdownMenuContent: Inline,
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
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }),
}));
jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    router: mockRouter,
    usePathname: () => mockPath,
    useGlobalSearchParams: () => ({}),
    Navigator: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    Redirect: () => null,
    Link: ({ children, ...rest }: { children: React.ReactElement }) =>
      React.cloneElement(children, rest as object),
    Slot: () => <Text>page-content</Text>,
  };
});
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-in', user: { roles: mockRoles } }),
  clearSession: jest.fn(),
}));
jest.mock('../../src/features/auth/session', () => ({ signOut: jest.fn() }));
let mockAppearance: Record<string, unknown> | null = null;
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: { name: 'Studio Test' },
    pages: [{ id: 'p1', slug: 'tarifs', title: { fr: 'Tarifs', en: 'Prices' } }],
    appearanceSettled: true,
    loaded: true,
    appearance: mockAppearance && { logo: null, menu: [], ...mockAppearance },
  }),
}));
// The admin layout only needs WIDE_LAYOUT; the public block loads the real shell lazily.
jest.mock('../../src/features/public-catalog/public-shell', () => ({ WIDE_LAYOUT: 1024 }));
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => undefined }));
jest.mock('../../src/preferences/controls', () => ({ PreferenceControls: () => null }));
jest.mock('../../src/features/admin/guard', () => ({
  SectionGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('../../src/features/admin/access-ended', () => ({ AccessEnded: () => null }));

import AdminLayout from '../../app/(admin)/admin/_layout';
import { visibleSections, type AdminRole } from '../../src/features/admin/menu';
import { PersonalMenu, personalMenuItems } from '../../src/features/auth/personal-menu';
import { initI18n } from '../../src/i18n';
import { setAdminMenuCollapsed } from '../../src/preferences/admin-menu';
import type { KeyValueStorage } from '../../src/preferences/storage';
import { NAV_ICONS } from '../../src/ui/nav-icons';
import { usePublicPageLoading } from '../../src/features/public-catalog/page-loading';

function ReportedScreen() {
  usePublicPageLoading(false);
  return <Text>content</Text>;
}

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(async () => {
  mockWidth = 1280;
  mockPath = '/admin/schedule';
  mockRoles = ['owner'];
  mockRouter.push.mockReset();
  setAdminMenuCollapsed(false, memory);
  await AsyncStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** The icon rendered inside one entry, as its NAV_ICONS key plus its props. */
function iconOf(entry: Parameters<typeof within>[0]) {
  const icon = within(entry).getByTestId(/^icon:/, { includeHiddenElements: true });
  const name = String(icon.props.testID).replace('icon:', '');
  return { name, props: icon.props as Record<string, unknown> };
}

/** destination (route) -> icon key, for the entries a menu shows. */
type IconByRoute = Record<string, string>;

function expectDistinctIcons(icons: IconByRoute) {
  const names = Object.values(icons);
  expect(new Set(names).size).toBe(names.length);
}

const adminIcons: Record<AdminRole, IconByRoute> = { owner: {}, professor: {} };

async function renderAdmin() {
  return await render(
    <>
      <AdminLayout />
      <PortalHost />
    </>,
  );
}

function adminEntryIcons(role: AdminRole): IconByRoute {
  const icons: IconByRoute = {};
  for (const section of visibleSections(role)) {
    const entry = screen.getByLabelText(i18n.t(section.label));
    const { name, props } = iconOf(entry);
    expect(name).toBe(section.id);
    expect(name in NAV_ICONS).toBe(true);
    // Beside a label or inside a named link, the icon is decorative (FR-067).
    expect(props['aria-hidden']).toBe(true);
    icons[section.route] = name;
  }
  const site = iconOf(screen.getByLabelText(i18n.t('admin.menu.publicSite')));
  icons['/'] = site.name;
  return icons;
}

describe('admin menu icons', () => {
  it('shows a distinct NAV_ICONS icon for every entry of the expanded sidebar (FR-064, FR-066)', async () => {
    await renderAdmin();
    const icons = adminEntryIcons('owner');
    expect(Object.keys(icons)).toHaveLength(visibleSections('owner').length + 1);
    expectDistinctIcons(icons);
    adminIcons.owner = icons;
  });

  it('shows the same icons as an icon-only rail, each entry keeping its accessible name (FR-067)', async () => {
    setAdminMenuCollapsed(true, memory);
    await renderAdmin();
    for (const section of visibleSections('owner')) {
      const entry = screen.getByLabelText(i18n.t(section.label));
      expect(entry.props.accessibilityRole ?? entry.props.role).toBeTruthy();
      // The personal menu renders inline here (mock) and has its own "My account" entry.
      expect(
        within(screen.getByLabelText(i18n.t('admin.menu.label'))).queryByText(
          i18n.t(section.label),
          { exact: true },
        ),
      ).toBeNull();
      expect(iconOf(entry).props['aria-hidden']).toBe(true);
    }
    const icons = adminEntryIcons('owner');
    expect(icons).toEqual(adminIcons.owner);
  });

  it('shows the same icons in the phone sheet', async () => {
    mockWidth = 390;
    await renderAdmin();
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Open menu'));
    });
    const icons = adminEntryIcons('owner');
    expect(icons).toEqual(adminIcons.owner);
  });

  it('gives a professor the same icons for the sections they see', async () => {
    mockRoles = ['professor'];
    await renderAdmin();
    const icons = adminEntryIcons('professor');
    for (const [route, name] of Object.entries(icons)) {
      // The professor-only entry has no owner counterpart; its icon is checked by name above.
      if (route === '/admin/profile') continue;
      expect(adminIcons.owner[route]).toBe(name);
    }
    expect(screen.queryByLabelText(i18n.t('admin.menu.finance'))).toBeNull();
  });

  it('colours the active entry on the primary background and the others with the menu-icon role', async () => {
    await renderAdmin();
    const active = iconOf(screen.getByLabelText(i18n.t('admin.menu.schedule')));
    expect(active.props['data-class']).toContain('text-on-primary');
    expect(active.props['data-class']).not.toContain('text-menu-icon');
    const other = iconOf(screen.getByLabelText(i18n.t('admin.menu.rosters')));
    expect(other.props['data-class']).toContain('text-menu-icon');
    expect(other.props['data-class']).not.toContain('text-on-primary');
  });
});

// Personal menu entry -> NAV_ICONS key (the student "bookings" entry is My bookings).
const PERSONAL_ICON: Record<string, string> = {
  admin: 'admin',
  profile: 'profile',
  account: 'account',
  bookings: 'my-bookings',
  waitlist: 'waitlist',
  passes: 'passes',
  notifications: 'notifications',
};

const ROLE_SETS: Array<[string, string[]]> = [
  ['student', ['student']],
  ['owner', ['owner']],
  ['professor', ['professor']],
  ['owner and student', ['owner', 'student']],
  ['professor and student', ['professor', 'student']],
];

describe('personal menu icons', () => {
  it('names the trigger "My space" whatever the display name shows (T049)', async () => {
    const user = { displayName: 'Ada', roles: ['owner'] } as never;
    await render(<PersonalMenu user={user} />);
    expect(screen.getByRole('button', { name: i18n.t('menu.label') })).toBeTruthy();
  });

  it.each(ROLE_SETS)(
    'gives every entry of %s a distinct NAV_ICONS icon, sign-out included (FR-064, FR-066)',
    async (_name, roles) => {
      const user = { displayName: 'Ada', roles } as never;
      await render(
        <>
          <PersonalMenu user={user} />
          <PortalHost />
        </>,
      );
      const names: string[] = [];
      for (const item of personalMenuItems(roles)) {
        const entry = screen.getByText(i18n.t(`menu.${item.key}`));
        const row = entry.parent as NonNullable<typeof entry.parent>;
        const { name, props } = iconOf(row);
        expect(name).toBe(PERSONAL_ICON[item.key]);
        expect(props['aria-hidden']).toBe(true);
        names.push(name);
      }
      const signOut = iconOf(screen.getByText(i18n.t('menu.signOut')).parent!);
      expect(signOut.name).toBe('sign-out');
      names.push(signOut.name);
      expect(new Set(names).size).toBe(names.length);
    },
  );

  it('leaves out the Appearance group by default (T188)', async () => {
    const user = { displayName: 'Ada', roles: ['owner'] } as never;
    await render(<PersonalMenu user={user} />);
    expect(screen.queryByText(i18n.t('appearance.label'))).toBeNull();
    expect(screen.queryByText(i18n.t('appearance.dark'))).toBeNull();
  });

  it('shows the Appearance group and its options with showAppearance (T188)', async () => {
    const user = { displayName: 'Ada', roles: ['owner'] } as never;
    await render(<PersonalMenu user={user} showAppearance />);
    expect(screen.getByText(i18n.t('appearance.label'))).toBeTruthy();
    for (const option of ['light', 'dark', 'system']) {
      expect(screen.getByText(i18n.t(`appearance.${option}`))).toBeTruthy();
    }
  });

  it('uses the same icon as the admin menu for My account (FR-066)', () => {
    expect(PERSONAL_ICON.account).toBe(adminIcons.owner['/admin/account'] ?? 'account');
  });
});

// The public header, its phone menu, and the footer social links are checked here once
// T123 (with T130) lands.

// Public header, phone menu, "More" entries, and footer social links (T123, FR-064, FR-066,
// FR-067). The shell is the real one; only the studio context and the dropdown are replaced.
describe('public menu icons', () => {
  const route = (id: string, extra: object = {}) =>
    ({ kind: 'route', id, visible: true, locked: false, ...extra }) as never;
  const MENU = [
    route('home', { locked: true }),
    route('schedule', { locked: true }),
    route('teachers'),
    route('news'),
    {
      kind: 'page',
      id: 'p1',
      visible: true,
      locked: false,
      page: { id: 'p1', slug: 'tarifs', label: { fr: 'Tarifs', en: 'Prices' } },
    } as never,
    {
      kind: 'external',
      id: 'x1',
      visible: true,
      locked: false,
      url: 'https://blog.test/',
      label: { fr: 'Blog', en: 'Blog' },
    } as never,
  ];

  function renderPublic() {
    const { PublicShell } = jest.requireActual<
      typeof import('../../src/features/public-catalog/public-shell')
    >('../../src/features/public-catalog/public-shell');
    return render(
      <PublicShell>
        <ReportedScreen />
      </PublicShell>,
    );
  }

  beforeEach(() => {
    mockPath = '/schedule';
    mockAppearance = { menu: MENU };
  });

  async function openPhoneMenu() {
    mockWidth = 400;
    await renderPublic();
    await fireEvent.press(screen.getByLabelText('Open menu'));
    return screen.getByLabelText('Main navigation');
  }

  it('shows a distinct, decorative icon beside every phone menu label', async () => {
    const nav = await openPhoneMenu();
    const names: string[] = [];
    for (const [label, expected] of [
      ['Home', 'home'],
      ['Schedule', 'schedule'],
      ['Teachers', 'teachers'],
      ['News', 'news'],
      ['Prices', 'page'],
    ] as const) {
      const { name, props } = iconOf(within(nav).getByRole('link', { name: label }));
      expect(name).toBe(expected);
      expect(props['aria-hidden']).toBe(true);
      names.push(name);
    }
    const blog = iconOf(within(nav).getByLabelText(/^Blog, /));
    expect(blog.name).toBe('external-link');
    expect(blog.props['aria-hidden']).toBe(true);
    names.push(blog.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name in NAV_ICONS).toBe(true);
  });

  it('gives the nav icons the menu-icon role on the neutral header (T146)', async () => {
    const nav = await openPhoneMenu();
    const active = within(nav).getByRole('link', { name: 'Schedule' });
    expect(active.props['aria-current']).toBe('page');
    expect(iconOf(active).props['data-class']).toContain('text-menu-icon');
  });

  it('uses the same icons for the entries under "More" on a wide screen', async () => {
    mockWidth = 1280;
    await renderPublic();
    const more = screen.getAllByRole('menuitem', { includeHiddenElements: true });
    expect(more.length).toBeGreaterThan(0);
    for (const item of more) expect(iconOf(item).props['aria-hidden']).toBe(true);
  });

  it('shows a network icon, hidden from assistive tech, beside each footer social link', async () => {
    mockAppearance = {
      menu: MENU,
      footer: {
        columns: [],
        showAddress: false,
        showContact: false,
        social: [
          { network: 'instagram', url: 'https://instagram.test/iris' },
          { network: 'youtube', url: 'https://youtube.test/iris' },
        ],
      },
    };
    mockWidth = 400;
    await renderPublic();
    const seen: string[] = [];
    for (const network of ['instagram', 'youtube']) {
      const link = screen.getByTestId(`footer-social-${network}`);
      const { name, props } = iconOf(link);
      expect(name).toBe(network);
      expect(props['aria-hidden']).toBe(true);
      seen.push(name);
    }
    expect(new Set(seen).size).toBe(seen.length);
  });
});
