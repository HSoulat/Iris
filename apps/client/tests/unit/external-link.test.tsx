import { fireEvent, render, screen } from '@testing-library/react-native';
import i18next from 'i18next';
import { Platform } from 'react-native';

import { initI18n } from '../../src/i18n';
import { ExternalLink } from '../../src/ui/external-link';

// Opening external links (feature 006, research R7). expo-linking is mocked because the
// component, not the OS, is the boundary under test.
const mockOpenURL = jest.fn();
jest.mock('expo-linking', () => ({ openURL: (...args: unknown[]) => mockOpenURL(...args) }));

const HREF = 'https://github.com/HSoulat/Iris';
const originalOS = Platform.OS;

function setOS(os: string) {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
}

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(() => {
  mockOpenURL.mockReset();
});

afterEach(() => {
  setOS(originalOS);
});

describe('ExternalLink', () => {
  it('renders an anchor that opens in a new tab on web', async () => {
    setOS('web');
    await render(<ExternalLink href={HREF} label="Source code" testID="link" />);
    const link = screen.getByLabelText(/^Source code, /);
    expect(link.props.href).toBe(HREF);
    expect(link.props.target).toBe('_blank');
    expect(link.props.rel).toBe('noopener noreferrer');
  });

  it('passes the test ID to the anchor as data-testid only (no unknown DOM prop on web)', async () => {
    setOS('web');
    await render(<ExternalLink href={HREF} label="Source code" testID="link" />);
    const link = screen.getByLabelText(/^Source code, /);
    expect(link.props['data-testid']).toBe('link');
    expect(link.props).not.toHaveProperty('testID');
  });

  it('opens the URL with expo-linking when pressed on native', async () => {
    setOS('android');
    await render(<ExternalLink href={HREF} label="Source code" testID="link" />);
    await fireEvent.press(screen.getByTestId('link'));
    expect(mockOpenURL).toHaveBeenCalledTimes(1);
    expect(mockOpenURL).toHaveBeenCalledWith(HREF);
  });

  it.each(['web', 'android'])(
    'names the link "<label>, <hint>" with the link role (%s)',
    async (os) => {
      setOS(os);
      await render(<ExternalLink href={HREF} label="Source code" testID="link" />);
      const link =
        os === 'web' ? screen.getByLabelText(/^Source code, /) : screen.getByTestId('link');
      const hint = i18next.t('common.opensExternally');
      expect(hint).not.toBe('common.opensExternally');
      expect(link.props.accessibilityLabel ?? link.props['aria-label']).toBe(
        `Source code, ${hint}`,
      );
      expect(link.props.accessibilityRole ?? link.props.role).toBe('link');
    },
  );

  it('keeps the vertical padding of FooterLink for the touch target', async () => {
    setOS('android');
    await render(<ExternalLink href={HREF} label="Source code" testID="link" />);
    expect(screen.getByTestId('link').props.className).toMatch(/(^|\s)py-1(\s|$)/);
  });

  it('merges a caller className with the base styles', async () => {
    setOS('android');
    await render(<ExternalLink href={HREF} label="Source code" testID="link" className="mt-2" />);
    const className = screen.getByTestId('link').props.className as string;
    expect(className).toMatch(/(^|\s)py-1(\s|$)/);
    expect(className).toContain('mt-2');
  });
});
