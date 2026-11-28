import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

// Feature 010 (T104): the news list spans the page width like its header; only the article
// body keeps a readable measure.
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris' }),
}));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  useCatalogResource: () => ({
    status: 'success',
    data: {
      items: [
        {
          id: 'n1',
          publishedAt: '2026-10-01T08:00:00Z',
          title: { fr: 'Titre', en: 'Title' },
          body: { fr: '<p>Corps</p>', en: '<p>Body</p>' },
        },
      ],
    },
  }),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
import NewsScreen from '../../app/(public)/news';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

describe('news layout', () => {
  it('the list band is not narrowed to max-w-3xl', async () => {
    await render(<NewsScreen />);
    const article = screen.getByTestId('news-article');
    // article -> list view -> band inner container
    const inner = article.parent!.parent!;
    const c = String(inner.props.className).split(/\s+/);
    expect(c).toContain('max-w-6xl');
    expect(c).not.toContain('max-w-3xl');
  });

  it('keeps the article body at the prose measure, with the card full width', async () => {
    await render(<NewsScreen />);
    const body = String(screen.getByTestId('news-article-body').props.className).split(/\s+/);
    expect(body).toContain('max-w-prose');
    const card = String(screen.getByTestId('news-article').props.className).split(/\s+/);
    expect(card).not.toContain('max-w-prose');
  });
});

describe('news headings (T152)', () => {
  it('puts the post titles at h2 under the page h1', async () => {
    await render(<NewsScreen />);
    const found = screen.getAllByRole('heading').map((n) => Number(n.props['aria-level']));
    expect(found[0]).toBe(1);
    expect(found.slice(1).every((l) => l === 2)).toBe(true);
    expect(found.length).toBeGreaterThan(1);
  });
});

describe('news deep links (T128)', () => {
  it('gives each post the id post-<id>', async () => {
    await render(<NewsScreen />);
    expect(screen.getByTestId('news-article').props.nativeID).toBe('post-n1');
  });

  function webWith(hash: string, reduced: boolean) {
    const scrollIntoView = jest.fn();
    const g = globalThis as Record<string, unknown>;
    g.window = {
      location: { hash },
      matchMedia: () => ({ matches: reduced }),
    };
    g.document = {
      getElementById: (id: string) => (id === 'post-n1' ? { scrollIntoView } : null),
    };
    const original = Platform.OS;
    Platform.OS = 'web';
    return {
      scrollIntoView,
      restore: () => {
        Platform.OS = original;
        delete g.window;
        delete g.document;
      },
    };
  }

  it('scrolls to the hash target on web, smoothly', async () => {
    const web = webWith('#post-n1', false);
    await render(<NewsScreen />);
    expect(web.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    web.restore();
  });

  it('does not animate under reduced motion', async () => {
    const web = webWith('#post-n1', true);
    await render(<NewsScreen />);
    expect(web.scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' });
    web.restore();
  });

  it('does nothing without a matching hash, or on native', async () => {
    const none = webWith('#other', false);
    await render(<NewsScreen />);
    expect(none.scrollIntoView).not.toHaveBeenCalled();
    none.restore();
    const native = webWith('#post-n1', false);
    Platform.OS = 'android';
    await render(<NewsScreen />);
    expect(native.scrollIntoView).not.toHaveBeenCalled();
    native.restore();
  });
});
