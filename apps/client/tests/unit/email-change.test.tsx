import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { PortalHost } from '@rn-primitives/portal';
import { Platform } from 'react-native';
import { ApiError, type MyProfile } from '@iris/api-client';

// Feature 011, T031: the email-change dialog (re-sign-in on Android and web), the pending line
// on My profile, the read-only address for accounts that cannot change it, and the public
// confirmation route (token in the fragment; 204, 410, 409, other failures).
const mockRequest = jest.fn<(email: string) => Promise<void>>();
const mockCancel = jest.fn<() => Promise<void>>();
const mockGet = jest.fn<() => Promise<{ profile: MyProfile; etag: string }>>();
const mockConfirm = jest.fn<(token: string) => Promise<void>>();
const mockStart = jest.fn();
const mockSignIn = { ready: true, start: mockStart, error: null, signedIn: false };
const mockRefresh = jest.fn();
const mockMode = jest.fn();
const mockConfigured = { value: true };
const mockNotifyReverify = jest.fn();

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  Link: ({ children }: { children: unknown }) => children,
}));
jest.mock('expo-linking', () => ({ useURL: () => null }));
jest.mock('../../src/features/profile/api', () => ({
  profileClient: () => ({
    getMyProfile: () => mockGet(),
    requestEmailChange: mockRequest,
    cancelEmailChange: mockCancel,
  }),
}));
jest.mock('../../src/features/auth/session', () => ({
  studentAuth: () => ({ kind: 'cookie' }),
  signInConfigured: () => mockConfigured.value,
  useNativeSignIn: (mode: string) => {
    mockMode(mode);
    return mockSignIn;
  },
}));
jest.mock('../../src/features/auth/reverify-gate', () => ({
  notifyReverificationRequired: () => mockNotifyReverify(),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  refreshSession: () => mockRefresh(),
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'https://api.test' }));
jest.mock('../../src/features/public-catalog/page-loading', () => ({
  usePublicPageLoading: jest.fn(),
}));
jest.mock('../../src/ui/toast', () => ({
  useToast: () => ({ show: jest.fn(), dismiss: jest.fn() }),
}));
jest.mock('@iris/api-client', () => {
  const actual = jest.requireActual<typeof import('@iris/api-client')>('@iris/api-client');
  return {
    ...actual,
    createProfileClient: () => ({ confirmEmailChange: (token: string) => mockConfirm(token) }),
  };
});

import ConfirmEmailChangeScreen from '../../app/(public)/account/email/confirm';
import { EmailChangeDialog } from '../../src/features/profile/email-change-dialog';
import { ProfileScreen } from '../../src/features/profile/profile-screen';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const originalOS = Platform.OS;
const setOS = (os: string) =>
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });

const problem = (status: number, code: string) =>
  new ApiError('problem', status, { code, field: undefined });

const base: MyProfile = {
  email: 'lea@example.test',
  givenName: 'Lea',
  familyName: 'Martin',
  publicDisplayName: null,
  publicDisplayNameAllowed: false,
  phone: null,
  address: null,
  birthDate: null,
  pendingEmailChange: null,
  emailChangeAllowed: true,
};

beforeAll(async () => {
  await initI18n('fr');
});

beforeEach(async () => {
  await setLanguage('en', memory);
  for (const m of [mockRequest, mockCancel, mockGet, mockConfirm]) m.mockReset();
  mockStart.mockReset();
  mockRefresh.mockReset();
  mockMode.mockReset();
  mockConfigured.value = true;
  mockGet.mockResolvedValue({ profile: base, etag: '"v1"' });
  setOS('android');
});

afterEach(() => setOS(originalOS));

async function openDialog(onRequested = jest.fn()) {
  await render(
    <>
      <EmailChangeDialog open onClose={jest.fn()} onRequested={onRequested} />
      <PortalHost />
    </>,
  );
  await fireEvent.changeText(await screen.findByLabelText('New email address'), 'new@example.test');
  return onRequested;
}

