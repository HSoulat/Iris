import { expect, test, type Page } from '@playwright/test';

import { expectNoAxeViolations } from './support/axe';
import { parisTime } from './support/catalog-mocks';
import { asStudent, booking } from './support/student-mocks';
import { expectMinTargetSize } from './support/target-size';
import { inBothThemes } from './support/themes';

// US6 (feature 010, T045): a signed-in student opens "My pass" from the header or from the
// personal menu, sees the active passes, the total, and the next bookings, and cancels one.
// Route mocks keep it deterministic. Runs on the desktop and mobile projects: the panel is a
// popover from 768 px and a bottom sheet below (iOS stays on standby, so webkit-mobile is not
// a verification target).

const PASSES = [
  {
    id: 'pass-1',
    remainingSessions: 3,
    status: 'active',
    expiresAt: parisTime(60, 12).toISOString(),
  },
  {
    id: 'pass-2',
    remainingSessions: 2,
    status: 'active',
    expiresAt: parisTime(3, 12).toISOString(),
  },
  {
    id: 'pass-old',
    remainingSessions: 0,
    status: 'exhausted',
    expiresAt: parisTime(30, 12).toISOString(),
  },
];

async function openHeaderMenuIfCollapsed(page: Page) {
  // Wait for the header first: isVisible() does not wait, so it would race the render.
  await expect(page.getByTestId('header-brand')).toBeVisible();
  const openMenu = page.getByRole('button', { name: 'Ouvrir le menu' });
  if (await openMenu.isVisible()) await openMenu.click();
}

async function openFromHeader(page: Page) {
  await openHeaderMenuIfCollapsed(page);
  // The footer renders a second "My pass" button for pass holders; scope to the header.
  await page.getByRole('banner').getByTestId('my-pass-button').click();
  await expect(page.getByTestId('my-pass-panel')).toBeVisible();
}

inBothThemes('my pass', () => {
  for (const [name, open] of [['the header', openFromHeader]] as const) {
    test(`opens from ${name} and shows the total, the active passes and the next bookings`, async ({
      page,
    }) => {
      await asStudent(page, {
        passes: PASSES,
        bookings: [booking('b-cal', 'class-later')],
      });
      await page.goto('/');
      await open(page);
      await expect(page.getByTestId('my-pass-total')).toHaveText('5 pratiques restantes');
      await expect(page.getByTestId('my-pass-pass-pass-1')).toBeVisible();
      // Only the pass expiring within 7 days is flagged; the exhausted pass is not listed.
      await expect(page.getByTestId('my-pass-pass-pass-2')).toContainText('expire bientôt');
      await expect(page.getByTestId('my-pass-pass-pass-1')).not.toContainText('expire bientôt');
      await expect(page.getByTestId('my-pass-pass-pass-old')).toHaveCount(0);
      const row = page.getByTestId('my-pass-booking-b-cal');
      await expect(row).toContainText('Hatha du samedi');
      await expect(page.getByRole('button', { name: 'Toutes les réservations' })).toBeVisible();
      await expectNoAxeViolations(page, '[data-testid="my-pass-panel"]');
      await expectMinTargetSize(page.getByTestId('my-pass-panel').getByRole('button'));
    });
  }

  test('a reserved practice opens its booking page', async ({ page }) => {
    await asStudent(page, {
      passes: PASSES,
      bookings: [booking('b-cal', 'class-later')],
    });
    await page.goto('/');
    await openFromHeader(page);
    const row = page.getByTestId('my-pass-booking-b-cal');
    await expect(row.getByRole('button', { name: 'Annuler' })).toHaveCount(0);
    await row.click();
    await expect(page).toHaveURL(/\/bookings\/b-cal/);
  });

  test('says so and links to the offers when there is no active pass', async ({ page }) => {
    await asStudent(page, { passes: [PASSES[2]] });
    await page.goto('/');
    await openFromHeader(page);
    await expect(page.getByText('Aucune carte active')).toBeVisible();
    await expect(page.getByTestId('my-pass-total')).toHaveCount(0);
    await page.getByRole('button', { name: 'Acheter une carte' }).click();
    await expect(page).toHaveURL(/\/passes/);
  });

  test('shows no "My pass" button to a visitor', async ({ page }) => {
    await asStudent(page, { signedOut: true });
    await page.goto('/');
    await openHeaderMenuIfCollapsed(page);
    await expect(page.getByRole('link', { name: 'Se connecter' }).first()).toBeAttached();
    await expect(page.getByTestId('my-pass-button')).toHaveCount(0);
  });

  test('shows no "My pass" button to a staff-only session', async ({ page }) => {
    await asStudent(page, { user: 'owner' });
    const me = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/me');
    await page.goto('/');
    await me;
    await expect(page.getByTestId('my-pass-button')).toHaveCount(0);
  });
});

// Phone bug fix: the panel is a full-width bottom sheet with no empty actions bar, and pressing
// the header button closes the header menu instead of leaving it open behind the sheet.
test('on a phone the panel is a full-width bottom sheet and the header menu is closed', async ({
  page,
}) => {
  const viewport = page.viewportSize();
  test.skip(!viewport || viewport.width >= 768, 'phone layout only');
  await asStudent(page, { passes: PASSES, bookings: [booking('b-cal', 'class-later')] });
  await page.goto('/');
  await openFromHeader(page);
  const box = await page.getByTestId('my-pass-dialog').boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeCloseTo(0, 0);
  expect(box!.width).toBeCloseTo(viewport!.width, 0);
  expect(box!.y + box!.height).toBeCloseTo(viewport!.height, 0);
  await expect(page.getByTestId('dialog-sheet-actions')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('my-pass-dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ouvrir le menu' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Navigation principale' })).toHaveCount(0);
});
