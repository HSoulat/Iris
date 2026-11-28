import type { Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';

// Feature 007: US8 (T115, quickstart walkthrough 8, SC-013) deleting a location from Studio
// settings. A location nobody used is deleted after confirmation; one used by a class is refused
// with the counts and "Deactivate instead". "Salle Lumière" is the location the demo seed
// (`studio.demo_seed`) puts its classes on. Texts are matched in English (`iris.language`).
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

const ROOM = 'Salle test';
const USED_ROOM = 'Salle Lumière';

async function openLocations(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('iris.language', 'en'));
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);
  await page.goto('/admin/settings');
  await expect(page.getByRole('region', { name: 'Locations' })).toBeVisible();
}

test.describe('Delete a location', () => {
  test('an unused location is created, deleted after confirmation, and gone from the class form', async ({
    page,
  }) => {
    await openLocations(page);
    const region = page.getByRole('region', { name: 'Locations' });

    // Start from a clean slate if a previous run left the room behind.
    if (await region.getByText(ROOM, { exact: true }).count()) {
      await region.getByRole('button', { name: `Delete ${ROOM}` }).click();
      await page.getByRole('button', { name: 'Delete location' }).click();
      await expect(region.getByText(ROOM, { exact: true })).toHaveCount(0);
    }

    await region.getByRole('button', { name: 'Add a location' }).click();
    await region.getByRole('textbox').fill(ROOM);
    await region.getByRole('button', { name: 'Save' }).click();
    await expect(region.getByText(ROOM, { exact: true })).toBeVisible();

    await region.getByRole('button', { name: `Delete ${ROOM}` }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    // Only the dialog: the page behind its overlay is not what the user reads.
    await expectNoAxeViolations(page, '[data-testid="confirm-destructive"]');
    await dialog.getByRole('button', { name: 'Delete location' }).click();
    await expect(region.getByText(ROOM, { exact: true })).toHaveCount(0);

    await page.goto('/admin/schedule/new');
    await expect(page.getByText(ROOM, { exact: true })).toHaveCount(0);
  });

  test('a location used by a class is refused with counts and offers deactivation', async ({
    page,
  }) => {
    await openLocations(page);
    const region = page.getByRole('region', { name: 'Locations' });

    await region.getByRole('button', { name: `Delete ${USED_ROOM}` }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete location' }).click();

    const refusal = page.getByRole('alertdialog');
    await expect(refusal.getByText(/^Used by \d+ class(es)? and \d+ series$/)).toBeVisible();
    await expect(refusal.getByRole('button', { name: 'Deactivate instead' })).toBeVisible();
    await expectNoAxeViolations(page, '[data-testid="location-in-use"]');

    // Leave the seeded location untouched.
    await refusal.getByRole('button', { name: 'Close' }).click();
    await expect(region.getByText(USED_ROOM, { exact: true })).toBeVisible();
  });
});
