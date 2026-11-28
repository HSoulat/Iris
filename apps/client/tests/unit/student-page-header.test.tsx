import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 007 (T144, US10, FR-070, SC-015): student screens show their title in the shared
// PageHeader, the one h1 of the screen, in every state (loading, error, not found, waiting).
const mockState: { current: { status: string; data?: unknown; error?: unknown } } = {
  current: { status: 'loading' },
};
jest.mock('../../src/features/bookings/use-bookings', () => ({
  useStudentResource: () => ({ state: mockState.current, reload: jest.fn() }),
  useStudentCommand: () => ({ execute: jest.fn(), pending: false, error: null }),
}));
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({ getBooking: () => new Promise(() => undefined) }),
}));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ classId: 'c1', bookingId: 'b1', passId: 'p1' }),
}));

import BookingSummaryScreen from '../../app/(student)/book/[classId]/index';
import PaymentReturnScreen from '../../app/(student)/book/[classId]/return';
import BookingDetailScreen from '../../app/(student)/bookings/[bookingId]';
import PassDetailScreen from '../../app/(student)/passes/[passId]';
import WaitlistScreen from '../../app/(student)/waitlist/index';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

function expectOneH1(title: string) {
  const row = screen.getByTestId('page-header-row');
  const h1s = screen.getAllByRole('heading').filter((node) => node.props['aria-level'] === '1');
  expect(h1s).toHaveLength(1);
  expect(h1s[0]).toHaveTextContent(title);
  expect(row).toContainElement(h1s[0]);
}

describe('student screens keep their page header in every state', () => {
  it('the payment return page has a title while waiting', async () => {
    await render(<PaymentReturnScreen />);
    expectOneH1('Your payment');
  });

  it.each([
    ['loading', { status: 'loading' }],
    ['error', { status: 'error', error: new Error('boom') }],
  ])('the booking summary has an h1 while %s', async (_name, state) => {
    mockState.current = state;
    await render(<BookingSummaryScreen />);
    expectOneH1('Book');
  });

  it.each([
    ['loading', { status: 'loading' }],
    ['error', { status: 'error', error: new Error('boom') }],
  ])('the booking detail has an h1 while %s', async (_name, state) => {
    mockState.current = state;
    await render(<BookingDetailScreen />);
    expectOneH1('My bookings');
  });

  it('the pass detail has an h1 when the pass is not found', async () => {
    mockState.current = { status: 'success', data: null };
    await render(<PassDetailScreen />);
    expectOneH1('Pass');
  });

  it('the waitlist has an h1 while loading', async () => {
    mockState.current = { status: 'loading' };
    await render(<WaitlistScreen />);
    expectOneH1('My waitlist');
  });
});
