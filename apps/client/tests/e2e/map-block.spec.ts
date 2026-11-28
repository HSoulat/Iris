import type { Browser, Page } from '@playwright/test';

import {
  csrfToken,
  expect,
  refreshCsrfToken,
  reverifyIfNeeded,
  signInAs,
  test,
} from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';
import { enforceProductionCsp } from './support/csp';

// Feature 011 (T046, SC-006, SC-007, FR-021 to FR-029): a visitor opens a public page with a map
// block. Nothing leaves for OpenStreetMap before the visitor accepts, the map box keeps its
// size when the map loads, and the page stays inside the production CSP and axe. The page is
// seeded through the admin API as the development owner and archived afterwards. Not run
// locally: the main session runs it on k3s after a deploy.
// beforeAll can run again in the same worker (retries) while an archived page keeps its slug,
// so the slug is generated inside beforeAll, not at module load.
let RUN = '';
let SLUG = '';
const MAP = '<div data-iris-map="" data-lat="48.8566" data-lon="2.3522" data-zoom="15"></div>';
// The same location and zoom in both bodies (data-model.md, "Content page body").
const BODY = (text: string) => `<p>${text}</p>${MAP}`;
const LOAD_MAP = /Afficher la carte|Load the map/;

let pageId = '';

async function asOwner(browser: Browser, body: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await signInAs(page, 'owner');
    await refreshCsrfToken(page);
    await reverifyIfNeeded(page);
    await body(page);
  } finally {
    await context.close();
  }
}

test.beforeAll(async ({ browser }) => {
  RUN = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  SLUG = `map-${RUN}`;
  await asOwner(browser, async (page) => {
    const response = await page.request.post('/api/v1/admin/pages', {
      data: {
        slug: SLUG,
        title: `Carte ${RUN}`,
        titleEn: `Map ${RUN}`,
        body: BODY('Venir au studio'),
        bodyEn: BODY('Come to the studio'),
        status: 'published',
      },
      headers: { 'X-CSRF-Token': csrfToken(page) },
    });
    expect(response.status(), await response.text()).toBe(201);
    pageId = ((await response.json()) as { id: string }).id;
  });
});

test.afterAll(async ({ browser }) => {
  if (!pageId) return;
  await asOwner(browser, async (page) => {
    await page.request.delete(`/api/v1/admin/pages/${pageId}`, {
      headers: { 'X-CSRF-Token': csrfToken(page) },
    });
  });
});

/** A fresh anonymous visitor on the map page, recording every request host. */
async function visit(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const hosts: string[] = [];
  page.on('request', (request) => hosts.push(new URL(request.url()).hostname));
  await page.goto(`/pages/${SLUG}`);
  await expect(page.getByTestId('map-box')).toBeVisible();
  return { context, page, hosts };
}

const osm = (hosts: string[]) => hosts.filter((host) => host.endsWith('openstreetmap.org'));

test('no request reaches OpenStreetMap before consent, and none ever reaches Nominatim (SC-006)', async ({
  browser,
}) => {
  const { context, page, hosts } = await visit(browser);
  await expect(page.getByRole('button', { name: LOAD_MAP })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(osm(hosts)).toEqual([]);

  await page.getByRole('button', { name: LOAD_MAP }).click();
  await expect(page.getByTestId('map-frame')).toBeAttached();
  expect(osm(hosts).length).toBeGreaterThan(0);
  expect(hosts).not.toContain('nominatim.openstreetmap.org');
  await context.close();
});

test('loading the map does not shift the layout (SC-007)', async ({ browser }) => {
  const { context, page } = await visit(browser);
  await page.evaluate(() => {
    const w = window as unknown as { __cls: number };
    w.__cls = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
      })[]) {
        if (!entry.hadRecentInput) w.__cls += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: false });
  });
  const before = await page.getByTestId('map-box').boundingBox();
  await page.getByRole('button', { name: LOAD_MAP }).click();
  await expect(page.getByTestId('map-frame')).toBeAttached();
  await page.waitForTimeout(1500);
  const after = await page.getByTestId('map-box').boundingBox();
  expect(after?.height).toBe(before?.height);
  const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
  expect(cls).toBeLessThan(0.01);
  await context.close();
});

test('the map page has no CSP violation and passes axe, before and after consent', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const csp = await enforceProductionCsp(page);
  await page.goto(`/pages/${SLUG}`);
  await expect(page.getByRole('button', { name: LOAD_MAP })).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByRole('button', { name: LOAD_MAP }).click();
  await expect(page.getByTestId('map-frame')).toBeAttached();
  await page.waitForTimeout(1500);
  expect(csp.violations).toEqual([]);
  await expectNoAxeViolations(page, 'main');
  await context.close();
});

// Feature 011 (T057, FR-034): the editor's location picker loads no tile before the editor opens
// the map, then loads tiles inside the production CSP, and a click on the map sets the
// coordinates. Nothing is saved: the page editor is left unsaved.
test('the editor map picker loads tiles only after "Open the map", inside the CSP (FR-034)', async ({
  browser,
}) => {
  await asOwner(browser, async (page) => {
    const csp = await enforceProductionCsp(page);
    const consoleCsp: string[] = [];
    page.on('console', (message) => {
      if (/content security policy/i.test(message.text())) consoleCsp.push(message.text());
    });
    const tiles: string[] = [];
    const failedTiles: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).hostname.endsWith('tile.openstreetmap.org')) {
        tiles.push(request.url());
      }
    });
    page.on('requestfailed', (request) => {
      if (new URL(request.url()).hostname.endsWith('tile.openstreetmap.org')) {
        failedTiles.push(request.url());
      }
    });

    await page.goto('/admin/content/pages/new');
    await page.getByTestId('toolbar-map').first().click();
    const dialog = page.getByTestId('map-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('map-open')).toBeVisible();
    await page.waitForTimeout(1000);
    expect(tiles).toEqual([]);

    await dialog.getByTestId('map-open').click();
    const canvas = dialog.getByTestId('map-location-canvas');
    await expect(canvas).toBeVisible();
    await expect.poll(() => tiles.length, { timeout: 15_000 }).toBeGreaterThan(0);
    const response = await page.waitForResponse(
      (candidate) => new URL(candidate.url()).hostname.endsWith('tile.openstreetmap.org'),
      { timeout: 15_000 },
    );
    expect(response.ok()).toBe(true);

    const latitude = dialog.getByTestId('map-latitude');
    const longitude = dialog.getByTestId('map-longitude');
    const before = [await latitude.inputValue(), await longitude.inputValue()];
    // The dialog is taller than a 720 px viewport: bring the map into view before clicking it.
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    if (!box) throw new Error('map canvas has no box');
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await expect
      .poll(async () => [await latitude.inputValue(), await longitude.inputValue()])
      .not.toEqual(before);

    expect(failedTiles).toEqual([]);
    expect(csp.violations).toEqual([]);
    expect(consoleCsp).toEqual([]);
  });
});
