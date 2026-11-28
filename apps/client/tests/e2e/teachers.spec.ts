import { expect, test } from '@playwright/test';

import { expectNoAxeViolations } from './support/axe';
import { mockCatalog, SECOND_TEACHER_ID, TEACHER_ID } from './support/catalog-mocks';
import { expectMinTargetSize } from './support/target-size';
import { inBothThemes } from './support/themes';

// FR-010 (T043), feature 010 US7 (T051): the featured teacher, the selectable cards, the URL.
inBothThemes('teachers', () => {
  test('features the first teacher: initials, name, bio, count and a link to the schedule', async ({
    page,
  }) => {
    await mockCatalog(page);
    await page.goto('/teachers');
    await expect(page.getByRole('heading', { name: 'Professeurs', level: 1 })).toBeVisible();
    const showcase = page.getByRole('region', { name: 'Maya Chen' });
    await expect(showcase).toBeVisible();
    await expect(showcase.getByRole('img', { name: 'Maya Chen' })).toBeVisible();
    await expect(showcase.getByText('Enseigne le vinyasa depuis dix ans.')).toBeVisible();
    await expect(showcase.getByText(/cours cette semaine/)).toBeVisible();
    await expect(page.getByTestId('teacher-showcase-sessions')).toHaveAttribute(
      'href',
      `/schedule?teacher=${TEACHER_ID}`,
    );
    await expect(page.locator('main')).not.toContainText('@');
    await expectNoAxeViolations(page);
  });

  test('switching teacher updates the showcase and the address, and survives a reload', async ({
    page,
  }) => {
    await mockCatalog(page);
    await page.goto('/teachers');
    const group = page.getByRole('group', { name: 'Enseignants' });
    await expect(group.getByRole('button', { name: /Maya Chen/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await group.getByRole('button', { name: /Léo Martin/ }).click();
    await expect(page).toHaveURL(new RegExp(`teacher=${SECOND_TEACHER_ID}`));
    await expect(page.getByRole('region', { name: 'Léo Martin' })).toBeVisible();
    await expect(page.getByText('Yin et méditation.')).toBeVisible();
    await expect(group.getByRole('button', { name: /Léo Martin/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(group.getByRole('button', { name: /Maya Chen/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await page.reload();
    await expect(page.getByRole('region', { name: 'Léo Martin' })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`teacher=${SECOND_TEACHER_ID}`));
  });

  test('an unknown teacher in the address features the first teacher', async ({ page }) => {
    await mockCatalog(page);
    await page.goto('/teachers?teacher=unknown');
    await expect(page.getByRole('region', { name: 'Maya Chen' })).toBeVisible();
  });

  test('View sessions opens the schedule filtered on the teacher', async ({ page }) => {
    await mockCatalog(page);
    await page.goto(`/teachers?teacher=${SECOND_TEACHER_ID}`);
    await page.getByTestId('teacher-showcase-sessions').click();
    await expect(page).toHaveURL(new RegExp(`/schedule\\?.*teacher=${SECOND_TEACHER_ID}`));
  });

  test('cards have 44 point targets and stack the showcase at 375 px', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await mockCatalog(page);
    await page.goto('/teachers');
    const showcase = page.getByTestId('teacher-showcase');
    await expect(showcase).toBeVisible();
    await expectMinTargetSize(page.getByTestId(`teacher-card-${TEACHER_ID}`), 44);
    await expectMinTargetSize(page.getByTestId(`teacher-card-${SECOND_TEACHER_ID}`), 44);
    const box = async (locator: ReturnType<typeof page.locator>) => {
      const found = await locator.boundingBox();
      if (!found) throw new Error('element not visible');
      return found;
    };
    const photo = await box(page.getByTestId('teacher-showcase-initials'));
    const link = await box(page.getByTestId('teacher-showcase-sessions'));
    expect(link.y).toBeGreaterThan(photo.y + photo.height);
    expect(photo.width).toBeGreaterThan(300);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expectNoAxeViolations(page);
  });
});
