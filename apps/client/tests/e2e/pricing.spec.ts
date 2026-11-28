import { expect, test, type Page } from '@playwright/test';

import { expectNoAxeViolations } from './support/axe';
import { PASS_OFFERS } from './support/catalog-mocks';
import { asStudent } from './support/student-mocks';
import { expectMinTargetSize } from './support/target-size';
import { inBothThemes } from './support/themes';

// US8 (feature 010, T059, FR-040 to FR-050): the public pricing page and the home section.
// Route mocks keep it deterministic; it runs on the desktop and mobile projects. The seeded
// stack is not needed, but the web app must be served (PLAYWRIGHT_BASE_URL).

const SIGNED_OUT = { signedOut: true, offers: PASS_OFFERS } as const;

/**
 * The entries of the main menu in the order shown: the banner links (the nav bar, or the mobile
 * menu once opened) followed by the ones folded under "Plus". Waits for the header to be ready.
 */
async function shownMenuEntries(page: Page): Promise<string[]> {
  const banner = page.getByRole('banner');
  const openMenu = banner.getByRole('button', { name: 'Ouvrir le menu' });
  const home = banner.getByRole('link', { name: 'Accueil' });
  await expect(home.or(openMenu)).toBeVisible();
  if (await openMenu.isVisible()) {
    await openMenu.click();
    await expect(home).toBeVisible();
  }
  const text = (nodes: Element[]) => nodes.map((node) => (node.textContent ?? '').trim());
  const names = await banner.getByRole('link').evaluateAll(text);
  const more = banner.getByRole('button', { name: 'Plus', exact: true });
  if (await more.isVisible()) {
    await more.click();
    const items = page.getByRole('menuitem');
    await expect(items.first()).toBeVisible();
    names.push(...(await items.evaluateAll(text)));
  }
  return names;
}

inBothThemes('pricing', () => {
  test('lists the published offers only, with exactly one best value', async ({ page }) => {
    await asStudent(page, SIGNED_OUT);
    await page.goto('/pricing');
    await expect(page.getByRole('heading', { level: 1, name: 'Tarifs' })).toBeVisible();
    await expect(page.getByTestId('offer-card-offer-1')).toBeVisible();
    await expect(page.getByTestId('offer-card-offer-10')).toBeVisible();
    await expect(page.getByTestId('offer-card-offer-draft')).toHaveCount(0);
    await expect(page.getByTestId('offer-best-value')).toHaveCount(1);
    await expect(
      page.getByTestId('offer-card-offer-10').getByTestId('offer-best-value'),
    ).toBeVisible();
    await expect(page.getByTestId('pricing-single-class')).toBeVisible();
    await expect(page.getByTestId('pricing-cancellation')).toBeVisible();
    await expectNoAxeViolations(page);
    await expectMinTargetSize(page.getByTestId('offer-buy-offer-1'));
    await expectMinTargetSize(page.getByTestId('pricing-cancellation'));
  });

  test('a visitor who presses buy goes to sign-in with a return to the offer', async ({ page }) => {
    await asStudent(page, SIGNED_OUT);
    await page.goto('/pricing');
    await page.getByTestId('offer-buy-offer-10').click();
    await expect(page).toHaveURL(/\/sign-in/);
    const returnTo = new URL(page.url()).searchParams.get('returnTo');
    expect(returnTo).toBe('/pricing?offer=offer-10');
  });

  test('the sign-in return opens the confirmation; confirming reaches the provider', async ({
    page,
  }) => {
    const state = await asStudent(page, { offers: PASS_OFFERS });
    await page
      .context()
      .route('https://pay.iris.test/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Provider</title>' }),
      );
    await page.goto('/pricing?offer=offer-10');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Carte 10 cours');
    // Nothing is charged before the student confirms.
    expect(state.checkouts).toHaveLength(0);
    await dialog.getByRole('button', { name: /Confirmer l['’]achat/ }).click();
    await expect.poll(() => state.checkouts.length).toBe(1);
    expect(state.checkouts[0].purchaseReference).toBe('offer-10');
    await page.waitForURL(/pay\.iris\.test/);
  });

  test('the home page shows the pricing section with a link to the page', async ({ page }) => {
    await asStudent(page, SIGNED_OUT);
    await page.goto('/');
    const section = page.getByTestId('home-pricing');
    await expect(section).toBeVisible();
    await expect(section.getByTestId('offer-card-offer-draft')).toHaveCount(0);
    await section.getByTestId('home-pricing-more').click();
    await expect(page).toHaveURL(/\/pricing/);
  });

  test('the menu entry comes after News', async ({ page }) => {
    await asStudent(page, SIGNED_OUT);
    await page.goto('/');
    const names = await shownMenuEntries(page);
    const news = names.indexOf('Actualités');
    expect(news).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('Tarifs')).toBe(news + 1);
  });
});
