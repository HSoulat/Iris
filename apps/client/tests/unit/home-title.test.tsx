import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import type { Presentation } from '@iris/api-client';

// Feature 007 (T097, US13, FR-089a, FR-093): the home page main heading is the owner's title
// (English, else French) and falls back to the studio name when both are empty.
let mockPresentation: Presentation | null = null;

jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: { name: 'Iris Yoga' },
    pages: [],
    presentation: mockPresentation,
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    appearance: null,
    loaded: true,
    appearanceSettled: true,
  }),
}));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...jest.requireActual<object>('../../src/features/appearance/published-appearance'),
  usePublishedAppearance: () => ({ appearance: null, settled: true }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: () => ({ status: 'loading' }),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { router: { push: jest.fn() }, Link: Text };
});

import HomeScreen from '../../app/(public)/index';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

function presentation(homeTitle: string | null, homeTitleEn: string | null): Presentation {
  return {
    state: 'published',
    tagline: { fr: 'Respirer', en: null },
    introduction: { fr: '<p>Bienvenue</p>', en: null },
    heroImage: null,
    practicalInfo: { directions: { fr: '', en: null }, openingNotes: { fr: '', en: null } },
    homeTitle,
    homeTitleEn,
    version: 1,
  };
}

const heading = () => screen.getAllByRole('heading')[0];

beforeAll(async () => {
  await initI18n('fr');
});

describe('home main heading', () => {
  it('shows the English title in English', async () => {
    await setLanguage('en', memory);
    mockPresentation = presentation('Respirer ici', 'Breathe here');
    await render(<HomeScreen />);
    expect(heading()).toHaveTextContent('Breathe here');
  });

  it('shows the French title in French', async () => {
    await setLanguage('fr', memory);
    mockPresentation = presentation('Respirer ici', 'Breathe here');
    await render(<HomeScreen />);
    expect(heading()).toHaveTextContent('Respirer ici');
  });

  it('falls back to the French title, not the studio name, when English is empty', async () => {
    await setLanguage('en', memory);
    mockPresentation = presentation('Respirer ici', null);
    await render(<HomeScreen />);
    expect(heading()).toHaveTextContent('Respirer ici');
  });

  it('falls back to the studio name when no title is set, in both languages', async () => {
    mockPresentation = presentation(null, null);
    await setLanguage('en', memory);
    const view = await render(<HomeScreen />);
    expect(heading()).toHaveTextContent('Iris Yoga');
    view.unmount();
    await setLanguage('fr', memory);
    await render(<HomeScreen />);
    expect(heading()).toHaveTextContent('Iris Yoga');
  });

  it('falls back to the studio name when there is no published presentation', async () => {
    await setLanguage('fr', memory);
    mockPresentation = null;
    await render(<HomeScreen />);
    expect(heading()).toHaveTextContent('Iris Yoga');
  });
});