describe('EmailChangeDialog', () => {
  it('sends the request and says a link was sent', async () => {
    mockRequest.mockResolvedValue();
    const onRequested = await openDialog();
    await fireEvent.press(screen.getByText('Send confirmation'));
    expect(await screen.findByText('A confirmation link was sent to this address.')).toBeTruthy();
    expect(mockRequest).toHaveBeenCalledWith('new@example.test');
    expect(onRequested).toHaveBeenCalled();
  });

  it('asks for a fresh sign-in on Android and restarts the native sign-in', async () => {
    mockRequest.mockRejectedValue(problem(401, 'auth.reauthentication_required'));
    await openDialog();
    await fireEvent.press(screen.getByText('Send confirmation'));
    expect(await screen.findByTestId('email-change-reauth')).toBeTruthy();
    expect(mockMode).toHaveBeenCalledWith('reauthenticate');
    await fireEvent.press(screen.getByText('Sign in again'));
    expect(mockStart).toHaveBeenCalledTimes(1);
  });

  it('on web hands over to the shared "Confirm it\'s you" dialog', async () => {
    setOS('web');
    mockConfigured.value = false;
    mockRequest.mockRejectedValue(problem(401, 'auth.reauthentication_required'));
    await openDialog();
    await fireEvent.press(screen.getByText('Send confirmation'));
    await waitFor(() => expect(mockNotifyReverify).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Sign in again')).toBeNull();
    expect(mockStart).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'profile.email_unavailable', 'This address cannot be used.'],
    [422, 'profile.email_unchanged', 'This is already your current address.'],
    [
      503,
      'profile.email_change_unavailable',
      'The change is unavailable right now. Try again later.',
    ],
  ])('shows the translated error for %s %s', async (status, code, text) => {
    mockRequest.mockRejectedValue(problem(status, code));
    await openDialog();
    await fireEvent.press(screen.getByText('Send confirmation'));
    expect(await screen.findByText(text)).toBeTruthy();
  });
});

describe('ProfileScreen email change', () => {
  const pending = { newEmail: 'new@example.test', expiresAt: '2026-11-10T10:00:00Z' };

  async function open(profile: MyProfile) {
    mockGet.mockResolvedValue({ profile, etag: '"v1"' });
    await render(
      <>
        <ProfileScreen variant="student" />
        <PortalHost />
      </>,
    );
    await screen.findByLabelText('First name');
  }

  it('shows the pending change; Send again re-posts the same address; Cancel cancels', async () => {
    mockRequest.mockResolvedValue();
    mockCancel.mockResolvedValue();
    await open({ ...base, pendingEmailChange: pending });
    expect(screen.getByTestId('profile-pending-email')).toBeTruthy();
    expect(screen.getByText(/new@example\.test/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Send again'));
    await waitFor(() => expect(mockRequest).toHaveBeenCalledWith('new@example.test'));
    mockGet.mockResolvedValue({ profile: base, etag: '"v2"' });
    await fireEvent.press(screen.getByText('Cancel the change'));
    await waitFor(() => expect(mockCancel).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('profile-pending-email')).toBeNull());
  });

  it('keeps the address read-only with an explanation when it cannot change', async () => {
    await open({ ...base, emailChangeAllowed: false });
    expect(screen.queryByText('Change')).toBeNull();
    expect(screen.getByText('This address cannot be changed here right now.')).toBeTruthy();
  });

  it('opens the dialog from the Change button', async () => {
    await open(base);
    await fireEvent.press(screen.getByText('Change'));
    expect(await screen.findByLabelText('New email address')).toBeTruthy();
  });
});

describe('ConfirmEmailChangeScreen (web)', () => {
  const TOKEN = 'b'.repeat(43);
  const replaceState = jest.fn();

  beforeEach(() => {
    setOS('web');
    replaceState.mockReset();
    (globalThis as unknown as { window: unknown }).window = {
      location: { hash: `#token=${TOKEN}`, pathname: '/account/email/confirm' },
      history: { replaceState },
    };
  });
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it('posts the fragment token once, clears the fragment, and confirms on 204', async () => {
    mockConfirm.mockResolvedValue();
    await render(<ConfirmEmailChangeScreen />);
    expect(
      await screen.findByText('Your email address was changed. Sign in with the new address.'),
    ).toBeTruthy();
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockConfirm).toHaveBeenCalledWith(TOKEN);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/account/email/confirm');
  });

  it.each([
    [410, 'profile.email_change_expired', 'This link has expired or was already used.'],
    [409, 'profile.email_unavailable', 'This address cannot be used.'],
    [
      503,
      'profile.email_change_unavailable',
      'The address could not be confirmed right now. Try again later.',
    ],
  ])('handles %s', async (status, code, text) => {
    mockConfirm.mockRejectedValue(problem(status, code));
    await render(<ConfirmEmailChangeScreen />);
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('explains a link without a token and posts nothing', async () => {
    (globalThis as unknown as { window: { location: { hash: string } } }).window.location.hash = '';
    await render(<ConfirmEmailChangeScreen />);
    expect(await screen.findByText(/link is incomplete/)).toBeTruthy();
    expect(mockConfirm).not.toHaveBeenCalled();
    await act(async () => undefined);
  });
});
