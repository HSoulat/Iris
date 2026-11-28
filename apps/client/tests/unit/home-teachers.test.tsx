import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

// Feature 010 US7 (T091): the home teachers section shows the spotlight in local mode.
const mockPush = jest.fn();
const mockSetParams = jest.fn();
const teachers = [
  { teacherId: 't1', displayName: 'Maya Chen', bio: { fr: 'Bio A', en: null }, photo: null },
  { teacherId: 't2', displayName: 'Léo Martin', bio: { fr: 'Bio B', en: null }, photo: null },
];

jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: { name: 'Iris Yoga' },
    pages: [],
    presentation: null,
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    appearance: { homeSections: [{ key: 'teachers', visible: true }] },
    appearanceSettled: true,
    loaded: true,
  }),
}));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...jest.requireActual<object>('../../src/features/appearance/published-appearance'),
  usePublishedAppearance: () => ({ appearance: null, settled: true }),
}));
// Only the teachers resource resolves; the other sections stay loading.
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (load: unknown) =>
    String(load).includes('listTeacherProfiles')
      ? { status: 'success', data: { items: teachers }, reload: () => undefined }
      : { status: 'loading' },
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'http://api.test' }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    router: { push: (p: unknown) => mockPush(p), setParams: (p: unknown) => mockSetParams(p) },
    useLocalSearchParams: () => ({}),
    Link: Text,
  };
});

import HomeScreen from '../../app/(public)/index';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

describe('home teachers section', () => {
  it('renders the showcase and switches teacher locally', async () => {
    await render(<HomeScreen />);
    expect(screen.getByTestId('teacher-showcase').props['aria-label']).toBe('Maya Chen');
    await fireEvent.press(screen.getByTestId('teacher-card-t2'));
    expect(screen.getByTestId('teacher-showcase').props['aria-label']).toBe('Léo Martin');
    expect(mockSetParams).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });
});
