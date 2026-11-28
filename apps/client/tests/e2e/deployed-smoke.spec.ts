import { expect, test } from '@playwright/test';

// Unmocked checks against a deployed stack; skipped unless PLAYWRIGHT_BASE_URL is set.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed web app and API');

test.describe('deployed web app', () => {
  const problems: string[] = [];

  test.beforeEach(({ page }) => {
    problems.length = 0;
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        problems.push(`console: ${message.text()}`);
      }
    });
  });

  // A signed-out visitor's `/me` probe answers 401 by design; anything else is a problem.
  const unexpected = () => problems.filter((p) => !/status of 401/.test(p));

  test('home renders the seeded studio from the real API', async ({ page }) => {
    const studio = page.waitForResponse((response) => response.url().endsWith('/api/v1/studio'));
    await page.goto('/');
    expect((await studio).status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Iris Yoga', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Prochains cours' })).toBeVisible();
    expect(unexpected()).toEqual([]);
  });

  test('deep links survive a reload and sanitized content renders', async ({ page }) => {
    await page.goto('/pages/a-propos');
    await expect(page.getByRole('heading', { name: 'À propos', level: 1 })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'À propos', level: 1 })).toBeVisible();
    // The SSI boot fragment (feature 007) is the one legitimate inline, non-executable script.
    await expect(page.locator('script:not([src]):not([type="application/json"])')).toHaveCount(0);
    await expect(page.locator('script#iris-boot[type="application/json"]')).toHaveCount(1);
    expect(unexpected()).toEqual([]);
  });

  test('schedule loads and signed-out booking areas go to sign-in', async ({ page }) => {
    await page.goto('/classes');
    await expect(page).toHaveURL(/\/schedule/);
    await expect(page.getByRole('heading', { name: 'Planning', level: 1 })).toBeVisible();
    await page.goto('/bookings');
    await expect(page).toHaveURL(/\/sign-in\?returnTo=%2Fbookings/);
  });

  test('theme-boot.js is never cached and the production CSP is served', async ({ request }) => {
    const boot = await request.get('/theme-boot.js');
    expect(boot.status()).toBe(200);
    expect(boot.headers()['cache-control']).toBe('no-cache');
    expect(boot.headers()['content-security-policy']).toBeTruthy();

    const shell = await request.get('/');
    const csp = shell.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });

  for (const appearance of ['light', 'dark'] as const) {
    test(`no CSP violation on home in the ${appearance} theme`, async ({ page }) => {
      await page.addInitScript((value) => {
        window.localStorage.setItem('iris.appearance', value);
        (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
        document.addEventListener('securitypolicyviolation', (event) => {
          (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
            `${event.violatedDirective} ${event.blockedURI}`,
          );
        });
      }, appearance);
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Iris Yoga', level: 1 })).toBeVisible();
      await expect(page.locator('html')).toHaveClass(new RegExp(appearance));
      const violations = await page.evaluate(
        () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
      );
      expect(violations).toEqual([]);
      expect(problems.filter((p) => /Content Security Policy|Refused to/i.test(p))).toEqual([]);
    });
  }
});
