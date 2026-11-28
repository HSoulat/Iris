import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 010 T154: the home ends after its sections; the T151 closing band was removed. The
// address, hours and directions stay in the footer. The home keeps exactly one h1 (T151).
let mockAppearance: unknown = null;
let mockPresentation: unknown = null;
let mockStudio: unknown = { name: 'Iris Yoga' };

jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { router: { push: jest.fn() }, Link: Text };
});
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: mockStudio,
    pages: [],
    presentation: mockPresentation,
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    appearance: mockAppearance,
    appearanceSettled: true,
    loaded: true,
  }),
}));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...jest.requireActual<object>('../../src/features/appearance/published-appearance'),
  usePublishedAppearance: () => ({ appearance: null, settled: true, studioName: null }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: () => ({ status: 'loading' }),
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => undefined }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('../../src/features/auth/current-user', () => ({
  useSession: () => ({ status: 'signed-out' }),
}));

import HomeScreen from '../../app/(public)/index';
import { initI18n } from '../../src/i18n';

const info = {
  address: '12 rue des Lilas, Lyon',
  directions: { fr: 'Métro Lilas', en: 'Lilas metro' },
  openingNotes: { fr: 'Lun-Ven 9h-19h', en: 'Mon-Fri 9-19' },
};

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => {
  mockAppearance = null;
  mockStudio = { name: 'Iris Yoga' };
  mockPresentation = {
    tagline: { fr: '', en: null },
    introduction: { fr: '', en: null },
    practicalInfo: info,
  };
});

describe('home without a closing band', () => {
  it('renders no closing band, so no first-class text, schedule button or visit column (T154)', async () => {
    mockAppearance = {
      homeSections: [],
      footer: { showContact: true, showAddress: true, showHours: true },
    };
    await render(<HomeScreen />);
    expect(screen.queryByTestId('home-closing-band')).toBeNull();
    expect(screen.queryByTestId('closing-band-visit')).toBeNull();
    expect(screen.queryByText('First class?')).toBeNull();
  });

  it('keeps one h1 when the studio has no name (settings failed)', async () => {
    mockStudio = null;
    mockPresentation = null;
    await render(<HomeScreen />);
    const h1s = screen
      .getAllByRole('heading', { includeHiddenElements: true })
      .filter((node) => Number(node.props['aria-level']) === 1);
    expect(h1s).toHaveLength(1);
  });
});
