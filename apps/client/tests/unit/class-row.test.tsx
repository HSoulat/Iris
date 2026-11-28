import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { Platform } from 'react-native';

let mockWide = true;
let mockWidth = 1280;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 800, scale: 1, fontScale: 1 }),
}));
jest.mock('../../src/ui/page-header', () => ({ useIsWide: () => mockWide }));
import type { ClassSession } from '@iris/api-client';

// Feature 010 T022 (FR-008 to FR-012): one schedule row per class.
const mockPush = jest.fn();
jest.mock('expo-router', () => {
  const { cloneElement } = jest.requireActual<typeof import('react')>('react');
  return {
    Link: ({
      children,
      href,
    }: {
      children: React.ReactElement<Record<string, unknown>>;
      href: { pathname: string; params: { classId: string } };
    }) =>
      cloneElement(children, {
        href: href.pathname.replace('[classId]', href.params.classId),
        onPress: () => mockPush(),
      }),
  };
});
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));

let mockUserId: string | null = null;
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () =>
    mockUserId === null
      ? { status: 'signed-out' }
      : { status: 'signed-in', user: { id: mockUserId, roles: ['student', 'professor'] } },
}));

jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => undefined }));

import { ClassRow } from '../../src/features/public-catalog/class-row';
import { initI18n } from '../../src/i18n';

const original = Platform.OS;
beforeAll(async () => {
  await initI18n('en');
});
afterEach(() => {
  mockUserId = null;
  mockWide = true;
  mockWidth = 1280;
  Platform.OS = original;
});

function klass(over: Partial<ClassSession> = {}): ClassSession {
  return {
    id: 'c1',
    title: { fr: 'Vinyasa', en: 'Vinyasa' },
    description: { fr: 'Flow lent', en: 'Slow flow' },
    startsAt: '2024-10-16T06:00:00Z',
    endsAt: '2024-10-16T07:00:00Z',
    timezone: 'Europe/Paris',
    teacherId: 't',
    teacherName: 'Ana',
    level: { id: 'l', name: { fr: 'Débutant', en: 'Beginner' } },
    capacity: 12,
    bookedCount: 4,
    availableCount: 8,
    status: 'scheduled',
    ...over,
  } as unknown as ClassSession;
}

const NO_PHOTOS = new Map();

function texts(): string[] {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === 'string') out.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') walk((node as { children?: unknown }).children);
  };
  walk(screen.toJSON());
  return out;
}

describe('ClassRow detail link (T097)', () => {
  it('links the time and details to the class page, named by title and start time', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    const link = screen.getByTestId('class-row-link-c1');
    expect(link.props.href).toBe('/classes/c1');
    expect(link.props.accessibilityLabel).toMatch(/^Vinyasa, .*\d/);
    expect(screen.getByRole('link', { name: link.props.accessibilityLabel })).toBeTruthy();
  });

  it('keeps Book outside the link: pressing it books and does not navigate', async () => {
    mockPush.mockClear();
    const onBook = jest.fn();
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={onBook} />);
    fireEvent.press(screen.getByTestId('class-row-book-c1'));
    expect(onBook).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('keeps the link on a cancelled class', async () => {
    await render(
      <ClassRow item={klass({ status: 'cancelled' })} photos={NO_PHOTOS} onBook={jest.fn()} />,
    );
    expect(screen.getByTestId('class-row-link-c1').props.href).toBe('/classes/c1');
  });
});

