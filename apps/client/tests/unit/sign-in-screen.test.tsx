import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

// Feature 014, T019: the web sign-in screen starts the real sign-in; no test content.
const mockParams: { returnTo?: string; error?: string } = {};
let mockSession: { status: string } = { status: 'signed-out' };
const mockNavigate = jest.fn();

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => mockParams,
  Link: ({ children }: { children: unknown }) => children,
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => mockSession,
  refreshSession: jest.fn(async () => undefined),
}));
jest.mock('../../src/features/auth/navigate', () => ({
  navigateToStart: (url: string) => mockNavigate(url),
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'https://iris.test' }));
jest.mock('../../src/features/public-catalog/page-loading', () => ({
  usePublicPageLoading: jest.fn(),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));

import { router } from 'expo-router';

import { SignInScreen } from '../../src/features/auth/sign-in-screen';
import { initI18n } from '../../src/i18n';

const originalOS = Platform.OS;

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
  mockSession = { status: 'signed-out' };
  delete mockParams.returnTo;
  delete mockParams.error;
  jest.clearAllMocks();
});
afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOS });
});

describe('web sign-in screen', () => {
  it('navigates to the start route with the safe returnTo', async () => {
    mockParams.returnTo = '/classes/42?x=1';
    await render(<SignInScreen mode="sign-in" />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(mockNavigate).toHaveBeenCalledWith(
      'https://iris.test/api/v1/auth/sign-in?mode=sign-in&returnTo=%2Fclasses%2F42%3Fx%3D1',
    );
  });

  it('falls back to / for an unsafe returnTo', async () => {
    mockParams.returnTo = '//evil.example';
    await render(<SignInScreen mode="sign-in" />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(mockNavigate).toHaveBeenCalledWith(expect.stringMatching(/returnTo=%2F$/));
    expect(String(mockNavigate.mock.calls[0][0])).not.toContain('evil');
  });

  it('links to the registration page and never shows the not-configured text or test content', async () => {
    await render(<SignInScreen mode="sign-in" />);
    await fireEvent.press(screen.getByText('Create an account'));
    expect(router.push).toHaveBeenCalledWith('/register');
    expect(screen.queryByText(/not available on this site/)).toBeNull();
    expect(screen.queryByText(/test/i)).toBeNull();
  });

  it.each([
    ['auth.sign_in_cancelled', 'Sign-in was cancelled. You can try again.'],
    ['auth.sign_in_expired', 'The sign-in took too long or was interrupted. Please try again.'],
    [
      'auth.sign_in_unavailable',
      'Sign-in is not available right now. Please try again in a moment.',
    ],
    ['auth.account_disabled', 'This account is disabled. Please contact the studio.'],
    ['auth.sign_in_failed', 'Sign-in did not complete. Please try again.'],
    ['auth.something_else', 'Sign-in did not complete. Please try again.'],
  ])('shows an alert for %s', async (code, text) => {
    mockParams.error = code;
    await render(<SignInScreen mode="sign-in" />);
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });

  it('sends a signed-in person straight to returnTo', async () => {
    mockSession = { status: 'signed-in' };
    mockParams.returnTo = '/bookings';
    await render(<SignInScreen mode="sign-in" />);
    expect(router.replace).toHaveBeenCalledWith('/bookings');
  });
});
