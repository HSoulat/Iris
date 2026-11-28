import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ApiError, type RosterStudentContact } from '@iris/api-client';

// Feature 011, T020: pressing a name in the merged list opens a sheet that loads the details
// only when opened, shows the phone as a tel: link and "Not provided" for empty fields.
const mockContact = jest.fn<Promise<RosterStudentContact>, [string, string, AbortSignal?]>();
const mockOpenUrl = jest.fn();

jest.mock('expo-linking', () => ({ openURL: (url: string) => mockOpenUrl(url) }));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ classId: 'class-1' }),
  useNavigation: () => null,
  router: {},
  Link: () => null,
}));
jest.mock('../../src/config/api-base-url', () => ({
  apiBaseUrl: () => 'https://api.example.test',
  MISSING_API_BASE_URL: 'missing',
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));
jest.mock('@iris/api-client', () => {
  const client = {
    getRoster: async () => ({
      classId: 'class-1',
      class: {
        id: 'class-1',
        title: { fr: 'Yoga', en: 'Yoga' },
        startsAt: '2026-11-03T17:30:00Z',
        endsAt: '2026-11-03T18:30:00Z',
        status: 'scheduled',
        attendanceEditableUntil: null,
        attendanceOpensAt: '2026-11-03T17:00:00Z',
        readOnlyReason: null,
      },
      attendees: [
        {
          bookingId: 'b-1',
          studentId: 'student-1',
          name: 'Lea Martin',
          email: 'lea@example.test',
          bookingStatus: 'confirmed',
          paymentStatus: 'paid',
          attendanceStatus: null,
        },
      ],
      page: { nextCursor: null },
      etag: '"1"',
    }),
    getRosterStudentContact: (classId: string, studentId: string, signal?: AbortSignal) =>
      mockContact(classId, studentId, signal),
  };
  return {
    ...jest.requireActual<object>('@iris/api-client'),
    createTeacherClient: () => client,
    createAdminClient: () => client,
  };
});
import { ToastProvider } from '../../src/ui/toast';
import RosterScreen from '../../app/(admin)/admin/rosters/[classId]/index';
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
  mockOpenUrl.mockReset();
  mockContact.mockReset().mockResolvedValue({
    studentId: 'student-1',
    phone: '+33 6 12 34 56 78',
    address: { line1: '1 rue Haute', line2: null, postcode: '75001', city: 'Paris', country: 'FR' },
    birthDate: '1990-05-03',
  });
});

async function openSheet() {
  await render(
    <ToastProvider>
      <RosterScreen />
      <PortalHost />
    </ToastProvider>,
  );
  const name = await screen.findByRole('button', { name: 'Lea Martin' });
  expect(mockContact).not.toHaveBeenCalled();
  await fireEvent.press(name);
}

describe('roster contact sheet', () => {
  it('loads the details only when opened and shows them read-only', async () => {
    await openSheet();
    await waitFor(() => expect(screen.getByText('1 rue Haute')).toBeTruthy());
    expect(mockContact).toHaveBeenCalledTimes(1);
    expect(mockContact.mock.calls[0]!.slice(0, 2)).toEqual(['class-1', 'student-1']);
    expect(screen.getByText('75001 Paris')).toBeTruthy();
    expect(screen.getByText(/3 May 1990|Thursday 3 May 1990/)).toBeTruthy();
  });

  it('shows the phone as a tel: link', async () => {
    await openSheet();
    const link = await screen.findByTestId('roster-contact-phone');
    await fireEvent.press(link);
    expect(mockOpenUrl).toHaveBeenCalledWith('tel:+33612345678');
  });

  it('shows "Not provided" for empty fields', async () => {
    mockContact.mockResolvedValue({
      studentId: 'student-1',
      phone: null,
      address: null,
      birthDate: null,
    });
    await openSheet();
    await waitFor(() => expect(screen.getAllByText('Not provided')).toHaveLength(3));
  });

  it.each([
    ['roster.student_not_found', 404, 'This student is not booked in this class.'],
    ['identity.unavailable', 503, 'Contact details are unavailable right now. Try again.'],
    [undefined, 500, 'Contact details could not be loaded. Try again.'],
  ])('shows a translated error for %s', async (code, status, message) => {
    mockContact.mockRejectedValue(new ApiError('Problem', status, { code }));
    await openSheet();
    await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
  });
});
