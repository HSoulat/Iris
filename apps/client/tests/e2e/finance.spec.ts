import type { Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';

// Feature 002 (T093, US4): Finance & reports against a deployed stack with test sign-in.
// Skipped elsewhere. The adjustment journey also needs the identifier of an existing payment
// (E2E_PAYMENT_ID), because no admin screen or endpoint lists payments yet.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

/** The text of a labelled figure tile, for example the gross revenue. */
async function tileText(page: Page, label: string): Promise<string> {
  const tile = page.getByText(label, { exact: true }).locator('xpath=..');
  return (await tile.innerText()).replace(label, '').trim();
}

test('the month totals equal the Overview for the same month (AS5)', async ({ page }) => {
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);

  await page.goto('/admin');
  await page.getByRole('button', { name: 'Ce mois-ci' }).click();
  const summary = page.getByRole('region', { name: 'Résumé financier' });
  await expect(summary.getByText('Brut', { exact: true })).toBeVisible();
  const overview = {
    gross: await tileText(page, 'Brut'),
    refunds: await tileText(page, 'Remboursements'),
    net: await tileText(page, 'Net'),
  };

  await page.goto('/admin/finance');
  await expect(page.getByTestId('finance-gross')).toContainText(overview.gross);
  await expect(page.getByTestId('finance-refunds')).toContainText(overview.refunds);
  await expect(page.getByTestId('finance-net')).toContainText(overview.net);
});

test('recording an adjustment updates the totals and offers no edit or delete (AS7)', async ({
  page,
}) => {
  const paymentId = process.env.E2E_PAYMENT_ID;
  test.skip(!paymentId, 'set E2E_PAYMENT_ID to the identifier of an existing payment');
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);

  await page.goto('/admin/finance');
  const before = await page.getByTestId('finance-adjustments').innerText();

  await page.goto('/admin/finance/adjustments');
  await page.getByRole('button', { name: 'Enregistrer un ajustement' }).click();
  const dialog = page.getByTestId('adjustment-dialog');
  // The statement that the adjustment moves no money and cannot be edited is shown.
  await expect(dialog).toContainText('ne déplace aucun argent');
  await dialog.getByLabel('Paiement d’origine').fill(paymentId!);
  await dialog.getByLabel(/^Montant signé/).fill('-1,00');
  await dialog.getByLabel('Motif').fill(`E2E ${Date.now()}`);
  await dialog.getByRole('button', { name: 'Enregistrer l’ajustement' }).click();

  const rows = page.getByTestId('adjustment-row');
  await expect(rows.first()).toBeVisible();
  await expect(rows.first().getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Modifier|Supprimer|Edit|Delete/ })).toHaveCount(0);

  await page.goto('/admin/finance');
  await expect(page.getByTestId('finance-adjustments')).not.toHaveText(before);
});

test('the CSV download succeeds and the Security log lists it (AS6)', async ({ page }) => {
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);
  await page.goto('/admin/finance');
  await expect(page.getByTestId('finance-gross')).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Télécharger le tableur (CSV)' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);

  const audit = await page.request.get('/api/v1/security/audit-events');
  expect(audit.ok()).toBeTruthy();
  const events = ((await audit.json()) as { items: Array<{ eventType: string }> }).items;
  expect(events.map((event) => event.eventType)).toContain('finance.report.downloaded');
});

test('a professor sees the reserved screen and no finance request is made (AS8)', async ({
  page,
}) => {
  await signInAs(page, 'professor');
  const financeRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/admin/finance/')) financeRequests.push(request.url());
  });

  await page.goto('/admin/finance');
  await expect(page.getByText('Section réservée au propriétaire du studio')).toBeVisible();
  await expect(page.getByTestId('finance-gross')).toHaveCount(0);
  expect(financeRequests).toEqual([]);
});
