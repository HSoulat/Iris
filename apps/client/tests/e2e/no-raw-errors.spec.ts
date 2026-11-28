import { test as plain } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { expectNoRawErrors } from './support/no-raw-errors';

// Feature 002 (T146, SC-008, FR-004): with every API call answering 500, 503, or failing at
// the network level, each screen shows a friendly message and no technical text. Public
// screens run against route mocks; student and admin screens need a deployed stack with
// test sign-in and skip otherwise. The sign-in itself happens before the faults are installed.

type Fault = 'http-500' | 'http-503' | 'network';
const FAULTS: Fault[] = ['http-500', 'http-503', 'network'];

/** Fail every `/api/v1` call except those allowed through (the signed-in session probe). */
async function injectFault(
  page: import('@playwright/test').Page,
  fault: Fault,
  passThrough: string[] = [],
): Promise<void> {
  await page.route('**/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (passThrough.includes(path)) return route.fallback();
    if (fault === 'network') return route.abort('failed');
    const status = fault === 'http-500' ? 500 : 503;
    return route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify({ status, title: 'Internal failure', detail: 'Exception: boom' }),
    });
  });
}

/** Settled state: either a retry button or an alert is on screen, and nothing raw. */
async function expectFriendlyError(page: import('@playwright/test').Page): Promise<void> {
  await expect(
    page.getByRole('button', { name: 'Réessayer' }).or(page.getByRole('alert')).first(),
  ).toBeVisible();
  await expectNoRawErrors(page);
}

// `/about` and `/account` make no API calls, so fault injection cannot show a retry or alert there.
const PUBLIC = ['/', '/schedule', '/teachers', '/news', '/classes/class-almost'];
const STUDENT = ['/bookings', '/waitlist', '/passes', '/account/notifications'];
const ADMIN = [
  '/admin',
  '/admin/schedule',
  '/admin/rosters',
  '/admin/bookings',
  '/admin/content',
  '/admin/appearance',
  '/admin/offers',
  '/admin/finance',
  '/admin/finance/adjustments',
  '/admin/team',
  '/admin/security',
];

for (const fault of FAULTS) {
  plain.describe(`public screens with ${fault}`, () => {
    for (const path of PUBLIC) {
      plain(`${path}`, async ({ page }) => {
        await injectFault(page, fault);
        await page.goto(path);
        await expectFriendlyError(page);
      });
    }
  });

  test.describe(`signed-in screens with ${fault}`, () => {
    test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

    for (const [who, routes] of [
      ['student1', STUDENT],
      ['owner', ADMIN],
    ] as const) {
      for (const path of routes) {
        test(`${who}: ${path}`, async ({ page }) => {
          await signInAs(page, who);
          await reverifyIfNeeded(page);
          // Keep the session probe working so the screen is reached, then break the rest.
          await injectFault(page, fault, ['/api/v1/me']);
          await page.goto(path);
          await expectFriendlyError(page);
        });
      }
    }
  });
}
