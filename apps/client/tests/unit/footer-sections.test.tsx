import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Text } from 'react-native';

import * as Linking from 'expo-linking';

import { initI18n } from '../../src/i18n';

// Feature 010 (T066, US9, FR-057): the footer is split into headed sections (studio, Explore,
// Hours & arrival, the owner's columns, Information) and a bottom bar. The 007 footer settings
// keep their meaning. Pricing is not a fixed menu key yet (US8), so it is not covered here.
jest.mock('../../src/ui/link-focus', () => ({
  ...jest.requireActual<object>('../../src/ui/link-focus'),
  FOOTER_LINK_FOCUS: 'footer-focus-marker',
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  usePathname: () => '/',
  Link: ({ children, href }: { children: ReactElement<object>; href: unknown }) =>
    jest.requireActual<typeof import('react')>('react').cloneElement(children, { href }),
}));
let mockSession: object = { status: 'signed-out' };
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => mockSession,
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => undefined }));
jest.mock('../../src/preferences/controls', () => ({ PreferenceControls: () => null }));
jest.mock('../../src/features/bookings/my-pass-panel', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MyPassHost: () => null,
    MyPassButton: () => <View testID="my-pass-button" />,
  };
});
let mockStudio: Record<string, unknown> = {};
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => mockStudio,
}));

import { PublicShell } from '../../src/features/public-catalog/public-shell';
import { usePublicPageLoading } from '../../src/features/public-catalog/page-loading';

function ReportedScreen() {
  usePublicPageLoading(false);
  return <Text>content</Text>;
}

beforeAll(async () => {
  await initI18n('en');
});

const route = (id: string, visible = true) => ({ kind: 'route', id, visible, locked: false });

function setStudio(
  footer: Record<string, unknown> | null,
  menu: object[] = [route('home'), route('schedule'), route('teachers'), route('news')],
  address = '1 rue du Test',
) {
  mockStudio = {
    studio: { name: 'Studio Test' },
    presentation: {
      practicalInfo: {
        address,
        directions: { fr: 'Métro Test', en: 'Test metro' },
        openingNotes: { fr: 'Lundi 9h', en: 'Monday 9am' },
        phone: '0102030405',
        email: 'hello@example.org',
      },
    },
    pages: [],
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    appearanceSettled: true,
    loaded: true,
    appearance: { logo: null, menu, footer },
  };
}

const FOOTER = {
  text: { fr: '', en: null },
  showAddress: true,
  showContact: true,
  showHours: true,
};

async function renderFooter() {
  await render(
    <PublicShell>
      <ReportedScreen />
    </PublicShell>,
  );
}

