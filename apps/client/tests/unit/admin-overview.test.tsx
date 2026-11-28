import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { AdminClass, AttentionItem } from '@iris/api-client';

// Feature 002 (T085): Overview. Owner and professor views, and a failing service that must not
// blank the other blocks. The API clients, session, studio and router are in-memory fakes.
const mockListPlanning = jest.fn<(query: unknown) => Promise<unknown>>();
const mockListAttention = jest.fn<(service: string) => Promise<AttentionItem[]>>();
const mockStats = jest.fn<(period: unknown) => Promise<unknown>>();
const mockFinance = jest.fn<(period: unknown) => Promise<unknown>>();
let mockRoles: string[] = ['owner'];

jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({ listPlanningClasses: mockListPlanning }),
  adminClient: () => ({ listAttention: mockListAttention, getOperationalStats: mockStats }),
  financeClient: () => ({ getFinanceSummary: mockFinance }),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({
    status: 'signed-in',
    user: { id: 'u1', displayName: 'Camille', roles: mockRoles },
  }),
}));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Link: ({ children, href }: { children: unknown; href: string }) => (
      <Text accessibilityHint={String(href)}>{children as string}</Text>
    ),
  };
});

import { Overview } from '../../src/features/admin/overview';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

const CLASS = {
  id: 'c1',
  title: { fr: 'Vinyasa du matin', en: null },
  teacherId: 't1',
  teacherName: 'Claire',
  startsAt: new Date().toISOString(),
  endsAt: new Date(Date.now() + 3_600_000).toISOString(),
  capacity: 10,
  bookedCount: 7,
  availableCount: 3,
  status: 'scheduled',
} as unknown as AdminClass;

const ATTENTION: Record<string, AttentionItem[]> = {
  studio: [
    {
      kind: 'class_cancellation_failed',
      count: 2,
      severity: 'critical',
      label: 'Server label',
      target: '/admin/schedule',
    },
  ],
  commerce: [
    {
      kind: 'refund_failed',
      count: 1,
      severity: 'warning',
      label: 'Refund failed',
      target: '/admin/finance',
    },
  ],
  identity: [
    {
      kind: 'invitation_pending',
      count: 3,
      severity: 'info',
      label: 'Invites',
      target: '/admin/team',
    },
  ],
};

const STATS = {
  bookings: 42,
  cancellations: 5,
  averageFillRate: 0.72,
  waitlistOffersMade: 4,
  waitlistOffersClaimed: 3,
};
const FINANCE = {
  currency: 'EUR',
  grossMinor: 125000,
  discountsMinor: 0,
  refundsMinor: 5000,
  adjustmentsMinor: 0,
  netMinor: 120000,
  vatCollectedMinor: 0,
  paymentCount: 10,
  refundCount: 1,
  passesSold: 6,
  passSessionsUsed: 2,
  vouchersRedeemed: 0,
};

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockRoles = ['owner'];
  mockListPlanning.mockReset().mockResolvedValue({ items: [CLASS] });
  mockListAttention.mockReset().mockImplementation(async (service) => ATTENTION[service]);
  mockStats.mockReset().mockResolvedValue(STATS);
  mockFinance.mockReset().mockResolvedValue(FINANCE);
});

async function show(loading = 'Loading…') {
  await render(<Overview />);
  await settle(loading);
}

async function settle(loading = 'Loading…') {
  await waitFor(() => expect(screen.queryAllByLabelText(loading)).toHaveLength(0));
}

describe('Overview', () => {
  it('shows an owner today’s classes, merged attention by severity, stats, and finance', async () => {
    await show();
    expect(screen.getByText(/Vinyasa du matin/)).toBeTruthy();
    expect(screen.getByText('7 booked of 10 places')).toBeTruthy();
    expect(screen.getAllByRole('progressbar').length).toBeGreaterThan(0);

    const labels = screen.getAllByText(/failed|pending/).map((node) => node.props.children);
    expect(labels).toEqual([
      '2 class cancellations failed',
      '1 refund failed',
      '3 invitations pending',
    ]);
    expect(mockListAttention.mock.calls.map(([service]) => service).sort()).toEqual([
      'commerce',
      'identity',
      'studio',
    ]);

    expect(screen.getByText('Bookings')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByText('Average fill rate: 72%')).toBeTruthy();
    expect(screen.getByText(/1.250,00|1,250\.00/)).toBeTruthy();
    expect(screen.getByLabelText('Period')).toBeTruthy();
    expect(screen.getByText('Invite a professor')).toBeTruthy();
  });

  it('sends the studio-local week to stats and finance, and the month when selected', async () => {
    await show();
    const week = mockStats.mock.calls[0][0] as { fromDate: string; toDate: string };
    expect(
      new Date(`${week.toDate}T00:00:00Z`).getTime() -
        new Date(`${week.fromDate}T00:00:00Z`).getTime(),
    ).toBe(6 * 86_400_000);
    expect(mockFinance.mock.calls[0][0]).toEqual(week);

    await fireEvent.press(screen.getByText('This month'));
    await settle();
    const month = mockStats.mock.calls.at(-1)?.[0] as { fromDate: string };
    expect(month.fromDate.endsWith('-01')).toBe(true);
  });

  it('shows a professor their classes and attention only, with no business figures', async () => {
    mockRoles = ['professor'];
    await show();
    expect(screen.getByText(/Vinyasa du matin/)).toBeTruthy();
    expect(mockListAttention.mock.calls.map(([service]) => service)).toEqual(['studio']);
    expect(mockStats).not.toHaveBeenCalled();
    expect(mockFinance).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Period')).toBeNull();
    expect(screen.queryByText('Invite a professor')).toBeNull();
    expect(screen.queryByText('Bookings')).toBeNull();
  });

  it('keeps the other blocks when one attention service fails and says so', async () => {
    mockListAttention.mockImplementation(async (service) => {
      if (service === 'commerce') throw new Error('boom');
      return ATTENTION[service];
    });
    await show();
    expect(screen.getByText(/Some alerts could not be loaded/)).toBeTruthy();
    expect(screen.getByText('2 class cancellations failed')).toBeTruthy();
    expect(screen.getByText('3 invitations pending')).toBeTruthy();
    expect(screen.queryByText('1 refund failed')).toBeNull();
    expect(screen.getByText(/Vinyasa du matin/)).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
  });

  it('falls back to the server label for an unknown kind', async () => {
    mockListAttention.mockImplementation(async (service) =>
      service === 'studio'
        ? [
            {
              kind: 'something_new',
              count: 1,
              severity: 'info',
              label: 'Server label',
              target: '/admin',
            } as unknown as AttentionItem,
          ]
        : [],
    );
    await show();
    expect(screen.getByText('Server label')).toBeTruthy();
  });

  it('shows the error state with Retry when finance fails, leaving stats in place', async () => {
    mockFinance.mockRejectedValue(new Error('not found'));
    await show();
    expect(screen.getByText('The finance summary could not be loaded.')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.getByLabelText('Try again')).toBeTruthy();
  });

  it('translates attention labels into French', async () => {
    setLanguage('fr', memory);
    await show('Chargement…');
    expect(screen.getByText('2 annulations de cours en échec')).toBeTruthy();
    setLanguage('en', memory);
  });
});
