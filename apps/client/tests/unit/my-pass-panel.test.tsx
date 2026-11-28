import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { useState } from 'react';
import { PortalHost } from '@rn-primitives/portal';
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Feature 010 T044 (US6, FR-018..FR-020): the "My pass" panel body and its header button. The
// student client and the class read are in-memory fakes; the panel is real.
const mockPush = jest.fn();
const mockListPasses = jest.fn<() => Promise<unknown>>();
const mockListBookings = jest.fn<() => Promise<unknown>>();
const mockClasses = jest.fn<(ids: string[]) => Promise<Map<string, unknown>>>();
let mockSession: { status: string; user?: { id?: string; roles: string[] } } = {
  status: 'signed-in',
  user: { id: 'u1', roles: ['student'] },
};

jest.mock('expo-router', () => ({
  // Under `asChild` the Link hands its press to the child and then navigates to `href`.
  Link: ({
    children,
    href,
    onPress,
  }: {
    children: React.ReactElement<{ onPress?: () => void }>;
    href: unknown;
    onPress?: () => void;
  }) =>
    jest.requireActual<typeof import('react')>('react').cloneElement(children, {
      onPress: () => {
        onPress?.();
        mockPush(href);
      },
    }),
  router: { push: (href: unknown) => mockPush(href) },
}));
let mockWide = true;
jest.mock('../../src/ui/page-header', () => ({
  ...jest.requireActual<object>('../../src/ui/page-header'),
  useIsWide: () => mockWide,
}));
jest.mock('../../src/preferences/language', () => ({ useLanguage: () => 'en' }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('../../src/features/auth/current-user', () => ({ useSession: () => mockSession }));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({
    listPasses: () => mockListPasses(),
    listBookings: () => mockListBookings(),
  }),
}));
jest.mock('../../src/features/bookings/class-lookup', () => ({
  classesById: (ids: string[]) => mockClasses(ids),
}));

import { initI18n } from '../../src/i18n';
import { clearMyPassRequest } from '../../src/features/bookings/my-pass-request';
import { resetMyPassCount } from '../../src/features/bookings/my-pass-count';
import {
  MyPassButton,
  MyPassHost,
  MyPassPanelBody,
} from '../../src/features/bookings/my-pass-panel';

const DAY = 24 * 60 * 60 * 1000;
const iso = (offset: number) => new Date(Date.now() + offset).toISOString();

function booking(id: string, classId: string) {
  return {
    id,
    classId,
    status: 'confirmed',
    paymentStatus: 'confirmed',
    createdAt: iso(-DAY),
    expiresAt: null,
    cancellationOutcome: null,
  };
}

const klass = (id: string, offset: number) =>
  [
    id,
    {
      id,
      title: { fr: `Cours ${id}`, en: `Class ${id}` },
      startsAt: iso(offset),
      priceMinor: 1500,
    },
  ] as const;

beforeAll(async () => {
  configure({ defaultIncludeHiddenElements: true });
  await initI18n('en');
});

beforeEach(() => {
  jest.clearAllMocks();
  resetMyPassCount();
  mockWide = true;
  mockSession = { status: 'signed-in', user: { id: 'u1', roles: ['student'] } };
  mockListPasses.mockResolvedValue({
    items: [
      { id: 'p1', remainingSessions: 3, status: 'active', expiresAt: iso(3 * DAY) },
      { id: 'p2', remainingSessions: 2, status: 'active', expiresAt: iso(40 * DAY) },
      { id: 'p3', remainingSessions: 0, status: 'exhausted', expiresAt: iso(40 * DAY) },
    ],
  });
  mockListBookings.mockResolvedValue({
    items: [booking('b1', 'c1'), booking('b2', 'c2'), booking('b3', 'gone')],
  });
  mockClasses.mockImplementation(async (ids) => {
    const known = new Map([klass('c1', 3 * DAY), klass('c2', 5 * DAY)]);
    return new Map(ids.map((id) => [id, known.get(id) ?? null]));
  });
});

