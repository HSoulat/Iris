import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react-native';

// Feature 010 US1 (T020, closes T016's live-region line): the schedule screen with its 7-day
// strip. The week fetch, the router and the studio are in-memory fakes.
const mockSetParams = jest.fn();
let mockParams: Record<string, string> = {};
let mockItems: unknown[] = [];
let mockCalls = 0;
let mockWeekDeps: unknown[][] = [];
let mockTeachers: unknown[] = [];
const mockPush = jest.fn();
const mockReload = jest.fn();
let mockSession: { status: string } = { status: 'signed-in' };

jest.mock('expo-router', () => ({
  router: { setParams: (p: unknown) => mockSetParams(p), push: (h: unknown) => mockPush(h) },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));
// Each render asks for the week first, then for the filter options.
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (_load: unknown, deps: unknown[]) => {
    mockCalls += 1;
    if (mockCalls % 2 === 1) mockWeekDeps.push(deps);
    return mockCalls % 2 === 1
      ? { status: 'success', data: mockItems, reload: mockReload }
      : {
          status: 'success',
          data: { levels: [], teachers: mockTeachers },
          reload: () => undefined,
        };
  },
}));
jest.mock('../../src/features/auth/current-user', () => ({ useSession: () => mockSession }));
jest.mock('../../src/features/booking-flow/booking-dialog', () => {
  const { Text, Pressable } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    BookingDialog: ({
      classId,
      bookingId,
      returnPath,
      onClose,
    }: {
      classId: string;
      bookingId?: string;
      returnPath: (id: string) => string;
      onClose: (r: { booked: boolean }) => void;
    }) => (
      <>
        <Text testID="booking-dialog">{`dialog-${classId}-${bookingId ?? 'none'}`}</Text>
        <Text testID="dialog-return">{returnPath('b9')}</Text>
        <Pressable testID="dialog-close" onPress={() => onClose({ booked: false })} />
        <Pressable testID="dialog-booked" onPress={() => onClose({ booked: true })} />
      </>
    ),
  };
});
jest.mock('../../src/features/public-catalog/schedule-filters', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ScheduleFilters: ({
      levels,
      teachers,
    }: {
      levels: { id: string }[];
      teachers: [string, string][];
    }) => (
      <Text testID="schedule-filters">{`levels:${levels.length} teachers:${teachers
        .map(([id, name]) => `${id}=${name}`)
        .join(',')}`}</Text>
    ),
  };
});
let mockWide = true;
jest.mock('../../src/ui/page-header', () => ({
  ...jest.requireActual<typeof import('../../src/ui/page-header')>('../../src/ui/page-header'),
  useIsWide: () => mockWide,
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('../../src/features/public-catalog/class-card', () => ({ timeOfDay: () => 'morning' }));
jest.mock('../../src/features/public-catalog/class-row', () => {
  const { Text, Pressable } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ClassRow: ({
      item,
      photos,
      onBook,
      past,
    }: {
      item: { id: string; teacherId: string };
      photos: ReadonlyMap<string, { id: string } | null>;
      onBook: (item: unknown) => void;
      past?: boolean;
    }) => (
      <>
        <Text>{`row-${item.id}:${photos.get(item.teacherId)?.id ?? 'none'}`}</Text>
        {past ? (
          <Text testID={`past-${item.id}`}>past</Text>
        ) : (
          <Pressable testID={`book-${item.id}`} onPress={() => onBook(item)} />
        )}
      </>
    ),
  };
});

import ScheduleScreen from '../../app/(public)/schedule/index';
import { safeReturnTo } from '../../src/features/auth/return-to';
import { initI18n } from '../../src/i18n';

// Wednesday 2024-10-16 noon Paris: the week starts on Monday 2024-10-14.
const NOW = new Date('2024-10-16T10:00:00Z');

function klass(id: string, startsAt: string) {
  return { id, startsAt, teacherId: 't', teacherName: 'T', level: null };
}

beforeEach(async () => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  await initI18n('en');
  mockSetParams.mockReset();
  mockPush.mockClear();
  mockReload.mockClear();
  mockSession = { status: 'signed-in' };
  mockWide = true;
  mockParams = {};
  mockCalls = 0;
  mockWeekDeps = [];
  mockTeachers = [];
  mockItems = [
    klass('today-1', '2024-10-16T11:00:00Z'),
    klass('today-2', '2024-10-16T16:00:00Z'),
    klass('friday', '2024-10-18T06:00:00Z'),
  ];
});

describe('ScheduleScreen day strip', () => {
  it('builds the page from bands with a public-variant header and no PublicContent', async () => {
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('page-header-rule')).toBeTruthy();
    expect(screen.queryByTestId('public-content')).toBeNull();
  });

  it('selects today by default and lists only its classes with a live count', async () => {
    await render(<ScheduleScreen />);
    expect(screen.getByText('row-today-1:none')).toBeTruthy();
    expect(screen.getByText('row-today-2:none')).toBeTruthy();
    expect(screen.queryByText('row-friday:none')).toBeNull();
    const status = screen.getByTestId('schedule-day-status');
    expect(status.props['aria-live']).toBe('polite');
    expect(status.props.children).toMatch(/^2 classes on .*16/);
    expect(screen.getByTestId('day-strip-2024-10-16').props['aria-pressed']).toBe(true);
  });

  it('opens on the next day with classes when no day is given and today has none (T149)', async () => {
    mockItems = [klass('friday', '2024-10-18T06:00:00Z')];
    await render(<ScheduleScreen />);
    expect(mockSetParams).toHaveBeenCalledWith({ day: '2024-10-18' });
    expect(screen.getByText('row-friday:none')).toBeTruthy();
    expect(screen.queryByText('No classes on this day.')).toBeNull();
  });

  it('keeps today when it has upcoming classes and no day is given (T149)', async () => {
    await render(<ScheduleScreen />);
    expect(mockSetParams).not.toHaveBeenCalled();
  });

  it('keeps an explicit empty day from the address (T149)', async () => {
    mockParams = { day: '2024-10-17' };
    await render(<ScheduleScreen />);
    expect(mockSetParams).not.toHaveBeenCalled();
  });

  it('hands each row the teacher photo from the loaded profiles', async () => {
    mockTeachers = [{ teacherId: 't', displayName: 'T', photo: { id: 'photo-1' } }];
    await render(<ScheduleScreen />);
    expect(screen.getByText('row-today-1:photo-1')).toBeTruthy();
  });

  it('honours a valid day, falls back to the default for an invalid one', async () => {
    mockParams = { day: '2024-10-18' };
    const first = await render(<ScheduleScreen />);
    expect(screen.getByText('row-friday:none')).toBeTruthy();
    expect(screen.getByTestId('schedule-day-status').props.children).toMatch(/^1 class on /);
    await first.unmount();
    mockParams = { day: '2024-11-30' };
    await render(<ScheduleScreen />);
    expect(screen.getByText('row-today-1:none')).toBeTruthy();
  });

  it('writes the day to the URL when a strip day is pressed', async () => {
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('day-strip-2024-10-18'));
    expect(mockSetParams).toHaveBeenCalledWith({ day: '2024-10-18' });
  });

  it('keeps the weekday when the week changes and clears both on "this week"', async () => {
    mockParams = { week: '2024-10-14', day: '2024-10-17' };
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('schedule-week-next'));
    expect(mockSetParams).toHaveBeenLastCalledWith({ week: '2024-10-21', day: '2024-10-24' });
    await fireEvent.press(screen.getByTestId('schedule-week-prev'));
    expect(mockSetParams).toHaveBeenLastCalledWith({ week: '2024-10-07', day: '2024-10-10' });
  });

  it('resets week and day with "this week"', async () => {
    mockParams = { week: '2024-10-21', day: '2024-10-24' };
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('schedule-week-current'));
    expect(mockSetParams).toHaveBeenCalledWith({ week: '', day: '' });
  });

  it('offers the next day with classes on an empty day', async () => {
    mockParams = { day: '2024-10-17' };
    await render(<ScheduleScreen />);
    expect(screen.getByText('No classes on this day.')).toBeTruthy();
    expect(screen.getByTestId('schedule-day-status').props.children).toMatch(/^0 classes on /);
    await fireEvent.press(screen.getByText('Next day with classes'));
    expect(mockSetParams).toHaveBeenCalledWith({ day: '2024-10-18' });
  });

  it('offers the next week when no later day of the week has classes', async () => {
    mockParams = { day: '2024-10-19' };
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getAllByText('Next week').at(-1)!);
    expect(mockSetParams).toHaveBeenLastCalledWith({ week: '2024-10-21', day: '2024-10-26' });
  });
});

