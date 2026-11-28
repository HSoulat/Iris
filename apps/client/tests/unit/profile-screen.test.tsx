import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { PortalHost } from '@rn-primitives/portal';
import { Platform, TextInput } from 'react-native';
import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { ApiError, ProfileVersionConflictError, type MyProfile } from '@iris/api-client';

// Feature 011, T019: My profile loads, validates like identity, saves only what changed under
// the ETag, handles a 412, and refreshes the /me cache. publicDisplayName is shown and sent only when allowed.
const mockGet = jest.fn<() => Promise<{ profile: MyProfile; etag: string }>>();
const mockUpdate =
  jest.fn<
    (input: Record<string, unknown>, etag: string) => Promise<{ profile: MyProfile; etag: string }>
  >();
const mockRefresh = jest.fn();
const mockToast = jest.fn();

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../../src/features/profile/api', () => ({
  profileClient: () => ({ getMyProfile: () => mockGet(), updateMyProfile: mockUpdate }),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  refreshSession: () => mockRefresh(),
}));
jest.mock('../../src/ui/toast', () => ({
  useToast: () => ({ show: mockToast, dismiss: jest.fn() }),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));

import { ProfileScreen } from '../../src/features/profile/profile-screen';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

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
  mockGet.mockReset().mockResolvedValue({ profile: base, etag: '"v1"' });
  mockUpdate.mockReset();
  mockRefresh.mockReset();
  mockToast.mockReset();
});

async function open(profile: MyProfile = base) {
  mockGet.mockResolvedValue({ profile, etag: '"v1"' });
  await render(
    <>
      <ProfileScreen variant="student" />
      <PortalHost />
    </>,
  );
  await screen.findByLabelText('First name');
}

