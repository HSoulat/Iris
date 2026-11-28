import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

let mockWide = true;
let mockWidth = 1280;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => {
    // A real hook, like the genuine useWindowDimensions, so a changing hook count is detected.
    jest.requireActual<typeof import('react')>('react').useState(0);
    return { width: mockWidth, height: 800, scale: 1, fontScale: 1 };
  },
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

beforeAll(async () => {
  await initI18n('en');
});
afterEach(() => {
  mockUserId = null;
  mockWide = true;
  mockWidth = 1280;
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

// Feature 015 T007: crossing the 1024 px layout breakpoint flipped `compact`, which changed the
// number of hooks ClassRow calls and blanked the page.
describe('ClassRow across a resize', () => {
  it('keeps rendering when the layout goes wide -> narrow -> wide', async () => {
    const row = () => <ClassRow item={klass()} photos={NO_PHOTOS} onBook={jest.fn()} />;
    const { rerender } = await render(row());
    expect(screen.getByText('Vinyasa')).toBeTruthy();

    mockWide = false;
    mockWidth = 800;
    await rerender(row());
    expect(screen.getByText('Vinyasa')).toBeTruthy();

    mockWide = true;
    mockWidth = 1280;
    await rerender(row());
    expect(screen.getByText('Vinyasa')).toBeTruthy();
  });
});
