import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { Presentation } from '@iris/api-client';

// Feature 010 (T070, US10, FR-022a): the home hero is full-bleed, over the studio photo or a
// deep cypress panel, with the tagline as headline and "Find a class" opening the schedule.
let mockPresentation: Presentation | null = null;
const mockPush = jest.fn();

jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: { name: 'Iris Yoga' },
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
  usePublishedAppearance: () => ({ appearance: null, settled: true }),
}));
let mockWidth = 1280;
let mockOffers: { status: string; data?: { items: object[] } } = {
  status: 'loading',
};
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 900, scale: 1, fontScale: 1 }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  // Only the hero's offers lookup gets data; the sections below stay loading.
  useCatalogResource: (load: (...a: never[]) => unknown) =>
    String(load).includes('listPassOffers') ? mockOffers : { status: 'loading' },
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'http://api.test' }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { router: { push: (href: string) => mockPush(href) }, Link: Text };
});

import HomeScreen from '../../app/(public)/index';
import { initI18n } from '../../src/i18n';

const base: Presentation = {
  state: 'published',
  tagline: { fr: 'Respirer', en: null },
  introduction: { fr: '<p>Bienvenue</p>', en: null },
  heroImage: null,
  practicalInfo: { directions: { fr: '', en: null }, openingNotes: { fr: '', en: null } },
  homeTitle: null,
  homeTitleEn: null,
  version: 1,
};

beforeAll(async () => {
  await initI18n('fr');
});
beforeEach(() => {
  mockPush.mockClear();
  mockWidth = 1280;
  mockOffers = { status: 'loading' };
});
const photoed = {
  ...base,
  heroImage: { id: 'img-1', altText: { fr: 'Salle lumineuse', en: null } },
} as Presentation;
const classes = (id: string) => String(screen.getByTestId(id).props.className).split(/\s+/);