describe('MyPassPanelBody', () => {
  it('shows the total, the active passes and the upcoming bookings', async () => {
    await render(<MyPassPanelBody onNavigate={() => undefined} />);
    expect((await screen.findByTestId('my-pass-total')).props.children).toBe('5 practices left');
    expect(String(screen.getByTestId('my-pass-total').props.className)).toContain('leading-7');
    expect(screen.getByTestId('my-pass-pass-p1')).toBeTruthy();
    expect(screen.getByTestId('my-pass-pass-p2')).toBeTruthy();
    expect(screen.queryByTestId('my-pass-pass-p3')).toBeNull();
    expect(screen.getByText('expires soon')).toBeTruthy();
    expect(screen.getByTestId('my-pass-booking-b1')).toBeTruthy();
    expect(screen.getByTestId('my-pass-booking-b2')).toBeTruthy();
    expect(screen.queryByTestId('my-pass-booking-b3')).toBeNull();
  });

  it('says there is no active pass and links to buy a pass', async () => {
    mockListPasses.mockResolvedValue({ items: [] });
    const onNavigate = jest.fn();
    await render(<MyPassPanelBody onNavigate={onNavigate} />);
    expect(await screen.findByText('No active pass')).toBeTruthy();
    expect(screen.queryByTestId('my-pass-total')).toBeNull();
    await fireEvent.press(screen.getByText('Buy a pass'));
    expect(mockPush).toHaveBeenCalledWith('/passes');
    expect(onNavigate).toHaveBeenCalled();
  });

  it('ends with a link to see my passes when a pass has sessions left', async () => {
    const onNavigate = jest.fn();
    await render(<MyPassPanelBody onNavigate={onNavigate} />);
    expect(screen.queryByText('Buy a pass')).toBeNull();
    await fireEvent.press(await screen.findByText('See my passes'));
    expect(mockPush).toHaveBeenCalledWith('/passes');
    expect(onNavigate).toHaveBeenCalled();
  });

  it('links to all bookings', async () => {
    await render(<MyPassPanelBody onNavigate={() => undefined} />);
    await fireEvent.press(await screen.findByText('All bookings'));
    expect(mockPush).toHaveBeenCalledWith('/bookings');
  });

  it('survives a failed class read by leaving that booking out', async () => {
    mockClasses.mockImplementation(async (ids) => {
      if (ids[0] === 'c1') throw new Error('boom');
      return new Map([klass('c2', 5 * DAY)]);
    });
    await render(<MyPassPanelBody onNavigate={() => undefined} />);
    expect(await screen.findByTestId('my-pass-booking-b2')).toBeTruthy();
    expect(screen.queryByTestId('my-pass-booking-b1')).toBeNull();
  });

  it('offers no cancel button and links each upcoming row to its booking', async () => {
    const onNavigate = jest.fn();
    await render(<MyPassPanelBody onNavigate={onNavigate} />);
    await screen.findByTestId('my-pass-booking-b1');
    expect(screen.queryByText('Cancel booking')).toBeNull();
    expect(screen.queryByText('Cancel')).toBeNull();
    const link = screen.getByLabelText(/^Class c1, /);
    await fireEvent.press(link);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/bookings/[bookingId]',
      params: { bookingId: 'b1' },
    });
    expect(onNavigate).toHaveBeenCalled();
  });
});

describe('MyPassButton', () => {
  it('renders nothing when signed out', async () => {
    mockSession = { status: 'signed-out' };
    await render(<MyPassButton />);
    expect(screen.queryByTestId('my-pass-button')).toBeNull();
  });

  it('renders the button for a signed-in student', async () => {
    await render(<MyPassButton />);
    expect(screen.getByTestId('my-pass-button')).toBeTruthy();
  });

  it('has the same header-action height (touch, h-11) as the other header actions and the primary fill (user, T119)', async () => {
    await render(<MyPassButton />);
    const className = String(screen.getByTestId('my-pass-button').props.className);
    expect(className).toContain('h-11');
    expect(className).toContain('bg-primary');
    expect(className).not.toContain('min-h-11');
  });

  it('is icon only on a phone: 44 px square, named, and keeps the credits pill', async () => {
    mockWide = false;
    mockListPasses.mockResolvedValue({
      items: [{ id: 'p1', remainingSessions: 3, status: 'active', expiresAt: iso(10 * DAY) }],
    });
    await render(<MyPassButton />);
    const button = screen.getByTestId('my-pass-button');
    const className = String(button.props.className);
    expect(className).toContain('h-[44px]');
    expect(className).toContain('min-w-[44px]');
    expect(screen.queryByText('My sessions')).toBeNull();
    expect(await screen.findByTestId('my-pass-count')).toBeTruthy();
    expect(button.props.accessibilityLabel).toBeTruthy();
  });

  it('keeps an accessible name on a phone when there is no pass', async () => {
    mockWide = false;
    mockListPasses.mockResolvedValue({ items: [] });
    await render(<MyPassButton />);
    await waitFor(() => expect(mockListPasses).toHaveBeenCalled());
    const button = screen.getByTestId('my-pass-button');
    expect(button.props.accessibilityLabel).toBe('My sessions');
    expect(String(button.props.className)).toContain('w-[44px]');
  });

  it('renders nothing for a staff-only session and reads no pass', async () => {
    mockSession = { status: 'signed-in', user: { roles: ['owner'] } };
    await render(<MyPassButton />);
    expect(screen.queryByTestId('my-pass-button')).toBeNull();
    mockSession = { status: 'signed-in', user: { roles: ['professor'] } };
    await render(<MyPassButton />);
    expect(screen.queryByTestId('my-pass-button')).toBeNull();
    expect(mockListPasses).not.toHaveBeenCalled();
  });
});

