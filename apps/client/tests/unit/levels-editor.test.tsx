import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ApiError, type ClassLevel } from '@iris/api-client';

// Feature 002 (T109): the owner's class levels editor. The teacher client is a fake.
const mockList = jest.fn<() => Promise<{ items: ClassLevel[] }>>();
const mockCreate = jest.fn<(input: unknown) => Promise<unknown>>();
const mockUpdate = jest.fn<(id: string, changes: unknown) => Promise<unknown>>();
const mockReorder = jest.fn<(ids: string[]) => Promise<void>>();
jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({
    listAdminClassLevels: mockList,
    createClassLevel: mockCreate,
    updateClassLevel: mockUpdate,
    reorderClassLevels: mockReorder,
  }),
}));

import { LevelsEditor } from '../../src/features/planning/levels-editor';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const LEVELS: ClassLevel[] = [
  { id: 'a', name: { fr: 'Débutant', en: 'Beginner' }, position: 1, status: 'active' },
  { id: 'b', name: { fr: 'Avancé', en: null }, position: 2, status: 'active' },
  { id: 'c', name: { fr: 'Ancien', en: null }, position: 3, status: 'retired' },
];

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockList.mockReset().mockResolvedValue({ items: LEVELS });
  mockCreate.mockReset().mockResolvedValue({});
  mockUpdate.mockReset().mockResolvedValue({});
  mockReorder.mockReset().mockResolvedValue(undefined);
});

async function show() {
  await render(<LevelsEditor />);
  await act(async () => {
    await Promise.resolve();
  });
}

describe('LevelsEditor', () => {
  it('lists every level, tags retired ones, and offers no delete', async () => {
    await show();
    expect(screen.getByText('Beginner')).toBeTruthy();
    expect(screen.getByText('Avancé')).toBeTruthy();
    expect(screen.getByText('Retired')).toBeTruthy();
    expect(screen.queryByLabelText(/delete/i)).toBeNull();
  });

  it('reorders with the keyboard buttons and saves the full order', async () => {
    await show();
    await fireEvent.press(screen.getByLabelText('Move Avancé up'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockReorder).toHaveBeenCalledWith(['b', 'a', 'c']);
  });

  it('adds a level, requiring the French name', async () => {
    await show();
    await fireEvent.press(screen.getByText('Add a level'));
    await fireEvent.press(screen.getByText('Save'));
    expect(screen.getByText('Enter the French name.')).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();

    await fireEvent.changeText(
      screen.getByLabelText('Name in French (required)'),
      ' Intermédiaire ',
    );
    await fireEvent.press(screen.getByText('Save'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockCreate).toHaveBeenCalledWith({ nameFr: 'Intermédiaire', nameEn: null });
  });

  it('renames with an optional English name and retires or reactivates', async () => {
    await show();
    await fireEvent.press(screen.getByLabelText('Rename Avancé'));
    await fireEvent.changeText(screen.getByLabelText('Name in English (optional)'), 'Advanced');
    await fireEvent.press(screen.getByText('Save'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockUpdate).toHaveBeenCalledWith('b', { nameFr: 'Avancé', nameEn: 'Advanced' });

    await fireEvent.press(screen.getByLabelText('Retire Beginner'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockUpdate).toHaveBeenCalledWith('a', { status: 'retired' });

    await fireEvent.press(screen.getByLabelText('Reactivate Ancien'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockUpdate).toHaveBeenCalledWith('c', { status: 'active' });
  });

  it('shows a translated message per problem code and a generic fallback', async () => {
    await show();
    await fireEvent.press(screen.getByText('Add a level'));
    await fireEvent.changeText(screen.getByLabelText('Name in French (required)'), 'Avancé');
    mockCreate.mockRejectedValueOnce(
      new ApiError('taken', 422, { code: 'class_level.name_taken', field: 'nameFr' }),
    );
    await fireEvent.press(screen.getByText('Save'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('Another active level already has this name.')).toBeTruthy();

    mockCreate.mockRejectedValueOnce(new ApiError('bad', 422, { code: 'class_level.unknown' }));
    await fireEvent.press(screen.getByText('Save'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(/This name cannot be used/)).toBeTruthy();
  });
});
