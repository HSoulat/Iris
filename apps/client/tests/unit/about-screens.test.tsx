import { act, render, screen } from '@testing-library/react-native';
import i18next from 'i18next';
import type { ReactElement } from 'react';
import { Platform, Text } from 'react-native';

import { initI18n } from '../../src/i18n';
import { externalLinkName } from './support/external-link-name';

// Source-code offer, user story 1 (feature 006): the public footer entries and the About view.
// The router, session, and studio data are mocked; the footer and About components are real.
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  usePathname: () => '/',
  Link: ({ children, href }: { children: ReactElement<object>; href: unknown }) =>
    jest.requireActual<typeof import('react')>('react').cloneElement(children, { href }),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-out' }),
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => undefined }));
jest.mock('../../src/preferences/controls', () => ({ PreferenceControls: () => null }));

// An appearance that publishes no information pages and hides every menu entry.
const mockStudio = {
  studio: null,
  presentation: null,
  pages: [],
  timeZone: 'Europe/Paris',
  currency: 'EUR',
  appearanceSettled: true,
  loaded: true,
  appearance: {
    logo: null,
    menu: ['home', 'schedule', 'teachers', 'news'].map((id) => ({
      id,
      kind: 'route',
      visible: false,
    })),
  },
};
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => mockStudio,
}));

import { AboutContent } from '../../src/features/about/about-content';
import { LICENSE, SOURCE_INFO, sourceLink } from '../../src/features/about/source-info';
import { PublicShell } from '../../src/features/public-catalog/public-shell';
import { usePublicPageLoading } from '../../src/features/public-catalog/page-loading';

function ReportedScreen() {
  usePublicPageLoading(false);
  return <Text>content</Text>;
}

const originalOS = Platform.OS;

beforeAll(async () => {
  await initI18n('en');
});

// Web renders the external links as anchors, which carry the href and target under test.
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
});

afterEach(async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOS });
  await act(() => i18next.changeLanguage('en'));
});

describe('PublicShell footer', () => {
  it('shows About in Explore and the source code after the cancellation link', async () => {
    await render(
      <PublicShell>
        <ReportedScreen />
      </PublicShell>,
    );
    const source = screen.getByLabelText(externalLinkName('Source code'));
    expect(source.props.href).toBe(sourceLink(SOURCE_INFO));
    expect(source.props.target).toBe('_blank');
    // Regression: the raw <a> needs `flex flex-col` for `justify-center` to centre it vertically
    // (a raw anchor defaults to row), or it sits above the About link.
    expect(source.props.className).toEqual(expect.stringMatching(/(^|\s)flex(\s|$)/));
    expect(source.props.className).toEqual(expect.stringMatching(/(^|\s)flex-col(\s|$)/));
    expect(screen.getByTestId('footer-about').props.href).toBe('/about');
    expect(screen.getByText('Source code')).toBeTruthy();
    expect(screen.getByText('About Iris')).toBeTruthy();

    const order = screen
      .getAllByText(/Cancellation policy|Source code|About Iris/)
      .map((node) => node.props.children);
    expect(order).toEqual(['Cancellation policy', 'About Iris', 'Source code']);
  });

  it('keeps both entries when the appearance hides every menu item (FR-008)', async () => {
    await render(
      <PublicShell>
        <ReportedScreen />
      </PublicShell>,
    );
    expect(screen.queryByText('Home')).toBeNull();
    expect(screen.getByLabelText(externalLinkName('Source code'))).toBeTruthy();
    expect(screen.getByTestId('footer-about')).toBeTruthy();
  });

  it('switches the labels between French and English', async () => {
    await render(
      <PublicShell>
        <ReportedScreen />
      </PublicShell>,
    );
    await act(() => i18next.changeLanguage('fr'));
    expect(screen.getByText('Code source')).toBeTruthy();
    expect(screen.getByText("À propos d'Iris")).toBeTruthy();
    await act(() => i18next.changeLanguage('en'));
    expect(screen.getByText('Source code')).toBeTruthy();
    expect(screen.getByText('About Iris')).toBeTruthy();
  });
});

describe('AboutContent', () => {
  it('shows the version, the license link, and the source link', async () => {
    await render(<AboutContent />);
    expect(screen.getByTestId('about-version')).toBeTruthy();
    expect(screen.getByText(`Version ${SOURCE_INFO.appVersion}`)).toBeTruthy();
    expect(screen.getByLabelText(externalLinkName(i18next.t('about.licenseLink'))).props.href).toBe(
      LICENSE.url,
    );
    expect(screen.getByLabelText(externalLinkName(i18next.t('about.sourceLink'))).props.href).toBe(
      sourceLink(SOURCE_INFO),
    );
    expect(screen.getByText(LICENSE.spdx)).toBeTruthy();
    expect(screen.getByText(LICENSE.name)).toBeTruthy();
  });

  it('shows the intro, the privacy pointer, and the two legal links', async () => {
    await render(<AboutContent />);
    expect(screen.getByTestId('about-intro')).toHaveTextContent(
      /^Iris is the studio's booking app/,
    );
    expect(screen.getByTestId('about-privacy')).toHaveTextContent(/responsible for your data/);
    expect(screen.getByText(/under the GNU Affero GPL v3\.0/)).toBeTruthy();
    expect(screen.getByTestId('about-privacy-link').props.href).toBe('/legal/privacy');
    expect(screen.getByTestId('about-terms-link').props.href).toBe('/legal/terms');
    expect(screen.getByText('Privacy policy')).toBeTruthy();
    expect(screen.getByText('Terms of use')).toBeTruthy();
  });

  it('shows the intro, the privacy pointer, and the legal links in French', async () => {
    await render(<AboutContent />);
    await act(() => i18next.changeLanguage('fr'));
    expect(screen.getByTestId('about-intro')).toHaveTextContent(
      /^Iris est l’application de réservation/,
    );
    expect(screen.getByTestId('about-privacy')).toHaveTextContent(/responsable de vos données/);
    expect(screen.getByText(/licence GNU Affero GPL v3\.0/)).toBeTruthy();
    expect(screen.getByTestId('about-privacy-link').props.href).toBe('/legal/privacy');
    expect(screen.getByTestId('about-terms-link').props.href).toBe('/legal/terms');
    expect(screen.getByText('Politique de confidentialité')).toBeTruthy();
  });

  it('switches its labels between French and English', async () => {
    await render(<AboutContent />);
    expect(screen.getByText('View the source code')).toBeTruthy();
    await act(() => i18next.changeLanguage('fr'));
    expect(screen.getByText('Voir le code source')).toBeTruthy();
    expect(screen.getByText('Lire la licence')).toBeTruthy();
  });

  it('renders no environment value other than version, revision, and source URL (FR-011)', async () => {
    process.env.IRIS_FAKE_SECRET = 'fake-secret-value-123';
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.fake-host.example';
    try {
      await render(<AboutContent />);
      const rendered = JSON.stringify(screen.toJSON());
      expect(rendered).not.toContain('fake-secret-value-123');
      expect(rendered).not.toContain('api.fake-host.example');
    } finally {
      delete process.env.IRIS_FAKE_SECRET;
      delete process.env.EXPO_PUBLIC_API_BASE_URL;
    }
  });
});
