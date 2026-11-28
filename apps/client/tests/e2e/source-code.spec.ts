import { expect, test, type Page } from '@playwright/test';

import { mockCatalog } from './support/catalog-mocks';
import { expectNoAxeViolations } from './support/axe';

// Feature 006 US1 (T011): every public footer offers the source code and About, and /about shows
// the license. External links are checked by attribute only; they are never followed.
const LICENSE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';
const PAGES = ['/', '/schedule', '/teachers', '/legal/terms'];

test.beforeEach(async ({ page }) => {
  await mockCatalog(page);
});

async function expectFooterEntries(page: Page): Promise<void> {
  const footer = page.getByRole('contentinfo');
  const source = footer.getByTestId('footer-source-code');
  await expect(source).toBeVisible();
  await expect(source).toHaveAttribute('target', '_blank');
  await expect(source).toHaveAttribute('rel', /noopener/);
  await expect(source).toHaveAttribute('href', /^https:\/\//);
  await expect(footer.getByTestId('footer-about')).toBeVisible();
}

for (const language of ['fr', 'en'] as const) {
  const labels =
    language === 'fr'
      ? { source: 'Code source', about: "À propos d'Iris" }
      : { source: 'Source code', about: 'About Iris' };

  test.describe(`language ${language}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(
        (choice) => window.localStorage.setItem('iris.language', choice),
        language,
      );
    });

    for (const path of PAGES) {
      test(`the footer of ${path} offers the source code and About`, async ({ page }) => {
        await page.goto(path);
        await expectFooterEntries(page);
        const footer = page.getByRole('contentinfo');
        await expect(footer.getByTestId('footer-source-code')).toContainText(labels.source);
        await expect(footer.getByTestId('footer-about')).toContainText(labels.about);
        await expectNoAxeViolations(page);
      });
    }

    test('/about shows the license and both links', async ({ page }) => {
      await page.goto('/about');
      await expect(page.getByTestId('about-version')).toBeVisible();
      await expect(page.getByText('AGPL-3.0-only')).toBeVisible();
      await expect(page.getByTestId('about-license-link')).toHaveAttribute('href', LICENSE_URL);
      await expect(page.getByTestId('about-source-link')).toHaveAttribute('href', /^https:\/\//);
      await expect(page.getByTestId('about-source-link')).toHaveAttribute('target', '_blank');
      await expectNoAxeViolations(page);
    });

    test('the footer About entry opens /about', async ({ page }) => {
      await page.goto('/');
      await page.getByRole('contentinfo').getByTestId('footer-about').click();
      await expect(page).toHaveURL(/\/about$/);
    });
  });
}
