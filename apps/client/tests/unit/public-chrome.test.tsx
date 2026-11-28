import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Platform, StyleSheet, Text } from 'react-native';
import type { PublishedAppearance } from '@iris/api-client';

import { i18n, initI18n } from '../../src/i18n';
import { ToastProvider } from '../../src/ui/toast';
import { externalLinkName } from './support/external-link-name';
import {
  announcementSignature,
  fnv1a,
  isWithinDates,
  studioToday,
} from '../../src/features/public-catalog/announcement-cookie';

// Feature 007 (T127, FR-085 to FR-089): the public header, announcement line, and footer built
// from the published appearance. The studio context is the boundary; everything else is real.
const mockFocus = jest.fn();
let mockWidth = 400;
let mockAppearance: Partial<PublishedAppearance> | null = null;

jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  usePathname: () => '/',
  Link: ({ children, href }: { children: ReactElement<object>; href: unknown }) =>
    jest.requireActual<typeof import('react')>('react').cloneElement(children, { href }),
}));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 800, scale: 1, fontScale: 1 }),
}));
// The dropdown primitive only mounts its content after measuring the trigger, which Jest cannot
// do; the entries under "More" are what is tested, so they render inline.
jest.mock('../../src/ui/dropdown-menu', () => {
  const { Pressable, View } = jest.requireActual<typeof import('react-native')>('react-native');
  const Inline = ({ children }: { children?: unknown }) => <View>{children as never}</View>;
  return {
    DropdownMenu: Inline,
    DropdownMenuTrigger: Inline,
    DropdownMenuContent: Inline,
    DropdownMenuItem: ({
      children,
      onPress,
      accessibilityLabel,
    }: {
      children?: unknown;
      onPress?: () => void;
      accessibilityLabel?: string;
    }) => (
      <Pressable
        accessibilityRole="menuitem"
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
      >
        {children as never}
      </Pressable>
    ),
  };
});
jest.mock('../../src/ui/link-pressable', () => {
  const { forwardRef: forward, useImperativeHandle: imperative } =
    jest.requireActual<typeof import('react')>('react');
  const { Pressable: Press } = jest.requireActual<typeof import('react-native')>('react-native');
  const LinkPressable = forward(function LinkPressable(props: { testID?: string }, ref: unknown) {
    imperative(ref as never, () => ({ focus: mockFocus }));
    return <Press {...props} />;
  });
  return { LinkPressable, linkPress: jest.fn() };
});
let mockSession: { status: string; user?: { id: string; roles: string[] } } = {
  status: 'signed-out',
};
jest.mock('../../src/features/auth/current-user', () => ({ useSession: () => mockSession }));
jest.mock('../../src/features/auth/personal-menu', () => ({
  ...jest.requireActual<object>('../../src/features/auth/personal-menu'),
  // The sheet itself is tested in personal-menu-sheet.test.tsx; here it is a marker whose press
  // is the sheet opening.
  PersonalMenu: ({ onOpen }: { onOpen?: () => void }) => {
    const { Pressable: Marker } = jest.requireActual<typeof import('react-native')>('react-native');
    return <Marker testID="header-personal-menu" onPress={onOpen} />;
  },
}));
let mockOffers: { status: string; data?: { items: Array<{ status: string }> } } = {
  status: 'success',
  data: { items: [{ status: 'published' }] },
};
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: () => mockOffers,
}));
jest.mock('../../src/features/teacher/api', () => ({ teacherClient: () => ({}) }));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => undefined }));
jest.mock('../../src/preferences/controls', () => ({
  PreferenceControls: () => {
    const { Text: Label } = jest.requireActual<typeof import('react-native')>('react-native');
    return <Label>preference-controls</Label>;
  },
}));
// The student's "Mes séances" button reads the session and the passes; here it only has to be
// placed, so it renders a marker.
jest.mock('../../src/features/bookings/my-pass-panel', () => {
  const { Pressable: Marker } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MyPassButton: ({ onPress }: { onPress?: () => void }) => (
      <Marker testID="my-pass-button" onPress={onPress} />
    ),
    MyPassHost: () => null,
  };
});
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: { name: 'Iris' },
    presentation: {
      practicalInfo: {
        address: '12 rue des Lilas',
        directions: { fr: 'Au fond de la cour', en: null },
        phone: '01 02 03 04 05',
        email: 'hello@iris.test',
        openingNotes: { fr: 'Ouvert du lundi au samedi', en: 'Open Monday to Saturday' },
      },
    },
    pages: [{ id: 'p1', slug: 'tarifs', title: { fr: 'Tarifs', en: 'Prices' } }],
    timeZone: 'Pacific/Auckland',
    currency: 'EUR',
    appearanceSettled: true,
    loaded: true,
    appearance: mockAppearance && { logo: null, menu: [], ...mockAppearance },
  }),
}));

