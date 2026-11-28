import type { Page } from '@playwright/test';

import {
  csrfToken,
  expect,
  refreshCsrfToken,
  reverifyIfNeeded,
  signInAs,
  test,
} from './fixtures/sign-in-as';

// Feature 012: US2 (T022): the "My class" header button (SC-001, FR-010, SC-004).
//
// The professor teaches a class created here, starting in 15 minutes (inside the 30-minute
// early-opening window). The server prefers an in-progress class over a starting-soon one, so
// the test does not assume which class opens: it checks that the merged list of a class opens
// with attendance open (no "Attendance opens at" notice, no disabled check box). Texts are
// matched in English, chosen with `iris.language`.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

const MY_CLASS = /^My class/;

async function useEnglish(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('iris.language', 'en'));
}

test.describe('My class button', () => {
  test('a professor reaches the open attendance list of the current class in one press', async ({
    page,
  }) => {
    await useEnglish(page);
    await signInAs(page, 'professor');
    await reverifyIfNeeded(page);
    await refreshCsrfToken(page);

    const startsAt = new Date(Date.now() + 15 * 60_000);
    const created = await page.request.post('/api/v1/classes', {
      data: {
        title: `Ma classe e2e ${Date.now()}`,
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 60 * 60_000).toISOString(),
        capacity: 10,
      },
      headers: { 'X-CSRF-Token': csrfToken(page) },
    });
    expect(created.status()).toBe(201);
    const session = (await created.json()) as { id: string; version?: number };

    try {
      await page.goto('/');
      const button = page.getByRole('button', { name: MY_CLASS }).first();
      await expect(button).toBeVisible();
      await button.click();

      await expect(page).toHaveURL(/\/admin\/rosters\/[^/]+$/);
      await expect(page.getByRole('tab')).toHaveCount(0);
      // Attendance is open: no "opens at" notice, and any check box can be used.
      const emptyList = page.getByText('No bookings to mark for this class.');
      const boxes = page.getByRole('checkbox');
      await expect(boxes.first().or(emptyList)).toBeVisible();
      await expect(page.getByText(/Attendance opens at/)).toHaveCount(0);
      for (let index = 0; index < (await boxes.count()); index += 1) {
        await expect(boxes.nth(index)).toBeEnabled();
      }
    } finally {
      // Best effort: leave no extra class in the schedule of the shared test stack.
      await refreshCsrfToken(page);
      await page.request.delete(`/api/v1/classes/${session.id}`, {
        headers: {
          'X-CSRF-Token': csrfToken(page),
          'If-Match': `"${session.version ?? 1}"`,
        },
      });
    }
  });

  test('a student does not see the button', async ({ page }) => {
    await useEnglish(page);
    await signInAs(page, 'student1');
    await page.goto('/');
    await expect(page.getByRole('button', { name: MY_CLASS })).toHaveCount(0);
  });

  test('a signed-out visitor does not see the button', async ({ page }) => {
    await useEnglish(page);
    await page.goto('/');
    await expect(page.locator('body')).toBeVisible();
    await expect(page.getByRole('button', { name: MY_CLASS })).toHaveCount(0);
  });
});
