import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Feature 002 (T112, FR-027): the Team screen invites professors and shows each invitation's
// status; MFA reset and offboarding say what they do and run only once confirmed.
const mockInvite = jest.fn<(email: string, key: string) => Promise<unknown>>();
const mockListInvitations = jest.fn<(query: Record<string, unknown>) => Promise<unknown>>();
const mockUnlock = jest.fn<(id: string) => Promise<unknown>>();
const mockResetMfa = jest.fn<(id: string) => Promise<unknown>>();
const mockStartRevocation = jest.fn<(id: string) => Promise<unknown>>();
const mockCompleteRevocation = jest.fn<(id: string) => Promise<unknown>>();

const ACCOUNTS = {
  items: [
    {
      id: 'owner-1',
      displayName: 'Owner',
      email: 'owner@example.test',
      role: 'owner',
      status: 'active',
    },
    {
      id: 'prof-1',
      displayName: 'Lea Martin',
      email: 'lea@example.test',
      role: 'professor',
      status: 'active',
    },
    {
      id: 'prof-2',
      displayName: 'Old Teacher',
      email: 'old@example.test',
      role: 'professor',
      status: 'revoked',
    },
  ],
};

jest.mock('../../src/features/studio-profile/teacher-profiles', () => ({
  TeacherProfiles: () => null,
}));
jest.mock('../../src/features/teacher/api', () => {
  const client = {
    listTeacherAccounts: async () => ACCOUNTS,
    listInvitations: (query: Record<string, unknown>) => mockListInvitations(query),
    inviteTeacher: (email: string, key: string) => mockInvite(email, key),
    unlockInvitation: (id: string) => mockUnlock(id),
    resetTeacherMfa: (id: string) => mockResetMfa(id),
    startRevocation: (id: string) => mockStartRevocation(id),
    completeRevocation: (id: string) => mockCompleteRevocation(id),
  };
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    teacherClient: () => client,
    runTeacherCommand: async (command: (c: typeof client) => Promise<unknown>) => command(client),
    useTeacherResource: (load: (c: typeof client, signal: AbortSignal) => Promise<unknown>) => {
      const [state, setState] = React.useState<unknown>({ status: 'loading' });
      React.useEffect(() => {
        load(client, new AbortController().signal).then(
          (data) => setState({ status: 'success', data }),
          (error: Error) => setState({ status: 'error', message: error.message, error }),
        );
      }, [load]);
      return { state, reload: () => undefined };
    },
  };
});
// Row actions are flattened so the tests need not open the menu.
jest.mock('../../src/ui/dropdown-menu', () => {
  const { Pressable } = jest.requireActual<typeof import('react-native')>('react-native');
  const { Fragment } = jest.requireActual<typeof import('react')>('react');
  return {
    DropdownMenu: Fragment,
    DropdownMenuTrigger: () => null,
    DropdownMenuContent: Fragment,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({ onPress, children }: { onPress: () => void; children: unknown }) => (
      <Pressable accessibilityRole="button" onPress={onPress}>
        {children as never}
      </Pressable>
    ),
  };
});
jest.mock('expo-router', () => ({ useNavigation: () => null, router: {}, Link: () => null }));

import TeamScreen from '../../app/(admin)/admin/team/index';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockListInvitations.mockReset().mockResolvedValue({
    items: [
      {
        id: 'inv-1',
        email: 'new@example.test',
        status: 'locked',
        expiresAt: '2026-11-01T10:00:00Z',
      },
    ],
    page: { nextCursor: null },
  });
  mockInvite.mockReset().mockResolvedValue({
    id: 'inv-2',
    email: 'fresh@example.test',
    status: 'pending',
    expiresAt: '2026-11-01T10:00:00Z',
    emailDelivery: 'sent',
    acceptUrl: 'https://example.test/accept#token',
  });
  mockUnlock.mockReset().mockResolvedValue({});
  mockResetMfa.mockReset().mockResolvedValue(undefined);
  mockStartRevocation
    .mockReset()
    .mockResolvedValue({ teacherId: 'prof-1', signInDisabled: true, unresolvedClasses: [] });
  mockCompleteRevocation.mockReset().mockResolvedValue({ teacherId: 'prof-1', status: 'revoked' });
});

async function renderTeam() {
  await render(
    <>
      <TeamScreen />
      <PortalHost />
    </>,
  );
  await waitFor(() => expect(screen.getByText('Lea Martin')).toBeTruthy());
}