describe('ClassRow', () => {
  it('shows time, title, description, then the metadata line, with the row test ID', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.getByTestId('class-row-c1')).toBeTruthy();
    const all = texts().join('|');
    const at = (s: string) => all.indexOf(s);
    expect(at('Vinyasa')).toBeGreaterThan(at('8:00') >= 0 ? at('8:00') : at('08:00'));
    expect(at('Slow flow')).toBeGreaterThan(at('Vinyasa'));
    expect(at('Beginner')).toBeGreaterThan(at('Slow flow'));
    expect(at('Ana')).toBeGreaterThan(at('Beginner'));
    expect(at('8 spots left')).toBeGreaterThan(at('Ana'));
    expect(screen.getByRole('heading', { name: 'Vinyasa' })).toBeTruthy();
  });

  it('shows the location under the duration, clamped to two lines', async () => {
    await render(
      <ClassRow item={klass({ location: 'Jardin' })} photos={NO_PHOTOS} onBook={jest.fn()} />,
    );
    const node = screen.getByTestId('class-row-location-c1');
    expect(texts()).toContain('Jardin');
    expect(node.props.numberOfLines).toBe(2);
  });

  it.each([null, undefined, '', '  '])('hides the location when it is %p', async (location) => {
    await render(
      <ClassRow
        item={klass({ location: location as string | null })}
        photos={NO_PHOTOS}
        onBook={jest.fn()}
      />,
    );
    expect(screen.queryByTestId('class-row-location-c1')).toBeNull();
  });

  it('clamps the description to two lines', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.getByTestId('class-row-description-c1').props.numberOfLines).toBe(2);
  });

  it('clamps the description to one line on a phone and keeps the Book target', async () => {
    mockWide = false;
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.getByTestId('class-row-description-c1').props.numberOfLines).toBe(1);
    const style = [screen.getByTestId('class-row-book-c1').props.style].flat(2);
    expect(Object.assign({}, ...style)).toMatchObject({ minWidth: 44, minHeight: 44 });
  });

  it('compact: joins level and teacher with "·", without the availability', async () => {
    mockWide = false;
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.getByTestId('class-row-meta-c1')).toHaveTextContent(/Ana · Beginner$/);
  });

  it('wide: shows the teacher in a column of their own, not in the meta line (T138)', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    const column = screen.getByTestId('class-row-teacher-c1');
    expect(within(column).getByText('Teacher')).toBeTruthy();
    expect(within(column).getByText('Ana')).toBeTruthy();
    expect(screen.getByTestId('class-row-link-c1')).toContainElement(column);
    expect(screen.getByTestId('class-row-book-c1').parent).not.toBe(column);
    const meta = screen.getByTestId('class-row-meta-c1');
    expect(meta).not.toHaveTextContent(/Ana/);
    expect(meta).toHaveTextContent(/Beginner$/);
  });

  it('wide: omits the teacher column without a teacher (T138)', async () => {
    await render(
      <ClassRow item={klass({ teacherName: '' })} photos={NO_PHOTOS} onBook={jest.fn()} />,
    );
    expect(screen.queryByTestId('class-row-teacher-c1')).toBeNull();
  });

  it('compact: keeps the teacher in the meta line, no teacher column (T138)', async () => {
    mockWide = false;
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.queryByTestId('class-row-teacher-c1')).toBeNull();
    expect(screen.getByTestId('class-row-meta-c1')).toHaveTextContent(/Ana · Beginner$/);
  });

  it('puts the availability right above the Book button, outside the meta line', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    const availability = screen.getByTestId('class-row-availability-c1');
    const book = screen.getByTestId('class-row-book-c1');
    expect(availability.parent === book.parent).toBe(true);
    const siblings = availability.parent!.children;
    expect(siblings.indexOf(availability)).toBe(siblings.indexOf(book) - 1);
    expect(screen.getByTestId('class-row-meta-c1')).not.toHaveTextContent(/spots/);
  });

  it('compact: puts the teacher avatar in the meta line before the name (T138)', async () => {
    mockWide = false;
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    const meta = screen.getByTestId('class-row-meta-c1');
    const avatar = screen.getByTestId('class-row-avatar-c1', { hidden: true });
    expect(avatar.parent === meta).toBe(true);
    expect(meta.children.indexOf(avatar)).toBe(0);
    expect(avatar.props.importantForAccessibility).toBe('no');
    const left = screen.getByTestId('class-row-time-c1').parent!.parent!;
    expect(left.children.length).toBe(1);
  });

  it('leaves no stray "·" or empty meta line without a level or description', async () => {
    await render(
      <ClassRow
        item={klass({ level: null, description: undefined })}
        photos={NO_PHOTOS}
        onBook={jest.fn()}
      />,
    );
    expect(screen.queryByTestId('class-row-description-c1')).toBeNull();
    expect(screen.queryByTestId('class-row-meta-c1')).toBeNull();
  });

  it('says "Only N spots left" when nearly full, in the accent colour', async () => {
    await render(
      <ClassRow
        item={klass({ capacity: 12, availableCount: 2 })}
        photos={NO_PHOTOS}
        onBook={jest.fn()}
      />,
    );
    const node = screen.getByTestId('class-row-availability-c1');
    expect(node).toHaveTextContent('Only 2 spots left');
    expect(within(node).getByText('Only 2 spots left').props.className).toContain('text-accent');
    expect(node.props.className).toContain('border-accent');
  });

  it('says "Full" and offers the waitlist when full', async () => {
    await render(
      <ClassRow item={klass({ availableCount: 0 })} photos={NO_PHOTOS} onBook={jest.fn()} />,
    );
    expect(screen.getByTestId('class-row-availability-c1')).toHaveTextContent('Full');
    const button = screen.getByTestId('class-row-book-c1');
    expect(button.props.accessibilityLabel).toMatch(/^Join waitlist for Vinyasa, .+ at /);
    expect(screen.getByText('Join waitlist')).toBeTruthy();
  });

  it('books a class with spots left, with a 44 point target', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    const button = screen.getByTestId('class-row-book-c1');
    expect(button.props.accessibilityLabel).toMatch(/^Book Vinyasa, .+ at /);
    expect(screen.getByText('Book')).toBeTruthy();
    const style = Object.assign({}, ...[button.props.style].flat(3).filter(Boolean));
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
    expect(style.minWidth).toBeGreaterThanOrEqual(44);
  });

  it('opens the booking pop-up with the class instead of navigating', async () => {
    const onBook = jest.fn();
    const session = klass();
    await render(<ClassRow item={session} photos={NO_PHOTOS} onBook={onBook} />);
    await fireEvent.press(screen.getByTestId('class-row-book-c1'));
    expect(onBook).toHaveBeenCalledWith(session);
  });

  it('shows "Cancelled" and no booking button for a cancelled class', async () => {
    await render(
      <ClassRow item={klass({ status: 'cancelled' })} photos={NO_PHOTOS} onBook={jest.fn()} />,
    );
    expect(screen.getByText('Cancelled')).toBeTruthy();
    expect(screen.queryByTestId('class-row-book-c1')).toBeNull();
  });

  it('mutes a past class, drops the booking action and availability, keeps the link (T123)', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} past />);
    expect(screen.getByTestId('class-row-c1').props.className).toContain('opacity-60');
    expect(screen.queryByTestId('class-row-book-c1')).toBeNull();
    expect(screen.queryByTestId('class-row-availability-c1')).toBeNull();
    expect(screen.getByTestId('class-row-link-c1').props.href).toBe('/classes/c1');
  });

  it('gives the row link and the Book button the shared focus ring (T164)', async () => {
    const select = jest
      .spyOn(Platform, 'select')
      .mockImplementation(((spec: Record<string, unknown>) => spec.web) as typeof Platform.select);
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    for (const id of ['class-row-link-c1', 'class-row-book-c1']) {
      expect(String(screen.getByTestId(id).props.className).split(/\s+/)).toEqual(
        expect.arrayContaining([
          'focus-visible:outline-2',
          'focus-visible:outline-offset-2',
          'focus-visible:outline-ring',
        ]),
      );
    }
    select.mockRestore();
  });

  it('uses tabular figures on the time', async () => {
    Platform.OS = 'web';
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.getByTestId('class-row-time-c1').props.className).toContain('tabular-nums');
  });

  it('sets the time in Source Sans semibold, not the display face (T152)', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    const c = String(screen.getByTestId('class-row-time-c1').props.className).split(/\s+/);
    expect(c).toContain('font-sans-semibold');
    expect(c).not.toContain('font-display');
  });
});