import { navIconInk, PublicShell } from '../../src/features/public-catalog/public-shell';
import { usePublicPageLoading } from '../../src/features/public-catalog/page-loading';

function ReportedScreen() {
  usePublicPageLoading(false);
  return <Text>content</Text>;
}

const HOME = { kind: 'route', id: 'home', visible: true, locked: true } as const;
const SCHEDULE = { kind: 'route', id: 'schedule', visible: true, locked: true } as const;

async function setLanguage(language: 'fr' | 'en') {
  await i18n.changeLanguage(language);
}

const originalOS = Platform.OS;
function setOS(os: string) {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
}

/** A document whose cookie jar keeps `name=value` pairs, or silently drops writes when blocked. */
function installCookies(blocked = false) {
  const jar = new Map<string, string>();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get cookie() {
        return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
      },
      set cookie(raw: string) {
        if (blocked) return;
        const [pair] = raw.split(';');
        const [name, ...rest] = pair.split('=');
        jar.set(name.trim(), rest.join('='));
      },
    },
  });
  return jar;
}

const announcement = (extra: object = {}) => ({
  text: { fr: 'Stage ce samedi', en: 'Workshop this Saturday' },
  ...extra,
});

async function renderShell() {
  await render(
    <PublicShell>
      <ReportedScreen />
    </PublicShell>,
  );
}

beforeAll(async () => {
  await initI18n('fr');
});

beforeEach(async () => {
  mockWidth = 400;
  mockSession = { status: 'signed-out' };
  mockOffers = { status: 'success', data: { items: [{ status: 'published' }] } };
  mockAppearance = { menu: [HOME, SCHEDULE] } as never;
  mockFocus.mockReset();
  await setLanguage('fr');
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-27T12:00:00Z'));
  installCookies();
});

afterEach(() => {
  setOS(originalOS);
  jest.restoreAllMocks();
  Reflect.deleteProperty(globalThis, 'document');
});

describe('main region', () => {
  it('does not reserve a window height; the footer waits for the page to load (T142)', async () => {
    await renderShell();
    expect(
      StyleSheet.flatten(screen.getByTestId('public-main').props.style)?.minHeight,
    ).toBeUndefined();
  });
});

describe('menu labels', () => {
  const teachers = (label: object | null) =>
    ({ kind: 'route', id: 'teachers', visible: true, locked: false, label }) as never;

  async function openMenu() {
    await renderShell();
    await fireEvent.press(
      screen.getByLabelText(i18n.language === 'en' ? 'Open menu' : 'Ouvrir le menu'),
    );
  }

  it('shows the built-in label, then the owner label, with the default for missing English', async () => {
    mockAppearance = { menu: [HOME, SCHEDULE, teachers({ fr: 'Profs', en: null })] };
    await openMenu();
    // The menu and the footer's Explore section both list it.
    expect(screen.getAllByText('Profs').length).toBeGreaterThan(0);
    expect(screen.queryByText('Professeurs')).toBeNull();
  });

  it('falls back to the built-in English label when English is empty', async () => {
    await setLanguage('en');
    mockAppearance = { menu: [HOME, SCHEDULE, teachers({ fr: 'Profs', en: null })] };
    await openMenu();
    // The menu and the footer's Explore section both list it.
    expect(screen.getAllByText('Teachers').length).toBeGreaterThan(0);
  });

  it('uses the owner English label when there is one', async () => {
    await setLanguage('en');
    mockAppearance = { menu: [HOME, SCHEDULE, teachers({ fr: 'Profs', en: 'Instructors' })] };
    await openMenu();
    // The menu and the footer's Explore section both list it.
    expect(screen.getAllByText('Instructors').length).toBeGreaterThan(0);
  });

  it('keeps the default label when the owner gave none', async () => {
    mockAppearance = { menu: [HOME, SCHEDULE, teachers(null)] };
    await openMenu();
    // The menu and the footer's Explore section both list it.
    expect(screen.getAllByText('Professeurs').length).toBeGreaterThan(0);
  });
});

