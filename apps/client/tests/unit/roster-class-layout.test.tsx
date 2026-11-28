import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen, waitFor } from '@testing-library/react-native';
import { ApiError } from '@iris/api-client';

// Feature 007 (US3, T039): the class header, back link, and not-found state shared by the
// roster and attendance screens, and the roster's translated statuses (FR-039, SC-011).
const mockGetRoster = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('@iris/api-client', () => ({
  ...jest.requireActual<object>('@iris/api-client'),
  createTeacherClient: () => ({ getRoster: (...args: unknown[]) => mockGetRoster(...args) }),
}));
jest.mock('../../src/config/api-base-url', () => ({
  apiBaseUrl: () => 'https://api.example.test',
  MISSING_API_BASE_URL: 'missing',
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));
jest.mock('expo-router', () => {
  const { Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    useLocalSearchParams: () => ({ classId: 'c1' }),
    useNavigation: () => ({ addListener: () => () => undefined, dispatch: () => undefined }),
    usePathname: () => mockPathname,
    Slot: () => <View testID="slot" />,
    Redirect: ({ href }: { href: string }) => <View testID="redirect" accessibilityHint={href} />,
    Link: ({
      href,
      children,
      accessibilityLabel,
      accessibilityState,
      asChild,
    }: {
      asChild?: boolean;
      href: string;
      children: React.ReactNode;
      accessibilityLabel?: string;
      accessibilityState?: object;
    }) =>
      asChild ? (
        // Like expo-router: the child is the element, and it receives the href.
        jest
          .requireActual<typeof import('react')>('react')
          .cloneElement(children as React.ReactElement<object>, { href })
      ) : (
        <Text
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={href}
          accessibilityState={accessibilityState}
        >
          {children}
        </Text>
      ),
  };
});
let mockPathname = '/admin/rosters/c1';

import ClassLayout from '../../app/(admin)/admin/rosters/[classId]/_layout';
import { ToastProvider } from '../../src/ui/toast';
import AttendanceRedirect from '../../app/(admin)/admin/rosters/[classId]/attendance';
import RosterScreen from '../../app/(admin)/admin/rosters/[classId]/index';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

const roster = {
  classId: 'c1',
  class: {
    id: 'c1',
    title: { fr: 'Yoga du matin', en: 'Morning yoga' },
    startsAt: '2026-11-03T17:30:00Z',
    endsAt: '2026-11-03T18:30:00Z',
    status: 'scheduled',
    attendanceEditableUntil: null,
    attendanceOpensAt: '2026-11-03T17:00:00Z',
    readOnlyReason: null,
  },
  attendees: [
    {
      bookingId: 'b1',
      name: 'Alice Martin',
      email: 'alice@example.test',
      attendanceStatus: null,
      bookingStatus: 'pending_payment',
      paymentStatus: 'pending',
    },
    {
      bookingId: 'b2',
      name: 'Bob Durand',
      email: 'bob@example.test',
      attendanceStatus: null,
      bookingStatus: 'confirmed',
      paymentStatus: 'not_required',
    },
  ],
  page: { nextCursor: null },
};

beforeAll(async () => {
  await initI18n('fr');
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockGetRoster.mockReset();
  mockPathname = '/admin/rosters/c1';
  setLanguage('en', memory);
});

describe('Roster class layout', () => {
  it('shows the title, the date, and the studio-local time', async () => {
    mockGetRoster.mockResolvedValue(roster);
    await render(<ClassLayout />);
    expect(await screen.findByText('Morning yoga')).toBeTruthy();
    // 17:30 UTC is 18:30 in Paris in November.
    expect(screen.getByText(/Tuesday 3 November/)).toBeTruthy();
    expect(screen.getByText(/6:30/)).toBeTruthy();
    expect(screen.getByTestId('slot')).toBeTruthy();
  });

  it('wraps a long title and exposes the full text as the focusable heading name', async () => {
    const long =
      'Yoga restauratif et respiration profonde pour toute la famille du quartier '.repeat(3);
    mockGetRoster.mockResolvedValue({
      ...roster,
      class: { ...roster.class, title: { fr: long, en: long } },
    });
    await render(<ClassLayout />);
    const title = await screen.findByText(long);
    expect(title.props.numberOfLines).toBeUndefined();
    // The heading keeps its level; the focusable tooltip trigger sits inside it.
    const heading = screen.getByRole('heading', { name: long });
    expect(heading.props['aria-level']).toBe('1');
    expect(heading).toContainElement(title);
    expect(title.props.tabIndex).toBe(0);
  });

  it('shows no Roster/Attendance tab controls: one merged list below the header', async () => {
    mockGetRoster.mockResolvedValue(roster);
    mockPathname = '/admin/rosters/c1';
    await render(<ClassLayout />);
    await screen.findByText('Morning yoga');
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByTestId('slot')).toBeTruthy();
  });

  it('links back to the list', async () => {
    mockGetRoster.mockResolvedValue(roster);
    await render(<ClassLayout />);
    await screen.findByText('Morning yoga');
    expect(screen.getByText('Back to rosters').props.accessibilityHint).toBe('/admin/rosters');
  });

  it.each([404, 403])('shows "Class not found" with a link back on %s', async (status) => {
    mockGetRoster.mockRejectedValue(new ApiError('nope', status));
    await render(<ClassLayout />);
    expect(await screen.findByText('Class not found')).toBeTruthy();
    expect(screen.getByText('Back to rosters').props.accessibilityHint).toBe('/admin/rosters');
    expect(screen.queryByTestId('slot')).toBeNull();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
  });
});

describe('Old attendance URL', () => {
  it('redirects /admin/rosters/[classId]/attendance to the merged list', async () => {
    await render(<AttendanceRedirect />);
    expect(screen.getByTestId('redirect').props.accessibilityHint).toBe('/admin/rosters/c1');
  });
});

describe('Roster content', () => {
  it.each([
    ['en', ['Waiting for payment', 'Payment pending', 'Confirmed', 'No payment required']],
    ['fr', ['En attente de paiement', 'Paiement en attente', 'Confirmée', 'Aucun paiement requis']],
  ] as const)('shows translated statuses in %s, never raw values', async (language, words) => {
    setLanguage(language, memory);
    mockGetRoster.mockResolvedValue(roster);
    await render(
      <ToastProvider>
        <RosterScreen />
      </ToastProvider>,
    );
    await waitFor(() => expect(screen.getByText('Alice Martin')).toBeTruthy());
    expect(screen.getByText('alice@example.test')).toBeTruthy();
    for (const word of words) expect(screen.getAllByText(word).length).toBeGreaterThan(0);
    for (const raw of ['pending_payment', 'not_required', 'pending', 'paid'])
      expect(screen.queryByText(raw)).toBeNull();
  });
});