describe('ScheduleScreen headings (T152)', () => {
  it('has an h2 before the empty-day state, which is an h3', async () => {
    mockItems = [];
    await render(<ScheduleScreen />);
    const found = screen.getAllByRole('heading').map((n) => Number(n.props['aria-level']));
    expect(found[0]).toBe(1);
    expect(found).toContain(2);
    expect(found).not.toContain(4);
    expect(found.indexOf(2)).toBeLessThan(found.indexOf(3));
  });

  it('keeps the class titles (h3) under an h2', async () => {
    mockItems = [klass('a', '2024-10-16T06:00:00Z')];
    await render(<ScheduleScreen />);
    const found = screen.getAllByRole('heading').map((n) => Number(n.props['aria-level']));
    expect(found.indexOf(2)).toBeGreaterThan(-1);
    expect(found.indexOf(2)).toBeLessThan(found.indexOf(3));
  });
});

describe('ScheduleScreen filters', () => {
  it('renders ScheduleFilters with the level options and the sorted teachers', async () => {
    mockItems = [
      { ...klass('a', '2024-10-16T06:00:00Z'), teacherId: 'tb', teacherName: 'Bruno' },
      { ...klass('b', '2024-10-16T07:00:00Z'), teacherId: 'ta', teacherName: 'Ada' },
    ];
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('schedule-filters')).toHaveTextContent(
      'levels:0 teachers:ta=Ada,tb=Bruno',
    );
  });

  it('filters the day by the teacher and level in the URL', async () => {
    mockItems = [
      { ...klass('a', '2024-10-16T11:00:00Z'), teacherId: 'tb', level: { id: 'l1' } },
      { ...klass('b', '2024-10-16T12:00:00Z'), teacherId: 'ta', level: { id: 'l1' } },
      { ...klass('c', '2024-10-16T13:00:00Z'), teacherId: 'ta', level: { id: 'l2' } },
    ];
    mockParams = { teacher: 'ta', level: 'l1' };
    await render(<ScheduleScreen />);
    expect(screen.getByText('row-b:none')).toBeTruthy();
    expect(screen.queryByText('row-a:none')).toBeNull();
    expect(screen.queryByText('row-c:none')).toBeNull();
  });

  it('offers Clear on a day with no match and clears only the three filters', async () => {
    mockParams = { teacher: 'nobody', day: '2024-10-16' };
    await render(<ScheduleScreen />);
    expect(screen.getByText('No class matches these filters this week.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Clear filters'));
    expect(mockSetParams).toHaveBeenCalledWith({
      teacher: undefined,
      level: undefined,
      time: undefined,
    });
  });
});

