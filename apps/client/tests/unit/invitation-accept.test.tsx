import { act, render, screen } from '@testing-library/react-native';
import i18next from 'i18next';
import type { ReactElement } from 'react';
import { Platform } from 'react-native';

import { initI18n } from '../../src/i18n';

// Teaching-invitation acceptance screen (feature 007, H2): every string is translated and the
// missing-token state explains itself. Router, session, link and API are mocked.
const mockUrl: { value: string | null } = { value: null };
const mockSession: { value: unknown } = { value: { status: 'signed-out' } };
jest.mock('expo-linking', () => ({ useURL: () => mockUrl.value }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn() }),
  Link: ({ children }: { children: ReactElement<object> }) => children,
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => mockSession.value,
  homeFor: () => '/admin',
  refreshSession: jest.fn(),
}));
jest.mock('../../src/features/teacher/api', () => ({ runTeacherCommand: jest.fn() }));

import AcceptInvitationScreen from '../../app/(auth)/invitations/accept';

const originalOS = Platform.OS;
const TOKEN = 'a'.repeat(32);

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' });
});

afterEach(async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOS });
  await act(() => i18next.changeLanguage('en'));
});

describe('AcceptInvitationScreen', () => {
  // Runs first: a token found once is kept in memory for the rest of the file.
  it.each([
    ['en', 'Incomplete invitation link', /incomplete\. Open the link/],
    ['fr', 'Lien d’invitation incomplet', /est incomplet\. Rouvrez le lien/],
  ])('explains a missing token in %s', async (lng, title, body) => {
    await act(() => i18next.changeLanguage(lng));
    await render(<AcceptInvitationScreen />);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(body)).toBeTruthy();
  });

  it('shows the sign-in choices in French with no English text', async () => {
    mockUrl.value = `iris://invitations/accept#token=${TOKEN}`;
    await act(() => i18next.changeLanguage('fr'));
    await render(<AcceptInvitationScreen />);
    expect(screen.getByText('Invitation à enseigner')).toBeTruthy();
    expect(screen.getByText('Se connecter')).toBeTruthy();
    expect(screen.getByText('Créer un compte')).toBeTruthy();
    expect(screen.queryByText('Sign in')).toBeNull();
    expect(screen.queryByText(/Sign in, or create/)).toBeNull();
  });

  it('shows the acceptance step in English and French for a signed-in user', async () => {
    mockUrl.value = `iris://invitations/accept#token=${TOKEN}`;
    mockSession.value = { status: 'signed-in', user: { email: 'prof@example.test' } };
    await render(<AcceptInvitationScreen />);
    expect(screen.getByText('Accept invitation')).toBeTruthy();
    expect(screen.getByText(/Accept as prof@example\.test\./)).toBeTruthy();

    await act(() => i18next.changeLanguage('fr'));
    expect(screen.getByText('Accepter l’invitation')).toBeTruthy();
    expect(screen.getByText(/Accepter en tant que prof@example\.test\./)).toBeTruthy();
    expect(screen.queryByText('Accept invitation')).toBeNull();
  });
});
