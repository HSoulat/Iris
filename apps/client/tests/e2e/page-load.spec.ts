import type { Browser, BrowserContext, Page, Route } from '@playwright/test';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import {
  expect,
  reverifyIfNeeded,
  csrfToken,
  refreshCsrfToken,
  signInAs,
  test,
  type Who,
} from './fixtures/sign-in-as';
import {
  IRIS_LIGHT_PRIMARY,
  restoreAppearance,
  saveDraft,
  publish,
  snapshotPublishedAppearance,
  type AppearanceSnapshot,
} from './support/appearance';
import { THEMES, type Theme } from './support/themes';

/*
 * Feature 007 (T050, US11, FR-075 to FR-081, SC-015, SC-017, quickstart "Automated checks", G):
 * pages load without visual glitches. Written BEFORE the fix: against the build that was
 * deployed before T055-T061 it must fail (no `#iris-boot` block, no `@font-face`, the
 * render-blocking `/api/v1/appearance.css`, the "Iris" placeholder name, no start screen).
 *
 * Coverage and cost
 * - Routes: the list is built from `app/**` (the typed route list in `.expo/types` is stale and
 *   not used). Every route a role can open is loaded for signed-out, student, professor and
 *   owner; detail routes use one seeded item found through the API.
 * - Per route: one cold load (fresh page, nothing cached by the page) and one reload, each
 *   measured for layout shift, fonts at first contentful paint, the frame-by-frame check, and
 *   the sign-in of the role happens once per role. Those tests run in the light device scheme
 *   with a non-default preset published (ocean).
 * - Both appearances (light and dark device scheme) run only on the five routes of the US11
 *   Independent Test: home, schedule, a class detail, My bookings, admin Overview.
 * - "English off" `<html lang>`: `languages-off.spec.ts` keeps its helpers private, and
 *   importing the spec would register its tests, so this file switches the one studio setting
 *   itself through `PATCH /api/v1/admin/studio` in its own serial block and restores the
 *   original value in `afterAll`. Like `appearance.spec.ts`, `themed-public.spec.ts` and
 *   `languages-off.spec.ts`, it changes shared studio state: run with `--workers=1`.
 * - Blocking the boot fragment: the nginx server-side include cannot be blocked from the
 *   browser, so "fragment blocked" is exercised through its fallback, by aborting
 *   `/api/v1/appearance*` (the client must give up after 3 s and use the Iris palette).
 *
 * Needs a deployed stack with test sign-in (PLAYWRIGHT_BASE_URL); skipped otherwise.
 */
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');
// No retries: the route matrix runs ~15 min and its measurements are deterministic, so a retry
// only triples the time of a real failure.
test.describe.configure({ mode: 'serial', retries: 0 });

const FAMILIES = ['CormorantGaramond-SemiBold', 'SourceSans3-Regular', 'SourceSans3-SemiBold'];
const MAX_SHIFT = 0.1;
const BUDGET_MS = 3000;

// ---------------------------------------------------------------------------------------
// Routes, from app/**
// ---------------------------------------------------------------------------------------

const APP_DIR = join(__dirname, '..', '..', 'app');

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? routeFiles(full) : [full];
  });
}

/** `(group)/name/[param]/index.tsx` becomes `/name/:param`; layouts and groups are dropped. */
function toPath(file: string): { group: string; path: string } | null {
  const parts = relative(APP_DIR, file)
    .replace(/\.tsx?$/, '')
    .split(/[\\/]/);
  if (parts[parts.length - 1].startsWith('_')) return null;
  const group = /^\(.+\)$/.test(parts[0]) ? parts[0].slice(1, -1) : '';
  const segments = parts.filter((part) => !/^\(.+\)$/.test(part) && part !== 'index');
  return { group, path: `/${segments.join('/')}`.replace(/\[(\w+)\]/g, ':$1') };
}

const ROUTES = routeFiles(APP_DIR)
  .map(toPath)
  .filter((route): route is { group: string; path: string } => route !== null);

/** Routes of a group, minus any that need state this test cannot build (a payment return). */
function routesOf(group: string, skip: RegExp = /^$/): string[] {
  return ROUTES.filter((route) => route.group === group && !skip.test(route.path)).map(
    (route) => route.path,
  );
}