describe('ScheduleScreen booking pop-up', () => {
  it('opens no dialog without a book parameter', async () => {
    await render(<ScheduleScreen />);
    expect(screen.queryByTestId('booking-dialog')).toBeNull();
  });

  it('opens the dialog for the class in the book parameter, with the booking id on return', async () => {
    mockParams = { week: '2024-10-14', day: '2024-10-16', book: 'today-1', booking: 'b5' };
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('booking-dialog')).toHaveTextContent('dialog-today-1-b5');
  });

  it('builds the payment return path on the schedule, keeping week, day and filters', async () => {
    mockParams = { week: '2024-10-14', day: '2024-10-16', time: 'morning', book: 'today-1' };
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('dialog-return')).toHaveTextContent(
      '/schedule?week=2024-10-14&day=2024-10-16&time=morning&book=today-1&booking=b9',
    );
  });

  it('writes book to the URL when a row asks to book', async () => {
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('book-today-2'));
    expect(mockSetParams).toHaveBeenCalledWith({ book: 'today-2', booking: '' });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('clears book and booking on close without reloading when nothing was booked', async () => {
    mockParams = { book: 'today-1', booking: 'b5' };
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('dialog-close'));
    expect(mockSetParams).toHaveBeenCalledWith({ book: '', booking: '' });
    expect(mockReload).not.toHaveBeenCalled();
  });

  it('reloads the week after a booking so availability is current (FR-033)', async () => {
    mockParams = { book: 'today-1' };
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('dialog-booked'));
    expect(mockSetParams).toHaveBeenCalledWith({ book: '', booking: '' });
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('sends a signed-out visitor to sign in and back to the same view with the pop-up (FR-034)', async () => {
    mockSession = { status: 'signed-out' };
    mockParams = { week: '2024-10-14', day: '2024-10-16', teacher: 't' };
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('book-today-2'));
    const returnTo = '/schedule?week=2024-10-14&day=2024-10-16&teacher=t&book=today-2';
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/sign-in', params: { returnTo } });
    expect(safeReturnTo(returnTo)).toBe(returnTo);
    expect(mockSetParams).not.toHaveBeenCalled();
  });

  it('does not open the dialog for a signed-out visitor', async () => {
    mockSession = { status: 'signed-out' };
    mockParams = { book: 'today-1' };
    await render(<ScheduleScreen />);
    expect(screen.queryByTestId('booking-dialog')).toBeNull();
  });
});

