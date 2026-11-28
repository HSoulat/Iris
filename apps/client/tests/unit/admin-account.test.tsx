import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { act } from 'react';
import { Uniwind } from 'uniwind';

// Feature 002 (T112, T117, FR-037, FR-045): admin My account has the Light / Dark / Automatic
// control, the language switch, notification preferences and sign-out, and nothing that
// customises colours, fonts or the theme.
const mockSignOut = jest.fn<() => Promise<void>>();
const mockClearSession = jest.fn();
const mockReplace = jest.fn();
const mockPush = jest.fn();
let mockRoles: string[] = ['owner'];

jest.mock('uniwind', () => ({
  ...(jest.requireActual('uniwind') as object),
  Uniwind: { setTheme: jest.fn() },
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({
    status: 'signed-in',
    user: { id: 'u1', displayName: 'Lea Martin', email: 'lea@example.test', roles: mockRoles },
  }),
  clearSession: () => mockClearSession(),
}));
jest.mock('../../src/features/auth/session', () => ({ signOut: () => mockSignOut() }));
const mockGetPrefs = jest.fn<() => Promise<{ preferences: unknown[] }>>();
const mockUpdatePrefs = jest.fn<(p: unknown[]) => Promise<{ preferences: unknown[] }>>();
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({
    getNotificationPreferences: () => mockGetPrefs(),
    updateNotificationPreferences: (p: unknown[]) => mockUpdatePrefs(p),
  }),
}));
jest.mock('expo-router', () => ({
  router: { replace: (href: string) => mockReplace(href), push: (href: string) => mockPush(href) },
}));

import AdminAccountScreen from '../../app/(admin)/admin/account/index';
import AdminNotificationPreferencesRoute from '../../app/(admin)/admin/account/notification-preferences';
import { initI18n } from '../../src/i18n';
import { getAppearance, setAppearance } from '../../src/preferences/appearance';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n('fr');
});

beforeEach(async () => {
  await setLanguage('en', memory);
  setAppearance('system', memory);
  mockRoles = ['owner'];
  mockSignOut.mockReset().mockResolvedValue(undefined);
  mockClearSession.mockReset();
  mockReplace.mockReset();
  mockPush.mockReset();
  mockGetPrefs.mockReset().mockResolvedValue({ preferences: [] });
  mockUpdatePrefs.mockReset().mockImplementation(async (p) => ({ preferences: p }));
});

const h1s = () =>
  screen.getAllByRole('heading').filter((node) => String(node.props['aria-level']) === '1');

describe('Admin My account', () => {
  it('shows the profile and role', async () => {
    mockRoles = ['professor'];
    await render(<AdminAccountScreen />);
    expect(screen.getByText('Lea Martin')).toBeTruthy();
    expect(screen.getByText('lea@example.test')).toBeTruthy();
    expect(screen.getByText('Role: Professor')).toBeTruthy();
  });

  it('has exactly one h1', async () => {
    await render(<AdminAccountScreen />);
    expect(h1s()).toHaveLength(1);
  });

  it('keeps the embedded notification preferences at level 2', async () => {
    await render(<AdminAccountScreen />);
    const h2 = screen
      .getAllByRole('heading')
      .filter((node) => String(node.props['aria-level']) === '2');
    expect(h2.some((node) => String(node.props.children).includes('otification'))).toBe(true);
  });

  it('has the appearance control, reflecting the current choice live', async () => {
    await render(<AdminAccountScreen />);
    expect(screen.getByRole('button', { name: 'Appearance : Automatic' })).toBeTruthy();
    await act(async () => {
      setAppearance('dark', memory);
    });
    expect(getAppearance()).toBe('dark');
    expect(Uniwind.setTheme).toHaveBeenLastCalledWith('dark');
    expect(screen.getByRole('button', { name: 'Appearance : Dark' })).toBeTruthy();
  });

  it('has the language switch', async () => {
    await render(<AdminAccountScreen />);
    await fireEvent.press(screen.getByLabelText('Français'));
    await waitFor(() => expect(screen.getByText('Mon compte')).toBeTruthy());
  });

  it('offers no colour, font or theme customisation (FR-045)', async () => {
    await render(<AdminAccountScreen />);
    expect(
      screen.queryByText(/colou?r|couleur|font|police|palette|preset|thème personnalisé/i),
    ).toBeNull();
  });

  it('shows notification preferences in the page, loaded from the API (FR-048)', async () => {
    await render(<AdminAccountScreen />);
    await waitFor(() => expect(mockGetPrefs).toHaveBeenCalled());
    expect(await screen.findByText('My bookings')).toBeTruthy();
    expect(screen.queryByText('Open notification preferences')).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('saves a changed preference through the API', async () => {
    await render(<AdminAccountScreen />);
    const toggle = await screen.findByLabelText('My bookings: Phone notification');
    await fireEvent.press(toggle);
    await waitFor(() => expect(mockUpdatePrefs).toHaveBeenCalled());
    expect(mockUpdatePrefs.mock.calls[0][0]).toEqual([
      expect.objectContaining({ category: 'bookings', channel: 'push' }),
    ]);
  });

  it('keeps the professor booking email locked', async () => {
    mockRoles = ['professor'];
    await render(<AdminAccountScreen />);
    expect(await screen.findByText('My classes (as a teacher)')).toBeTruthy();
    expect(screen.getByText(/Always on/)).toBeTruthy();
    expect(screen.getByLabelText('My classes (as a teacher): Email')).toBeDisabled();
  });

  it.each([['owner'], ['professor']])(
    'offers no account deletion to the %s (FR-048)',
    async (role) => {
      mockRoles = [role];
      await render(<AdminAccountScreen />);
      expect(screen.queryByText(/delete|supprimer/i)).toBeNull();
    },
  );

  it('signs out, leaves for the home page and forgets the session', async () => {
    await render(<AdminAccountScreen />);
    await fireEvent.press(screen.getByText('Sign out'));
    await waitFor(() => expect(mockClearSession).toHaveBeenCalled());
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith('/');
  });
});

describe('Admin notification preferences route', () => {
  it('renders exactly one h1, inside the page header', async () => {
    await render(<AdminNotificationPreferencesRoute />);
    expect(h1s()).toHaveLength(1);
    const inRow = within(screen.getByTestId('page-header-row')).getAllByRole('heading');
    expect(inRow.filter((n) => String(n.props['aria-level']) === '1')).toHaveLength(1);
  });
});
