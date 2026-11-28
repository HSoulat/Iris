import { describe, expect, it } from '@jest/globals';
import type { ContentPage, PublishedAppearance } from '@iris/api-client';

import { fitCount, footerPages, resolveNav } from '../../src/features/appearance/resolve-nav';
import { homeSectionOrder } from '../../src/features/appearance/home-sections';

// Feature 005 (T044, T061): menus, footer, and home sections follow the published appearance,
// and fall back to feature 002's order without one (FR-019).

function page(id: string, slug: string, title: string, label?: string): ContentPage {
  return {
    id,
    slug,
    title: { fr: title, en: null },
    body: { fr: '', en: null },
    navigationLabel: label ? { fr: label, en: null } : undefined,
    status: 'published',
    version: 1,
    publishedAt: null,
  };
}

const TARIFS = page('p1', 'tarifs', 'Tarifs');
const STUDIO = page('p2', 'le-studio', 'Le studio', 'Studio');

const PUBLISHED: PublishedAppearance = {
  isDefault: false,
  version: 2,
  tokens: { light: {}, dark: {} } as PublishedAppearance['tokens'],
  menu: [
    { kind: 'route', id: 'home', visible: true, locked: true },
    { kind: 'route', id: 'schedule', visible: true, locked: true },
    {
      kind: 'page',
      id: 'p2',
      visible: true,
      locked: false,
      page: { id: 'p2', slug: 'le-studio', label: { fr: 'Studio', en: null } },
    },
    { kind: 'route', id: 'teachers', visible: true, locked: false },
    {
      kind: 'external',
      id: 'e1',
      visible: true,
      locked: false,
      url: 'https://blog.test',
      label: { fr: 'Blog', en: null },
    },
  ],
  homeSections: [
    { key: 'teachers', visible: true },
    { key: 'upcoming_classes', visible: true },
  ],
  logo: null,
  hasIcon: false,
};

describe('navigation', () => {
  it('follows the published menu', () => {
    expect(resolveNav(PUBLISHED, [TARIFS, STUDIO]).map((entry) => entry.key)).toEqual([
      'home',
      'schedule',
      'page:p2',
      'teachers',
      'external:e1',
    ]);
    expect(footerPages(PUBLISHED, [TARIFS, STUDIO])).toEqual([STUDIO]);
  });

  it("uses feature 002's order without a published appearance", () => {
    const entries = resolveNav(null, [TARIFS, STUDIO]);
    expect(entries.map((entry) => entry.key)).toEqual([
      'home',
      'schedule',
      'teachers',
      'news',
      'pricing',
      'page:p1',
      'page:p2',
    ]);
    expect(entries[6]).toEqual({
      kind: 'page',
      key: 'page:p2',
      slug: 'le-studio',
      label: { fr: 'Studio', en: null },
    });
    expect(footerPages(null, [TARIFS, STUDIO])).toEqual([TARIFS, STUDIO]);
  });

  it('keeps links that fit and leaves room for "More"', () => {
    expect(fitCount([80, 80, 80], 300)).toBe(3);
    expect(fitCount([80, 80, 80, 80], 300, 96)).toBe(2);
    expect(fitCount([400], 300, 96)).toBe(0);
  });
});

describe('home sections', () => {
  it('lists the visible sections in published order, or the default order', () => {
    expect(homeSectionOrder(PUBLISHED)).toEqual(['teachers', 'upcoming_classes']);
    expect(homeSectionOrder(null)).toEqual([
      'next_class',
      'upcoming_classes',
      'teachers',
      'pricing',
      'news',
      'practical_info',
    ]);
  });
});