describe('ScheduleScreen week navigation on a phone (SC-001)', () => {
  beforeEach(() => {
    mockWide = false;
  });

  it('puts the week buttons in the page title row, with accessible names', async () => {
    mockParams = { week: '2024-10-21', day: '2024-10-24' };
    await render(<ScheduleScreen />);
    const row = screen.getByTestId('page-header-row');
    for (const [id, name] of [
      ['schedule-week-prev', 'Previous week'],
      ['schedule-week-next', 'Next week'],
      ['schedule-week-current', 'This week'],
    ] as const) {
      const button = screen.getByTestId(id);
      expect(within(row).getByTestId(id)).toBe(button);
      expect(button.props.accessibilityLabel ?? button.props['aria-label']).toBe(name);
    }
  });

  it('still changes the week from there', async () => {
    mockParams = { week: '2024-10-14', day: '2024-10-17' };
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('schedule-week-next'));
    expect(mockSetParams).toHaveBeenLastCalledWith({ week: '2024-10-21', day: '2024-10-24' });
  });

  it('keeps the week buttons below the title on desktop', async () => {
    mockWide = true;
    await render(<ScheduleScreen />);
    expect(
      within(screen.getByTestId('page-header-row')).queryByTestId('schedule-week-prev'),
    ).toBeNull();
    expect(screen.getByTestId('schedule-week-prev')).toBeTruthy();
  });
});