const PUBLIC_ROUTES = routesOf('public');
const AUTH_ROUTES = routesOf('auth', /invitations/); // accept needs a live invitation token
const STUDENT_ROUTES = routesOf('student', /\/return$/); // the payment return needs a checkout
// Professors manage classes and rosters but not the studio, money, team or security screens.
const PROFESSOR_ONLY = /^\/admin(\/(rosters.*|schedule.*|account.*))?$/;
const ADMIN_ROUTES = routesOf('admin');
const PROFESSOR_ROUTES = ADMIN_ROUTES.filter((path) => PROFESSOR_ONLY.test(path));

type Seeds = { classId: string; slug: string; bookingId: string; passId: string };
const NONE = 'unknown-item';

async function listIds(page: Page, url: string, key = 'id'): Promise<string | undefined> {
  const response = await page.request.get(url);
  if (!response.ok()) return undefined;
  const body = (await response.json()) as { items?: Record<string, string>[] };
  return body.items?.[0]?.[key];
}

/** One seeded item for each detail route (SC-015); falls back to an unknown id. */
async function seeds(page: Page): Promise<Seeds> {
  const from = encodeURIComponent(new Date().toISOString());
  return {
    classId: (await listIds(page, `/api/v1/classes?from=${from}&limit=1`)) ?? NONE,
    slug: (await listIds(page, '/api/v1/pages', 'slug')) ?? 'about',
    bookingId: (await listIds(page, '/api/v1/bookings')) ?? NONE,
    passId: (await listIds(page, '/api/v1/passes')) ?? NONE,
  };
}

function fill(path: string, ids: Seeds): string {
  return path
    .replace(':classId', ids.classId)
    .replace(':slug', ids.slug)
    .replace(':bookingId', ids.bookingId)
    .replace(':passId', ids.passId);
}

// ---------------------------------------------------------------------------------------
// The probe: runs in the page from the first script, before anything paints
// ---------------------------------------------------------------------------------------

type Probe = {
  shift: number;
  fcp: number | null;
  fontsAtFcp: boolean | null;
  irisFrames: number;
  nameLostFrames: number;
  nameSeen: boolean;
  firstFrameLang: string | null;
  frames: number;
  /** Each change of a watched value after the first painted frame: [t in ms, name, value]. */
  changes: [number, string, string][];
};

type ProbeArgs = { families: string[]; studioName: string };

