import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PortalHost } from '@rn-primitives/portal';
import type { AdminClass } from '@iris/api-client';

// Feature 004 (US4, T071): duplicating a class, "Répéter chaque semaine", and the series scope
// dialog (contracts/ui-contract.md "Scheduling form" and "Class detail with series"). The
// teacher API, session, studio, and router are in-memory fakes.
const mockPreviewSeries = jest.fn<(input: unknown) => Promise<unknown>>();
const mockCreateSeries = jest.fn<(input: unknown, key: string) => Promise<unknown>>();
let mockClass: AdminClass;
const mockTeacher = {
  previewSeries: mockPreviewSeries,
  createSeries: mockCreateSeries,
  createClass: jest.fn(),
  checkConflicts: async () => ({ items: [{ conflicts: [] }] }),
  getAdminClass: async () => mockClass,
  listLocations: async () => ({ items: [{ id: 'room-1', name: 'Salle 1', status: 'active', position: 1 }] }),
  listTeacherAccounts: async () => ({
    items: [{ id: 'owner-1', displayName: 'Camille', email: 'c@iris.test', role: 'owner', status: 'active' }],
  }),
};
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => mockTeacher,
  useTeacherResource: (load: (client: unknown, signal: AbortSignal) => Promise<unknown>) => {
    const { useEffect, useState } = jest.requireActual<typeof import('react')>('react');
    const [state, setState] = useState<{ status: string; data?: unknown }>({ status: 'loading' });
    useEffect(() => {
      void load(mockTeacher, new AbortController().signal).then((data) => setState({ status: 'success', data }));
    }, [load]);
    return { state, reload: () => undefined };
  },
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  publicCatalogClient: () => ({
    listClassLevels: async () => ({
      items: [
        {
          id: '6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0002',
          name: { fr: 'Tous niveaux', en: 'All levels' },
          position: 1,
          status: 'active',
        },
      ],
    }),
  }),
}));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-in', user: { id: 'owner-1', displayName: 'Camille', roles: ['owner'] } }),
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('../../src/ui/toast', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('expo-router', () => ({
  router: { replace: jest.fn() },
  useLocalSearchParams: () => ({ classId: 'c4' }),
  Link: ({ children }: { children: unknown }) => {
    const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
    return typeof children === 'string' ? <Text>{children}</Text> : children;
  },
}));

import ClassDetailScreen from '../../app/(admin)/admin/schedule/[classId]';
import { ClassForm, type FormUser } from '../../src/features/planning/class-form';
import { ALL_LEVELS_ID, duplicateFallbacks, duplicateValues } from '../../src/features/planning/class-form-model';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const noStorage: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const NOW = new Date('2026-10-01T10:00:00Z'); // a Thursday
const OWNER: FormUser = { id: 'owner-1', displayName: 'Camille', role: 'owner' };
const CONTEXT = { timeZone: 'Europe/Paris', currency: 'EUR', now: NOW };

function klass(overrides: Partial<AdminClass> = {}): AdminClass {
  return {
    id: 'c4',
    title: { fr: 'Vinyasa', en: 'Vinyasa flow' },
    description: { fr: 'Fluide' },
    teacherId: 'prof-2',
    teacherName: 'Claire',
    level: { id: 'level-retired', name: { fr: 'Avancé' } },
    // Tuesday 15 September 2026, 18:00–19:15 in Paris.
    startsAt: '2026-09-15T16:00:00Z',
    endsAt: '2026-09-15T17:15:00Z',
    capacity: 14,
    bookedCount: 0,
    availableCount: 14,
    priceMinor: 1500,
    status: 'scheduled',
    version: 3,
    locationId: 'room-old',
    seriesId: null,
    seriesPosition: null,
    seriesSize: null,
    seriesCustomized: false,
    teacherActive: true,
    ...overrides,
  } as AdminClass;
}

beforeEach(async () => {
  await initI18n('fr');
  await setLanguage('fr', noStorage);
  mockPreviewSeries.mockReset();
  mockCreateSeries.mockReset();
  mockClass = klass();
});

describe('duplicate', () => {
  it('copies every attribute and the time, on the same weekday next week', () => {
    const values = duplicateValues(klass(), CONTEXT, OWNER);
    expect(values).toMatchObject({
      title: 'Vinyasa',
      titleEn: 'Vinyasa flow',
      description: 'Fluide',
      time: '18:00',
      duration: 75,
      teacherId: 'prof-2',
      levelId: 'level-retired',
      locationId: 'room-old',
      capacity: '14',
      price: '15',
      repeat: false,
    });
    // Today is Thursday 1 October: next week's Tuesday is 6 October.
    expect(values.date).toBe('2026-10-06');
  });

  it('keeps a professor as the teacher of their duplicate', () => {
    const values = duplicateValues(klass(), CONTEXT, { id: 'prof-1', role: 'professor' });
    expect(values.teacherId).toBe('prof-1');
  });

  it('falls back from a retired level and clears an inactive location, with notes', () => {
    const { values, notes } = duplicateFallbacks(duplicateValues(klass(), CONTEXT, OWNER), {
      levelIds: [ALL_LEVELS_ID],
      locationIds: ['room-1'],
    });
    expect(values.levelId).toBe(ALL_LEVELS_ID);
    expect(values.locationId).toBeNull();
    expect(notes).toEqual(['planning.duplicate.levelRetired', 'planning.duplicate.locationInactive']);
  });

  it('shows the fallback notes in the form', async () => {
    await render(
      <ClassForm
        user={OWNER}
        timeZone="Europe/Paris"
        currency="EUR"
        now={NOW}
        initial={duplicateValues(klass(), CONTEXT, OWNER)}
        duplicate
      />,
    );
    await act(async () => undefined);
    expect(screen.getByText('Le niveau du cours d’origine n’est plus proposé : « Tous niveaux » est choisi.')).toBeTruthy();
    expect(screen.getByText('Le lieu du cours d’origine n’est plus actif : choisissez un autre lieu.')).toBeTruthy();
    expect(screen.getByDisplayValue('Vinyasa')).toBeTruthy();
  });
});

describe('repeat weekly', () => {
  async function renderRepeating() {
    const onSeriesCreated = jest.fn();
    await render(
      <ClassForm user={OWNER} timeZone="Europe/Paris" currency="EUR" now={NOW} onSeriesCreated={onSeriesCreated} />,
    );
    await act(async () => undefined);
    await fireEvent.changeText(screen.getByLabelText(/^Titre \*?$/), 'Vinyasa');
    await fireEvent.changeText(screen.getByPlaceholderText('Date au format jj/mm/aaaa'), '13/10/2026');
    await fireEvent(screen.getByPlaceholderText('Date au format jj/mm/aaaa'), 'blur');
    await fireEvent.changeText(screen.getByPlaceholderText('Heure au format 18:30'), '18:00');
    await fireEvent(screen.getByPlaceholderText('Heure au format 18:30'), 'blur');
    await fireEvent.press(screen.getByText('Répéter chaque semaine'));
    return onSeriesCreated;
  }

  it('lists the 10 dates from the preview and creates the series with one key', async () => {
    mockPreviewSeries.mockImplementation(async (input) => ({
      timezone: 'Europe/Paris',
      items: Array.from({ length: (input as { count: number }).count }, (_, index) => ({
        position: index + 1,
        startsAt: new Date(Date.UTC(2026, 9, 13 + 7 * index, index < 2 ? 16 : 17)).toISOString(),
        endsAt: new Date(Date.UTC(2026, 9, 13 + 7 * index, index < 2 ? 17 : 18)).toISOString(),
        problems: [],
        conflicts: [],
      })),
    }));
    mockCreateSeries.mockResolvedValue({ series: { id: 's1' }, classes: [{ id: 'a' }, { id: 'b' }] });
    const onSeriesCreated = await renderRepeating();
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)));

    expect(mockPreviewSeries).toHaveBeenLastCalledWith(
      expect.objectContaining({ firstDate: '2026-10-13', startTime: '18:00', durationMinutes: 60, count: 10 }),
      expect.anything(),
    );
    expect(screen.getByText('10 dates')).toBeTruthy();
    expect(screen.getByText('1. mar. 13 oct., 18 h 00')).toBeTruthy();
    // Each date keeps its wall-clock time across the 25 October change.
    expect(screen.getByText('10. mar. 15 déc., 18 h 00')).toBeTruthy();

    await fireEvent.press(screen.getByText('Programmer le cours'));
    await fireEvent.press(screen.getByText('Programmer le cours'));
    expect(mockCreateSeries).toHaveBeenCalledTimes(2);
    const keys = mockCreateSeries.mock.calls.map(([, key]) => key);
    expect(keys[0]).toBe(keys[1]);
    expect(onSeriesCreated).toHaveBeenCalledWith([{ id: 'a' }, { id: 'b' }]);
  });

  it('shows the count rule under the field', async () => {
    await renderRepeating();
    const count = screen.getByLabelText('Nombre de cours');
    await fireEvent.changeText(count, '53');
    await fireEvent(count, 'blur');
    expect(screen.getByText('Choisissez entre 2 et 52 cours.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Programmer le cours'));
    expect(mockCreateSeries).not.toHaveBeenCalled();
  });
});

