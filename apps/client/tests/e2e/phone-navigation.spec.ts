import type { Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';
import { inBothThemes } from './support/themes';

// Feature 015 (T017, T022; US3, FR-013 to FR-023, SC-001 to SC-006): the phone header shortcuts
// (Buy a pass, My pass, personal menu, Sign in), the personal menu sheet, and the overflow and
// accessibility checks. Runs on mobile-chromium against a deployed stack with test sign-in; each
// test sets its own viewport so the 320 x 640 and 360 x 640 cases also run on other projects.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

const SMALL_PHONES = [
  { width: 320, height: 640 },
  { width: 360, height: 640 },
];

type Lang = 'en' | 'fr';

async function chooseLanguage(page: Page, language: Lang): Promise<void> {
  await page.addInitScript(
    (choice) => window.localStorage.setItem('iris.language', choice),
    language,
  );
}

async function rolesOf(page: Page): Promise<string[]> {
  const me = await page.request.get('/api/v1/me');
  expect(me.ok()).toBeTruthy();
  return ((await me.json()) as { roles?: string[] }).roles ?? [];
}

function header(page: Page) {
  return page.getByRole('banner');
}

async function waitForHeader(page: Page): Promise<void> {
  await expect(page.getByTestId('header-brand')).toBeVisible();
  // The row renders as a whole once session and offers are known (FR-021): the menu button is last.
  await expect(page.getByRole('button', { name: /^(Ouvrir|Open) (le )?menu$/i })).toBeVisible();
}

/** True when the published-offer check allows the Buy a pass shortcut on this stack. */
async function hasPublishedOffer(page: Page): Promise<boolean> {
  // The offers load after the header renders, so give the shortcut a moment before concluding
  // that the stack has no published offer.
  return header(page)
    .getByTestId('header-buy-pass')
    .waitFor({ state: 'attached', timeout: 5000 })
    .then(
      () => true,
      () => false,
    );
}

/** The vertical centres of the given header controls must agree: one row, not a wrapped one. */
async function expectOneRow(page: Page, viewportWidth: number): Promise<void> {
  const controls = header(page).locator(
    '[data-testid="header-buy-pass"], [data-testid="my-pass-button"], [data-testid="my-class-button"], [data-testid="header-personal-menu"], [data-testid="header-sign-in"], button[aria-label*="menu" i]',
  );
  // The boxes are read one after another while the page may still be settling (zoom, fonts), so
  // measure them inside the page in one pass and retry until the layout is stable.
  const measure = () =>
    controls.evaluateAll((nodes) =>
      nodes.map((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
  await expect
    .poll(async () => {
      const boxes = await measure();
      const centres = boxes.map((box) => box.y + box.height / 2);
      return boxes.length > 1 ? Math.max(...centres) - Math.min(...centres) : Infinity;
    })
    .toBeLessThan(8);
  const boxes = await measure();
  for (const box of boxes) {
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(viewportWidth + 1);
  }
}

test.describe('phone header shortcuts (feature 015, US3)', () => {
  test('a visitor sees Buy a pass and Sign in, and Sign in returns to the same page', async ({
    page,
  }) => {
    await page.setViewportSize(SMALL_PHONES[1]);
    await page.goto('/schedule');
    await waitForHeader(page);
    const signIn = header(page).getByTestId('header-sign-in');
    await expect(signIn).toBeVisible();
    test.skip(!(await hasPublishedOffer(page)), 'no published pass offer on this stack');
    await expect(header(page).getByTestId('header-buy-pass')).toBeVisible();
    await expect(header(page).getByTestId('my-pass-button')).toHaveCount(0);
    await expect(header(page).getByTestId('header-personal-menu')).toHaveCount(0);
    await signIn.click();
    await expect(page).toHaveURL(/sign-in/);
    expect(decodeURIComponent(page.url())).toContain('/schedule');
  });

  test('a student opens /pricing and the My pass panel in one tap each (SC-006)', async ({
    page,
  }) => {
    await page.setViewportSize(SMALL_PHONES[1]);
    await signInAs(page, 'student1');
    await page.goto('/');
    await waitForHeader(page);
    test.skip(!(await hasPublishedOffer(page)), 'no published pass offer on this stack');

    const myPass = header(page).getByTestId('my-pass-button');
    await expect(myPass).toBeVisible();
    await myPass.click();
    await expect(page.getByTestId('my-pass-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('my-pass-panel')).toHaveCount(0);

    await header(page).getByTestId('header-buy-pass').click();
    await expect(page).toHaveURL(/\/pricing\/?$/);
  });

  test('the personal menu sheet opens from the header and Escape closes it', async ({ page }) => {
    await page.setViewportSize(SMALL_PHONES[1]);
    await signInAs(page, 'student1');
    await page.goto('/');
    await waitForHeader(page);
    const trigger = header(page).getByTestId('header-personal-menu');
    await trigger.click();
    await expect(page.getByTestId('personal-menu-sheet')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('personal-menu-sheet')).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  for (const viewport of SMALL_PHONES) {
    test(`a professor who is also a student fits on one row and reaches every entry at ${viewport.width} px (SC-002, SC-003)`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await signInAs(page, 'professor');
      test.skip(
        !(await rolesOf(page)).includes('student'),
        'the test professor does not also hold the student role',
      );
      await page.goto('/');
      await waitForHeader(page);
      test.skip(!(await hasPublishedOffer(page)), 'no published pass offer on this stack');

      await expect(header(page).getByTestId('my-class-button')).toBeVisible();
      await expect(header(page).getByTestId('header-buy-pass')).toBeVisible();
      await expect(header(page).getByTestId('my-pass-button')).toBeVisible();
      await expect(header(page).getByTestId('header-personal-menu')).toBeVisible();
      await expectOneRow(page, viewport.width);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        ),
      ).toBe(false);

      await header(page).getByTestId('header-personal-menu').click();
      const sheet = page.getByTestId('personal-menu-sheet');
      await expect(sheet).toBeVisible();
      const entries = sheet.locator('[data-testid^="personal-menu-sheet-item-"]');
      const count = await entries.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        await entries.nth(i).scrollIntoViewIfNeeded();
        await expect(entries.nth(i)).toBeInViewport();
      }
      const signOut = page.getByTestId('personal-menu-sheet-signout');
      await signOut.scrollIntoViewIfNeeded();
      await expect(signOut).toBeInViewport();
      await signOut.click();
      await expect(page).toHaveURL(/\/$/);
      await expect(header(page).getByTestId('header-sign-in')).toBeVisible();
      await expect(header(page).getByTestId('header-personal-menu')).toHaveCount(0);
    });
  }

  test('an owner who is not a student has no Buy a pass and no My pass', async ({ page }) => {
    await page.setViewportSize(SMALL_PHONES[1]);
    await signInAs(page, 'owner');
    test.skip(
      (await rolesOf(page)).includes('student'),
      'the test owner also holds the student role; this case needs an owner without it',
    );
    await page.goto('/');
    await waitForHeader(page);
    await expect(header(page).getByTestId('header-personal-menu')).toBeVisible();
    await expect(header(page).getByTestId('header-buy-pass')).toHaveCount(0);
    await expect(header(page).getByTestId('my-pass-button')).toHaveCount(0);
  });
});

// T022: overflow, 200 % text, and accessibility.
const OVERFLOW_WIDTHS = [320, 360, 390, 768] as const;
const PUBLIC_ROUTES = ['/', '/schedule', '/pricing'];
const ADMIN_ROUTES = ['/admin', '/admin/bookings', '/admin/offers'];

async function expectNoOverflow(page: Page, route: string): Promise<void> {
  await page.goto(route);
  await expect(page.locator('main, [role="main"]').first()).toBeVisible();
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect({ route, overflow: scrollWidth > clientWidth }).toEqual({ route, overflow: false });
}

test.describe('no horizontal overflow (feature 015, SC-001)', () => {
  for (const language of ['en', 'fr'] as const) {
    for (const width of OVERFLOW_WIDTHS) {
      test(`public and student routes at ${width} px in ${language}`, async ({ page }) => {
        await chooseLanguage(page, language);
        await page.setViewportSize({ width, height: 800 });
        for (const route of PUBLIC_ROUTES) await expectNoOverflow(page, route);
        await signInAs(page, 'student1');
        await expectNoOverflow(page, '/account');
      });

      test(`admin routes at ${width} px in ${language}`, async ({ page }) => {
        await chooseLanguage(page, language);
        await page.setViewportSize({ width, height: 800 });
        await signInAs(page, 'owner');
        await reverifyIfNeeded(page);
        for (const route of ADMIN_ROUTES) await expectNoOverflow(page, route);
      });
    }
  }
});

test.describe('one-row header with French labels and 200 % text (FR-020)', () => {
  test('the largest shortcut set stays on one row at 320 px', async ({ page }) => {
    await chooseLanguage(page, 'fr');
    await page.setViewportSize(SMALL_PHONES[0]);
    await signInAs(page, 'professor');
    const roles = await rolesOf(page);
    await page.goto('/');
    await waitForHeader(page);
    test.skip(
      !roles.includes('student') || !(await hasPublishedOffer(page)),
      'needs a professor who is also a student and a published pass offer',
    );
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
    await expect(header(page).getByTestId('header-personal-menu')).toBeVisible();
    await expectOneRow(page, SMALL_PHONES[0].width);
    // FR-020 is about the header: its own content must not reach past the viewport. (The page body
    // below it, such as the home hero buttons, is outside this requirement.)
    const headerOverflow = await page.evaluate(() => {
      const banner = document.querySelector('[data-testid="site-header"]');
      if (!banner) return ['no header'];
      const limit = window.innerWidth;
      return Array.from(banner.querySelectorAll('*'))
        .map((node) => ({ node, right: node.getBoundingClientRect().right }))
        .filter(({ right }) => right > limit + 1)
        .map(
          ({ node, right }) =>
            `${node.tagName}[${node.getAttribute('data-testid') ?? ''}] ${Math.round(right)}`,
        );
    });
    expect(headerOverflow).toEqual([]);
  });
});

inBothThemes('phone sheets accessibility (feature 015, SC-004)', () => {
  test('the opened admin sheet has no axe violations', async ({ page }) => {
    await page.setViewportSize(SMALL_PHONES[1]);
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
    await expect(page.getByTestId('admin-menu-sheet')).toBeVisible();
    await expectNoAxeViolations(page, '[data-testid="admin-menu-sheet"]');
  });

  test('the opened personal menu sheet has no axe violations', async ({ page }) => {
    await page.setViewportSize(SMALL_PHONES[1]);
    await signInAs(page, 'student1');
    await page.goto('/');
    await waitForHeader(page);
    await header(page).getByTestId('header-personal-menu').click();
    await expect(page.getByTestId('personal-menu-sheet')).toBeVisible();
    await expectNoAxeViolations(page, '[data-testid="personal-menu-sheet"]');
  });
});