describe('Footer sections', () => {
  beforeEach(() => {
    mockSession = { status: 'signed-out' };
  });

  it('renders the sections in order with their headings and the bottom bar', async () => {
    setStudio({
      ...FOOTER,
      columns: [{ title: { fr: 'Colonne', en: 'Column' }, links: [] }],
    });
    await renderFooter();
    const ids = ['studio', 'hours', 'explore', 'information'].map((s) => `footer-section-${s}`);
    for (const id of ids) expect(screen.getByTestId(id)).toBeTruthy();
    const flat = JSON.stringify(screen.toJSON());
    const positions = [...ids, 'footer-bottom'].map((id) => flat.indexOf(`"${id}"`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(flat.indexOf('Column')).toBeGreaterThan(positions[2]);
    expect(flat.indexOf('Column')).toBeLessThan(positions[3]);
    expect(within(screen.getByTestId('footer-section-explore')).getByText('Explore')).toBeTruthy();
    expect(
      within(screen.getByTestId('footer-section-hours')).getByText('Hours & arrival'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('footer-section-information')).getByText('Information'),
    ).toBeTruthy();
  });

  it('lists the visible fixed routes (not home) plus About in Explore', async () => {
    setStudio(FOOTER, [route('home'), route('schedule'), route('teachers'), route('news', false)]);
    await renderFooter();
    const explore = within(screen.getByTestId('footer-section-explore'));
    expect(explore.getByText('Schedule')).toBeTruthy();
    expect(explore.getByText('Teachers')).toBeTruthy();
    expect(explore.queryByText('News')).toBeNull();
    expect(explore.queryByText('Home')).toBeNull();
    expect(explore.queryByTestId('footer-about')).toBeNull();
  });

  it('shows the hours and the directions when both toggles are on', async () => {
    setStudio(FOOTER);
    await renderFooter();
    const hours = within(screen.getByTestId('footer-section-hours'));
    expect(hours.getByText('Monday 9am')).toBeTruthy();
    expect(hours.getByText('Test metro')).toBeTruthy();
  });

  it('hides the hours text when showHours is off', async () => {
    setStudio({ ...FOOTER, showHours: false });
    await renderFooter();
    const hours = within(screen.getByTestId('footer-section-hours'));
    expect(hours.queryByText('Monday 9am')).toBeNull();
    expect(hours.getByText('Test metro')).toBeTruthy();
  });

  it('opens Google Maps directions to the encoded address from the hours section', async () => {
    setStudio(FOOTER, undefined, '12 rue de l’Été, 75011 Paris');
    await renderFooter();
    const button = within(screen.getByTestId('footer-section-hours')).getByTestId(
      'footer-directions',
    );
    expect(button.props.accessibilityLabel).toBe('Directions, opens outside the app');
    fireEvent.press(button);
    expect(Linking.openURL).toHaveBeenCalledWith(
      `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent('12 rue de l’Été, 75011 Paris')}`,
    );
    expect(Linking.openURL).toHaveBeenCalledWith(expect.stringContaining('%20'));
  });

  it('gives the directions link the footer focus ring, not the footer green', async () => {
    setStudio(FOOTER);
    await renderFooter();
    expect(screen.getByTestId('footer-directions').props.className).toContain(
      'footer-focus-marker',
    );
  });

  it('hides the directions button when the address is hidden', async () => {
    setStudio({ ...FOOTER, showAddress: false });
    await renderFooter();
    expect(screen.queryByTestId('footer-directions')).toBeNull();
  });

  it('hides the directions button when the address is empty', async () => {
    setStudio(FOOTER, undefined, '');
    await renderFooter();
    expect(screen.queryByTestId('footer-directions')).toBeNull();
  });

  it('shows the hours section with only an address', async () => {
    setStudio({ ...FOOTER, showHours: false });
    mockStudio = {
      ...mockStudio,
      presentation: {
        practicalInfo: {
          address: '1 rue du Test',
          directions: { fr: '', en: null },
          openingNotes: { fr: '', en: null },
        },
      },
    };
    await renderFooter();
    expect(
      within(screen.getByTestId('footer-section-hours')).getByTestId('footer-directions'),
    ).toBeTruthy();
  });

  it('omits the section when it would be empty', async () => {
    setStudio({ ...FOOTER, showHours: false, showAddress: false });
    await renderFooter();
    expect(screen.queryByTestId('footer-section-hours')).toBeNull();
  });

  it.each([[['student']], [['owner', 'student']]])(
    'has no My pass button in the footer for roles %j (FR-018)',
    async (roles) => {
      setStudio({ ...FOOTER, showHours: false, showAddress: false });
      mockSession = { status: 'signed-in', user: { roles } };
      await renderFooter();
      // The header keeps its own button; look only at the tree from the footer's first section.
      const flat = JSON.stringify(screen.toJSON());
      const footer = flat.slice(flat.indexOf('"footer-section-studio"'));
      expect(footer).not.toContain('my-pass-button');
      expect(footer).not.toContain('footer-section-hours');
    },
  );

  it('keeps the Information links when the appearance hides everything else', async () => {
    setStudio({ ...FOOTER, showHours: false, showAddress: false, showContact: false }, []);
    await renderFooter();
    const info = within(screen.getByTestId('footer-section-information'));
    expect(info.getByText('Terms of use')).toBeTruthy();
    expect(info.getByText('Privacy')).toBeTruthy();
    expect(info.getByText('Cancellation policy')).toBeTruthy();
    expect(info.queryByTestId('footer-source-code')).toBeNull();
    expect(info.queryByTestId('footer-about')).toBeNull();
  });

  it('shows the year and the studio name in the bottom bar', async () => {
    setStudio(FOOTER);
    await renderFooter();
    const bottom = within(screen.getByTestId('footer-bottom'));
    expect(bottom.getByText(`© ${new Date().getFullYear()} Studio Test`)).toBeTruthy();
    expect(bottom.getByTestId('footer-about')).toBeTruthy();
    expect(bottom.getByTestId('footer-source-code')).toBeTruthy();
    expect(bottom.queryByText('Privacy')).toBeNull();
    expect(bottom.queryByText('Terms of use')).toBeNull();
  });

  it('keeps the hours section under the studio information, in the same column', async () => {
    setStudio(FOOTER);
    await renderFooter();
    const studio = within(screen.getByTestId('footer-section-studio'));
    expect(studio.getByTestId('footer-section-hours')).toBeTruthy();
    const flat = JSON.stringify(screen.toJSON());
    const hoursAt = flat.indexOf('"footer-section-hours"');
    expect(hoursAt).toBeGreaterThan(flat.indexOf('"footer-section-studio"'));
    expect(hoursAt).toBeLessThan(flat.indexOf('"footer-section-explore"'));
  });

  it('renders no level-1 heading in the footer', async () => {
    setStudio(FOOTER);
    await renderFooter();
    const headings = screen.getAllByRole('heading');
    expect(headings.length).toBeGreaterThan(0);
    for (const h of headings) expect(h.props['aria-level']).toBe(2);
  });
});