describe('series scope dialog', () => {
  async function renderDetail() {
    await render(
      <>
        <ClassDetailScreen />
        <PortalHost />
      </>,
    );
    await act(async () => undefined);
  }

  it('asks for the scope before editing a class of a series', async () => {
    mockClass = klass({ seriesId: 's1', seriesPosition: 4, seriesSize: 10 });
    await renderDetail();
    expect(screen.getByText('Cours 4 sur 10 · chaque mardi à 18 h 00')).toBeTruthy();

    await fireEvent.press(screen.getByText('Modifier ou reprogrammer'));

    expect(screen.getByText('Ce cours fait partie d’une série')).toBeTruthy();
    expect(screen.getByText('Ce cours uniquement')).toBeTruthy();
    expect(screen.getByText('Ce cours et les suivants (7 cours)')).toBeTruthy();
    await fireEvent.press(screen.getByText('Ce cours et les suivants (7 cours)'));
    await fireEvent.press(screen.getByText('Continuer'));
    expect(screen.getByText('Modifier ce cours et les suivants (7 cours)')).toBeTruthy();
  });

  it('edits a standalone class directly', async () => {
    await renderDetail();
    await fireEvent.press(screen.getByText('Modifier ou reprogrammer'));
    expect(screen.queryByText('Ce cours fait partie d’une série')).toBeNull();
    expect(screen.getByText('Modifier le cours')).toBeTruthy();
  });
});
