import type { Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';
import { inBothThemes } from './support/themes';

// Feature 007: US5 (T067, quickstart walkthrough 4, SC-005, SC-011) the Offers section: the owner
// creates a voucher with a live preview, finds it by a part of its code, and archives it after
// a confirmation; the professor sees the same rows with no action.
//
// Data: voucher codes are unique for good (409 `voucher_code_taken`, case-insensitive, and a
// archived voucher keeps its code), so a fixed `SPRING15` would fail on the second run
// against a persisted database. Each run therefore creates `SPRING15` plus a random 5-letter
// tag and searches for `ring15<tag>`: still a partial, case-insensitive search ("ring" inside
// the code), and it matches exactly one row however many earlier runs left vouchers behind.
// Nothing is cleaned up: vouchers cannot be deleted through the API.
//
// Texts are matched in English, chosen with `iris.language`.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

const WIDE = { width: 1280, height: 900 };

function runTag(): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 5 }, () => letters[Math.floor(Math.random() * letters.length)]).join(
    '',
  );
}

async function openVouchers(page: Page, tabs = true): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('iris.language', 'en'));
  await page.setViewportSize(WIDE);
  await page.goto('/admin/offers?tab=vouchers');
  // The professor's read-only view has no tabs: the vouchers are a section under a heading.
  if (tabs) {
    await expect(page.getByRole('tab', { name: 'Vouchers' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  } else {
    await expect(page.getByRole('heading', { name: 'Vouchers', exact: true })).toBeVisible();
  }
}

const codeCells = (page: Page) => page.locator('[data-testid^="voucher-code-"]');

test.describe('Offers: vouchers', () => {
  test('the owner creates, finds, and archives a voucher', async ({ page }) => {
    const tag = runTag();
    const code = `SPRING15${tag}`;
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await openVouchers(page);

    // Create: 15 % on classes, 50 uses; the preview states what the voucher does.
    await page.getByTestId('new-voucher-button').click();
    await expect(page.getByTestId('side-panel')).toBeVisible();
    const form = page.getByTestId('voucher-form');
    await form.getByLabel('Voucher code').fill(code);
    await form.getByRole('button', { name: 'Class bookings' }).click();
    await form.getByLabel('Discount percentage').fill('15');
    await form.getByLabel('Total number of uses').fill('50');
    const preview = page.getByTestId('voucher-preview');
    await expect(preview).toContainText(/15\s?% off on classes/);
    await expect(preview).toContainText('50 uses');
    await page.getByTestId('voucher-submit').click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);

    // Search by a part of the code: one row, with the full code, "0 / 50", and "Active".
    await page.getByLabel('Search vouchers by code').fill(`ring15${tag.toLowerCase()}`);
    await expect(codeCells(page)).toHaveCount(1);
    const cell = codeCells(page).first();
    await expect(cell).toHaveText(code);
    const id = ((await cell.getAttribute('data-testid')) ?? '').replace('voucher-code-', '');
    expect(id).not.toBe('');
    await expect(page.getByTestId(`voucher-uses-${id}`)).toHaveText('0 / 50');
    await expect(page.getByTestId(`voucher-status-${id}`)).toHaveText('Active');
    await expect(page.getByTestId(`voucher-discount-${id}`)).toContainText(/15\s?% off/);
    await expect(page.getByTestId(`voucher-eligibility-${id}`)).toHaveText('Class bookings');

    // Archive after a confirmation that states the consequences.
    await page.getByRole('button', { name: `Archive ${code}` }).click();
    const dialog = page.getByTestId('confirm-destructive');
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('confirm-consequences')).toBeVisible();
    await dialog.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId(`voucher-status-${id}`)).toHaveText('Archived');
  });

  test("the professor's view has the vouchers and no action", async ({ page }) => {
    await signInAs(page, 'professor');
    await openVouchers(page, false);
    await expect(page.getByLabel('Search vouchers by code')).toBeVisible();
    await expect(page.getByTestId('new-voucher-button')).toHaveCount(0);
    await expect(page.locator('[data-testid^="voucher-deactivate-"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="voucher-activate-"]')).toHaveCount(0);
    await expect(page.locator('[data-testid^="voucher-reenable-"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^(Archive|Activate|Re-enable) / })).toHaveCount(
      0,
    );
  });
});

inBothThemes('offers accessibility', () => {
  test('the owner and professor voucher views have no axe violations', async ({ page }) => {
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await openVouchers(page);
    await expect(page.getByLabel('Search vouchers by code')).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByTestId('new-voucher-button').click();
    await expect(page.getByTestId('voucher-form')).toBeVisible();
    await expectNoAxeViolations(page);

    await signInAs(page, 'professor');
    await openVouchers(page, false);
    await expect(page.getByLabel('Search vouchers by code')).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
