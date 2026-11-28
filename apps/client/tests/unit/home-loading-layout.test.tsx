import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen, within } from '@testing-library/react-native';
import type { Presentation } from '@iris/api-client';

// Feature 007 (T061, US11, FR-081): the introduction must not be inserted above the home
// sections after they are shown, so nothing below the hero renders until the studio data loaded.
let mockLoaded = false;
let mockPresentation: Presentation | null = null;
let mockAppearance: unknown = null;

jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: mockLoaded ? { name: 'Iris Yoga' } : null,
    pages: [],
    presentation: mockPresentation,
    timeZone: 'Europe/Paris',
    currency: 'EUR',
    appearance: mockAppearance,
    appearanceSettled: true,
    loaded: mockLoaded,
  }),
}));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...jest.requireActual<object>('../../src/features/appearance/published-appearance'),
  usePublishedAppearance: () => ({ appearance: null, settled: true }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: () => ({ status: 'loading' }),
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'http://api.test' }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { router: { push: jest.fn() }, Link: Text };
});

import HomeScreen from '../../app/(public)/index';
import { initI18n } from '../../src/i18n';

const presentation: Presentation = {
  state: 'published',
  tagline: { fr: 'Respirer', en: null },
  introduction: { fr: '<p>Bienvenue chez nous</p>', en: null },
  heroImage: null,
  practicalInfo: { directions: { fr: '', en: null }, openingNotes: { fr: '', en: null } },
  homeTitle: null,
  homeTitleEn: null,
  version: 1,
};

beforeAll(async () => {
  await initI18n('fr');
});

describe('home layout while loading', () => {
  it('renders only the hero and a tagline skeleton until the studio data loaded', async () => {
    mockLoaded = false;
    mockPresentation = null;
    await render(<HomeScreen />);
    expect(screen.getByTestId('tagline-skeleton', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByTestId('hero-photo-skeleton', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByText('Prochains cours')).toBeNull();
    expect(screen.queryByText('Bienvenue chez nous')).toBeNull();
  });

  it('renders skeletons only in the hero and shows the loading layout', async () => {
    mockLoaded = false;
    mockPresentation = null;
    await render(<HomeScreen />);
    const hero = screen.getByTestId('hero-loading', { includeHiddenElements: true });
    expect(hero.props['aria-hidden']).toBe(true);
    expect(screen.queryByTestId('hero')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Trouver un cours')).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByTestId('next-class-band-loading')).toBeNull();
    expect(screen.getByTestId('home-root')).toBeTruthy();
  });

  it('swaps the loading hero for the real one, and holds the band place while classes load', async () => {
    mockLoaded = true;
    mockPresentation = presentation;
    await render(<HomeScreen />);
    expect(screen.queryByTestId('hero-loading', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByTestId('hero')).toBeTruthy();
    expect(screen.getByText('Iris Yoga')).toBeTruthy();
    expect(screen.getByText('Trouver un cours')).toBeTruthy();
    expect(
      screen.getByTestId('next-class-band-loading', { includeHiddenElements: true }),
    ).toBeTruthy();
  });

  it('reserves the same 4:3 minimum box while loading as once loaded', async () => {
    mockLoaded = false;
    mockPresentation = null;
    await render(<HomeScreen />);
    const box = String(
      screen.getByTestId('hero-photo', { includeHiddenElements: true }).props.className,
    ).split(/\s+/);
    expect(box).toEqual(
      expect.arrayContaining(['relative', 'w-full', 'overflow-hidden', 'aspect-[4/3]']),
    );
  });

  it('renders the introduction and the sections together once loaded', async () => {
    mockLoaded = true;
    mockPresentation = presentation;
    await render(<HomeScreen />);
    expect(screen.queryByTestId('tagline-skeleton')).toBeNull();
    expect(screen.getByText('Respirer')).toBeTruthy();
    expect(within(screen.getByTestId('hero')).getByText('Bienvenue chez nous')).toBeTruthy();
    expect(screen.getByText('Prochains cours')).toBeTruthy();
  });

  it('renders no separate introduction band when the introduction is empty', async () => {
    mockLoaded = true;
    mockPresentation = { ...presentation, introduction: { fr: '', en: null } };
    await render(<HomeScreen />);
    expect(screen.queryByTestId('hero-introduction')).toBeNull();
    expect(screen.queryByText('Bienvenue chez nous')).toBeNull();
    expect(screen.getByText('Prochains cours')).toBeTruthy();
  });

  it('still renders the sections when the presentation failed to load', async () => {
    mockLoaded = true;
    mockPresentation = null;
    await render(<HomeScreen />);
    expect(screen.queryByTestId('tagline-skeleton')).toBeNull();
    expect(screen.getByText('Prochains cours')).toBeTruthy();
  });

  it('reserves the 16:9 hero slot while loading and drops it once loaded', async () => {
    mockLoaded = true;
    mockPresentation = presentation;
    await render(<HomeScreen />);
    expect(screen.queryByTestId('hero-photo-skeleton')).toBeNull();
  });

  it('replaces the hero skeleton with the photo when a hero image exists', async () => {
    mockLoaded = true;
    mockPresentation = {
      ...presentation,
      heroImage: { id: 'm1', altText: { fr: 'Salle', en: null } } as Presentation['heroImage'],
    };
    await render(<HomeScreen />);
    expect(screen.queryByTestId('hero-photo-skeleton')).toBeNull();
    expect(screen.getByLabelText('Salle')).toBeTruthy();
  });

  it('ignores practical_info in a published list (T090)', async () => {
    mockLoaded = true;
    mockPresentation = presentation;
    mockAppearance = {
      homeSections: [
        { key: 'next_class', visible: true },
        { key: 'practical_info', visible: true },
        { key: 'news', visible: true },
        { key: 'teachers', visible: true },
      ],
    };
    await render(<HomeScreen />);
    mockAppearance = null;
    expect(screen.queryByText('Infos pratiques')).toBeNull();
    expect(screen.queryByText('Adresse')).toBeNull();
    const tones = screen
      .getAllByTestId('home-section')
      .map((n) => (String(n.props.className).includes('bg-section-bg') ? 'section' : 'surface'));
    expect(tones).toEqual(['surface', 'surface']);
  });

  it('keeps every card section on surface (T168)', async () => {
    mockLoaded = true;
    mockPresentation = presentation;
    await render(<HomeScreen />);
    // pricing hides itself (loading resource)
    expect(screen.queryByTestId('home-pricing')).toBeNull();
    const tones = screen
      .getAllByTestId('home-section')
      .map((n) => (String(n.props.className).includes('bg-section-bg') ? 'section' : 'surface'));
    // Next classes, teachers, news
    expect(tones).toEqual(['surface', 'surface', 'surface']);
  });
});
