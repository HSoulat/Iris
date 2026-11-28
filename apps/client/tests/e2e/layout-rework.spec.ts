import type { Page, Route } from '@playwright/test';
import { expect, test as plain } from '@playwright/test';

import { reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { mockCatalog } from './support/catalog-mocks';
import { expectMinTargetSize } from './support/target-size';
import { inBothThemes } from './support/themes';

// Feature 007, Phase 16 (US10, T140 and T142): the modern layout rework applies to every screen.
//
// T140 (SC-015, FR-068, FR-070): every route of apps/client/app/** opened as the role that may
// see it has exactly one h1, rendered by PageHeader, does not scroll horizontally at 390 px (and
// not at 1280 px), and shows the shared loading, empty and error states when they are forced.
// T142 (FR-070a): the confirmation message (toast) journey on a real save.
//
// Tests carry a role tag in their title, so one group runs on its own:
//   --grep "@public"   --grep "@auth"   --grep "@student"   --grep "@admin"   --grep "@toast"
// Every title also names the route. Public and auth screens run on route mocks (catalog-mocks);
// student and admin screens need a deployed stack with test sign-in (PLAYWRIGHT_BASE_URL) and
// skip otherwise. Most assertions fail until the Stream H rework (T143 to T145) reaches the
// screen; that is intended.

const DEPLOYED = Boolean(process.env.PLAYWRIGHT_BASE_URL);

/** A well-formed id that no record has, to reach a detail screen's not-found state. */
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 900 };

type Runner = (title: string, body: (args: { page: Page }) => Promise<void>) => void;
type Role = 'public' | 'auth' | 'student' | 'admin';
type Who = 'owner' | 'student1';
type RouteCase = {
  role: Role;
  /** `:classId` is a class of the deployed stack (any bookable one), `:unknown` matches no record. */
  path: string;
  /** Test account for student and admin routes (the owner may open every admin screen). */
  who?: Who;
  /** Why the screen is reached in its not-found or empty state, when it is. */
  note?: string;
  /** Screens that list records through the shared RecordList: row actions are checked (SC-015). */
  rowActions?: boolean;
  /** The h1 is not in a PageHeader (page-header-row), e.g. the home hero (010). */
  noPageHeaderRow?: boolean;
};

// The one route table. Detail routes that need a record use a class of the deployed stack when
// one exists (as accessibility.spec.ts does) and the not-found state otherwise. Booking, pass,
// news, page and invitation records are not created here: creating them needs payments or
// writes to the deployed database, so those routes assert the not-found state of the screen.
const ROUTES: RouteCase[] = [
  // Public site: route mocks (catalog-mocks.ts), class and page ids from the mocks.
  { role: 'public', path: '/', noPageHeaderRow: true },
  { role: 'public', path: '/about' },
  { role: 'public', path: '/news' },
  { role: 'public', path: '/schedule' },
  { role: 'public', path: '/teachers' },
  { role: 'public', path: '/classes' },
  { role: 'public', path: '/classes/class-almost' },
  { role: 'public', path: '/pages/about' },
  { role: 'public', path: '/legal/cancellation' },
  { role: 'public', path: '/legal/privacy' },
  { role: 'public', path: '/legal/terms' },
  // Sign-in area. The invitation screen has no token here: its invalid-link state.
  { role: 'auth', path: '/sign-in' },
  { role: 'auth', path: '/register' },
  { role: 'auth', path: '/invitations/accept', note: 'no token: invalid invitation state' },
  // Student area (student1; the account must have accepted the current agreement).
  { role: 'student', who: 'student1', path: '/agreement' },
  { role: 'student', who: 'student1', path: '/account' },
  { role: 'student', who: 'student1', path: '/account/data' },
  { role: 'student', who: 'student1', path: '/account/delete' },
  { role: 'student', who: 'student1', path: '/account/notifications' },
  { role: 'student', who: 'student1', path: '/bookings' },
  { role: 'student', who: 'student1', path: `/bookings/${UNKNOWN_ID}`, note: 'not-found state' },
  { role: 'student', who: 'student1', path: '/book/:classId' },
  {
    role: 'student',
    who: 'student1',
    path: '/book/:classId/return',
    note: 'no payment parameters',
  },
  { role: 'student', who: 'student1', path: '/passes' },
  { role: 'student', who: 'student1', path: `/passes/${UNKNOWN_ID}`, note: 'not-found state' },
  { role: 'student', who: 'student1', path: '/vouchers/apply' },
  { role: 'student', who: 'student1', path: '/waitlist' },
  // Admin area (owner).
  { role: 'admin', who: 'owner', path: '/admin' },
  { role: 'admin', who: 'owner', path: '/admin/account' },
  { role: 'admin', who: 'owner', path: '/admin/account/notification-preferences' },
  { role: 'admin', who: 'owner', path: '/admin/bookings' },
  { role: 'admin', who: 'owner', path: '/admin/content', rowActions: true },
  { role: 'admin', who: 'owner', path: '/admin/content/media', rowActions: true },
  {
    role: 'admin',
    who: 'owner',
    path: `/admin/content/news/${UNKNOWN_ID}`,
    note: 'not-found state',
  },
  {
    role: 'admin',
    who: 'owner',
    path: `/admin/content/pages/${UNKNOWN_ID}`,
    note: 'not-found state',
  },
  { role: 'admin', who: 'owner', path: '/admin/finance' },
  { role: 'admin', who: 'owner', path: '/admin/finance/adjustments' },
  { role: 'admin', who: 'owner', path: '/admin/offers', rowActions: true },
  { role: 'admin', who: 'owner', path: '/admin/rosters' },
  { role: 'admin', who: 'owner', path: '/admin/rosters/:classId', rowActions: true },
  { role: 'admin', who: 'owner', path: '/admin/rosters/:classId/attendance' },
  { role: 'admin', who: 'owner', path: '/admin/schedule' },
  { role: 'admin', who: 'owner', path: '/admin/schedule/new' },
  { role: 'admin', who: 'owner', path: '/admin/schedule/levels' },
  { role: 'admin', who: 'owner', path: '/admin/schedule/:classId' },
  { role: 'admin', who: 'owner', path: '/admin/security' },
  { role: 'admin', who: 'owner', path: '/admin/settings' },
  { role: 'admin', who: 'owner', path: '/admin/settings/agreement' },
  { role: 'admin', who: 'owner', path: '/admin/appearance' },
  { role: 'admin', who: 'owner', path: '/admin/team' },
];

