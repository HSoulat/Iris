import type { Page, TestInfo } from '@playwright/test';

import { expect, signInAs, test } from './fixtures/sign-in-as';

// Feature 015 (T005, US4, FR-024, SC-007): regression spec for the empty page after resizing the
// window. The page is resized 1280 -> 900 -> 360 -> 900 -> 1280 ten times, once with no menu open
// and once with the phone panel (public pages) or the admin sheet (admin overview) opened
// whenever the width is below 1024 px. After every resize the main region must still be visible
// with a non-zero height and the route must not have changed. Page and console errors are
// attached to the failure. Each test stops at its first failing step. Runs against a deployed
// stack with test sign-in (desktop-chromium); it must fail until the bug is fixed.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

const WIDTHS = [1280, 900, 360, 900, 1280] as const;
const CYCLES = 10;
const HEIGHT = 800;
const NARROW_BELOW = 1024;

type Target = { name: string; path: string; who: 'student1' | 'owner' | null; admin?: boolean };

const TARGETS: Target[] = [
  { name: 'home', path: '/', who: null },
  { name: 'schedule', path: '/schedule', who: null },
  { name: 'pricing', path: '/pricing', who: null },
  { name: 'account', path: '/account', who: 'student1' },
  { name: 'admin overview', path: '/admin', who: 'owner', admin: true },
];

/** Open the phone panel or admin sheet when it is closed (no-op when already open). */
async function openMenu(page: Page): Promise<void> {
  const open = page.getByRole('button', { name: 'Ouvrir le menu' });
  if (await open.isVisible()) await open.click();
}

async function attachErrors(testInfo: TestInfo, errors: string[]): Promise<void> {
  if (errors.length === 0) return;
  await testInfo.attach('page-and-console-errors', {
    body: errors.join('\n'),
    contentType: 'text/plain',
  });
}

for (const target of TARGETS) {
  for (const withMenu of [false, true]) {
    const mode = withMenu ? (target.admin ? 'admin sheet open' : 'phone panel open') : 'no menu';
    test(`resizing ${target.name} keeps the page visible (${mode})`, async ({ page }, testInfo) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
      });

      await page.setViewportSize({ width: WIDTHS[0], height: HEIGHT });
      if (target.who) await signInAs(page, target.who);
      await page.goto(target.path);
      // A CSS locator, not getByRole: the admin sheet is modal, so while it is open the page behind
      // it leaves the accessibility tree although it is still rendered. What matters here is that
      // the main region is laid out with a height, not whether a menu covers it.
      const main = page.locator('main, [role="main"]').first();
      await expect(main, `initial load of ${target.path}`).toBeVisible();
      const expectedPath = new URL(page.url()).pathname;

      try {
        for (let cycle = 1; cycle <= CYCLES; cycle++) {
          for (const width of WIDTHS) {
            const step = `${target.name}, cycle ${cycle}/${CYCLES}, width ${width}`;
            await page.setViewportSize({ width, height: HEIGHT });
            if (withMenu && width < NARROW_BELOW) await openMenu(page);
            await expect(main, `main visible at ${step}`).toBeVisible();
            const box = await main.boundingBox();
            expect(box?.height ?? 0, `main height > 0 at ${step}`).toBeGreaterThan(0);
            expect(new URL(page.url()).pathname, `route unchanged at ${step}`).toBe(expectedPath);
          }
        }
      } catch (failure) {
        await attachErrors(testInfo, errors);
        throw failure;
      }
    });
  }
}