describe('"Mes séances" button', () => {
  beforeEach(() => {
    mockSession = { status: 'signed-in', user: { id: 'u1', roles: ['student'] } };
  });

  it('stays in the header bar on a phone, outside the closed menu, and is not repeated in it', async () => {
    mockWidth = 390;
    await renderShell();
    const banner = screen.getByTestId('site-header');
    expect(within(banner).getAllByTestId('my-pass-button')).toHaveLength(1);
    await fireEvent.press(within(banner).getByLabelText('Ouvrir le menu'));
    expect(within(banner).getAllByTestId('my-pass-button')).toHaveLength(1);
  });

  it('closes the open header menu when pressed on a phone', async () => {
    mockWidth = 390;
    await renderShell();
    const banner = screen.getByTestId('site-header');
    await fireEvent.press(within(banner).getByLabelText('Ouvrir le menu'));
    expect(within(banner).getByLabelText('Fermer le menu')).toBeTruthy();
    await fireEvent.press(within(banner).getByTestId('my-pass-button'));
    expect(within(banner).getByLabelText('Ouvrir le menu')).toBeTruthy();
  });

  it('sits with the header actions from 1024 px', async () => {
    mockWidth = 1280;
    await renderShell();
    expect(within(screen.getByTestId('site-header')).getAllByTestId('my-pass-button')).toHaveLength(
      1,
    );
  });
});