describe('MyPassButton count (T108)', () => {
  const pass = (id: string, remainingSessions: number, status = 'active') => ({
    id,
    remainingSessions,
    status,
    expiresAt: iso(10 * DAY),
  });

  it('shows the label alone when there is no active pass', async () => {
    mockListPasses.mockResolvedValue({
      items: [pass('p3', 0, 'exhausted'), pass('p4', 4, 'expired')],
    });
    await render(<MyPassButton />);
    await waitFor(() => expect(mockListPasses).toHaveBeenCalled());
    const button = screen.getByTestId('my-pass-button');
    expect(screen.queryByTestId('my-pass-count')).toBeNull();
    expect(button.props.accessibilityLabel).toBeUndefined();
    expect(screen.getByText('My sessions')).toBeTruthy();
  });

  it('shows the sessions of one pass with a singular accessible name', async () => {
    mockListPasses.mockResolvedValue({ items: [pass('p1', 1)] });
    await render(<MyPassButton />);
    expect(await screen.findByText('1')).toBeTruthy();
    expect(screen.getByTestId('my-pass-button').props.accessibilityLabel).toBe(
      'My sessions, 1 session left',
    );
  });

  it('sums active passes and ignores expired or empty ones', async () => {
    mockListPasses.mockResolvedValue({
      items: [pass('p1', 3), pass('p2', 5), pass('p3', 0), pass('p4', 9, 'expired')],
    });
    await render(<MyPassButton />);
    expect(await screen.findByText('8')).toBeTruthy();
    // The count sits in the ochre pill, apart from the label.
    expect(String(screen.getByTestId('my-pass-count').props.className)).toContain('bg-secondary');
    expect(screen.getByText('My sessions')).toBeTruthy();
    expect(screen.getByTestId('my-pass-button').props.accessibilityLabel).toBe(
      'My sessions, 8 sessions left',
    );
  });

  it('reads the passes once for two mounted buttons and on re-render', async () => {
    const view = await render(
      <>
        <MyPassButton />
        <MyPassButton />
      </>,
    );
    await waitFor(() => expect(screen.getAllByTestId('my-pass-count').length).toBe(2));
    await view.rerender(
      <>
        <MyPassButton />
        <MyPassButton />
      </>,
    );
    expect(mockListPasses).toHaveBeenCalledTimes(1);
  });
  it('drops the count on sign-out and when another user signs in', async () => {
    const view = await render(<MyPassButton />);
    expect(await screen.findByText('5')).toBeTruthy();
    mockSession = { status: 'signed-out' };
    await view.rerender(<MyPassButton />);
    expect(screen.queryByTestId('my-pass-button')).toBeNull();
    mockListPasses.mockResolvedValue({
      items: [{ id: 'q1', remainingSessions: 2, status: 'active', expiresAt: iso(DAY) }],
    });
    mockSession = { status: 'signed-in', user: { id: 'u2', roles: ['student'] } };
    await view.rerender(<MyPassButton />);
    expect(screen.queryByText('5')).toBeNull();
    expect(await screen.findByText('2')).toBeTruthy();
    // Switching straight to a third user, without a signed-out step in between.
    mockListPasses.mockResolvedValue({ items: [] });
    mockSession = { status: 'signed-in', user: { id: 'u3', roles: ['student'] } };
    await view.rerender(<MyPassButton />);
    await waitFor(() => expect(mockListPasses).toHaveBeenCalledTimes(3));
    expect(screen.queryByText('2')).toBeNull();
  });
});

describe('MyPassButton on a phone', () => {
  beforeEach(() => {
    mockWide = false;
  });

  it('opens the panel through the host even when onPress unmounts the button', async () => {
    function Header() {
      const [menuOpen, setMenuOpen] = useState(true);
      return menuOpen ? <MyPassButton onPress={() => setMenuOpen(false)} /> : null;
    }
    await render(
      <>
        <Header />
        <MyPassHost />
        <PortalHost />
      </>,
    );
    await fireEvent.press(screen.getByTestId('my-pass-button'));
    expect(screen.queryByTestId('my-pass-button')).toBeNull();
    expect(await screen.findByTestId('my-pass-panel')).toBeTruthy();
    clearMyPassRequest();
  });
});

describe('MyPassHost', () => {
  it('renders nothing for a staff-only session', async () => {
    mockSession = { status: 'signed-in', user: { roles: ['owner'] } };
    const { toJSON } = await render(<MyPassHost />);
    expect(toJSON()).toBeNull();
    expect(mockListPasses).not.toHaveBeenCalled();
  });
});
