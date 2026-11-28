import { expect, test, type Page } from '@playwright/test';

import { expectNoAxeViolations } from './support/axe';
import { mockCatalog, PRESENTATION } from './support/catalog-mocks';
import { contrast, parseAlpha, parseRgb } from './support/colour';
import { enforceProductionCsp } from './support/csp';
import { expectNoRawErrors } from './support/no-raw-errors';
import { inBothThemes } from './support/themes';

// A 1x1 white PNG, stretched by the photo's cover fit.
const WHITE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

type ShiftEntry = {
  value: number;
  startTime: number;
  sources: { node: string; previousRect: string; currentRect: string }[];
};

/** CLS as web-vitals defines it: the largest window (gaps < 1 s, at most 5 s) of shift values. */
function sessionWindowCls(shifts: { value: number; startTime: number }[]): number {
  let max = 0;
  let windowSum = 0;
  let first = 0;
  let last = 0;
  shifts.forEach((s, i) => {
    if (i > 0 && s.startTime - last < 1000 && s.startTime - first < 5000) {
      windowSum += s.value;
    } else {
      windowSum = s.value;
      first = s.startTime;
    }
    last = s.startTime;
    max = Math.max(max, windowSum);
  });
  return max;
}

/** The mocked catalog with a hero photo; the white image is served after `delayMs`. */
async function mockCatalogWithPhoto(page: Page, delayMs = 0): Promise<void> {
  await mockCatalog(page, {
    overrides: {
      '/api/v1/presentation': (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ...PRESENTATION,
            heroImage: { id: 'img-1', altText: { fr: 'Salle lumineuse', en: null } },
          }),
        }),
    },
  });
  // Registered after the catalog mock, so it wins for the media paths.
  await page.route('**/api/v1/media/**', async (route) => {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({ status: 200, contentType: 'image/png', body: WHITE_PNG });
  });
}

