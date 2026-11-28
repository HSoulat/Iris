import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ClassSession } from '@iris/api-client';

// Feature 010 T098: the home "Next classes" section is a schedule subset of ClassRows grouped by
// studio-local day; Book opens the schedule's booking pop-up (or sign-in first).
const mockPush = jest.fn();
let mockSession: { status: string; user?: { id: string } } = {
  status: 'signed-in',
  user: { id: 'viewer' },
};
let mockHomeSections: { key: string; visible: boolean; count?: number }[] = [
  { key: 'next_class', visible: true },
  { key: 'upcoming_classes', visible: true },
];
let mockLoad: ((client: unknown, signal: AbortSignal) => unknown) | null = null;
let mockDeps: unknown[] = [];
let mockLoading = false;
let mockItems: ClassSession[] | null = null;

const at = (iso: string, id: string): ClassSession =>
  ({
    id,
    title: { fr: `Cours ${id}`, en: `Class ${id}` },
    description: null,
    startsAt: iso,
    endsAt: iso,
    timezone: 'Europe/Paris',
    teacherId: 't1',
    teacherName: 'Ana',
    level: null,
    capacity: 12,
    bookedCount: 1,
    availableCount: 11,
    status: 'scheduled',
  }) as unknown as ClassSession;
// "Now" is 2024-10-16 10:00 in Paris.
const mockClasses = [
  at('2024-10-16T12:00:00Z', 'a'),
  at('2024-10-16T17:00:00Z', 'b'),
  // 23:30 UTC on the 16th is already the 17th in Paris.
  at('2024-10-16T22:30:00Z', 'c'),
  at('2024-10-18T08:00:00Z', 'd'),
  at('2024-10-18T09:00:00Z', 'e'),
];

let mockBookings: { id: string; classId: string; status: string }[] = [];
let mockBookingsFail = false;
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({
    listBookings: () =>
      mockBookingsFail
        ? Promise.reject(new Error('boom'))
        : Promise.resolve({ items: mockBookings }),
  }),
}));
jest.mock('../../src/features/bookings/class-lookup', () => ({
  classesById: (ids: string[]) =>
    Promise.resolve(
      new Map(ids.map((id) => [id, mockClasses.find((c) => c.id === id) ?? null] as const)),
    ),
}));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));

jest.mock('expo-router', () => ({
  router: { push: (p: unknown) => mockPush(p) },
  Link: ({ children }: { children: React.ReactElement }) => children,
}));
jest.mock('../../src/features/auth/current-user', () => ({ useSession: () => mockSession }));
jest.mock('../../src/preferences/language', () => ({ useLanguage: () => 'en' }));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => undefined }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: { name: 'Iris Yoga' },
    pages: [],
    presentation: null,
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    get appearance() {
      return { homeSections: mockHomeSections };
    },
    appearanceSettled: true,
    loaded: true,
  }),
}));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...jest.requireActual<object>('../../src/features/appearance/published-appearance'),
  usePublishedAppearance: () => ({ appearance: null, settled: true }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (
    load: (client: unknown, signal: AbortSignal) => unknown,
    deps: unknown[],
  ) => {
    if (!String(load).includes('getClasses')) return { status: 'loading' };
    mockLoad = load;
    mockDeps = deps;
    return mockLoading
      ? { status: 'loading' }
      : { status: 'success', data: { items: mockItems ?? mockClasses }, reload: () => undefined };
  },
}));

import HomeScreen from '../../app/(public)/index';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
  jest.useFakeTimers({ now: new Date('2024-10-16T08:00:00Z'), doNotFake: ['nextTick'] });
});
afterAll(() => jest.useRealTimers());
beforeEach(() => {
  mockPush.mockClear();
  mockSession = { status: 'signed-in', user: { id: 'viewer' } };
  mockHomeSections = [
    { key: 'next_class', visible: true },
    { key: 'upcoming_classes', visible: true },
  ];
  mockLoad = null;
  mockLoading = false;
  mockItems = null;
  mockBookings = [];
  mockBookingsFail = false;
});

const requestedLimit = () => {
  const getClasses = jest.fn(() => Promise.resolve({ items: [] }));
  mockLoad?.({ getClasses }, new AbortController().signal);
  return (getClasses.mock.calls[0] as unknown[] | undefined)?.[0];
};

