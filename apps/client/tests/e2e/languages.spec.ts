import { test as plain, type Page } from '@playwright/test';

import { formatDate, formatMoney, formatTime } from '../../src/i18n/format';
import { expect, reverifyIfNeeded, signInAs, test, type Who } from './fixtures/sign-in-as';
import { defaultClasses, mockCatalog } from './support/catalog-mocks';

// Feature 002 (T144, SC-015, FR-047 to FR-049): every route of ui-contract.md in French and
// English as each role, with no leaked i18n key and no empty label; first visits open in
// French; untranslated English content carries the French-only tag; dates, times, and amounts
// match format.ts. Public routes run against route mocks everywhere; role routes need a
// deployed stack with test sign-in (PLAYWRIGHT_BASE_URL) and skip otherwise. Feature 007
// (T141, US10): the route lists cover every screen the rework changes that needs no record the
// test accounts lack; every route must render a heading (no lenient routes any more).

const LANGUAGES = ['fr', 'en'] as const;
type Lang = (typeof LANGUAGES)[number];
/** What an untranslated i18n key looks like when it reaches the screen. */
const KEY_PATTERN = /^[a-z]+(\.[a-z_]+)+$/;
const TIME_ZONE = 'Europe/Paris';

const PUBLIC_ROUTES = [
  '/',
  '/schedule',
  '/classes',
  '/classes/class-almost',
  '/teachers',
  '/news',
  '/pages/about',
  '/about',
  '/sign-in',
  '/register',
  '/legal/terms',
  '/legal/privacy',
  '/legal/cancellation',
];
const STUDENT_ROUTES = [
  '/bookings',
  '/waitlist',
  '/passes',
  '/account',
  '/account/notifications',
  '/account/data',
  '/account/delete',
  '/agreement',
  '/vouchers/apply',
];
const OWNER_ROUTES = [
  '/admin',
  '/admin/schedule',
  '/admin/schedule/new',
  '/admin/schedule/levels',
  '/admin/rosters',
  '/admin/bookings',
  '/admin/content',
  '/admin/content/media',
  '/admin/offers',
  '/admin/finance',
  '/admin/finance/adjustments',
  '/admin/team',
  '/admin/security',
  '/admin/settings',
  '/admin/settings/agreement',
  '/admin/appearance',
  '/admin/account',
  '/admin/account/notification-preferences',
];
const PROFESSOR_ROUTES = [
  '/admin',
  '/admin/schedule',
  '/admin/rosters',
  '/admin/content',
  '/admin/profile',
  '/admin/offers',
  '/admin/account',
  '/admin/finance', // reserved-for-owner screen
];

async function chooseLanguage(page: Page, language: Lang): Promise<void> {
  await page.addInitScript(
    (choice) => window.localStorage.setItem('iris.language', choice),
    language,
  );
}

/** Lines of visible text that look like an i18n key, and controls with no accessible name. */
async function findProblems(page: Page): Promise<{ keys: string[]; unlabeled: string[] }> {
  const text = await page.locator('body').innerText();
  const keys = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => KEY_PATTERN.test(line));
  const unlabeled = await page.evaluate(() => {
    const controls = document.querySelectorAll<HTMLElement>(
      'button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=radio], [role=tab], [role=switch]',
    );
    const missing: string[] = [];
    for (const control of controls) {
      const style = getComputedStyle(control);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      // Hidden from assistive technology (for example the native input behind a switch, whose
      // visible control carries the name): nothing to label.
      if (control.closest('[aria-hidden="true"]')) continue;
      const labelledBy = control.getAttribute('aria-labelledby');
      const name =
        control.getAttribute('aria-label') ||
        (labelledBy && document.getElementById(labelledBy)?.textContent) ||
        control.textContent ||
        control.getAttribute('title') ||
        (control as HTMLInputElement).placeholder ||
        (control.id && document.querySelector(`label[for="${control.id}"]`)?.textContent) ||
        control.closest('label')?.textContent ||
        control.querySelector('img[alt]:not([alt=""])')?.getAttribute('alt') ||
        '';
      if (!name.trim()) missing.push(control.outerHTML.slice(0, 120));
    }
    return missing;
  });
  return { keys, unlabeled };
}

async function crawl(page: Page, routes: string[], language: Lang): Promise<void> {
  for (const route of routes) {
    await page.goto(route);
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 15_000 });
    const problems = await findProblems(page);
    expect({ route, language, ...problems }).toEqual({ route, language, keys: [], unlabeled: [] });
  }
}

for (const language of LANGUAGES) {
  plain(`public routes in ${language} show no i18n key and no empty label`, async ({ page }) => {
    await chooseLanguage(page, language);
    await mockCatalog(page, { englishEnabled: true });
    await crawl(page, PUBLIC_ROUTES, language);
  });
}

plain(
  'every first visit opens in French whatever the browser language (FR-047)',
  async ({ browser }) => {
    for (const locale of ['en-US', 'de-DE', 'fr-FR']) {
      const context = await browser.newContext({ locale });
      const page = await context.newPage();
      await mockCatalog(page, { englishEnabled: true });
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
      await context.close();
    }
  },
);

plain(
  'English content without a translation shows the French-only tag (FR-049)',
  async ({ page }) => {
    await chooseLanguage(page, 'en');
    await mockCatalog(page, { englishEnabled: true });
    await page.goto('/news');
    // The mock's second news item has no English title.
    await expect(page.getByText('Available in French only').first()).toBeVisible();
    await chooseLanguage(page, 'fr');
    await page.goto('/news');
    await expect(page.getByText('Available in French only')).toHaveCount(0);
  },
);

for (const language of LANGUAGES) {
  plain(`class times and amounts match format.ts in ${language}`, async ({ page }) => {
    await chooseLanguage(page, language);
    const classes = defaultClasses();
    await mockCatalog(page, { classes, englishEnabled: true });
    const almost = classes.find((item) => item.id === 'class-almost')!;
    const squash = (value: string) => value.replace(/[\s\u00a0\u202f]+/g, ' ');
    await page.goto('/');
    await expect(page.getByRole('heading').first()).toBeVisible();
    // The home content loads after the first paint: poll until the class time shows.
    await expect
      .poll(async () => squash(await page.locator('body').innerText()))
      .toContain(squash(formatTime(almost.startsAt, language, TIME_ZONE)));
    await page.goto('/classes/class-almost');
    await expect(page.getByRole('heading').first()).toBeVisible();
    const detail = squash(await page.locator('body').innerText());
    expect(detail).toContain(squash(formatDate(almost.startsAt, language, TIME_ZONE)));
    expect(detail).toContain(squash(formatTime(almost.startsAt, language, TIME_ZONE)));
    expect(detail).toContain(squash(formatMoney(almost.priceMinor, 'EUR', language)));
  });
}

test.describe('role routes on a deployed stack', () => {
  test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

  const roles: [Who, string[]][] = [
    ['student1', STUDENT_ROUTES],
    ['professor', PROFESSOR_ROUTES],
    ['owner', OWNER_ROUTES],
  ];
  for (const [who, routes] of roles) {
    for (const language of LANGUAGES) {
      test(`${who} routes in ${language} show no i18n key and no empty label`, async ({ page }) => {
        await chooseLanguage(page, language);
        await signInAs(page, who);
        await reverifyIfNeeded(page);
        await crawl(page, routes, language);
      });
    }
  }
});
