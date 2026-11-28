import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 010 (T112): student pages (account, notifications, data, delete, passes, bookings,
// waiting list) sit at the page width like their header (no `max-w-2xl` column); lists of cards
// form a two-column grid from 768 px and stack on a phone; details keep a readable measure.
const mockState: { current: { status: string; data?: unknown } } = {
  current: { status: 'loading' },
};
jest.mock('../../src/features/bookings/use-bookings', () => ({
  useStudentResource: () => ({ state: mockState.current, reload: jest.fn() }),
  useStudentCommand: () => ({ execute: jest.fn(), pending: false, error: null }),
}));
jest.mock('../../src/features/bookings/api', () => ({ studentClient: () => ({}) }));
jest.mock('../../src/features/commerce/use-pass-purchase', () => ({
  usePassPurchase: () => ({ buy: jest.fn(), failed: false }),
}));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({
    status: 'signed-in',
    user: { displayName: 'Ada', email: 'ada@example.org', roles: ['student'] },
  }),
  clearSession: jest.fn(),
}));
jest.mock('../../src/features/auth/session', () => ({ signOut: jest.fn() }));
jest.mock('../../src/features/privacy/api', () => ({}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  Link: ({ children }: { children: unknown }) => children,
  useLocalSearchParams: () => ({ bookingId: 'b1', passId: 'p1' }),
}));

import AccountScreen from '../../app/(student)/account/index';
import NotificationsScreen from '../../app/(student)/account/notifications';
import BookingDetailScreen from '../../app/(student)/bookings/[bookingId]';
import BookingsScreen from '../../app/(student)/bookings/index';
import PassDetailScreen from '../../app/(student)/passes/[passId]';
import PassesScreen from '../../app/(student)/passes/index';
import WaitlistScreen from '../../app/(student)/waitlist/index';
import { DeleteAccountScreen } from '../../src/features/privacy/delete-account-screen';
import { DataExportScreen } from '../../src/features/privacy/data-export-screen';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

const classes = (node: { props: { className?: unknown } }) =>
  String(node.props.className).split(/\s+/);

function expectPageWidth() {
  expect(JSON.stringify(screen.toJSON())).not.toContain('max-w-2xl');
  expect(classes(screen.getByTestId('student-content').children[0] as never)).toContain(
    'max-w-6xl',
  );
}
function expectOneColumn(count: number) {
  expect(screen.queryByTestId('student-grid')).toBeNull();
  const stack = screen.getByTestId('student-stack');
  expect(classes(stack)).not.toContain('md:flex-row');
  const cards = stack.children as never[];
  expect(cards).toHaveLength(count);
  for (const card of cards) expect(classes(card)).not.toContain('md:w-[48.5%]');
}
function expectTwoColumnGrid(count: number) {
  const grids = screen.getAllByTestId('student-grid');
  for (const grid of grids)
    expect(classes(grid)).toEqual(expect.arrayContaining(['md:flex-row', 'md:flex-wrap']));
  const cards = grids.flatMap((g) => g.children as never[]);
  expect(cards).toHaveLength(count);
  for (const card of cards) expect(classes(card)).toContain('md:w-[48.5%]');
}

describe('student pages at page width', () => {
  it('My account: three cards in one column (user, T122)', async () => {
    await render(<AccountScreen />);
    expectPageWidth();
    expectOneColumn(3);
  });

  it('Notification preferences: one card per category, in one column (user, T122)', async () => {
    mockState.current = { status: 'success', data: [] };
    await render(<NotificationsScreen />);
    expectPageWidth();
    expectOneColumn(3);
  });

  it('data export and account deletion use the page width', async () => {
    await render(<DataExportScreen />);
    expectPageWidth();
    await render(<DeleteAccountScreen />);
    expectPageWidth();
  });

  it('passes: both lists are grids', async () => {
    mockState.current = {
      status: 'success',
      data: {
        passes: [
          { id: 'p1', status: 'active', remainingSessions: 3, expiresAt: '2026-12-01T00:00:00Z' },
        ],
        offers: [
          {
            id: 'o1',
            name: 'Ten',
            sessionCount: 10,
            validityDays: 90,
            priceMinor: 9000,
            currency: 'EUR',
          },
        ],
      },
    };
    await render(<PassesScreen />);
    expectPageWidth();
    expectTwoColumnGrid(2);
  });

  it('pass detail keeps a prose-width card', async () => {
    mockState.current = {
      status: 'success',
      data: { id: 'p1', status: 'active', remainingSessions: 3, expiresAt: '2026-12-01T00:00:00Z' },
    };
    await render(<PassDetailScreen />);
    expectPageWidth();
    expect(classes(screen.getByTestId('pass-detail'))).toContain('max-w-prose');
  });

  it('waiting list: entries in the grid', async () => {
    mockState.current = {
      status: 'success',
      data: { items: [{ id: 'w1', status: 'waiting', queuePosition: 2, classId: 'c1' }] },
    };
    await render(<WaitlistScreen />);
    expectPageWidth();
    expectTwoColumnGrid(1);
  });

  it('bookings: upcoming bookings in one column', async () => {
    mockState.current = {
      status: 'success',
      data: {
        offers: [],
        bookings: [
          { id: 'b1', classId: 'c1', status: 'confirmed', createdAt: '2026-10-01T00:00:00Z' },
        ],
        classes: new Map([
          ['c1', { id: 'c1', startsAt: '2099-01-01T10:00:00Z', title: { fr: 'Yoga', en: 'Yoga' } }],
        ]),
      },
    };
    await render(<BookingsScreen />);
    expectPageWidth();
    expectOneColumn(1);
  });

  it('booking detail stays one column at the prose measure', async () => {
    mockState.current = {
      status: 'success',
      data: {
        booking: {
          id: 'b1',
          classId: 'c1',
          status: 'confirmed',
          createdAt: '2026-10-01T00:00:00Z',
        },
        item: null,
        passes: [],
      },
    };
    await render(<BookingDetailScreen />);
    expectPageWidth();
    expect(classes(screen.getByTestId('booking-detail'))).toContain('max-w-prose');
  });
});
