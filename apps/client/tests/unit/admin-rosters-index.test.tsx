import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen, waitFor } from '@testing-library/react-native';

// Feature 002 (T112): the Rosters section opens on the coming classes, each leading to its roster.
const mockListClasses = jest.fn<(query: Record<string, unknown>) => Promise<unknown>>();
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({
    listPlanningClasses: (query: Record<string, unknown>) => mockListClasses(query),
  }),
}));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Link: ({
      href,
      children,
      accessibilityLabel,
    }: {
      href: string;
      children: string;
      accessibilityLabel?: string;
    }) => (
      <Text accessibilityLabel={accessibilityLabel} accessibilityHint={href}>
        {children}
      </Text>
    ),
  };
});

import RostersIndexScreen from '../../app/(admin)/admin/rosters/index';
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
  mockListClasses.mockReset();
});

describe('Rosters index', () => {
  it('asks for the scheduled classes of the next two weeks, 50 at a time', async () => {
    mockListClasses.mockResolvedValue({ items: [], page: { nextCursor: null } });
    await render(<RostersIndexScreen />);
    await waitFor(() => expect(mockListClasses).toHaveBeenCalled());
    const query = mockListClasses.mock.calls[0][0] as { from: string; to: string };
    expect(mockListClasses).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'scheduled', limit: 50, cursor: undefined }),
    );
    const days = (Date.parse(query.to) - Date.parse(query.from)) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(13.9);
    expect(days).toBeLessThanOrEqual(14.1);
    await waitFor(() => expect(screen.getByText('No classes in the next two weeks.')).toBeTruthy());
  });

  it('gives each class one entry point to its roster and attendance (FR-006)', async () => {
    mockListClasses.mockResolvedValue({
      items: [
        {
          id: 'class-1',
          title: { fr: 'Hatha du matin', en: 'Morning hatha' },
          startsAt: '2026-10-21T07:00:00Z',
          endsAt: '2026-10-21T08:00:00Z',
          capacity: 12,
          bookedCount: 5,
        },
      ],
      page: { nextCursor: null },
    });
    await render(<RostersIndexScreen />);
    await waitFor(() => expect(screen.getByText('Morning hatha')).toBeTruthy());
    expect(screen.getAllByLabelText(/Morning hatha/)).toHaveLength(1);
    expect(screen.getByLabelText('Roster of Morning hatha').props.accessibilityHint).toBe(
      '/admin/rosters/class-1',
    );
    expect(screen.queryByLabelText('Attendance of Morning hatha')).toBeNull();
    expect(screen.queryByText('Attendance')).toBeNull();
    expect(screen.getByText(/5 \/ 12 booked/)).toBeTruthy();
  });
});
