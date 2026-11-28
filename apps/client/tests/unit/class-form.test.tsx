import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ApiError } from '@iris/api-client';

// Feature 004 (US1, T024): the guided scheduling form (contracts/ui-contract.md "Scheduling
// form"). The teacher API and the public catalogue are replaced by in-memory fakes.
const mockCreateClass = jest.fn<(input: unknown) => Promise<unknown>>();
const mockCheckConflicts = jest.fn(async () => ({ items: [{ conflicts: [] }] }));
const mockTeacher = {
  createClass: mockCreateClass,
  checkConflicts: mockCheckConflicts,
  listLocations: async () => ({
    items: [{ id: 'room-1', name: 'Salle 1', status: 'active', position: 1 }],
  }),
  listTeacherAccounts: async () => ({
    items: [
      {
        id: 'owner-1',
        displayName: 'Camille',
        email: 'c@iris.test',
        role: 'owner',
        status: 'active',
      },
      {
        id: 'prof-1',
        displayName: 'Claire',
        email: 'cl@iris.test',
        role: 'professor',
        status: 'active',
      },
    ],
  }),
};
jest.mock('../../src/features/teacher/api', () => ({ teacherClient: () => mockTeacher }));
// The unsaved-changes warning (T110) listens for the navigator's `beforeRemove`.
type BeforeRemove = (event: { preventDefault: () => void; data: { action: unknown } }) => void;
let beforeRemove: BeforeRemove | null = null;
jest.mock('expo-router', () => ({
  useNavigation: () => ({
    addListener: (_name: string, handler: BeforeRemove) => {
      beforeRemove = handler;
      return () => {
        beforeRemove = null;
      };
    },
    dispatch: jest.fn(),
  }),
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

import { ClassForm, type FormUser } from '../../src/features/planning/class-form';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const noStorage: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const NOW = new Date('2026-10-01T10:00:00Z');
const OWNER: FormUser = { id: 'owner-1', displayName: 'Camille', role: 'owner' };
const PROFESSOR: FormUser = { id: 'prof-1', displayName: 'Claire', role: 'professor' };

beforeEach(async () => {
  await initI18n('fr');
  await setLanguage('fr', noStorage);
  mockCreateClass.mockReset();
  mockCreateClass.mockImplementation(async (input) => ({ id: 'new', ...(input as object) }));
  mockCheckConflicts.mockClear();
});

async function renderForm(user: FormUser = OWNER, onCreated = jest.fn()) {
  await render(
    <ClassForm
      user={user}
      timeZone="Europe/Paris"
      currency="EUR"
      now={NOW}
      onCreated={onCreated}
    />,
  );
  await act(async () => undefined); // let the option lists load
  return onCreated;
}

async function type(
  placeholderOrLabel: RegExp | string,
  value: string,
  by: 'label' | 'placeholder' = 'label',
) {
  const field =
    by === 'label'
      ? screen.getByLabelText(placeholderOrLabel)
      : screen.getByPlaceholderText(placeholderOrLabel);
  await fireEvent.changeText(field, value);
  await fireEvent(field, 'blur');
}

async function fillValidClass() {
  await type(/^Titre \*?$/, 'Vinyasa');
  await type('Date au format jj/mm/aaaa', '14/10/2026', 'placeholder');
  await type('Heure au format 18:30', '18:00', 'placeholder');
}

async function submit() {
  await fireEvent.press(screen.getByText('Programmer le cours'));
}

describe('ClassForm', () => {
  it('warns before leaving with unsaved edits, and not before any edit', async () => {
    await renderForm();
    const leave = async () => {
      const preventDefault = jest.fn();
      await act(async () => {
        beforeRemove?.({ preventDefault, data: { action: {} } });
      });
      return preventDefault;
    };
    expect(await leave()).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText(/^Titre \*?$/), 'Vinyasa');
    expect(await leave()).toHaveBeenCalledTimes(1);
  });

  it('computes the end in studio time and sends instants one hour apart', async () => {
    const onCreated = await renderForm();
    await fillValidClass();
    expect(screen.getByText('Fin : 19 h 00')).toBeTruthy();
    await submit();
    expect(mockCreateClass).toHaveBeenCalledTimes(1);
    const input = mockCreateClass.mock.calls[0][0] as Record<string, unknown>;
    // 18:00 in Paris on 14 October 2026 (summer time, UTC+2).
    expect(input.startsAt).toBe('2026-10-14T16:00:00.000Z');
    expect(input.endsAt).toBe('2026-10-14T17:00:00.000Z');
    expect(input).toMatchObject({
      title: 'Vinyasa',
      teacherId: 'owner-1',
      capacity: 10,
      priceMinor: 0,
      locationId: null,
    });
    expect(onCreated).toHaveBeenCalled();
  });

  it('accepts an "Other" duration between 5 and 720 minutes', async () => {
    await renderForm();
    await fillValidClass();
    await fireEvent.press(screen.getByLabelText('Autre'));
    await type('Durée en minutes', '721');
    expect(screen.getByText('Indiquez une durée entre 5 et 720 minutes.')).toBeTruthy();
    await type('Durée en minutes', '75');
    expect(screen.getByText('Fin : 19 h 15')).toBeTruthy();
    await submit();
    const input = mockCreateClass.mock.calls[0][0] as Record<string, string>;
    expect(Date.parse(input.endsAt) - Date.parse(input.startsAt)).toBe(75 * 60_000);
  });

  it.each([
    ['an empty title', async () => type(/^Titre \*?$/, ''), 'Indiquez un titre.'],
    [
      'a past start',
      async () =>
        type('Date au format jj/mm/aaaa', '01/10/2026', 'placeholder').then(() =>
          type('Heure au format 18:30', '09:00', 'placeholder'),
        ),
      'Choisissez un début dans le futur.',
    ],
    [
      'capacity 0',
      async () => type(/^Capacité/, '0'),
      'Indiquez un nombre entier de places, au moins 1.',
    ],
    ['a negative price', async () => type(/^Prix/, '-5'), 'Indiquez un prix positif ou nul.'],
  ])('shows a message for %s and does not call the API', async (_name, breakIt, message) => {
    await renderForm();
    await fillValidClass();
    await breakIt();
    await submit();
    expect(screen.getByText(message)).toBeTruthy();
    expect(mockCreateClass).not.toHaveBeenCalled();
  });

  it('shows a professor their own name, read-only', async () => {
    await renderForm(PROFESSOR);
    expect(screen.getByTestId('teacher-readonly')).toHaveTextContent('Claire');
    expect(screen.queryByTestId('teacher-select')).toBeNull();
    await fillValidClass();
    await submit();
    expect((mockCreateClass.mock.calls[0][0] as Record<string, string>).teacherId).toBe('prof-1');
  });

  it("defaults the owner's teacher select to themselves", async () => {
    await renderForm(OWNER);
    expect(screen.getByTestId('teacher-select')).toHaveTextContent('Camille');
  });

  it('places a server problem under its field', async () => {
    mockCreateClass.mockRejectedValueOnce(
      new ApiError('Choose an active location', 422, {
        code: 'class.location_inactive',
        field: 'locationId',
      }),
    );
    await renderForm();
    await fillValidClass();
    await submit();
    expect(screen.getByText('Ce lieu n’est plus actif. Choisissez-en un autre.')).toBeTruthy();
    // The entries are kept.
    expect(screen.getByLabelText(/^Titre \*?$/).props.value).toBe('Vinyasa');
  });

  it('keeps the entries and offers Retry when the request fails', async () => {
    mockCreateClass.mockRejectedValueOnce(new TypeError('Network request failed'));
    await renderForm();
    await fillValidClass();
    await submit();
    expect(
      screen.getByText('Le cours n’a pas pu être enregistré. Vos saisies sont conservées.'),
    ).toBeTruthy();
    await fireEvent.press(screen.getByText('Réessayer'));
    expect(mockCreateClass).toHaveBeenCalledTimes(2);
  });

  it('warns about a conflict after 400 ms without blocking the submit', async () => {
    mockCheckConflicts.mockResolvedValue({
      items: [
        {
          conflicts: [
            {
              reasons: ['location'],
              startsAt: '2026-10-14T16:00:00Z',
              endsAt: '2026-10-14T17:00:00Z',
              locationName: 'Salle 1',
              classId: null,
              title: null,
              teacherName: null,
            },
          ],
        },
      ],
    } as never);
    await renderForm(PROFESSOR);
    await fillValidClass();
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
    expect(mockCheckConflicts).toHaveBeenLastCalledWith(
      {
        intervals: [{ startsAt: '2026-10-14T16:00:00.000Z', endsAt: '2026-10-14T17:00:00.000Z' }],
        teacherId: 'prof-1',
        locationId: null,
      },
      expect.anything(),
    );
    expect(
      screen.getByText('Salle 1 est déjà utilisée de 18 h 00 à 19 h 00 par un autre cours.'),
    ).toBeTruthy();
    await submit();
    expect(mockCreateClass).toHaveBeenCalledTimes(1);
  });
});