// T141: after previous/next week, an empty weekday gives way to a day with classes.
describe('ScheduleScreen landing on a day with classes after a week change', () => {
  const nextWeek = [klass('tue', '2024-10-22T08:00:00Z'), klass('sat', '2024-10-26T08:00:00Z')];

  async function goNext(day: string) {
    mockParams = { week: '2024-10-14', day };
    const view = await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('schedule-week-next'));
    mockSetParams.mockClear();
    // Like the router: a written day shows up in the next render's parameters.
    mockSetParams.mockImplementation((p) => Object.assign(mockParams, p));
    return view;
  }

  it('selects the next day with classes, without showing the empty day', async () => {
    const view = await goNext('2024-10-24');
    mockItems = nextWeek;
    mockParams = { week: '2024-10-21', day: '2024-10-24' };
    await view.rerender(<ScheduleScreen />);
    expect(screen.queryByText('No classes on this day.')).toBeNull();
    expect(screen.getByText('row-sat:none')).toBeTruthy();
    expect(mockSetParams).toHaveBeenCalledWith({ day: '2024-10-26' });
  });

  it('selects the earliest day with classes when none follows', async () => {
    const view = await goNext('2024-10-27');
    mockItems = nextWeek;
    mockParams = { week: '2024-10-21', day: '2024-10-27' };
    await view.rerender(<ScheduleScreen />);
    expect(screen.getByText('row-tue:none')).toBeTruthy();
    expect(mockSetParams).toHaveBeenCalledWith({ day: '2024-10-22' });
  });

  it('leaves the URL alone when the weekday has classes', async () => {
    const view = await goNext('2024-10-22');
    mockItems = nextWeek;
    mockParams = { week: '2024-10-21', day: '2024-10-22' };
    await view.rerender(<ScheduleScreen />);
    expect(screen.getByText('row-tue:none')).toBeTruthy();
    expect(mockSetParams).not.toHaveBeenCalled();
  });

  it('keeps the weekday and the empty state for a week without classes', async () => {
    const view = await goNext('2024-10-24');
    mockItems = [];
    mockParams = { week: '2024-10-21', day: '2024-10-24' };
    await view.rerender(<ScheduleScreen />);
    expect(screen.getByText('No classes this week.')).toBeTruthy();
    expect(mockSetParams).not.toHaveBeenCalled();
  });

  it('does not move an explicit empty day picked later or opened from the address', async () => {
    mockParams = { week: '2024-10-21', day: '2024-10-24' };
    mockItems = nextWeek;
    await render(<ScheduleScreen />);
    expect(screen.getByText('No classes on this day.')).toBeTruthy();
    expect(mockSetParams).not.toHaveBeenCalled();
  });

  it('does not move an empty day picked in the strip after landing', async () => {
    const view = await goNext('2024-10-22');
    mockItems = nextWeek;
    mockParams = { week: '2024-10-21', day: '2024-10-22' };
    await view.rerender(<ScheduleScreen />);
    mockParams = { week: '2024-10-21', day: '2024-10-24' };
    await view.rerender(<ScheduleScreen />);
    expect(screen.getByText('No classes on this day.')).toBeTruthy();
    expect(mockSetParams).not.toHaveBeenCalled();
  });
});

// T132: the week loader reads the week, so a week change must change the hook's dependencies.
describe('ScheduleScreen week loading', () => {
  const same = (a: unknown[], b: unknown[]) =>
    a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

  it('refetches when the week parameter changes, and not on an unrelated re-render', async () => {
    mockParams = { week: '2024-10-14' };
    const view = await render(<ScheduleScreen />);
    await view.rerender(<ScheduleScreen />);
    expect(same(mockWeekDeps[0]!, mockWeekDeps[1]!)).toBe(true);
    mockParams = { week: '2024-10-21' };
    await view.rerender(<ScheduleScreen />);
    expect(same(mockWeekDeps[1]!, mockWeekDeps[2]!)).toBe(false);
  });
});

