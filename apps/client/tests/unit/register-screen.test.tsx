import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';

// Feature 014, T037: web registration records the accepted agreement, then leaves.
const mockNavigate = jest.fn();
const mockAccept = jest.fn<(version: number) => Promise<void>>();
const mockCurrent = jest.fn<() => Promise<{ version: number }>>();

jest.mock('expo-router', () => ({
  router: { replace: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => ({ returnTo: '/bookings' }),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-out' }),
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
jest.mock('../../src/features/privacy/api', () => ({
  privacyClient: () => ({ getCurrentAgreement: mockCurrent, acceptAgreement: mockAccept }),
}));

import { flushPendingAcceptance } from '../../src/features/auth/pending-acceptance';
import { SignInScreen } from '../../src/features/auth/sign-in-screen';
import { initI18n } from '../../src/i18n';

const originalOS = Platform.OS;
const KEY = 'iris.pendingAgreementAcceptance';
const store = new Map<string, string>();

beforeAll(async () => {
  await initI18n('en');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  });
});
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
  store.clear();
  jest.clearAllMocks();
  mockCurrent.mockResolvedValue({ version: 3 });
  mockAccept.mockResolvedValue(undefined);
});
afterEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOS });
});

describe('web registration screen', () => {
  it('keeps Create an account disabled until the agreement is ticked', async () => {
    await render(<SignInScreen mode="register" />);
    const create = screen.getByRole('button', { name: 'Create an account' });
    expect(create.props.accessibilityState?.disabled ?? create.props['aria-disabled']).toBe(true);
    await fireEvent.press(create);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('stores the accepted version and starts mode=register', async () => {
    await render(<SignInScreen mode="register" />);
    await fireEvent.press(
      screen.getByLabelText('I accept the terms of use and the privacy notice'),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Create an account' }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1));
    expect(store.get(KEY)).toBe('3');
    expect(mockNavigate).toHaveBeenCalledWith(
      'https://iris.test/api/v1/auth/sign-in?mode=register&returnTo=%2Fbookings',
    );
  });

  it('does not leave when the agreement version cannot be read', async () => {
    mockCurrent.mockRejectedValue(new Error('offline'));
    await render(<SignInScreen mode="register" />);
    await fireEvent.press(
      screen.getByLabelText('I accept the terms of use and the privacy notice'),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Create an account' }));
    await screen.findByRole('alert');
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(store.has(KEY)).toBe(false);
  });
});

describe('pending acceptance after the return', () => {
  it('posts the stored acceptance and clears it', async () => {
    store.set(KEY, '3');
    await flushPendingAcceptance();
    expect(mockAccept).toHaveBeenCalledWith(3);
    expect(store.has(KEY)).toBe(false);
  });

  it('keeps it for a retry when the post fails', async () => {
    store.set(KEY, '3');
    mockAccept.mockRejectedValueOnce(new Error('503'));
    await flushPendingAcceptance();
    expect(store.get(KEY)).toBe('3');
    await flushPendingAcceptance();
    expect(store.has(KEY)).toBe(false);
  });

  it('does nothing without a stored acceptance', async () => {
    await flushPendingAcceptance();
    expect(mockAccept).not.toHaveBeenCalled();
  });
});