describe('ProfileScreen', () => {
  it('loads the profile, shows the email read-only and "Not provided" placeholders', async () => {
    await open();
    expect(screen.getByLabelText('First name').props.value).toBe('Lea');
    expect(screen.getByTestId('profile-email').props.children).toBe('lea@example.test');
    expect(screen.getByLabelText('Phone').props.placeholder).toBe('Not provided');
    expect(screen.queryByText('Public display name')).toBeNull();
    expect(screen.getByLabelText('Save').props.accessibilityState?.disabled).toBe(true);
  });

  it('shows the split-name hint only when the family name is empty', async () => {
    await open({ ...base, familyName: '' });
    expect(screen.getByText('We split your name in two; please check it.')).toBeTruthy();
  });

  it('shows no hint for a full name', async () => {
    await open();
    expect(screen.queryByText('We split your name in two; please check it.')).toBeNull();
  });

  it('validates, shows inline errors and focuses the first invalid field', async () => {
    jest.useFakeTimers();
    try {
      await open();
      const focus = jest.fn();
      await fireEvent.changeText(screen.getByLabelText('First name'), '   ');
      await fireEvent.changeText(screen.getByLabelText('Phone'), 'abc');
      jest.spyOn(TextInput.prototype, 'focus').mockImplementation(focus);
      await fireEvent.press(screen.getByLabelText('Save'));
      expect(screen.getByText('Enter your first name and last name.')).toBeTruthy();
      expect(screen.getByText('This phone number is not valid.')).toBeTruthy();
      jest.runAllTimers();
      expect(focus).toHaveBeenCalled();
      expect(mockUpdate).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects an incomplete address and an under-age birth date', async () => {
    await open();
    await fireEvent.changeText(screen.getByLabelText('Address'), '1 rue de la Paix');
    await fireEvent.changeText(screen.getByPlaceholderText('YYYY-MM-DD'), '2999-01-01');
    await fireEvent.press(screen.getByLabelText('Save'));
    expect(screen.getByText(/Complete the address/)).toBeTruthy();
    expect(screen.getByText('The birth date cannot be in the future.')).toBeTruthy();
  });

  it('saves only changed fields under the ETag, refreshes /me and never sends publicDisplayName', async () => {
    await open();
    mockUpdate.mockResolvedValue({
      profile: { ...base, givenName: 'Léa' },
      etag: '"v2"',
    });
    await fireEvent.changeText(screen.getByLabelText('First name'), ' Léa ');
    await fireEvent.press(screen.getByLabelText('Save'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate).toHaveBeenCalledWith({ givenName: 'Léa' }, '"v1"');
    expect(Object.keys(mockUpdate.mock.calls[0]![0])).not.toContain('publicDisplayName');
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Profile saved' }));
  });

  describe('public display name', () => {
    const allowed: MyProfile = { ...base, publicDisplayNameAllowed: true };

    it('is hidden when not allowed', async () => {
      await open();
      expect(screen.queryByLabelText('Public display name')).toBeNull();
    });

    it('shows the field, the hint and the current value when allowed', async () => {
      await open({ ...allowed, publicDisplayName: 'Léa M.' });
      expect(screen.getByLabelText('Public display name').props.value).toBe('Léa M.');
      expect(screen.getByText(/booking pop-up/)).toBeTruthy();
    });

    it('sends a trimmed change, and null when emptied', async () => {
      await open({ ...allowed, publicDisplayName: 'Léa M.' });
      mockUpdate.mockResolvedValue({ profile: allowed, etag: '"v2"' });
      await fireEvent.changeText(screen.getByLabelText('Public display name'), ' Léa ');
      await fireEvent.press(screen.getByLabelText('Save'));
      await waitFor(() =>
        expect(mockUpdate).toHaveBeenLastCalledWith({ publicDisplayName: 'Léa' }, '"v1"'),
      );
      await fireEvent.changeText(screen.getByLabelText('Public display name'), '  ');
      await fireEvent.press(screen.getByLabelText('Save'));
      await waitFor(() =>
        expect(mockUpdate).toHaveBeenLastCalledWith({ publicDisplayName: null }, '"v2"'),
      );
    });

    it('rejects a name over 60 characters without calling the server', async () => {
      await open(allowed);
      await fireEvent.changeText(screen.getByLabelText('Public display name'), 'a'.repeat(61));
      await fireEvent.press(screen.getByLabelText('Save'));
      expect(screen.getByText(/too long \(60 characters at most\)/)).toBeTruthy();
      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('shows a server public_name_invalid error inline', async () => {
      await open(allowed);
      mockUpdate.mockRejectedValue(
        new ApiError('bad', 422, {
          code: 'profile.public_name_invalid',
          field: 'publicDisplayName',
        }),
      );
      await fireEvent.changeText(screen.getByLabelText('Public display name'), 'Léa');
      await fireEvent.press(screen.getByLabelText('Save'));
      expect(await screen.findByText(/contains characters that are not allowed/)).toBeTruthy();
    });
  });

  describe('Android birth date picker', () => {
    const open_ = DateTimePickerAndroid.open as jest.Mock;
    let platform: jest.ReplaceProperty<unknown> | undefined;
    beforeEach(() => {
      open_.mockReset();
      platform = jest.replaceProperty(Platform, 'OS', 'android');
    });
    afterEach(() => platform?.restore());

    it('opens the native picker, caps it at the minimum age and sets the local date', async () => {
      await open();
      expect(screen.queryByPlaceholderText('YYYY-MM-DD')).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Birth date' }));
      expect(open_).toHaveBeenCalledTimes(1);
      const options = open_.mock.calls[0]![0] as {
        mode: string;
        maximumDate: Date;
        onChange: (e: { type: string }, d?: Date) => void;
      };
      expect(options.mode).toBe('date');
      expect(options.maximumDate.getFullYear()).toBeLessThanOrEqual(new Date().getFullYear() - 16);
      mockUpdate.mockResolvedValue({ profile: base, etag: '"v2"' });
      await act(async () => options.onChange({ type: 'set' }, new Date(1990, 2, 5)));
      expect(screen.getByText('1990-03-05')).toBeTruthy();
      await fireEvent.press(screen.getByLabelText('Save'));
      await waitFor(() =>
        expect(mockUpdate).toHaveBeenCalledWith({ birthDate: '1990-03-05' }, '"v1"'),
      );
    });

    it('ignores a dismissed picker and clears a set date', async () => {
      await open({ ...base, birthDate: '1990-03-05' });
      await fireEvent.press(screen.getByRole('button', { name: 'Birth date' }));
      const options = open_.mock.calls[0]![0] as {
        value: Date;
        onChange: (e: { type: string }, d?: Date) => void;
      };
      expect(options.value.getDate()).toBe(5);
      await act(async () => options.onChange({ type: 'dismissed' }));
      expect(screen.getByText('1990-03-05')).toBeTruthy();
      mockUpdate.mockResolvedValue({ profile: base, etag: '"v2"' });
      await fireEvent.press(screen.getByText('Clear the date'));
      await fireEvent.press(screen.getByLabelText('Save'));
      await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith({ birthDate: null }, '"v1"'));
    });
  });

  it('clears the address with "Remove address"', async () => {
    const address = {
      line1: '1 rue',
      line2: null,
      postcode: '75001',
      city: 'Paris',
      country: 'France',
    };
    await open({ ...base, address });
    mockUpdate.mockResolvedValue({ profile: base, etag: '"v2"' });
    await fireEvent.press(screen.getByText('Remove address'));
    await fireEvent.press(screen.getByLabelText('Save'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith({ address: null }, '"v1"'));
  });

  it('shows a server error inline by field', async () => {
    await open();
    mockUpdate.mockRejectedValue(
      new ApiError('bad', 422, { code: 'profile.phone_invalid', field: 'phone' }),
    );
    await fireEvent.changeText(screen.getByLabelText('Phone'), '0102030405');
    await fireEvent.press(screen.getByLabelText('Save'));
    expect(await screen.findByText('This phone number is not valid.')).toBeTruthy();
  });

  describe('412 conflict', () => {
    const stored: MyProfile = { ...base, givenName: 'Other' };
    async function conflict() {
      await open();
      mockUpdate.mockRejectedValueOnce(
        new ProfileVersionConflictError(
          new ApiError('stale', 412, { code: 'profile.version_conflict' }),
          stored,
        ),
      );
      mockGet.mockResolvedValue({ profile: stored, etag: '"v2"' });
      await fireEvent.changeText(screen.getByLabelText('First name'), 'Mine');
      await fireEvent.press(screen.getByLabelText('Save'));
      await screen.findByText('Your profile was changed elsewhere');
    }

    it('"Use the current values" reloads the form', async () => {
      await conflict();
      expect(within(screen.getByTestId('profile-conflict')).getByText('First name')).toBeTruthy();
      await fireEvent.press(screen.getByText('Use the current values'));
      await waitFor(() => expect(screen.getByLabelText('First name').props.value).toBe('Other'));
    });

    it('"Keep editing" keeps the input and saves under the new ETag', async () => {
      await conflict();
      await fireEvent.press(screen.getByText('Keep editing'));
      await waitFor(() =>
        expect(screen.queryByText('Your profile was changed elsewhere')).toBeNull(),
      );
      expect(screen.getByLabelText('First name').props.value).toBe('Mine');
      mockUpdate.mockResolvedValue({ profile: { ...base, givenName: 'Mine' }, etag: '"v3"' });
      await fireEvent.press(screen.getByLabelText('Save'));
      await waitFor(() =>
        expect(mockUpdate).toHaveBeenLastCalledWith({ givenName: 'Mine' }, '"v2"'),
      );
    });
  });
});