function installProbe({ families, studioName }: ProbeArgs): void {
  const probe: Probe = {
    shift: 0,
    fcp: null,
    fontsAtFcp: null,
    irisFrames: 0,
    nameLostFrames: 0,
    nameSeen: false,
    firstFrameLang: null,
    frames: 0,
    changes: [],
  };
  (window as unknown as { __probe: Probe }).__probe = probe;
  const clean = (value: string) => value.replace(/["']/g, '');

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
      })[]) {
        if (!entry.hadRecentInput) probe.shift += entry.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name !== 'first-contentful-paint') continue;
        probe.fcp = entry.startTime;
        const faces = [...document.fonts];
        probe.fontsAtFcp =
          document.documentElement.classList.contains('iris-system-font') ||
          families.every((family) =>
            faces.some((face) => clean(face.family) === family && face.status === 'loaded'),
          );
      }
    }).observe({ type: 'paint', buffered: true });
  } catch {
    // An engine without these entry types reports null, which the assertions reject.
  }

  const last: Record<string, string> = {};
  const watch = (name: string, value: string) => {
    if (last[name] !== undefined && last[name] !== value) {
      probe.changes.push([performance.now(), name, `${last[name]} -> ${value}`]);
    }
    last[name] = value;
  };
  const frame = () => {
    const root = document.documentElement;
    if (root && document.body && performance.getEntriesByName('first-paint').length > 0) {
      probe.frames += 1;
      if (probe.firstFrameLang === null) probe.firstFrameLang = root.lang;
      watch('surface', getComputedStyle(root).getPropertyValue('--color-surface').trim());
      watch('appearance-class', root.className.replace(/\biris-system-font\b/, '').trim());
      watch('lang', root.lang);
      watch('font', getComputedStyle(document.body).fontFamily);
      const header = document.querySelector<HTMLElement>('header, [role="banner"]');
      const headerText = `${header?.innerText ?? ''} ${document.title}`;
      if (/\bIris\b/.test(headerText) && !/\bIris\b/.test(studioName)) probe.irisFrames += 1;
      if (studioName) {
        const has = headerText.includes(studioName);
        if (has) probe.nameSeen = true;
        else if (probe.nameSeen) probe.nameLostFrames += 1;
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

async function readProbe(page: Page): Promise<Probe> {
  return page.evaluate(() => (window as unknown as { __probe: Probe }).__probe);
}

/** Let the page settle past the 3 s budget so a late switch would be recorded. */
async function settle(page: Page, ms = BUDGET_MS + 700): Promise<void> {
  await page.waitForLoadState('load');
  await page.waitForTimeout(ms);
}

function expectClean(probe: Probe, label: string, expectedLang?: string): void {
  expect.soft(probe.frames, `${label}: frames were painted`).toBeGreaterThan(0);
  expect.soft(probe.shift, `${label}: layout shift`).toBeLessThanOrEqual(MAX_SHIFT);
  expect.soft(probe.fcp, `${label}: first contentful paint was observed`).not.toBeNull();
  expect
    .soft(probe.fontsAtFcp, `${label}: bundled fonts loaded at first contentful paint`)
    .toBe(true);
  expect
    .soft(probe.changes, `${label}: surface colour, appearance class, language or font changed`)
    .toEqual([]);
  expect.soft(probe.irisFrames, `${label}: frames showing the "Iris" placeholder`).toBe(0);
  expect.soft(probe.nameLostFrames, `${label}: frames where the studio name vanished`).toBe(0);
  if (expectedLang)
    expect
      .soft(probe.firstFrameLang, `${label}: <html lang> in the first frame`)
      .toBe(expectedLang);
}

// ---------------------------------------------------------------------------------------
// Setup helpers
// ---------------------------------------------------------------------------------------

async function newPage(
  browser: Browser,
  who: Who | null,
  scheme: Theme,
  studioName: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ colorScheme: scheme });
  const page = await context.newPage();
  if (who) {
    await signInAs(page, who);
    await reverifyIfNeeded(page);
  }
  await context.addInitScript(installProbe, { families: FAMILIES, studioName });
  return { context, page };
}

/** The current studio name, from the published appearance (absent before the fix). */
async function publishedName(browser: Browser): Promise<string> {
  const context = await browser.newContext();
  try {
    const response = await context.request.get('/api/v1/appearance');
    const body = (await response.json()) as { studioName?: string };
    return body.studioName ?? '';
  } finally {
    await context.close();
  }
}

/** Cold load then reload of every path; soft assertions name the failing route. */
async function checkRoutes(page: Page, paths: string[], ids: Seeds, lang?: string): Promise<void> {
  for (const path of paths) {
    const url = fill(path, ids);
    await page.goto(url);
    await settle(page);
    expectClean(await readProbe(page), `${url} cold`, lang);
    await page.reload();
    await settle(page);
    expectClean(await readProbe(page), `${url} reload`, lang);
  }
}

// ---------------------------------------------------------------------------------------
// The studio is published with a non-default preset for the whole file, then restored
// ---------------------------------------------------------------------------------------

let studioName = '';
let originalLanguage: boolean | null = null;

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

async function setEnglish(page: Page, enabled: boolean): Promise<void> {
  const response = await page.request.patch('/api/v1/admin/studio', {
    data: { secondaryLanguageEnabled: enabled },
    headers: { 'X-CSRF-Token': csrfToken(page) },
  });
  expect(response.status(), await response.text()).toBeLessThan(300);
}

// The owner's appearance is kept and put back (T189).
let snapshot: AppearanceSnapshot | undefined;

test.beforeAll(async ({ browser }) => {
  await asOwner(browser, async (page) => {
    snapshot = await snapshotPublishedAppearance(page);
    const current = await page.request.get('/api/v1/admin/studio');
    if (current.ok()) {
      originalLanguage =
        ((await current.json()) as { secondaryLanguageEnabled?: boolean })
          .secondaryLanguageEnabled ?? null;
    }
    await saveDraft(page, { palette: { kind: 'preset', presetId: 'ocean' } });
    await publish(page);
  });
  studioName = await publishedName(browser);
});

test.afterAll(async ({ browser }) => {
  await asOwner(browser, async (page) => {
    if (originalLanguage !== null) await setEnglish(page, originalLanguage);
    if (snapshot) await restoreAppearance(page, snapshot);
  });
});

test('the published appearance carries the studio name', () => {
  // Without it the client can only show a placeholder (FR-077).
  expect(studioName, 'GET /api/v1/appearance returns studioName').not.toBe('');
});

// ---------------------------------------------------------------------------------------
// Every route as every role (light device scheme, ocean preset)
// ---------------------------------------------------------------------------------------

test('signed out: every public and auth route', async ({ browser }) => {
  test.setTimeout(30 * 60_000);
  const { context, page } = await newPage(browser, null, 'light', studioName);
  try {
    await checkRoutes(page, [...PUBLIC_ROUTES, ...AUTH_ROUTES], await seeds(page));
  } finally {
    await context.close();
  }
});

test('student: every public and student route', async ({ browser }) => {
  test.setTimeout(30 * 60_000);
  const { context, page } = await newPage(browser, 'student1', 'light', studioName);
  try {
    await checkRoutes(page, [...PUBLIC_ROUTES, ...STUDENT_ROUTES], await seeds(page));
  } finally {
    await context.close();
  }
});

test('professor: every public and teaching route', async ({ browser }) => {
  test.setTimeout(30 * 60_000);
  const { context, page } = await newPage(browser, 'professor', 'light', studioName);
  try {
    await checkRoutes(page, [...PUBLIC_ROUTES, ...PROFESSOR_ROUTES], await seeds(page));
  } finally {
    await context.close();
  }
});

test('owner: every public and admin route', async ({ browser }) => {
  test.setTimeout(30 * 60_000);
  const { context, page } = await newPage(browser, 'owner', 'light', studioName);
  try {
    await checkRoutes(page, [...PUBLIC_ROUTES, ...ADMIN_ROUTES], await seeds(page));
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------------------
// Both appearances on the five routes of the US11 Independent Test
// ---------------------------------------------------------------------------------------

for (const scheme of THEMES) {
  test(`both appearances: the five key routes in ${scheme}`, async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    const groups: [Who | null, string[]][] = [
      [null, ['/', '/schedule', '/classes/:classId']],
      ['student1', ['/bookings']],
      ['owner', ['/admin']],
    ];
    for (const [who, paths] of groups) {
      const { context, page } = await newPage(browser, who, scheme, studioName);
      try {
        const ids = await seeds(page);
        await checkRoutes(page, paths, ids);
        // The published preset is the one painted: its primary is not the Iris default.
        const primary = await page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim(),
        );
        expect
          .soft(primary.toLowerCase(), `${scheme}: ocean preset in effect`)
          .not.toBe(IRIS_LIGHT_PRIMARY);
      } finally {
        await context.close();
      }
    }
  });
}

// ---------------------------------------------------------------------------------------
// English off: <html lang> is fr from the first frame
// ---------------------------------------------------------------------------------------

test.describe('English off', () => {
  test.beforeAll(async ({ browser }) => {
    await asOwner(browser, (page) => setEnglish(page, false));
  });
  // The file-level afterAll restores the original setting; also do it here so a later failure
  // in another block cannot leave English off.
  test.afterAll(async ({ browser }) => {
    if (originalLanguage !== null)
      await asOwner(browser, (page) => setEnglish(page, originalLanguage!));
  });

  test('<html lang> is fr from the first frame, even when English was chosen', async ({
    browser,
  }) => {
    test.setTimeout(5 * 60_000);
    const { context, page } = await newPage(browser, null, 'light', studioName);
    try {
      await page.addInitScript(() => window.localStorage.setItem('iris.language', 'en'));
      await checkRoutes(page, ['/', '/schedule', '/classes/:classId'], await seeds(page), 'fr');
    } finally {
      await context.close();
    }
  });
});

// ---------------------------------------------------------------------------------------
// Blocked boot data and fonts
// ---------------------------------------------------------------------------------------

test.describe('blocked boot data and fonts', () => {
  test('appearance blocked: neutral start screen, spinner after 1 s, Iris palette after 3 s', async ({
    browser,
  }) => {
    const { context, page } = await newPage(browser, null, 'light', studioName);
    try {
      // The nginx include of `/__iris_boot` cannot be blocked from the browser, so strip what it
      // inserted from the served page (the empty-stub case), then block the client's fallback,
      // `/api/v1/appearance` (and `.css`, `/icon`).
      await page.route(
        (url) => url.pathname === '/',
        async (route) => {
          const response = await route.fetch();
          const body = (await response.text())
            .replace(/<style>\s*\/\* Published studio appearance[\s\S]*?<\/style>/, '')
            .replace(/<script type="application\/json" id="iris-boot">[\s\S]*?<\/script>/, '');
          await route.fulfill({ response, body });
        },
      );
      // Unreachable, not refused: hang past the budget, as a timed-out Studio would. An
      // immediate abort lets the gate render at once and never shows the start screen.
      const hang = async (route: Route) => {
        await new Promise((resolve) => setTimeout(resolve, BUDGET_MS + 6000));
        await route.abort().catch(() => undefined);
      };
      await page.route('**/api/v1/appearance*', hang);
      await page.route('**/api/v1/appearance/**', hang);
      await page.goto('/', { waitUntil: 'commit' });

      await page.waitForTimeout(400);
      await expect(page.getByRole('status'), 'no spinner before 1 s').toHaveCount(0);
      await page.waitForTimeout(1300);
      await expect(
        page.getByRole('status').first(),
        'spinner with role=status after 1 s',
      ).toBeVisible();

      await page.waitForTimeout(BUDGET_MS + 500);
      const primary = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim(),
      );
      expect(primary.toLowerCase(), 'the Iris palette after 3 s').toBe(IRIS_LIGHT_PRIMARY);
      const probe = await readProbe(page);
      const late = probe.changes.filter(([t]) => t > BUDGET_MS + 300);
      expect(late, 'nothing switches after the budget').toEqual([]);
      await page.waitForTimeout(2000);
      const after = await readProbe(page);
      expect(
        after.changes.filter(([t]) => t > BUDGET_MS + 300),
        'no later switch',
      ).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('font files blocked: system font after 3 s, with no later swap', async ({ browser }) => {
    const { context, page } = await newPage(browser, null, 'light', studioName);
    try {
      await page.route(/\.(ttf|otf|woff2?)(\?.*)?$/, (route) => route.abort());
      await page.goto('/');
      await page.waitForTimeout(BUDGET_MS + 700);
      await expect(page.locator('html'), 'html.iris-system-font after 3 s').toHaveClass(
        /iris-system-font/,
      );
      const before = await readProbe(page);
      await page.waitForTimeout(3000);
      const after = await readProbe(page);
      const swaps = (probe: Probe) =>
        probe.changes.filter(([t, name]) => name === 'font' && t > BUDGET_MS + 300);
      expect(swaps(before), 'no font swap after the budget').toEqual([]);
      expect(swaps(after), 'no font swap later in the visit').toEqual([]);
    } finally {
      await context.close();
    }
  });
});

// ---------------------------------------------------------------------------------------
// Navigation: no settings request, the header stays
// ---------------------------------------------------------------------------------------

async function navigationCheck(page: Page, link: string, label: string): Promise<void> {
  const requests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/v1\/(appearance|studio)(\/|\.|$)/.test(path)) requests.push(path);
  });
  await settle(page, 1000);
  const before = requests.length;
  await page.evaluate(() => {
    const header = document.querySelector('header, [role="banner"]');
    if (!header) throw new Error('no header');
    const mark = window as unknown as { __header: Element; __headerMutations: number };
    mark.__header = header;
    mark.__headerMutations = 0;
    // The current-page bar (nav-current-*) moves to the new link by design; anything else
    // added or removed means the header was rebuilt.
    const isCurrentBar = (node: Node) =>
      node instanceof HTMLElement && (node.dataset.testid ?? '').startsWith('nav-current-');
    new MutationObserver((records) => {
      mark.__headerMutations += records.filter(
        (record) =>
          record.type === 'childList' &&
          ![...record.addedNodes, ...record.removedNodes].every(isCurrentBar),
      ).length;
    }).observe(header, { childList: true, subtree: true });
  });
  await page.locator(`a[href="${link}"]`).first().click();
  await page.waitForURL(`**${link}`);
  await page.waitForTimeout(1500);
  expect(requests.slice(before), `${label}: no settings request while navigating`).toEqual([]);
  const state = await page.evaluate(() => {
    const mark = window as unknown as { __header: Element; __headerMutations: number };
    const header = document.querySelector('header, [role="banner"]');
    return { same: header === mark.__header, mutations: mark.__headerMutations };
  });
  expect(state.same, `${label}: the header element is kept`).toBe(true);
  expect(state.mutations, `${label}: the header is not re-rendered`).toBe(0);
}

test('navigation: public site keeps its header and makes no settings request', async ({
  browser,
}) => {
  const { context, page } = await newPage(browser, null, 'light', studioName);
  try {
    await page.goto('/');
    await navigationCheck(page, '/schedule', 'public');
  } finally {
    await context.close();
  }
});

test('navigation: admin keeps its header and makes no settings request', async ({ browser }) => {
  const { context, page } = await newPage(browser, 'owner', 'light', studioName);
  try {
    await page.goto('/admin');
    await navigationCheck(page, '/admin/schedule', 'admin');
  } finally {
    await context.close();
  }
});