describe('ClassRow radius and title scale (T169)', () => {
  const cls = (id: string) => String(screen.getByTestId(id).props.className).split(/\s+/);

  it.each([
    ['phone', false, 390],
    ['tablet', false, 700],
    ['desktop', true, 1200],
  ])('uses the card radius and the button radius on %s', async (_n, wide, width) => {
    mockWide = wide;
    mockWidth = width;
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(cls('class-row-c1')).toContain('rounded-card');
    expect(cls('class-row-c1')).not.toContain('rounded-2xl');
    expect(cls('class-row-book-c1')).toContain('rounded-md');
    expect(cls('class-row-book-c1')).not.toContain('rounded-card');
  });

  it('sets the title larger than the time on a phone', async () => {
    mockWide = false;
    mockWidth = 390;
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    const title = screen.getByText('Vinyasa');
    expect(String(title.props.className).split(/\s+/)).toContain('text-xl');
  });
});

describe('ClassRow own class (T106)', () => {
  it('shows "You teach this class" and no Book action for the class the user teaches', async () => {
    mockUserId = 't';
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.queryByTestId('class-row-book-c1')).toBeNull();
    expect(screen.getByTestId('class-row-teaching-c1')).toBeTruthy();
    expect(texts()).toContain('You teach this class');
  });

  it("keeps Book for another teacher's class and for a signed-out visitor", async () => {
    mockUserId = 'someone-else';
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.getByTestId('class-row-book-c1')).toBeTruthy();
    expect(screen.queryByTestId('class-row-teaching-c1')).toBeNull();
  });
});