describe('phone header shortcuts (feature 015, FR-018 to FR-023)', () => {
  const ids = (banner: ReturnType<typeof screen.getByTestId>) =>
    within(banner)
      .getAllByTestId(
        /^(my-class-button|header-buy-pass|my-pass-button|header-personal-menu|header-sign-in)$/,
      )
      .map((node) => node.props.testID);

  it('shows a visitor Buy a pass and Sign in, which keeps the current path', async () => {
    mockWidth = 360;
    await renderShell();
    const banner = screen.getByTestId('site-header');
    expect(ids(banner)).toEqual(['header-buy-pass', 'header-sign-in']);
    expect(within(banner).getByTestId('header-buy-pass').props.href).toBe('/pricing');
    const signIn = within(banner).getByTestId('header-sign-in');
    expect(signIn.props.href).toEqual({ pathname: '/sign-in', params: { returnTo: '/' } });
    expect(within(banner).getByLabelText('Se connecter')).toBeTruthy();
  });

  it('leaves out Buy a pass when no offer is published', async () => {
    mockWidth = 360;
    mockOffers = { status: 'success', data: { items: [{ status: 'draft' }] } };
    await renderShell();
    expect(ids(screen.getByTestId('site-header'))).toEqual(['header-sign-in']);
  });

  it('lists a professor-student shortcuts in order, ending with the personal menu', async () => {
    mockWidth = 360;
    mockSession = { status: 'signed-in', user: { id: 'u1', roles: ['professor', 'student'] } };
    await render(
      <ToastProvider closeLabel="Fermer">
        <PublicShell>
          <ReportedScreen />
        </PublicShell>
      </ToastProvider>,
    );
    expect(ids(screen.getByTestId('site-header'))).toEqual([
      'my-class-button',
      'header-buy-pass',
      'my-pass-button',
      'header-personal-menu',
    ]);
  });

  it('renders nothing in the slot while the offer state or the session is unknown', async () => {
    mockWidth = 360;
    mockOffers = { status: 'loading' };
    await renderShell();
    expect(screen.queryByTestId('header-sign-in')).toBeNull();
    expect(screen.queryByTestId('header-buy-pass')).toBeNull();
    expect(screen.getByLabelText('Ouvrir le menu')).toBeTruthy();
  });

  it('keeps the links and controls, not the account, in the open phone panel', async () => {
    mockWidth = 360;
    mockSession = { status: 'signed-in', user: { id: 'u1', roles: ['student'] } };
    await renderShell();
    const banner = screen.getByTestId('site-header');
    await fireEvent.press(within(banner).getByLabelText('Ouvrir le menu'));
    const panel = within(banner).getByLabelText('Navigation principale');
    expect(within(panel).getByText('preference-controls')).toBeTruthy();
    expect(within(panel).queryByTestId('header-personal-menu')).toBeNull();
    expect(within(panel).queryByTestId('header-sign-in')).toBeNull();
    expect(within(banner).getAllByTestId('header-personal-menu')).toHaveLength(1);
  });

  it('closes the open panel when the personal menu sheet opens', async () => {
    mockWidth = 360;
    mockSession = { status: 'signed-in', user: { id: 'u1', roles: ['owner'] } };
    await renderShell();
    const banner = screen.getByTestId('site-header');
    await fireEvent.press(within(banner).getByLabelText('Ouvrir le menu'));
    await fireEvent.press(within(banner).getByTestId('header-personal-menu'));
    expect(within(banner).getByLabelText('Ouvrir le menu')).toBeTruthy();
  });

  it('keeps the wide header unchanged: no shortcut row, the account action with the controls', async () => {
    mockWidth = 1280;
    await renderShell();
    const banner = screen.getByTestId('site-header');
    expect(within(banner).queryByTestId('header-buy-pass')).toBeNull();
    expect(within(banner).getAllByTestId('header-sign-in')).toHaveLength(1);
    expect(within(banner).getByText('preference-controls')).toBeTruthy();
  });
});

describe('"Mon cours" button (feature 012)', () => {
  const renderSignedIn = async (roles: string[]) => {
    mockSession = { status: 'signed-in', user: { id: 'u1', roles } };
    await render(
      <ToastProvider closeLabel="Fermer">
        <PublicShell>
          <ReportedScreen />
        </PublicShell>
      </ToastProvider>,
    );
  };

  it('is not in the header of a visitor who is signed out', async () => {
    await renderShell();
    expect(screen.queryByTestId('my-class-button')).toBeNull();
  });

  it('shows for a professor, before the pass button, with the menu toggle at 360 px', async () => {
    mockWidth = 360;
    await renderSignedIn(['professor', 'student']);
    const banner = screen.getByTestId('site-header');
    expect(within(banner).getAllByTestId('my-class-button')).toHaveLength(1);
    expect(within(banner).getAllByTestId('my-pass-button')).toHaveLength(1);
    expect(within(banner).getByLabelText('Ouvrir le menu')).toBeTruthy();
    const ids = within(banner)
      .getAllByTestId(/my-(class|pass)-button/)
      .map((node) => node.props.testID);
    expect(ids).toEqual(['my-class-button', 'my-pass-button']);
  });

  it('sits with the header actions from 1024 px', async () => {
    mockWidth = 1280;
    await renderSignedIn(['professor']);
    const banner = screen.getByTestId('site-header');
    expect(within(banner).getAllByTestId('my-class-button')).toHaveLength(1);
  });
});

