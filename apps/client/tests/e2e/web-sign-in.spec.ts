import { expect, test } from '@playwright/test';

import { signInThroughKeycloak } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';
import { devAccount } from './support/dev-accounts';
import { mondayOf, parisDate, scheduleClassIds } from './support/schedule-links';

// Feature 014 (T049, ui-contract "E2E expectations" 1-9): the real web sign-in through the
// Keycloak login form. Every test starts in a fresh context: no stored session is replayed.
test.use({ storageState: { cookies: [], origins: [] } });

const SESSION_COOKIE = '__Host-iris_session';

async function hasSessionCookie(page: import('@playwright/test').Page): Promise<boolean> {
  const cookies = await page.context().cookies();
  return cookies.some((cookie) => cookie.name === SESSION_COOKIE);
}

test.describe('web sign-in (feature 014)', () => {
  test('1. a student signs in from a class page and returns to it, signed in', async ({ page }) => {
    // The schedule shows one day; today may have no class (a Sunday), so look a week ahead.
    let classId: string | undefined;
    for (let offset = 0; offset < 8 && !classId; offset += 1) {
      const day = parisDate(offset);
      await page.goto(`/schedule?week=${mondayOf(day)}&day=${day}`);
      [classId] = await scheduleClassIds(page, 3_000);
    }
    test.skip(!classId, 'No class on the schedule this week or next');
    const classPath = `/classes/${classId}`;
    const account = devAccount('student1');

    await page.goto(`/api/v1/auth/sign-in?returnTo=${encodeURIComponent(classPath)}`);
    await page.locator('#username').fill(account.email);
    await page.locator('#password').fill(account.password);
    await page.locator('#kc-login').click();
    await page.waitForURL((url) => url.pathname === classPath);

    expect(await hasSessionCookie(page)).toBe(true);
    const me = await page.request.get('/api/v1/me');
    expect(me.ok()).toBe(true);
    expect(((await me.json()) as { email?: string }).email).toBe(account.email);
  });

  test('2. the owner skips the second factor and opens an owner-only page', async ({ page }) => {
    await signInThroughKeycloak(page, 'owner');
    await page.goto('/admin/team');
    await expect(page).toHaveURL(/\/admin\/team/);
    await expect(page.getByRole('heading', { name: /Équipe|Team/i }).first()).toBeVisible();
  });

  test('3. the professor signs in with a code from the published TOTP secret', async ({ page }) => {
    await signInThroughKeycloak(page, 'professor', { totp: true });
    expect(await hasSessionCookie(page)).toBe(true);
    const me = await page.request.get('/api/v1/me');
    expect(me.ok()).toBe(true);
  });

  test('4. a wrong password stays on the Keycloak page with its error and sets no session', async ({
    page,
  }) => {
    const account = devAccount('student1');
    await page.goto('/api/v1/auth/sign-in');
    await page.locator('#username').fill(account.email);
    await page.locator('#password').fill(`${account.password}-wrong`);
    await page.locator('#kc-login').click();
    await expect(page.locator('#username')).toBeVisible();
    await expect(
      page.locator('#input-error, .kc-feedback-text, [role="alert"]').first(),
    ).toBeVisible();
    expect(new URL(page.url()).pathname).not.toBe('/');
    expect(await hasSessionCookie(page)).toBe(false);
  });

  test('5. after signing out, Back lands on a page asking to sign in', async ({ page }) => {
    await signInThroughKeycloak(page, 'student1');
    await page.goto('/bookings');
    await expect(page).toHaveURL(/\/bookings/);
    await page.getByRole('button', { name: /Mon espace|My space/i }).click();
    await page.getByRole('menuitem', { name: /Se déconnecter|Sign out/i }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    // The header offers "Se connecter" as a link; a protected page offers it as a button.
    const signIn = /Se connecter|Sign in/i;
    await expect(
      page
        .getByRole('link', { name: signIn })
        .or(page.getByRole('button', { name: signIn }))
        .first(),
    ).toBeVisible();
  });

  test('6. the removed test sign-in endpoint answers 404', async ({ request }) => {
    const response = await request.get('/api/v1/auth/test-sign-in', { maxRedirects: 0 });
    expect(response.status()).toBe(404);
  });

  test('7. a forged state on the callback lands on the expired-sign-in message', async ({
    page,
  }) => {
    await page.goto('/api/v1/auth/callback?code=x&state=forged');
    await page.waitForURL(/\/sign-in\?.*error=auth\.sign_in_expired/);
    expect(await hasSessionCookie(page)).toBe(false);
  });

  test('8. the registration button stays disabled until the agreement is ticked', async ({
    page,
  }) => {
    await page.goto('/register');
    const register = page.getByRole('button', { name: /Créer un compte|Create an account/i });
    await expect(register.first()).toBeDisabled();
    await page.getByRole('checkbox').first().click();
    await expect(register.first()).toBeEnabled();
  });

  for (const language of ['fr', 'en'] as const) {
    test(`9. the sign-in page passes axe [${language}]`, async ({ page }) => {
      await page.addInitScript(
        (lng) => window.localStorage.setItem('iris.language', lng),
        language,
      );
      await page.goto('/sign-in');
      await expect(
        page.getByRole('button', { name: language === 'fr' ? /Se connecter/ : /Sign in/ }).first(),
      ).toBeVisible();
      await expectNoAxeViolations(page);
    });
  }
});
