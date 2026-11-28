import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, screen } from '@testing-library/react-native';
import type { AdminClass } from '@iris/api-client';

// Feature 004 (US3, T059): switching the language updates Planning in place, without
// reloading it, and class titles follow the language with a French fallback.
const mockListPlanningClasses = jest.fn<(query: unknown) => Promise<unknown>>();
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({
    listPlanningClasses: mockListPlanningClasses,
    listTeacherAccounts: async () => ({ items: [] }),
  }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  publicCatalogClient: () => ({ listClassLevels: async () => ({ items: [] }) }),
}));
jest.mock('../../src/features/notifications/use-live-updates', () => ({ useLiveUpdates: () => undefined }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), setParams: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ week: '2026-10-19' }),
  Link: ({ children }: { children: unknown }) => children,
}));

import { Planning } from '../../app/(admin)/admin/schedule/index';
import { i18n, initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const noStorage: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

function klass(id: string, title: AdminClass['title']): AdminClass {
  return {
    id,
    title,
    teacherId: 't',
    teacherName: 'Claire',
    startsAt: '2026-10-20T16:00:00Z',
    endsAt: '2026-10-20T17:00:00Z',
    capacity: 10,
    bookedCount: 2,
    availableCount: 8,
    status: 'cancelled',
    version: 1,
    locationId: null,
    seriesId: null,
    seriesPosition: null,
    seriesSize: null,
    seriesCustomized: false,
    teacherActive: true,
  };
}

beforeEach(async () => {
  await initI18n('fr');
  await setLanguage('fr', noStorage);
  mockListPlanningClasses.mockReset();
  mockListPlanningClasses.mockResolvedValue({
    items: [klass('a', { fr: 'Yoga du soir', en: 'Evening yoga' }), klass('b', { fr: 'Méditation' })],
    page: { nextCursor: null },
  });
});

describe('Planning language switch', () => {
  it('changes every text in place, without refetching', async () => {
    await render(<Planning isOwner now={new Date('2026-10-14T08:00:00Z')} />);
    expect(await screen.findByText('Yoga du soir')).toBeTruthy();
    expect(screen.getByText('mardi 20 octobre')).toBeTruthy();
    expect(screen.getAllByText('Annulé').length).toBe(2);
    expect(screen.getAllByText('18 h 00 – 19 h 00').length).toBe(2);

    await act(async () => {
      await setLanguage('en', noStorage);
    });
    expect(i18n.language).toBe('en');
    expect(screen.getByText('Evening yoga')).toBeTruthy();
    // No English title: the French one is shown.
    expect(screen.getByText('Méditation')).toBeTruthy();
    expect(screen.getByText('Tuesday 20 October')).toBeTruthy();
    expect(screen.getAllByText('Cancelled').length).toBe(2);
    expect(screen.getAllByText('6:00 pm – 7:00 pm').length).toBe(2);
    expect(screen.getByText('Schedule a class')).toBeTruthy();
    expect(screen.queryByText('Programmer un cours')).toBeNull();
    expect(mockListPlanningClasses).toHaveBeenCalledTimes(1);
  });
});