describe('home next classes', () => {
  it('lists the classes after the band under Today, Tomorrow and a date label', async () => {
    await render(<HomeScreen />);
    for (const id of ['b', 'c', 'd', 'e'])
      expect(screen.getByTestId(`class-row-${id}`)).toBeTruthy();
    expect(screen.getByTestId('home-day-2024-10-16')).toBeTruthy();
    expect(screen.getByText('Friday 18 October')).toBeTruthy();
    expect(screen.getAllByTestId(/^home-day-/)).toHaveLength(3);
    // Today and Tomorrow are ochre pills, not muted labels.
    expect(within(screen.getByTestId('home-day-2024-10-16')).getByText('Today')).toBeTruthy();
    expect(within(screen.getByTestId('home-day-2024-10-17')).getByText('Tomorrow')).toBeTruthy();
    expect(within(screen.getByTestId('home-day-2024-10-18')).queryByText('Today')).toBeNull();
  });

  it('shows the first class in the band and nowhere else (FR-024a)', async () => {
    await render(<HomeScreen />);
    const band = screen.getByTestId('next-class-band');
    expect(String(band.props.className)).toContain('bg-surface');
    expect(String(band.props.className)).not.toContain('bg-section-bg');
    expect(within(band).getByText('Your next class')).toBeTruthy();
    expect(within(band).getByTestId('class-row-a')).toBeTruthy();
    expect(within(band).getByTestId('next-class-pill')).toBeTruthy();
    expect(within(band).getByText('Today')).toBeTruthy();
    expect(screen.getAllByTestId('class-row-a')).toHaveLength(1);
    expect(within(band).queryByTestId('class-row-b')).toBeNull();
  });

  it('keeps the owner count: count classes in the list, count + 1 requested', async () => {
    await render(<HomeScreen />);
    expect(screen.getAllByTestId(/^class-row-[a-e]$/)).toHaveLength(5);
    expect(requestedLimit()).toEqual({ limit: 6 });
  });

  it('truncates the list to the owner count when more come back', async () => {
    mockHomeSections = [
      { key: 'next_class', visible: true },
      { key: 'upcoming_classes', visible: true, count: 2 },
    ];
    await render(<HomeScreen />);
    // a in the band, b and c in the list, d and e dropped.
    expect(screen.getAllByTestId(/^class-row-[a-e]$/)).toHaveLength(3);
    expect(screen.queryByTestId('class-row-d')).toBeNull();
  });

  it('shows the band even when the owner hid the section, and the link opens the schedule', async () => {
    mockHomeSections = [
      { key: 'next_class', visible: true },
      { key: 'upcoming_classes', visible: false },
    ];
    await render(<HomeScreen />);
    expect(screen.getByTestId('next-class-band')).toBeTruthy();
    expect(screen.queryByTestId('home-section')).toBeNull();
    // No schedule link in the classes section when the owner hid it.
    expect(screen.queryByText('Full schedule →')).toBeNull();
  });

  it('hides the band when the owner hid it, and the list starts at the first class (T183)', async () => {
    mockHomeSections = [
      { key: 'next_class', visible: false },
      { key: 'upcoming_classes', visible: true },
    ];
    await render(<HomeScreen />);
    expect(screen.queryByTestId('next-class-band')).toBeNull();
    expect(
      screen.queryByTestId('next-class-band-loading', { includeHiddenElements: true }),
    ).toBeNull();
    // a is no longer in a band: it opens the list (limit still count + 1 = 6, five shown).
    expect(screen.getAllByTestId('class-row-a')).toHaveLength(1);
    expect(within(screen.getByTestId('home-section')).getByTestId('class-row-a')).toBeTruthy();
  });

  it('draws the band at its place in the owner order (T183)', async () => {
    mockHomeSections = [
      { key: 'upcoming_classes', visible: true },
      { key: 'next_class', visible: true },
    ];
    await render(<HomeScreen />);
    // The list is first, so it starts at the second class (the band still holds the first).
    const tree = JSON.stringify(screen.toJSON());
    expect(tree.indexOf('"home-section"')).toBeGreaterThan(-1);
    expect(tree.indexOf('"home-section"')).toBeLessThan(tree.indexOf('"next-class-band"'));
    expect(screen.queryByTestId('class-row-a')).toBeTruthy();
    expect(within(screen.getByTestId('home-section')).queryByTestId('class-row-a')).toBeNull();
  });

  it('shows the band date as a heading under the title, above the row (T178)', async () => {
    mockItems = [at('2024-10-19T08:00:00Z', 'f')];
    await render(<HomeScreen />);
    const band = screen.getByTestId('next-class-band');
    const date = within(band).getByTestId('next-class-date', { hidden: true });
    expect(date.props.className).toContain('text-sm');
    const texts = within(band)
      .getAllByText(/./, { hidden: true })
      .map((n) => n.props.children)
      .flat()
      .filter((c) => typeof c === 'string');
    expect(texts.indexOf('Your next class')).toBeLessThan(texts.indexOf('Saturday 19 October'));
  });

  it('has the "Full schedule" link at the top and at the end of the classes section (T155)', async () => {
    await render(<HomeScreen />);
    expect(screen.getAllByText('Full schedule →')).toHaveLength(2);
    expect(screen.queryByTestId('next-class-schedule-link')).toBeNull();
    const section = within(screen.getByTestId('home-section'));
    expect(section.getByTestId('home-schedule-link-top')).toBeTruthy();
    for (const id of ['home-schedule-link-top', 'home-schedule-link']) {
      expect(String(section.getByTestId(id).props.className).split(/\s+/)).toContain('min-h-11');
    }
    expect(section.getByTestId('home-schedule-link')).toBeTruthy();
    // The arrow is decoration: the accessible names leave it out (T165).
    expect(section.getByTestId('home-schedule-link').props.accessibilityLabel).toBe(
      'Full schedule',
    );
    expect(section.getByTestId('home-schedule-link-top').props.accessibilityLabel).toBe(
      'Full schedule',
    );
  });

  it('hides the band with no upcoming class', async () => {
    mockItems = [];
    await render(<HomeScreen />);
    expect(screen.queryByTestId('next-class-band')).toBeNull();
  });

  it('has a pill only for today and tomorrow', async () => {
    mockItems = [at('2024-10-18T08:00:00Z', 'd'), at('2024-10-19T08:00:00Z', 'f')];
    await render(<HomeScreen />);
    expect(screen.queryByTestId('next-class-pill')).toBeNull();
    mockItems = [at('2024-10-17T08:00:00Z', 'g')];
    await render(<HomeScreen />);
    expect(screen.getAllByText('Tomorrow').length).toBeGreaterThan(0);
  });

  it('shows the date in the band for a class later in the week, the pill for tomorrow (T159)', async () => {
    mockItems = [at('2024-10-19T08:00:00Z', 'f')];
    await render(<HomeScreen />);
    const band = screen.getByTestId('next-class-band');
    expect(within(band).getByTestId('next-class-date', { hidden: true })).toBeTruthy();
    expect(within(band).queryByTestId('next-class-pill')).toBeNull();
    mockItems = [at('2024-10-17T08:00:00Z', 'g')];
    await render(<HomeScreen />);
    const tomorrow = screen.getAllByTestId('next-class-band').pop()!;
    expect(within(tomorrow).getByTestId('next-class-pill')).toBeTruthy();
    expect(within(tomorrow).queryByTestId('next-class-date', { hidden: true })).toBeNull();
  });

  it('hides the section when the band holds the only class (FR-024b)', async () => {
    mockItems = [at('2024-10-16T12:00:00Z', 'a')];
    await render(<HomeScreen />);
    expect(screen.getByTestId('next-class-band')).toBeTruthy();
    expect(screen.queryByText('Next classes')).toBeNull();
    expect(screen.queryByTestId('home-section')).toBeNull();
  });

  it('Book in the band keeps the sign-in return path', async () => {
    mockSession = { status: 'signed-out' };
    await render(<HomeScreen />);
    await fireEvent.press(screen.getByTestId('class-row-book-a'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/sign-in',
      params: { returnTo: '/schedule?day=2024-10-16&book=a' },
    });
  });

  it('Book opens the schedule pop-up on the class day when signed in', async () => {
    await render(<HomeScreen />);
    await fireEvent.press(screen.getByTestId('class-row-book-c'));
    expect(mockPush).toHaveBeenCalledWith('/schedule?day=2024-10-17&book=c');
  });

  it('shows "You teach this class" instead of Book for the signed-in teacher (T106)', async () => {
    mockSession = { status: 'signed-in', user: { id: 't1' } };
    await render(<HomeScreen />);
    expect(screen.getByTestId('class-row-teaching-c')).toBeTruthy();
    expect(screen.queryByTestId('class-row-book-c')).toBeNull();
  });

  it('Book goes to sign-in with the schedule address when signed out', async () => {
    mockSession = { status: 'signed-out' };
    await render(<HomeScreen />);
    await fireEvent.press(screen.getByTestId('class-row-book-d'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/sign-in',
      params: { returnTo: '/schedule?day=2024-10-18&book=d' },
    });
  });

  it('asks for 5 classes and draws 5 skeleton rows when the owner set no count (T099)', async () => {
    mockLoading = true;
    await render(<HomeScreen />);
    expect(requestedLimit()).toEqual({ limit: 6 });
    expect(mockDeps).toEqual([6]);
    expect(screen.getByRole('progressbar').children).toHaveLength(5);
  });

  it('uses the published count for the limit and the skeleton rows (T099)', async () => {
    mockHomeSections = [
      { key: 'next_class', visible: true },
      { key: 'upcoming_classes', visible: true, count: 8 },
    ];
    mockLoading = true;
    await render(<HomeScreen />);
    expect(requestedLimit()).toEqual({ limit: 9 });
    expect(mockDeps).toEqual([9]);
    expect(screen.getByRole('progressbar').children).toHaveLength(8);
  });
  describe('student bookings in the band (T137)', () => {
    const booking = (id: string, classId: string, status = 'confirmed') => ({
      id,
      classId,
      status,
    });

    it('lists two booked classes, plural title, no Book button, list from the first class', async () => {
      mockBookings = [booking('k2', 'c'), booking('k1', 'a'), booking('k3', 'b', 'cancelled')];
      await render(<HomeScreen />);
      const band = await screen.findByTestId('next-class-band');
      await screen.findByTestId('class-row-booked-a');
      expect(within(band).getByText('Your next classes')).toBeTruthy();
      expect(within(band).getAllByTestId(/^class-row-booked-/)).toHaveLength(2);
      expect(within(band).getByTestId('class-row-booked-c')).toBeTruthy();
      expect(within(band).queryByTestId('class-row-book-a')).toBeNull();
      expect(within(band).queryByTestId('class-row-book-c')).toBeNull();
      // The list starts at the first class: a is in the band and in the list.
      expect(screen.getAllByTestId('class-row-a')).toHaveLength(2);
      expect(within(band).getByTestId('next-class-pill')).toBeTruthy();
    });

    it('groups the booked classes by day with a heading each (T178)', async () => {
      // a is today, c is tomorrow in Paris, d is Friday 18 October.
      mockBookings = [booking('k1', 'a'), booking('k2', 'c'), booking('k3', 'd')];
      await render(<HomeScreen />);
      const band = await screen.findByTestId('next-class-band');
      await screen.findByTestId('class-row-booked-a');
      expect(within(band).getByText('Today')).toBeTruthy();
      expect(within(band).getByText('Tomorrow')).toBeTruthy();
      expect(within(band).getByTestId('next-class-pill')).toBeTruthy();
      expect(within(band).getAllByTestId('next-class-date', { hidden: true })).toHaveLength(1);
      expect(within(band).getByText('Friday 18 October', { hidden: true })).toBeTruthy();
    });

    it('keeps the singular title with one booking', async () => {
      mockBookings = [booking('k1', 'b')];
      await render(<HomeScreen />);
      const band = await screen.findByTestId('next-class-band');
      await screen.findByTestId('class-row-booked-b');
      expect(within(band).getByText('Your next class')).toBeTruthy();
    });

    it('falls back to the first public class with no booking', async () => {
      await render(<HomeScreen />);
      const band = await screen.findByTestId('next-class-band');
      expect(within(band).getByText('Your next class')).toBeTruthy();
      expect(within(band).getByTestId('class-row-book-a')).toBeTruthy();
      expect(screen.queryByTestId(/^class-row-booked-/)).toBeNull();
      expect(screen.getAllByTestId('class-row-a')).toHaveLength(1);
    });

    it('falls back when the bookings read fails', async () => {
      mockBookingsFail = true;
      await render(<HomeScreen />);
      const band = await screen.findByTestId('next-class-band');
      expect(within(band).getByTestId('class-row-book-a')).toBeTruthy();
      expect(screen.queryByTestId(/^class-row-booked-/)).toBeNull();
      expect(screen.getAllByTestId('class-row-a')).toHaveLength(1);
    });

    it('does not read bookings when signed out', async () => {
      mockSession = { status: 'signed-out' };
      mockBookings = [booking('k1', 'b')];
      await render(<HomeScreen />);
      const band = screen.getByTestId('next-class-band');
      expect(within(band).getByTestId('class-row-book-a')).toBeTruthy();
      expect(screen.queryByTestId(/^class-row-booked-/)).toBeNull();
    });
  });
});
