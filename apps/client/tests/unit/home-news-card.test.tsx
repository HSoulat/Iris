import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 010 (T128, FR-024b): each home news card is one link to its post on /news.
const posts = [
  {
    id: 'n1',
    publishedAt: '2026-10-01T08:00:00Z',
    title: { fr: 'Rentrée', en: 'Back to school' },
    body: {
      fr: '<p>Un <strong>long</strong> texte</p>',
      en: '<p>A <strong>long</strong> text</p>',
    },
  },
];
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({
    studio: null,
    presentation: null,
    loaded: true,
    timeZone: 'Europe/Paris',
  }),
}));
jest.mock('../../src/features/appearance/published-appearance', () => ({
  ...jest.requireActual<object>('../../src/features/appearance/published-appearance'),
  usePublishedAppearance: () => ({ appearance: null, settled: true }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: (load: unknown) =>
    String(load).includes('getNews')
      ? { status: 'success', data: { items: posts }, reload: () => undefined }
      : { status: 'loading' },
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'http://api.test' }));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    router: { push: () => undefined, setParams: () => undefined },
    useLocalSearchParams: () => ({}),
    Link: ({ href, children }: { href: unknown; children: React.ReactElement }) =>
      typeof href === 'string' && href.startsWith('/news#')
        ? React.cloneElement(children as React.ReactElement<object>, { href })
        : children,
  };
});

import HomeScreen from '../../app/(public)/index';
import { initI18n } from '../../src/i18n';

describe('home news card', () => {
  beforeAll(async () => {
    await initI18n('fr');
  });

  it('is one link to the post, named by the title, with a clamped body and a read-more label', async () => {
    await render(<HomeScreen />);
    const card = screen.getByTestId('home-news-card');
    expect(card.props.href).toBe('/news#post-n1');
    expect(card.props.accessibilityRole).toBe('link');
    expect(card.props.accessibilityLabel).toMatch(/^Rentrée, .+, Un long texte$/);
    expect(screen.getByTestId('home-news-body').props.numberOfLines).toBe(4);
    expect(screen.getByText('Lire la suite')).toBeTruthy();
    expect(
      screen.getAllByRole('link').filter((l) => l.props.href === '/news#post-n1'),
    ).toHaveLength(1);
  });

  it('says "Read more" in English and names the card by the English title', async () => {
    await initI18n('en');
    await render(<HomeScreen />);
    expect(screen.getByText('Read more')).toBeTruthy();
    expect(screen.getByTestId('home-news-card').props.accessibilityLabel).toMatch(
      /^Back to school, .+, A long text$/,
    );
    await initI18n('fr');
  });
});