describe('home hero', () => {
  it('shows the hero image in a rounded box beside the text, with its alt text', async () => {
    mockPresentation = {
      ...base,
      heroImage: { id: 'img-1', altText: { fr: 'Salle lumineuse', en: null } },
    } as Presentation;
    await render(<HomeScreen />);
    expect(screen.getByTestId('hero')).toBeTruthy();
    expect(screen.getByLabelText('Salle lumineuse')).toBeTruthy();
    expect(screen.queryByTestId('hero-fallback')).toBeNull();
    expect(screen.queryByTestId('hero-scrim')).toBeNull();
  });

  it.each([1280, 500])(
    'shows one text column and no placeholder at %i px without a photo',
    async (w) => {
      mockWidth = w;
      mockPresentation = base;
      await render(<HomeScreen />);
      expect(screen.queryByTestId('hero-fallback')).toBeNull();
      expect(screen.queryByTestId('hero-photo')).toBeNull();
      expect(screen.queryByTestId('hero-scrim')).toBeNull();
      expect(screen.getByText('Trouver un cours')).toBeTruthy();
    },
  );

  it('stacks a full-width photo and a text sheet below 768 px, with nothing over the photo', async () => {
    mockWidth = 500;
    mockPresentation = photoed;
    await render(<HomeScreen />);
    const sheet = screen.getByTestId('hero-sheet');
    expect(within(sheet).getByText('Iris Yoga')).toBeTruthy();
    expect(within(sheet).getByTestId('hero-headline')).toBeTruthy();
    expect(within(sheet).getByText('Trouver un cours')).toBeTruthy();
    expect(within(sheet).getByTestId('hero-rule')).toBeTruthy();
    expect(screen.queryByTestId('hero-scrim')).toBeNull();
    expect(classes('hero-sheet')).toEqual(
      expect.arrayContaining(['bg-surface', 'rounded-t-3xl', '-mt-6', 'relative']),
    );
    expect(classes('hero-photo')).not.toContain('rounded-card');
    // Normal (not inverted) text styles.
    expect(String(within(sheet).getByText('Iris Yoga').props.className)).toContain('text-ink');
    expect(String(within(sheet).getByText('Iris Yoga').props.className)).not.toContain(
      'text-on-primary',
    );
    // The introduction follows below the photo, not in the photo box.
    expect(within(screen.getByTestId('hero-photo')).queryByText('Bienvenue')).toBeNull();
    expect(within(screen.getByTestId('hero')).getByText('Bienvenue')).toBeTruthy();
    expect(screen.getByLabelText('Salle lumineuse')).toBeTruthy();
    expect(screen.queryByTestId('hero-fallback')).toBeNull();
  });

  it('sizes the stacked photo box at a fixed 4:3 with a cover photo', async () => {
    mockWidth = 500;
    mockPresentation = { ...photoed, homeTitle: 'Un titre de studio particulierement long' };
    await render(<HomeScreen />);
    const box = classes('hero-photo');
    expect(box).toEqual(
      expect.arrayContaining(['relative', 'w-full', 'overflow-hidden', 'aspect-[4/3]']),
    );
    expect(screen.queryByTestId('hero-min-height', { includeHiddenElements: true })).toBeNull();
    const sources = screen.getByLabelText('Salle lumineuse');
    expect(sources.props.style).toEqual({ width: '100%', height: '100%' });
    expect(sources.props.contentFit).toBe('cover');
  });

  it('keeps the split at 768 px and above, with nothing over the photo', async () => {
    mockWidth = 768;
    mockPresentation = photoed;
    await render(<HomeScreen />);
    expect(screen.queryByTestId('hero-scrim')).toBeNull();
    expect(classes('hero-photo')).toEqual(expect.arrayContaining(['rounded-card']));
  });

  it('marks the headline with an ochre rule', async () => {
    mockPresentation = base;
    await render(<HomeScreen />);
    expect(classes('hero-rule')).toContain('bg-secondary');
  });

  it.each([
    ['no offer', { status: 'success', data: { items: [] } }, false],
    ['only a draft offer', { status: 'success', data: { items: [{ status: 'draft' }] } }, false],
    [
      'a published offer',
      {
        status: 'success',
        data: {
          items: [
            {
              id: 'o1',
              name: 'Carte 10',
              status: 'published',
              sessionCount: 10,
              priceMinor: 12000,
              currency: 'EUR',
              validityDays: 90,
            },
          ],
        },
      },
      true,
    ],
  ])('"Voir les tarifs" with %s: shown is %s', async (_n, offers, shown) => {
    mockOffers = offers as typeof mockOffers;
    mockPresentation = base;
    await render(<HomeScreen />);
    expect(screen.queryByText('Voir les tarifs') !== null).toBe(shown);
    if (shown) expect(classes('hero-pricing-link')).toContain('min-h-11');
  });

  it('uses the tagline as the headline', async () => {
    mockPresentation = base;
    await render(<HomeScreen />);
    expect(screen.getByTestId('hero-headline').props.children).toBe('Respirer');
  });

  it('top-aligns the split hero text beside the photo (T168)', async () => {
    mockPresentation = photoed;
    await render(<HomeScreen />);
    const row = String(screen.getByTestId('hero-split').props.className).split(/\s+/);
    expect(row).toContain('items-start');
    expect(row).not.toContain('items-center');
  });

  it('is a split hero in one surface band: no edge-to-edge corners, text not over the photo', async () => {
    mockPresentation = photoed;
    await render(<HomeScreen />);
    const band = String(screen.getByTestId('hero').props.className).split(/\s+/);
    expect(band).toContain('bg-surface');
    expect(band).not.toContain('rounded-card');
    const box = String(screen.getByTestId('hero-photo').props.className).split(/\s+/);
    expect(box).toEqual(expect.arrayContaining(['rounded-card', 'overflow-hidden']));
    expect(screen.getByTestId('hero-rule')).toBeTruthy();
  });

  it('keeps one h1 in ink, with the tagline as muted supporting text', async () => {
    mockPresentation = base;
    await render(<HomeScreen />);
    const h1s = screen.getAllByRole('heading').filter((n) => n.props['aria-level'] === '1');
    expect(h1s).toHaveLength(1);
    const h1 = String(h1s[0].props.className);
    expect(h1).toContain('text-ink');
    expect(h1).not.toContain('text-on-primary');
    const tag = String(screen.getByTestId('hero-headline').props.className);
    expect(tag).toContain('text-muted');
    expect(tag).not.toContain('text-on-primary');
  });

  it('opens the schedule from "Find a class"', async () => {
    mockPresentation = base;
    await render(<HomeScreen />);
    await fireEvent.press(screen.getByText('Trouver un cours'));
    expect(mockPush).toHaveBeenCalledWith('/schedule');
  });

  it('renders the introduction in the hero, after the tagline and before "Find a class"', async () => {
    mockPresentation = base;
    await render(<HomeScreen />);
    const hero = screen.getByTestId('hero');
    const intro = within(hero).getByTestId('hero-introduction');
    expect(within(intro).getByText('Bienvenue')).toBeTruthy();
    const tree = JSON.stringify(screen.toJSON());
    const at = (needle: string) => tree.indexOf(needle);
    expect(at('Respirer')).toBeLessThan(at('Bienvenue'));
    expect(at('Bienvenue')).toBeLessThan(at('Trouver un cours'));
  });

  it('shows no introduction block when the introduction is empty', async () => {
    mockPresentation = { ...base, introduction: { fr: '', en: null } };
    await render(<HomeScreen />);
    expect(screen.queryByTestId('hero-introduction')).toBeNull();
  });
});