describe('ClassRow stacked phone layout (T158)', () => {
  const cls = (id: string) => String(screen.getByTestId(id).props.className).split(/\s+/);

  it('below 640 px: time and title, then teacher and level, then a two-line description', async () => {
    mockWide = false;
    mockWidth = 390;
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(cls('class-row-c1')).toContain('flex-col');
    expect(cls('class-row-link-c1')).toContain('flex-col');
    expect(screen.getByTestId('class-row-description-c1').props.numberOfLines).toBe(2);
    expect(screen.getByTestId('class-row-meta-c1')).toHaveTextContent(/Ana · Beginner$/);
    const all = texts();
    const at = (s: string) => all.findIndex((x) => x.includes(s));
    expect(at('Vinyasa')).toBeLessThan(at('Ana'));
    expect(at('Ana')).toBeLessThan(at('Slow flow'));
    const style = [screen.getByTestId('class-row-book-c1').props.style].flat(2);
    expect(Object.assign({}, ...style)).toMatchObject({ minWidth: 44, minHeight: 44 });
  });

  it('keeps the past variant without a booking action', async () => {
    mockWide = false;
    mockWidth = 390;
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} past />);
    expect(screen.queryByTestId('class-row-book-c1')).toBeNull();
    expect(cls('class-row-c1')).toContain('opacity-60');
  });

  it('from 640 px the compact row stays on one line', async () => {
    mockWide = false;
    mockWidth = 700;
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(cls('class-row-c1')).toContain('flex-row');
    expect(screen.getByTestId('class-row-description-c1').props.numberOfLines).toBe(1);
  });

  it('wide layout is unchanged', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(cls('class-row-c1')).toContain('flex-row');
    expect(cls('class-row-c1')).toContain('gap-6');
    expect(screen.getByTestId('class-row-description-c1').props.numberOfLines).toBe(2);
  });
});

describe('ClassRow names carry the date (T165)', () => {
  const NOW = Date.parse('2024-10-16T10:00:00Z');
  const FAKE_ALL_BUT_TIMERS = [
    'nextTick',
    'setImmediate',
    'setTimeout',
    'setInterval',
    'clearTimeout',
    'clearInterval',
    'clearImmediate',
    'queueMicrotask',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'requestIdleCallback',
    'cancelIdleCallback',
    'performance',
    'hrtime',
  ] as const;
  beforeAll(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: [...FAKE_ALL_BUT_TIMERS] });
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('says "today" for a class later today', async () => {
    await render(<ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.getByTestId('class-row-link-c1').props.accessibilityLabel).toMatch(
      /^Vinyasa, today, /,
    );
    expect(screen.getByTestId('class-row-book-c1').props.accessibilityLabel).toMatch(
      /^Book Vinyasa, today at /,
    );
  });

  it('says "tomorrow" for a class the next day', async () => {
    const item = klass({ startsAt: '2024-10-17T06:00:00Z', endsAt: '2024-10-17T07:00:00Z' });
    await render(<ClassRow item={item} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.getByTestId('class-row-book-c1').props.accessibilityLabel).toMatch(
      /^Book Vinyasa, tomorrow at /,
    );
  });

  it('uses the weekday and date in the class time zone otherwise', async () => {
    const item = klass({ startsAt: '2024-10-24T06:00:00Z', endsAt: '2024-10-24T07:00:00Z' });
    await render(<ClassRow item={item} photos={NO_PHOTOS} onBook={jest.fn()} />);
    expect(screen.getByTestId('class-row-link-c1').props.accessibilityLabel).toMatch(
      /^Vinyasa, \S+ 24 \S+, /,
    );
    expect(screen.getByTestId('class-row-book-c1').props.accessibilityLabel).toMatch(
      /^Book Vinyasa, \S+ 24 \S+ at /,
    );
  });
});