// T123/T133/T135: a class that has started (startsAt <= now) is muted, without Book; today it
// sits behind a toggle, an earlier day lists it directly.
describe('ScheduleScreen previous classes', () => {
  beforeEach(() => {
    mockItems = [
      klass('early', '2024-10-16T06:00:00Z'),
      klass('started', '2024-10-16T10:00:00Z'),
      klass('later', '2024-10-16T16:00:00Z'),
      klass('friday', '2024-10-18T06:00:00Z'),
    ];
  });

  it('hides started classes behind the toggle today, then shows them muted first', async () => {
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('schedule-past-toggle')).toBeTruthy();
    expect(screen.getByText('Previous classes (2)')).toBeTruthy();
    expect(screen.queryByTestId('past-early')).toBeNull();
    expect(screen.getByTestId('book-later')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('schedule-past-toggle'));
    expect(mockSetParams).toHaveBeenCalledWith({ past: '1' });
  });

  it('shows the started classes muted, without Book, before the upcoming ones when past=1', async () => {
    mockParams = { past: '1' };
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('past-early')).toBeTruthy();
    expect(screen.getByTestId('past-started')).toBeTruthy();
    expect(screen.queryByTestId('book-early')).toBeNull();
    expect(screen.getByTestId('book-later')).toBeTruthy();
    expect(screen.getByText('Hide previous classes')).toBeTruthy();
    const rows = screen.getAllByText(/^row-/).map((n) => n.props.children);
    expect(rows).toEqual(['row-early:none', 'row-started:none', 'row-later:none']);
  });

  it('counts only upcoming classes in the status line', async () => {
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('schedule-day-status').props.children).toMatch(/^1 class on /);
  });

  it('keeps past in the sign-in return address', async () => {
    mockParams = { past: '1' };
    mockSession = { status: 'signed-out' };
    await render(<ScheduleScreen />);
    await fireEvent.press(screen.getByTestId('book-later'));
    const target = (mockPush.mock.calls[0]![0] as { params: { returnTo: string } }).params.returnTo;
    expect(decodeURIComponent(target)).toContain('past=1');
  });

  it('shows a day entirely in the past directly, muted, with no toggle', async () => {
    mockParams = { day: '2024-10-14' };
    mockItems = [klass('mon', '2024-10-14T08:00:00Z'), klass('friday', '2024-10-18T06:00:00Z')];
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('past-mon')).toBeTruthy();
    expect(screen.queryByTestId('book-mon')).toBeNull();
    expect(screen.queryByTestId('schedule-past-toggle')).toBeNull();
  });

  it('shows the "none upcoming" empty state today when all are past and hidden', async () => {
    mockParams = { day: '2024-10-16' };
    mockItems = [klass('early', '2024-10-16T06:00:00Z'), klass('friday', '2024-10-18T06:00:00Z')];
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('schedule-past-toggle')).toBeTruthy();
    expect(screen.queryByTestId('past-early')).toBeNull();
    expect(screen.getByText('No more upcoming classes on this day.')).toBeTruthy();
  });

  it('lists the past classes with the "none upcoming" line when all are past and shown', async () => {
    mockParams = { day: '2024-10-16', past: '1' };
    mockItems = [klass('early', '2024-10-16T06:00:00Z'), klass('friday', '2024-10-18T06:00:00Z')];
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('past-early')).toBeTruthy();
    expect(screen.getByText('No more upcoming classes on this day.')).toBeTruthy();
    expect(screen.queryByText('No classes on this day.')).toBeNull();
    expect(screen.getByTestId('schedule-day-status').props.children).toMatch(/^0 classes on /);
  });

  it('keeps the strip marker for a day whose classes are all past', async () => {
    mockItems = [klass('early', '2024-10-16T06:00:00Z')];
    await render(<ScheduleScreen />);
    expect(screen.getByTestId('day-strip-2024-10-16')).toBeTruthy();
  });
});

describe('ScheduleScreen phone spacing (SC-001, T162)', () => {
  // At 375x667 the first class row has to end inside the first screen: the header, controls and
  // list bands use tighter vertical padding and gaps below md, and the desktop values from md.
  it('tightens the vertical padding and gaps of the three bands on a phone', async () => {
    mockWide = false;
    await render(<ScheduleScreen />);
    const header = screen.getByTestId('schedule-band-header').props.className as string;
    const controls = screen.getByTestId('schedule-band-controls');
    const list = screen.getByTestId('schedule-band-list');
    expect(header).toContain('pt-4');
    expect(header).toContain('pb-4');
    expect(header).toContain('md:pt-8');
    expect(controls.props.className).toMatch(/(^|\s)py-3(\s|$)/);
    expect(controls.props.className).toContain('md:py-8');
    expect(list.props.className).toMatch(/(^|\s)pt-3(\s|$)/);
    expect(list.props.className).toContain('md:py-8');
    expect(list.props.className).not.toMatch(/(^|\s)py-6/);
  });
});