/** The id of any class on the deployed stack, or an unknown id (not-found state). */
async function someClassId(page: Page): Promise<string> {
  const from = new Date().toISOString();
  const response = await page.request.get(
    `/api/v1/classes?from=${encodeURIComponent(from)}&limit=1`,
  );
  if (!response.ok()) return UNKNOWN_ID;
  return ((await response.json()) as { items: { id: string }[] }).items[0]?.id ?? UNKNOWN_ID;
}

async function resolvePath(page: Page, path: string): Promise<string> {
  return path.includes(':classId') ? path.replace(':classId', await someClassId(page)) : path;
}

/** Open the route as its role: public and auth on mocks, the others signed in on a deployed stack. */
async function open(page: Page, route: RouteCase): Promise<string> {
  if (route.role === 'public' || route.role === 'auth') {
    await mockCatalog(page);
    await page.goto(route.path);
    return route.path;
  }
  await signInAs(page, route.who ?? 'student1');
  await reverifyIfNeeded(page);
  const path = await resolvePath(page, route.path);
  await page.goto(path);
  return path;
}

async function expectNoHorizontalScroll(page: Page, width: number, settle = true): Promise<void> {
  // The loading-state tests hold a request open on purpose, so the network never goes idle.
  if (settle) await page.waitForLoadState('networkidle');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow in px at ${width} px wide`).toBeLessThanOrEqual(0);
}

/** FR-070: exactly one h1 on the page, and PageHeader (page-header-row) renders it. */
async function expectSinglePageHeaderH1(page: Page, inPageHeader = true): Promise<void> {
  await expect(page.locator('h1').first()).toBeVisible();
  await expect(page.locator('h1')).toHaveCount(1);
  if (!inPageHeader) return;
  await expect(page.locator('[data-testid="page-header-row"] h1')).toHaveCount(1);
}

function layoutTests(role: Role, run: Runner): void {
  for (const route of ROUTES.filter((r) => r.role === role)) {
    const label = `${route.path}${route.note ? ` (${route.note})` : ''}`;
    run(`@${role} ${label}: one PageHeader h1, no horizontal scroll`, async ({ page }) => {
      await page.setViewportSize(LAPTOP);
      await open(page, route);
      await expectSinglePageHeaderH1(page, !route.noPageHeaderRow);
      await expectNoHorizontalScroll(page, LAPTOP.width);
      await page.setViewportSize(PHONE);
      await expectSinglePageHeaderH1(page, !route.noPageHeaderRow);
      await expectNoHorizontalScroll(page, PHONE.width);
    });
    if (route.rowActions) {
      run(`@${role} ${route.path}: row actions are at least 24 px (SC-015)`, async ({ page }) => {
        await page.setViewportSize(LAPTOP);
        await open(page, route);
        const actions = page.getByRole('button', { name: /^(Actions pour|Actions for) / });
        test.skip((await actions.count()) === 0, 'no record with row actions in this environment');
        await expectMinTargetSize(actions);
        await page.setViewportSize(PHONE);
        await expectMinTargetSize(
          page.getByRole('button', { name: /^(Actions pour|Actions for) / }),
        );
      });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Forced loading, empty and error states (shared LoadingSkeleton, EmptyState, ErrorState).
// ---------------------------------------------------------------------------------------------

type StateKind = 'loading' | 'empty' | 'error';
type PageBody = { items: unknown[]; page: { nextCursor: null } };
const EMPTY_PAGE: PageBody = { items: [], page: { nextCursor: null } };

type StateCase = {
  role: Role;
  path: string;
  who?: Who;
  /** Request pattern of the screen's data call (public: the path from catalog-mocks). */
  api: string | RegExp;
  /** Body of an empty answer. */
  empty: unknown;
  /** Title of the screen's empty state (its heading level follows the page's). */
  emptyTitle: RegExp;
};

const STATE_CASES: StateCase[] = [
  {
    role: 'public',
    path: '/schedule',
    api: '/api/v1/classes',
    empty: EMPTY_PAGE,
    emptyTitle: /^Aucun cours/,
  },
  {
    role: 'public',
    path: '/classes',
    api: '/api/v1/classes',
    empty: EMPTY_PAGE,
    emptyTitle: /^Aucun cours/,
  },
  {
    role: 'public',
    path: '/news',
    api: '/api/v1/news',
    empty: EMPTY_PAGE,
    emptyTitle: /^Aucune actualité/,
  },
  {
    role: 'public',
    path: '/teachers',
    api: '/api/v1/teachers',
    empty: { items: [] },
    emptyTitle: /profils des professeurs/,
  },
  {
    role: 'student',
    who: 'student1',
    path: '/bookings',
    api: /\/api\/v1\/bookings(\?.*)?$/,
    empty: EMPTY_PAGE,
    emptyTitle: /^Aucune réservation/,
  },
  {
    role: 'student',
    who: 'student1',
    path: '/passes',
    api: /\/api\/v1\/passes(\?.*)?$/,
    empty: { items: [] },
    emptyTitle: /pas encore de carte/,
  },
  {
    role: 'student',
    who: 'student1',
    path: '/waitlist',
    api: /\/api\/v1\/waitlist(\?.*)?$/,
    empty: EMPTY_PAGE,
    emptyTitle: /aucune liste d’attente/,
  },
  // The admin data endpoint is the class list (planning.spec.ts); unverified for these screens.
  {
    role: 'admin',
    who: 'owner',
    path: '/admin/rosters',
    api: /\/api\/v1\/admin\/classes(\?.*)?$/,
    empty: EMPTY_PAGE,
    emptyTitle: /^Aucun cours/,
  },
  {
    role: 'admin',
    who: 'owner',
    path: '/admin/schedule',
    api: /\/api\/v1\/admin\/classes(\?.*)?$/,
    empty: EMPTY_PAGE,
    emptyTitle: /^Aucun cours/,
  },
];

async function force(page: Page, c: StateCase, kind: StateKind): Promise<void> {
  const handler = async (route: Route) => {
    if (kind === 'loading') return new Promise<void>(() => {}); // the request never answers
    const [status, body] =
      kind === 'error' ? [500, { title: 'Server error', status: 500 }] : [200, c.empty];
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  };
  if (c.role === 'public') {
    const url = typeof c.api === 'string' ? c.api : '';
    await mockCatalog(page, {
      overrides: {
        [url]:
          kind === 'loading'
            ? handler
            : {
                status: kind === 'error' ? 500 : 200,
                body: kind === 'error' ? { title: 'Server error', status: 500 } : c.empty,
              },
      },
    });
    return;
  }
  await signInAs(page, c.who ?? 'student1');
  await reverifyIfNeeded(page);
  await page.route(c.api, handler);
}

function stateTests(role: Role, run: Runner): void {
  for (const c of STATE_CASES.filter((s) => s.role === role)) {
    for (const kind of ['loading', 'empty', 'error'] as const) {
      run(`@${role} ${c.path}: shared ${kind} state`, async ({ page }) => {
        await page.setViewportSize(PHONE);
        await force(page, c, kind);
        await page.goto(c.path);
        await expect(page.locator('h1').first()).toBeVisible();
        await expect(page.locator('h1')).toHaveCount(1);
        const retry = page.getByRole('button', { name: /^(Réessayer|Retry)$/ });
        if (kind === 'loading') {
          // LoadingSkeleton: role progressbar.
          await expect(page.getByRole('progressbar').first()).toBeVisible();
        } else if (kind === 'error') {
          // ErrorState: role alert with a retry button.
          await expect(page.getByRole('alert').filter({ has: retry })).toBeVisible();
        } else {
          // EmptyState has no test id: its title takes the page's heading level, so match the text.
          await expect(page.getByRole('heading', { name: c.emptyTitle }).first()).toBeVisible();
          await expect(page.getByRole('progressbar')).toHaveCount(0);
          await expect(page.getByRole('alert').filter({ has: retry })).toHaveCount(0);
        }
        await expectNoHorizontalScroll(page, PHONE.width, kind !== 'loading');
      });
    }
  }
}

inBothThemes('layout rework', () => {
  layoutTests('public', plain);
  layoutTests('auth', plain);
  stateTests('public', plain);

  test.describe('signed in', () => {
    test.skip(!DEPLOYED, 'requires a deployed stack with test sign-in');
    layoutTests('student', test);
    stateTests('student', test);
    layoutTests('admin', test);
    stateTests('admin', test);
  });
});

// ---------------------------------------------------------------------------------------------
// T142 (FR-070a): confirmation messages. The success toast comes from a real save: scheduling a
// class on /admin/schedule/new. The action ("Undo") and error toasts, which no screen shows
// yet, are covered by the toast unit tests in tests/unit/ui-patterns.test.tsx.
// ---------------------------------------------------------------------------------------------

let toastRun = 0;

/** Schedule a class (unique date) and return once the success toast is visible. */
async function saveWithToast(page: Page) {
  toastRun += 1;
  const date = new Date(
    Date.now() + (700 + toastRun * 3 + Math.floor(Math.random() * 300)) * 86_400_000,
  );
  const day = `${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}/${date.getUTCFullYear()}`;
  await page.setViewportSize(LAPTOP);
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);
  await page.goto('/admin/schedule/new');
  await page.getByLabel(/^Titre \*?$/).fill(`E2E toast ${Date.now()}`);
  const dateField = page.getByPlaceholder('Date au format jj/mm/aaaa');
  await dateField.fill(day);
  await dateField.blur();
  const timeField = page.getByPlaceholder('Heure au format 18:30');
  await timeField.fill('18:00');
  await timeField.blur();
  await page.getByRole('radio', { name: '60 min' }).click();
  await page.getByRole('button', { name: 'Programmer le cours' }).click();
  const body = page.getByTestId('toast-body');
  await expect(body).toBeVisible();
  return body;
}

inBothThemes('layout rework: toast @toast', () => {
  test.skip(!DEPLOYED, 'requires a deployed stack with test sign-in');

  test('@toast a success toast is polite, does not shift the layout, has a named close button', async ({
    page,
  }) => {
    const body = await saveWithToast(page);
    const overlay = page.getByTestId('toast-overlay');
    await expect(overlay).toHaveAttribute('aria-live', 'polite');
    await expect(overlay.getByRole('status')).toBeVisible();
    await expect(overlay.getByRole('button', { name: /^(Fermer|Close)$/ })).toBeVisible();
    // Fixed overlay: it takes no room in the page flow.
    expect(await overlay.evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
    // Saving navigates to Planning: measure once that page has rendered and settled, so the same
    // h1 is measured with the toast open and after it closed.
    // The form page also has an h1 (scrolled down to its save button), so wait for the redirect.
    await page.waitForURL(/\/admin\/schedule\/?(\?.*)?$/);
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => window.scrollTo(0, 0));
    const measure = () =>
      page.evaluate(() => ({
        height: document.documentElement.scrollHeight,
        top: document.querySelector('main h1')?.getBoundingClientRect().top ?? -1,
      }));
    const withToast = await measure();
    await overlay.getByRole('button', { name: /^(Fermer|Close)$/ }).click();
    await expect(body).toBeHidden();
    expect(await measure(), 'page content moved when the toast closed').toEqual(withToast);
  });

  test('@toast a success toast hides after 5 s', async ({ page }) => {
    const body = await saveWithToast(page);
    await page.waitForTimeout(3500);
    await expect(body).toBeVisible();
    await expect(body).toBeHidden({ timeout: 3500 });
  });

  test('@toast a success toast stays while hovered, then hides', async ({ page }) => {
    const body = await saveWithToast(page);
    await body.hover();
    await page.waitForTimeout(6500);
    await expect(body).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(body).toBeHidden({ timeout: 7000 });
  });

  test('@toast a success toast stays while focused, then hides', async ({ page }) => {
    const body = await saveWithToast(page);
    await body.getByRole('button', { name: /^(Fermer|Close)$/ }).focus();
    await page.waitForTimeout(6500);
    await expect(body).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(body).toBeHidden({ timeout: 7000 });
  });
});