describe('Team screen', () => {
  it('lists active professors and invitations with their status, but not revoked professors', async () => {
    await renderTeam();
    expect(screen.queryByText('Old Teacher')).toBeNull();
    await waitFor(() => expect(screen.getByText('new@example.test')).toBeTruthy());
    expect(screen.getByText('Locked')).toBeTruthy();
    expect(screen.getByText('Re-enable invitation')).toBeTruthy();
  });

  it('shows the invitations as a record list with column headers, filtered by search', async () => {
    await renderTeam();
    await waitFor(() => expect(screen.getByText('new@example.test')).toBeTruthy());
    expect(screen.getAllByText('Email').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Status').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Expires').length).toBeGreaterThan(0);
    await fireEvent.changeText(screen.getByLabelText('Search invitations by email'), 'new');
    await waitFor(() =>
      expect(mockListInvitations).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'new' })),
    );
  });

  it('clears the invitation form with Cancel without sending anything', async () => {
    await renderTeam();
    await fireEvent.changeText(screen.getByLabelText('Professor email'), 'typed@example.test');
    await fireEvent.press(screen.getByText('Cancel'));
    expect(screen.getByLabelText('Professor email').props.value).toBe('');
    expect(mockInvite).not.toHaveBeenCalled();
  });

  it('refuses an invalid address on submit and sends a valid one with the shareable link', async () => {
    await renderTeam();
    await fireEvent.changeText(screen.getByLabelText('Professor email'), 'not-an-email');
    await fireEvent.press(screen.getByText('Send invitation'));
    expect(screen.getByText('Enter a valid email address.')).toBeTruthy();
    expect(mockInvite).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByLabelText('Professor email'), 'fresh@example.test');
    await fireEvent.press(screen.getByText('Send invitation'));
    await waitFor(() => expect(mockInvite).toHaveBeenCalledTimes(1));
    expect(mockInvite.mock.calls[0][0]).toBe('fresh@example.test');
    expect(screen.getByText('Invitation emailed to fresh@example.test.')).toBeTruthy();
    expect(screen.getByText(/https:\/\/example\.test\/accept#token/)).toBeTruthy();
  });

  it('asks before resetting MFA, says what happens, and needs the identity check first', async () => {
    await renderTeam();
    await fireEvent.press(screen.getByText('Reset MFA'));
    expect(screen.queryByTestId('confirm-destructive')).toBeNull();

    await fireEvent.press(screen.getByLabelText('I have verified Lea Martin’s identity'));
    await fireEvent.press(screen.getByText('Reset MFA'));
    expect(screen.getByText('Reset the multi-factor sign-in of Lea Martin?')).toBeTruthy();
    expect(screen.getByText('Their current authenticator stops working now.')).toBeTruthy();
    expect(mockResetMfa).not.toHaveBeenCalled();

    await fireEvent.press(screen.getAllByText('Reset MFA').at(-1)!);
    await waitFor(() => expect(mockResetMfa).toHaveBeenCalledWith('prof-1'));
  });

  it('asks before disabling sign-in, then completes the revocation only after confirming again', async () => {
    await renderTeam();
    await fireEvent.press(screen.getByText('Disable sign-in now'));
    expect(screen.getByText('Disable the sign-in of Lea Martin?')).toBeTruthy();
    expect(mockStartRevocation).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByText('Disable sign-in'));
    await waitFor(() => expect(mockStartRevocation).toHaveBeenCalledWith('prof-1'));
    await waitFor(() => expect(screen.getByText(/No booked classes remain/)).toBeTruthy());

    await fireEvent.press(screen.getByText('Complete revocation'));
    expect(screen.getByText('Complete the departure of Lea Martin?')).toBeTruthy();
    expect(mockCompleteRevocation).not.toHaveBeenCalled();
    await fireEvent.press(screen.getAllByText('Complete revocation').at(-1)!);
    await waitFor(() => expect(mockCompleteRevocation).toHaveBeenCalledWith('prof-1'));
  });

  it('re-enables a locked invitation', async () => {
    await renderTeam();
    await waitFor(() => expect(screen.getByText('Re-enable invitation')).toBeTruthy());
    await fireEvent.press(screen.getByText('Re-enable invitation'));
    await waitFor(() => expect(mockUnlock).toHaveBeenCalledWith('inv-1'));
  });
});