describe('external links', () => {
  it('opens in a new tab on web, without access to the page, and says so', async () => {
    setOS('web');
    mockAppearance = {
      menu: [
        HOME,
        SCHEDULE,
        {
          kind: 'external',
          id: 'e1',
          visible: true,
          locked: false,
          url: 'https://blog.test',
          label: { fr: 'Blog', en: null },
        },
      ],
    } as never;
    await renderShell();
    await fireEvent.press(screen.getByLabelText('Ouvrir le menu'));
    const link = screen.getByLabelText(/^Blog, /);
    expect(link.props.href).toBe('https://blog.test');
    expect(link.props.target).toBe('_blank');
    expect(link.props.rel).toBe('noopener noreferrer');
    expect(link.props['aria-label']).toMatch(/^Blog, .+/);
    expect(link.props['aria-label']).not.toMatch(/common\./);
  });
});

describe('announcement', () => {
  it('shows only between its dates in the studio time zone', async () => {
    // 2026-10-27T10:00Z is already the 28th in Auckland.
    expect(studioToday('Pacific/Auckland', Date.parse('2026-10-27T12:00:00Z'))).toBe('2026-10-28');
    expect(isWithinDates(announcement({ endsOn: '2026-10-27' }) as never, '2026-10-28')).toBe(
      false,
    );
    expect(isWithinDates(announcement({ startsOn: '2026-10-28' }) as never, '2026-10-28')).toBe(
      true,
    );

    mockAppearance = {
      menu: [HOME, SCHEDULE],
      announcement: announcement({ endsOn: '2026-10-27' }),
    };
    await renderShell();
    expect(screen.queryByText('Stage ce samedi')).toBeNull();
  });

  it('is hidden before its start date and shown on it', async () => {
    mockAppearance = { menu: [HOME], announcement: announcement({ startsOn: '2026-10-29' }) };
    const first = await render(
      <PublicShell>
        <ReportedScreen />
      </PublicShell>,
    );
    expect(screen.queryByText('Stage ce samedi')).toBeNull();
    await first.unmount();
    mockAppearance = { menu: [HOME], announcement: announcement({ startsOn: '2026-10-28' }) };
    await renderShell();
    expect(screen.getByText('Stage ce samedi')).toBeTruthy();
  });

  it('closing sets the session cookie to a hash of text, link, and dates', async () => {
    const jar = installCookies();
    const value = announcement({ url: '/schedule', startsOn: '2026-10-01', endsOn: '2026-11-01' });
    mockAppearance = { menu: [HOME], announcement: value };
    await renderShell();
    await fireEvent.press(screen.getByLabelText("Fermer l'annonce"));
    expect(jar.get('iris_announcement_closed')).toBe(announcementSignature(value));
    expect(jar.get('iris_announcement_closed')).toMatch(/^[0-9a-f]{8}$/);
    expect(screen.queryByText('Stage ce samedi')).toBeNull();
  });

  it('hashes deterministically and differently for any change', () => {
    expect(fnv1a('')).toBe('811c9dc5');
    expect(fnv1a('a')).toBe('e40c292c');
    const base = announcementSignature(announcement() as never);
    expect(announcementSignature(announcement() as never)).toBe(base);
    for (const changed of [
      { text: { fr: 'Autre', en: 'Workshop this Saturday' } },
      { url: '/schedule' },
      { startsOn: '2026-10-01' },
      { endsOn: '2026-11-01' },
    ]) {
      expect(announcementSignature(announcement(changed) as never)).not.toBe(base);
    }
  });

  it('stays closed when the cookie matches, and shows again when the announcement changes', async () => {
    const jar = installCookies();
    jar.set('iris_announcement_closed', announcementSignature(announcement() as never));
    mockAppearance = { menu: [HOME], announcement: announcement() };
    const first = await render(
      <PublicShell>
        <ReportedScreen />
      </PublicShell>,
    );
    expect(screen.queryByText('Stage ce samedi')).toBeNull();
    await first.unmount();
    mockAppearance = { menu: [HOME], announcement: announcement({ url: '/schedule' }) };
    await renderShell();
    expect(screen.getByText('Stage ce samedi')).toBeTruthy();
  });

  it('with cookies blocked it closes for the current page only', async () => {
    installCookies(true);
    mockAppearance = { menu: [HOME], announcement: announcement() };
    const first = await render(
      <PublicShell>
        <ReportedScreen />
      </PublicShell>,
    );
    await fireEvent.press(screen.getByLabelText("Fermer l'annonce"));
    expect(screen.queryByText('Stage ce samedi')).toBeNull();
    await first.unmount();
    await renderShell();
    expect(screen.getByText('Stage ce samedi')).toBeTruthy();
  });

  it('is the first named region, not a live region, and names its close button', async () => {
    mockAppearance = { menu: [HOME], announcement: announcement() };
    await renderShell();
    const region = screen.getByTestId('announcement');
    expect(region.props['aria-label']).toBe('Annonce');
    expect(region.props.role).toBe('region');
    expect(region.props['aria-live']).toBeUndefined();
    expect(region.props.accessibilityLiveRegion).toBeUndefined();
    const root = screen.getByTestId('announcement').parent!;
    // The skip link (T164) is the first tab stop; the announcement is the first region after it.
    const order = root.children.filter(
      (child) => typeof child !== 'string' && child.props.testID !== 'skip-to-content',
    );
    expect((order[0] as { props: { testID?: string } }).props.testID).toBe('announcement');
    expect(screen.getByLabelText("Fermer l'annonce")).toBeTruthy();
  });

  it('names the region and the close button in English', async () => {
    await setLanguage('en');
    mockAppearance = { menu: [HOME], announcement: announcement() };
    await renderShell();
    expect(screen.getByTestId('announcement').props['aria-label']).toBe('Announcement');
    expect(screen.getByText('Workshop this Saturday')).toBeTruthy();
    expect(screen.getByLabelText('Close the announcement')).toBeTruthy();
  });

  it('makes the text the link when a link is set', async () => {
    mockAppearance = { menu: [HOME], announcement: announcement({ url: '/schedule' }) };
    await renderShell();
    const link = screen.getByRole('link', { name: 'Stage ce samedi' });
    expect(link.props.href).toBe('/schedule');
  });

  it('moves focus to the first header item when closed', async () => {
    mockAppearance = { menu: [HOME], announcement: announcement() };
    await renderShell();
    await fireEvent.press(screen.getByLabelText("Fermer l'annonce"));
    expect(mockFocus).toHaveBeenCalledTimes(1);
  });
});