// US1: a visitor is drawn in and finds a class quickly (T042, quickstart walkthrough 1).
inBothThemes('home', () => {
  test('hero, next classes, availability, and a class in one tap (AS1–AS3)', async ({ page }) => {
    const csp = await enforceProductionCsp(page);
    // FR-024: the h1 is the owner's home title, else the studio name. The studio name can come
    // from the deployed boot data rather than the mocks, so the test sets a home title.
    await mockCatalog(page, {
      overrides: {
        '/api/v1/presentation': (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ...PRESENTATION, homeTitle: 'Bienvenue chez Iris' }),
          }),
      },
    });
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/');

    const hero = page.getByRole('heading', { name: 'Bienvenue chez Iris', level: 1 });
    await expect(hero).toBeInViewport();
    await expect(page.getByText('Un yoga doux et attentif')).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Trouver un cours' })).toBeInViewport();

    // The section lists ClassRows (as on /schedule): a link named "title, time" and, in the
    // same row, the teacher and the booking action.
    const almostFull = page.getByRole('link', { name: /Vinyasa du soir/ });
    const row = page.getByRole('article').filter({ has: almostFull });
    await expect(almostFull).toContainText(/18 h 30/);
    await expect(row.getByText('Maya Chen')).toBeVisible();
    await expect(page.getByRole('link', { name: /Yin & méditation/ })).toBeVisible();

    await expectNoAxeViolations(page);
    await almostFull.click();
    await expect(page).toHaveURL(/\/classes\/class-almost$/);
    expect(csp.violations).toEqual([]);
  });

  // US10 (T071, T124, T127, T139; FR-021, FR-022, FR-024): readable hero, colour roles in light
  // and dark. With a photo below 768 px the text sits on a surface sheet that overlaps the
  // photo's lower edge (nothing over the photo), so the text is checked against the sheet's own
  // background. Route mocks only: no seeded data.
  test('hero title and tagline keep 4.5:1 on the sheet below a photo (FR-024, FR-022)', async ({
    page,
  }) => {
    await mockCatalogWithPhoto(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/');
    await expect(page.getByTestId('hero-headline')).toBeVisible();
    await expect(page.getByTestId('hero-sheet')).toHaveCount(1);
    await expect(page.getByTestId('hero-scrim')).toHaveCount(0);
    const { title, tagline, sheet, sheetTop, photoBottom } = await page.evaluate(() => {
      const colour = (selector: string) =>
        getComputedStyle(document.querySelector(selector) as HTMLElement).color;
      const sheetEl = document.querySelector('[data-testid="hero-sheet"]') as HTMLElement;
      const photoEl = document.querySelector('[data-testid="hero-photo"]') as HTMLElement;
      return {
        title: colour('[data-testid="hero"] h1'),
        tagline: colour('[data-testid="hero-headline"]'),
        sheet: getComputedStyle(sheetEl).backgroundColor,
        sheetTop: sheetEl.getBoundingClientRect().top,
        photoBottom: photoEl.getBoundingClientRect().bottom,
      };
    });
    expect(parseAlpha(sheet)).toBe(1);
    expect(contrast(parseRgb(title), parseRgb(sheet))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(parseRgb(tagline), parseRgb(sheet))).toBeGreaterThanOrEqual(4.5);
    expect(sheetTop).toBeLessThan(photoBottom);
  });

  test('without a photo the hero has no scrim and its text is readable on the band (FR-024)', async ({
    page,
  }) => {
    await mockCatalog(page);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/');
      await expect(page.getByTestId('hero-headline')).toBeVisible();
      await expect(page.getByTestId('hero-scrim')).toHaveCount(0);
      const { title, tagline, band } = await page.evaluate(() => {
        const colour = (selector: string) =>
          getComputedStyle(document.querySelector(selector) as HTMLElement).color;
        const hero = document.querySelector('[data-testid="hero"]') as HTMLElement;
        return {
          title: colour('[data-testid="hero"] h1'),
          tagline: colour('[data-testid="hero-headline"]'),
          band: getComputedStyle(hero).backgroundColor,
        };
      });
      expect(contrast(parseRgb(title), parseRgb(band))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(parseRgb(tagline), parseRgb(band))).toBeGreaterThanOrEqual(4.5);
    }
  });

  // T130 (FR-024b): bands follow their content. The mock has several classes, teachers, news
  // and a published offer, so the four card sections show and all sit on the surface tone.
  test('sections holding cards render the surface band tone (FR-024b)', async ({ page }) => {
    await mockCatalog(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Prochains cours' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Nos professeurs' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Actualités', level: 2 })).toBeVisible();
    await expect(page.getByTestId('home-pricing')).toBeVisible();
    const sections = page.locator('[data-testid="home-section"], [data-testid="home-pricing"]');
    await expect(sections).toHaveCount(4);
    const { backgrounds, surface } = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.backgroundColor = getComputedStyle(document.documentElement)
        .getPropertyValue('--color-surface')
        .trim();
      document.body.appendChild(probe);
      const surfaceRgb = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        surface: surfaceRgb,
        backgrounds: Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-testid="home-section"], [data-testid="home-pricing"]',
          ),
          (el) => getComputedStyle(el).backgroundColor,
        ),
      };
    });
    expect(backgrounds).toEqual([surface, surface, surface, surface]);
  });

  // T128 (FR-024b): the whole card is one link; /news scrolls the post into view.
  test('a home news card is one link to its post, which the news page scrolls to (FR-024b)', async ({
    page,
  }) => {
    await mockCatalog(page);
    await page.goto('/');
    const card = page.getByTestId('home-news-card').nth(1);
    await expect(card).toBeVisible();
    await expect(card.getByRole('link')).toHaveCount(0);
    await expect(card).toHaveAttribute('href', /\/news#post-news-2$/);
    await card.click();
    await expect(page).toHaveURL(/\/news#post-news-2$/);
    await expect(page.locator('#post-news-2')).toBeInViewport();
  });

  // T131 (FR-024, FR-041a): below 768 px the hero photo box is at least 4:3.
  test('below 768 px the hero photo box is at least 4:3 (FR-024)', async ({ page }) => {
    await mockCatalogWithPhoto(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/');
    // The loading placeholder has the same test ID and is swapped for the real hero (and the
    // layout switches to the stacked one after the resize), so wait for the real hero and read
    // the box once it is attached.
    await expect(page.getByTestId('hero-loading')).toHaveCount(0);
    const box = page.getByTestId('hero').getByTestId('hero-photo');
    await expect(box).toBeVisible();
    const size = await box.boundingBox();
    expect(size, 'the hero photo box is attached').not.toBeNull();
    expect(size!.width).toBeGreaterThan(300);
    expect(size!.height).toBeGreaterThanOrEqual(size!.width * 0.75 - 1);
  });

  // T127: layout shift of the home page, with and without a hero photo (the photo is served
  // late, so its box must already be reserved). Same 0.1 budget as page-load.spec.ts, which
  // measures the deployed stack; this one uses route mocks.
  for (const width of [390, 1280]) {
    for (const withPhoto of [false, true]) {
      test(`the home page at ${width} px${withPhoto ? ' with a hero photo' : ''} shifts less than 0.1 (SC-006)`, async ({
        page,
      }, testInfo) => {
        await page.addInitScript(() => {
          type Shift = {
            value: number;
            startTime: number;
            sources: { node: string; previousRect: string; currentRect: string }[];
          };
          const w = window as unknown as { __cls: number; __shifts: Shift[] };
          w.__cls = 0;
          w.__shifts = [];
          const rect = (r: DOMRectReadOnly) =>
            [r.x, r.y, r.width, r.height].map((n) => Math.round(n)).join(',');
          const describe = (node: Node | null) => {
            if (!node) return 'null';
            const el = (node.nodeType === 1 ? node : node.parentElement) as HTMLElement | null;
            if (!el) return 'unknown';
            const id = el.getAttribute('data-testid') ?? el.id;
            const cls = (el.getAttribute('class') ?? '').slice(0, 60);
            return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''}${cls ? `.${cls}` : ''}`;
          };
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as (PerformanceEntry & {
              value: number;
              hadRecentInput: boolean;
              sources?: {
                node: Node | null;
                previousRect: DOMRectReadOnly;
                currentRect: DOMRectReadOnly;
              }[];
            })[]) {
              if (entry.hadRecentInput) continue;
              w.__cls += entry.value;
              w.__shifts.push({
                value: entry.value,
                startTime: entry.startTime,
                sources: (entry.sources ?? []).map((s) => ({
                  node: describe(s.node),
                  previousRect: rect(s.previousRect),
                  currentRect: rect(s.currentRect),
                })),
              });
            }
          }).observe({ type: 'layout-shift', buffered: true });
        });
        if (withPhoto) await mockCatalogWithPhoto(page, 300);
        else await mockCatalog(page);
        await page.setViewportSize({ width, height: 800 });
        await page.goto('/');
        await expect(page.getByRole('heading', { name: 'Prochains cours' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Actualités', level: 2 })).toBeVisible();
        await page.waitForTimeout(1000);
        const { sum, shifts } = await page.evaluate(() => {
          const w = window as unknown as {
            __cls: number;
            __shifts: { value: number; startTime: number; sources: unknown[] }[];
          };
          return { sum: w.__cls, shifts: w.__shifts };
        });
        await testInfo.attach('layout-shifts', {
          body: JSON.stringify(shifts, null, 2),
          contentType: 'application/json',
        });
        for (const s of shifts as ShiftEntry[]) {
          const where = s.sources
            .map((x) => `${x.node} ${x.previousRect} -> ${x.currentRect}`)
            .join(' | ');
          console.log(`layout-shift ${s.value.toFixed(4)} @${Math.round(s.startTime)}ms ${where}`);
        }
        const cls = sessionWindowCls(shifts);
        console.log(`CLS session window ${cls.toFixed(4)}, raw sum ${sum.toFixed(4)}`);
        expect(cls).toBeLessThan(0.1);
      });
    }
  }

  test('the home page shows no practical information section: it is footer-only (T090)', async ({
    page,
  }) => {
    await mockCatalog(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Prochains cours' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Informations pratiques' })).toHaveCount(0);
    await expect(
      page.getByTestId('footer-section-hours').getByRole('heading', { name: 'Horaires et accès' }),
    ).toBeAttached();
  });

  test('card sections sit on the surface role and no large area uses an accent colour (FR-021, FR-022a)', async ({
    page,
  }) => {
    await mockCatalog(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Prochains cours' })).toBeVisible();
    const result = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const toRgb = (name: string) => {
        const probe = document.createElement('div');
        probe.style.backgroundColor = root.getPropertyValue(`--color-${name}`).trim();
        document.body.appendChild(probe);
        const value = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return value;
      };
      const heading = Array.from(document.querySelectorAll('h2')).find(
        (node) => node.textContent?.trim() === 'Prochains cours',
      ) as HTMLElement;
      let node: HTMLElement | null = heading;
      let sectionBg = '';
      while (node) {
        const bg = getComputedStyle(node).backgroundColor;
        if (bg !== 'rgba(0, 0, 0, 0)') {
          sectionBg = bg;
          break;
        }
        node = node.parentElement;
      }
      const accents = [toRgb('accent'), toRgb('secondary')];
      const large = Array.from(document.querySelectorAll<HTMLElement>('body *')).filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width * box.height > 0.1 * innerWidth * innerHeight;
      });
      return {
        sectionBg,
        expected: toRgb('surface'),
        accentFills: large
          .filter((el) => accents.includes(getComputedStyle(el).backgroundColor))
          .map((el) => el.tagName),
      };
    });
    expect(result.sectionBg).toBe(result.expected);
    expect(result.accentFills).toEqual([]);
  });

  test('no classes shows a friendly empty state (AS4)', async ({ page }) => {
    await mockCatalog(page, { classes: [] });
    await page.goto('/');
    await expect(page.getByText('Aucun cours n’est programmé pour le moment')).toBeVisible();
  });

  test('a failing service shows a plain error with Retry, never a code (AS5)', async ({ page }) => {
    let calls = 0;
    await mockCatalog(page, {
      overrides: {
        '/api/v1/classes': (route) => {
          calls += 1;
          return route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: '{"status":503}',
          });
        },
      },
    });
    await page.goto('/');
    const retry = page.getByRole('button', { name: 'Réessayer' }).first();
    await expect(retry).toBeVisible();
    await expectNoRawErrors(page);
    const before = calls;
    await retry.click();
    await expect.poll(() => calls).toBeGreaterThan(before);
  });
});

test('opens in French whatever the browser language, and switching keeps the scroll (FR-047)', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  await mockCatalog(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(page.getByRole('heading', { name: 'Prochains cours' })).toBeVisible();

  await page.getByRole('heading', { name: 'Nos professeurs' }).scrollIntoViewIfNeeded();
  const wide = (page.viewportSize()?.width ?? 0) >= 1024;
  if (!wide) await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
  await page.getByRole('radio', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'Next classes' })).toBeAttached();
  await expect(page.getByText('Gentle, attentive yoga')).toBeAttached();
  // Text lengths change with the language, so the offset moves a little; the reader's place
  // (the section they were looking at) must stay on screen rather than jump back to the top.
  await expect(page.getByRole('heading', { name: 'Our teachers' })).toBeInViewport();
  await context.close();
});
