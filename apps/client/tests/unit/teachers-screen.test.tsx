import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { TeacherProfile } from '@iris/api-client';

import { initI18n } from '../../src/i18n';
import TeachersScreen from '../../app/(public)/teachers';

// Feature 010 US7 (T050): the teachers page. FR-040, FR-041, FR-043.
const mockSetParams = jest.fn();
let mockParams: Record<string, string> = {};
let mockTeachers: TeacherProfile[] = [];
let mockCalls = 0;

jest.mock('expo-router', () => ({
  router: { setParams: (p: unknown) => mockSetParams(p) },
  useLocalSearchParams: () => mockParams,
  Link: ({ children }: { children: React.ReactElement }) => children,
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'https://api.test' }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
// Each render asks for the teachers first, then for the week counts.
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: () => {
    mockCalls += 1;
    return mockCalls % 2 === 1
      ? { status: 'success', data: { items: mockTeachers }, reload: () => undefined }
      : { status: 'success', data: { t2: 3 }, reload: () => undefined };
  },
}));

const person = (teacherId: string, displayName: string): TeacherProfile => ({
  teacherId,
  displayName,
  bio: { fr: `Bio ${displayName}`, en: null },
  photo: null,
});

describe('TeachersScreen', () => {
  beforeEach(async () => {
    mockCalls = 0;
    mockParams = {};
    mockSetParams.mockClear();
    mockTeachers = [person('t1', 'Maya Chen'), person('t2', 'Léo Martin')];
    await initI18n('en');
  });

  it('features the first teacher by default, cards as toggle buttons', async () => {
    await render(<TeachersScreen />);
    expect(screen.getByTestId('teacher-showcase').props['aria-label']).toBe('Maya Chen');
    expect(screen.getByTestId('teacher-card-t1').props['aria-pressed']).toBe(true);
    expect(screen.getByTestId('teacher-card-t2').props['aria-pressed']).toBe(false);
  });

  it('features the teacher of the URL and shows their count', async () => {
    mockParams = { teacher: 't2' };
    await render(<TeachersScreen />);
    expect(screen.getByTestId('teacher-showcase').props['aria-label']).toBe('Léo Martin');
    expect(screen.getByTestId('teacher-card-t2').props['aria-pressed']).toBe(true);
    expect(screen.getByText('3 classes this week')).toBeTruthy();
  });

  it('falls back to the first teacher for an unknown id', async () => {
    mockParams = { teacher: 'nope' };
    await render(<TeachersScreen />);
    expect(screen.getByTestId('teacher-showcase').props['aria-label']).toBe('Maya Chen');
    expect(screen.getByTestId('teacher-card-t1').props['aria-pressed']).toBe(true);
  });

  it('stores the chosen teacher in the URL', async () => {
    await render(<TeachersScreen />);
    await fireEvent.press(screen.getByTestId('teacher-card-t2'));
    expect(mockSetParams).toHaveBeenCalledWith({ teacher: 't2' });
  });

  it('shows the empty state without a published teacher', async () => {
    mockTeachers = [];
    await render(<TeachersScreen />);
    expect(screen.queryByTestId('teacher-showcase')).toBeNull();
    expect(screen.getByText('Teacher profiles will be published soon.')).toBeTruthy();
  });
});