describe('footer', () => {
  it('renders the studio text through RichText', async () => {
    mockAppearance = {
      menu: [HOME],
      footer: { text: { fr: '<p>Bienvenue <strong>chez nous</strong></p>', en: null } },
    };
    await renderShell();
    expect(screen.getByText(/Bienvenue/)).toBeTruthy();
    expect(screen.queryByText(/<p>/)).toBeNull();
  });

  it('shows address, contact, and hours only as the toggles allow', async () => {
    mockAppearance = {
      menu: [HOME],
      footer: { showAddress: true, showContact: false, showHours: true },
    };
    await renderShell();
    expect(screen.getByText('12 rue des Lilas')).toBeTruthy();
    expect(screen.getByText('Ouvert du lundi au samedi')).toBeTruthy();
    expect(screen.queryByText('01 02 03 04 05')).toBeNull();
    expect(screen.queryByText('hello@iris.test')).toBeNull();
  });

  it('shows address and contact, not hours, before a footer is published', async () => {
    mockAppearance = { menu: [HOME], footer: null };
    await renderShell();
    expect(screen.getByText('12 rue des Lilas')).toBeTruthy();
    expect(screen.getByText('hello@iris.test')).toBeTruthy();
    expect(screen.queryByText('Ouvert du lundi au samedi')).toBeNull();
  });

  it('leaves out social links switched off, and the whole group when none remain', async () => {
    setOS('web');
    mockAppearance = {
      menu: [HOME],
      footer: {
        columns: [],
        social: [
          { network: 'instagram', url: 'https://instagram.test/iris', enabled: false },
          { network: 'facebook', url: 'https://facebook.test/iris', enabled: true },
          { network: 'youtube', url: 'https://youtube.test/iris' },
        ],
      },
    };
    await renderShell();
    expect(screen.queryByLabelText(externalLinkName('Instagram'))).toBeNull();
    expect(screen.getByLabelText(externalLinkName('Facebook'))).toBeTruthy();
    expect(screen.getByLabelText(externalLinkName('YouTube'))).toBeTruthy();
  });

  it('draws no social group when every link is off', async () => {
    setOS('web');
    mockAppearance = {
      menu: [HOME],
      footer: {
        columns: [],
        social: [{ network: 'instagram', url: 'https://instagram.test/iris', enabled: false }],
      },
    };
    await renderShell();
    expect(screen.queryByLabelText(externalLinkName('Instagram'))).toBeNull();
    expect(screen.queryByRole('group', { name: 'Social networks' })).toBeNull();
  });

  it('renders columns with page, route, and external links, and the social links', async () => {
    setOS('web');
    mockAppearance = {
      menu: [HOME],
      footer: {
        columns: [
          {
            title: { fr: 'Le studio', en: 'The studio' },
            links: [
              { kind: 'page', pageId: 'p1' },
              { kind: 'route', route: 'teachers' },
              { kind: 'external', url: 'https://blog.test', label: { fr: 'Blog', en: null } },
            ],
          },
        ],
        social: [{ network: 'instagram', url: 'https://instagram.test/iris' }],
      },
    };
    await renderShell();
    expect(screen.getByText('Le studio')).toBeTruthy();
    expect(screen.getAllByText('Tarifs').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Professeurs').length).toBeGreaterThan(0);
    const blog = screen.getByLabelText(/^Blog, /);
    expect(blog.props.target).toBe('_blank');
    expect(blog.props.rel).toBe('noopener noreferrer');
    const instagram = screen.getByLabelText(externalLinkName('Instagram'));
    expect(instagram.props.href).toBe('https://instagram.test/iris');
    expect(instagram.props.rel).toBe('noopener noreferrer');
  });

  it('lets page link labels take the footer ink instead of the body ink', async () => {
    // Regression: PageLabel rendered the themed Text, whose default `text-ink` overrode the
    // footer's `text-footer-ink`, so page links vanished on the dark footer.
    setOS('web');
    mockAppearance = {
      menu: [HOME],
      footer: {
        columns: [
          { title: { fr: 'Le studio', en: null }, links: [{ kind: 'page', pageId: 'p1' }] },
        ],
      },
    };
    await renderShell();
    for (const node of screen.getAllByText('Tarifs')) {
      expect(String(node.props.className ?? '')).not.toMatch(/(^|\s)text-ink(\s|$)/);
    }
  });

  it('colours the information column page links with the footer ink', async () => {
    // Regression: those links put PageLabel straight in the pressable, with no footer-ink Text
    // around it, so the label fell back to a dark colour on the dark footer.
    setOS('web');
    mockAppearance = null;
    await renderShell();
    const labels = screen.getAllByText('Tarifs');
    expect(labels.length).toBeGreaterThan(0);
    for (const node of labels) {
      let colour: string | undefined;
      for (let at: typeof node | null = node; at && !colour; at = at.parent) {
        colour = String(at.props.className ?? '').match(/(^|\s)(text-[a-z-]*ink)(\s|$)/)?.[2];
      }
      expect(['text-footer-ink', 'text-header-ink']).toContain(colour);
    }
  });
});

describe('locked items', () => {
  it.each([
    ['fr', ['Conditions d’utilisation', 'Confidentialité', 'Code source', "À propos d'Iris"]],
    ['en', ['Terms of use', 'Privacy', 'Source code', 'About Iris']],
  ] as const)('always shows the legal links and controls (%s)', async (language, labels) => {
    await setLanguage(language);
    mockWidth = 1280;
    mockAppearance = {
      menu: [HOME, SCHEDULE],
      footer: { columns: [], social: [], showAddress: false, showContact: false },
    };
    await renderShell();
    for (const label of labels) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    const bottom = within(screen.getByTestId('footer-bottom'));
    expect(bottom.getByLabelText(externalLinkName(i18n.t('footer.sourceCode')))).toBeTruthy();
    expect(bottom.getByTestId('footer-about')).toBeTruthy();
    expect(screen.getByText('preference-controls')).toBeTruthy();
    expect(screen.getAllByText(language === 'fr' ? 'Se connecter' : 'Sign in').length).toBe(1);
  });

  it('shows Home and Schedule even if the menu was published without them', async () => {
    mockWidth = 1280;
    mockAppearance = { menu: [HOME, SCHEDULE] };
    await renderShell();
    expect(screen.getAllByText('Accueil').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Planning').length).toBeGreaterThan(0);
  });

  it('marks the current page with a bar inside its aria-current link only', async () => {
    mockWidth = 1280;
    mockAppearance = { menu: [HOME, SCHEDULE] };
    await renderShell();
    const bars = screen.getAllByTestId(/^nav-current-/, { includeHiddenElements: true });
    expect(bars).toHaveLength(1);
    let link = bars[0].parent;
    while (link && link.props['aria-current'] === undefined) link = link.parent;
    expect(link?.props['aria-current']).toBe('page');
    expect(screen.getByLabelText('Navigation principale')).toBeTruthy();
  });
});

describe('overflow', () => {
  it('keeps the "More" overflow at desktop width', async () => {
    mockWidth = 1280;
    mockAppearance = {
      menu: [
        HOME,
        SCHEDULE,
        { kind: 'route', id: 'teachers', visible: true, locked: false },
        { kind: 'route', id: 'news', visible: true, locked: false },
      ],
    } as never;
    await renderShell();
    expect(screen.queryByText('Plus')).toBeNull();
    const container = screen.getByLabelText('Navigation principale');
    const copies = ['Accueil', 'Planning', 'Professeurs', 'Actualités'].map(
      (label) => screen.getAllByText(label, { includeHiddenElements: true })[0].parent!,
    );
    await act(async () => {
      container.props.onLayout({ nativeEvent: { layout: { width: 200 } } });
      for (const copy of copies) copy.props.onLayout({ nativeEvent: { layout: { width: 80 } } });
    });
    expect(screen.getByText('Plus')).toBeTruthy();
  });

  it('names an external entry under "More" with the opens-externally hint', async () => {
    mockWidth = 1280;
    mockAppearance = {
      menu: [
        HOME,
        SCHEDULE,
        {
          kind: 'external',
          id: 'e1',
          visible: true,
          locked: false,
          url: 'https://blog.test',
          label: { fr: 'Blog', en: null },
        },
      ],
    } as never;
    await renderShell();
    const container = screen.getByLabelText('Navigation principale');
    const copies = ['Accueil', 'Planning', 'Blog'].map((label) => {
      let node = screen.getAllByText(label, { includeHiddenElements: true })[0].parent!;
      while (!node.props.onLayout) node = node.parent!;
      return node;
    });
    await act(async () => {
      container.props.onLayout({ nativeEvent: { layout: { width: 150 } } });
      for (const copy of copies) copy.props.onLayout({ nativeEvent: { layout: { width: 80 } } });
    });
    const hint = i18n.t('common.opensExternally');
    expect(hint).not.toBe('common.opensExternally');
    expect(screen.getByLabelText(`Blog, ${hint}`, { includeHiddenElements: true })).toBeTruthy();
  });
});

describe('nav icon ink (T146, FR-022b)', () => {
  it('uses the menu-icon role on a neutral header and the header ink otherwise', () => {
    expect(navIconInk(undefined)).toBe('text-menu-icon');
    expect(navIconInk('neutral')).toBe('text-menu-icon');
    for (const colour of ['main', 'accent', 'secondary'] as const) {
      expect(navIconInk(colour)).toBe('text-header-ink');
    }
  });
});
