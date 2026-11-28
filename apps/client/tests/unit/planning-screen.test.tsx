import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AdminClass } from '@iris/api-client';

// Feature 004 (US2, T044): the Planning screen (contracts/ui-contract.md "Planning header",
// "Week view", "Agenda list"). The API, router and live updates are in-memory fakes.
const mockListPlanningClasses = jest.fn<(query: unknown) => Promise<unknown>>();
const mockTeacher = {
  listPlanningClasses: mockListPlanningClasses,
  listTeacherAccounts: async () => ({
    items: [{ id: 'prof-1', displayName: 'Claire', email: 'c@iris.test', role: 'professor', status: 'active' }],
  }),
};
jest.mock('../../src/features/teacher/api', () => ({ teacherClient: () => mockTeacher }));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  publicCatalogClient: () => ({ listClassLevels: async () => ({ items: [] }) }),
}));
let mockWidth = 800;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }),
}));
jest.mock('../../src/features/notifications/use-live-updates', () => ({ useLiveUpdates: () => undefined }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), setParams: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ week: '2026-10-19' }),
  Link: ({ children }: { children: unknown }) => children,
}));

import { Planning } from '../../app/(admin)/admin/schedule/index';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const noStorage: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const NOW = new Date('2026-10-14T08:00:00Z');

function klass(id: string, startsAt: string): AdminClass {
  return {
    id,
    title: { fr: `Cours ${id}` },
    teacherId: 'prof-1',
    teacherName: 'Claire',
    startsAt,
    endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
    capacity: 10,
    bookedCount: 3,
    availableCount: 7,
    status: 'scheduled',
    version: 1,
    location: 'Salle 1',
    locationId: 'room',
    seriesId: null,
    seriesPosition: null,
    seriesSize: null,
    seriesCustomized: false,
    teacherActive: true,
  };
}

function atWidth(width: number) {
  mockWidth = width;
}

beforeEach(async () => {
  await initI18n('fr');
  await setLanguage('fr', noStorage);
  mockListPlanningClasses.mockReset();
  mockListPlanningClasses.mockResolvedValue({
    items: [klass('a', '2026-10-20T16:00:00Z')],
    page: { nextCursor: null },
  });
  jest.mocked(AsyncStorage.setItem).mockClear();
});

async function show(isOwner: boolean) {
  await render(<Planning isOwner={isOwner} now={NOW} />);
  await screen.findByText('Cours a');
}

describe('Planning screen', () => {
  it('shows only the agenda list below 1024 px', async () => {
    atWidth(800);
    await show(true);
    expect(screen.getByTestId('agenda-list')).toBeTruthy();
    expect(screen.queryByTestId('week-view')).toBeNull();
    expect(screen.queryByLabelText('Semaine')).toBeNull();
  });

  it('offers Week/List from 1024 px and remembers the choice', async () => {
    atWidth(1280);
    await show(true);
    expect(screen.getByTestId('week-view')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Liste'));
    expect(screen.getByTestId('agenda-list')).toBeTruthy();
    expect(AsyncStorage.setItem).toHaveBeenCalledWith('planning.layout', 'list');
  });

  it('keeps working when the device storage fails', async () => {
    atWidth(1280);
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('blocked'));
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('blocked'));
    await show(true);
    await fireEvent.press(screen.getByLabelText('Liste'));
    expect(screen.getByTestId('agenda-list')).toBeTruthy();
  });

  it('gives the owner the All/My classes switch and the teacher filter', async () => {
    atWidth(1280);
    await show(true);
    expect(screen.getByText('Planning')).toBeTruthy();
    expect(screen.getByLabelText('Tous les cours')).toBeTruthy();
    expect(screen.getByLabelText('Mes cours')).toBeTruthy();
    expect(screen.getByText('Professeur')).toBeTruthy();
    expect(screen.getByText('Niveau')).toBeTruthy();
  });

  it('titles a professor\'s view "Mes cours" with no switch or teacher filter', async () => {
    atWidth(1280);
    await show(false);
    expect(screen.getByText('Mes cours')).toBeTruthy();
    expect(screen.queryByLabelText('Tous les cours')).toBeNull();
    expect(screen.queryByText('Professeur')).toBeNull();
    expect(screen.getByText('Niveau')).toBeTruthy();
    expect(mockListPlanningClasses.mock.calls[0][0]).toMatchObject({ mine: true });
  });

  it('shows the week range and loads that week', async () => {
    atWidth(800);
    await show(true);
    expect(screen.getByTestId('week-range')).toHaveTextContent('19 – 25 oct. 2026');
    expect(mockListPlanningClasses.mock.calls[0][0]).toMatchObject({
      from: '2026-10-18T22:00:00.000Z',
      to: '2026-10-25T23:00:00.000Z',
    });
  });

  it('explains an empty week and offers to schedule a class', async () => {
    atWidth(800);
    mockListPlanningClasses.mockResolvedValue({ items: [], page: { nextCursor: null } });
    await render(<Planning isOwner now={NOW} />);
    expect(await screen.findByText('Aucun cours cette semaine.')).toBeTruthy();
    expect(screen.getAllByLabelText('Programmer un cours').length).toBeGreaterThan(0);
  });

  it('shows a translated error with Réessayer when loading fails', async () => {
    atWidth(800);
    mockListPlanningClasses.mockRejectedValueOnce(new Error('boom'));
    await render(<Planning isOwner now={NOW} />);
    expect(await screen.findByText('Le planning n’a pas pu être chargé.')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Réessayer'));
    expect(await screen.findByText('Cours a')).toBeTruthy();
  });
});
