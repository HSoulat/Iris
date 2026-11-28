import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { Presentation } from '@iris/api-client';

// Feature 010 (T150): a failed load never looks like loading forever. Studio settings that
// failed leave no skeleton in the hero, and several failed home sections share one banner.
let mockPresentation: Presentation | null = null;
const mockReloads: Record<string, jest.Mock> = {};

jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: null,
    pages: [],
    presentation: mockPresentation,
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    appearance: null,
    appearanceSettled: true,
    loaded: true,
  }),
}));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...jest.requireActual<object>('../../src/features/appearance/published-appearance'),
  usePublishedAppearance: () => ({ appearance: null, settled: true, studioName: null }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (load: (...a: never[]) => unknown) => {
    const source = String(load);
    const key = source.includes('getClasses')
      ? 'classes'
      : source.includes('listTeacherProfiles')
        ? 'teachers'
        : source.includes('getNews')
          ? 'news'
          : source.includes('listPassOffers')
            ? 'offers'
            : 'other';
    mockReloads[key] ??= jest.fn();
    return { status: 'error', message: 'x', error: undefined, reload: mockReloads[key] };
  },
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'http://api.test' }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { router: { push: jest.fn() }, Link: Text };
});

import HomeScreen from '../../app/(public)/index';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('fr');
});
beforeEach(() => {
  for (const key of Object.keys(mockReloads)) delete mockReloads[key];
  mockPresentation = null;
});

describe('home after failed loads', () => {
  it('leaves no skeleton in the hero when the studio settings failed', async () => {
    await render(<HomeScreen />);
    expect(screen.getByTestId('hero')).toBeTruthy();
    expect(
      screen.queryByTestId('studio-name-skeleton', { includeHiddenElements: true }),
    ).toBeNull();
    expect(screen.queryByTestId('tagline-skeleton', { includeHiddenElements: true })).toBeNull();
  });

  it('shows one banner for several failed sections and retries each failed resource', async () => {
    await render(<HomeScreen />);
    expect(screen.getAllByTestId('home-error-banner')).toHaveLength(1);
    expect(screen.getAllByLabelText('Réessayer')).toHaveLength(1);
    fireEvent.press(screen.getByLabelText('Réessayer'));
    for (const key of ['classes', 'teachers', 'news', 'offers'])
      expect(mockReloads[key]).toHaveBeenCalled();
  });
});
