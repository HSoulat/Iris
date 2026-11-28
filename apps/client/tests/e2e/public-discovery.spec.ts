import { expect, test } from '@playwright/test';

import { mockCatalog } from './support/catalog-mocks';

// Feature 001 public discovery (T026), kept on the feature 002 screens and API shape.
test.beforeEach(async ({ page }) => {
  await mockCatalog(page);
});

test('public discovery renders published content and upcoming classes', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Iris Yoga', level: 1 })).toBeVisible();
  await expect(page.getByText('Nouveaux cours du soir')).toBeVisible();
  await expect(page.getByRole('link', { name: /Réveil en douceur/ })).toBeVisible();
});

test('published pages support direct URLs and drafts remain unavailable', async ({ page }) => {
  await page.goto('/pages/about');
  await expect(page.getByRole('heading', { name: 'À propos', level: 1 })).toBeVisible();
  await expect(page.getByText('Notre studio vous accueille.')).toBeVisible();

  await page.goto('/pages/draft');
  await expect(
    page.getByRole('heading', { name: 'Cette page n’existe pas ou n’est plus publiée.', level: 1 }),
  ).toBeVisible();
});

test('public navigation stays within a phone viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
  const navigation = page.getByRole('navigation', { name: 'Navigation principale' });
  await expect(navigation.getByRole('link', { name: 'Accueil' })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Planning' })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Actualités' })).toBeVisible();
  const fitsViewport = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  expect(fitsViewport).toBe(true);
});

test('the footer links to the cancellation policy (FR-008)', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Politique d’annulation' }).click();
  await expect(page).toHaveURL(/\/legal\/cancellation$/);
  await expect(
    page.getByRole('heading', { name: 'Politique d’annulation', level: 1 }),
  ).toBeVisible();
  await expect(page.getByText(/Annulation gratuite jusqu’à 24 heures/)).toBeVisible();
});
