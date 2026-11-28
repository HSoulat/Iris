import { expect, test } from '@playwright/test';

import { expectNoAxeViolations } from './support/axe';
import { enforceProductionCsp } from './support/csp';
import { expectNoRawErrors } from './support/no-raw-errors';
import { expectMinTargetSize } from './support/target-size';
import { inBothThemes } from './support/themes';

// Harness self-check (T038): the shared helpers work on every project, in both themes.
inBothThemes('test harness', (theme) => {
  test('first paint follows the device theme under the production CSP', async ({ page }) => {
    const csp = await enforceProductionCsp(page);
    await page.route('**/api/v1/**', (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }),
    );
    await page.goto('/');
    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(background).toBe(theme === 'dark' ? 'rgb(22, 29, 24)' : 'rgb(247, 245, 240)');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    expect(csp.violations).toEqual([]);
  });

  test('axe and raw-error helpers run on a static page', async ({ page }) => {
    await page.setContent(
      '<!doctype html><html lang="fr"><head><title>Iris</title></head><body><main><h1>Iris</h1><p>Bienvenue</p></main></body></html>',
    );
    await expectNoAxeViolations(page);
    await expectNoRawErrors(page);
  });
});

test.describe('target-size helper', () => {
  const page = (body: string) =>
    `<!doctype html><html lang="fr"><body style="margin:0">${body}</body></html>`;

  test('passes a large target', async ({ page: p }) => {
    await p.setContent(page('<button style="width:40px;height:40px">A</button>'));
    await expectMinTargetSize(p.locator('button'), 24);
  });

  test('passes small targets that are well spaced', async ({ page: p }) => {
    await p.setContent(
      page(
        '<button style="position:absolute;left:0;top:0;width:16px;height:16px;padding:0">A</button>' +
          '<button style="position:absolute;left:60px;top:0;width:16px;height:16px;padding:0">B</button>',
      ),
    );
    await expectMinTargetSize(p.locator('button'), 24);
  });

  test('fails small targets that are crowded', async ({ page: p }) => {
    await p.setContent(
      page(
        '<button style="position:absolute;left:0;top:0;width:16px;height:16px;padding:0">A</button>' +
          '<button style="position:absolute;left:18px;top:0;width:16px;height:16px;padding:0">B</button>',
      ),
    );
    await expect(expectMinTargetSize(p.locator('button'), 24)).rejects.toThrow(/too close/);
  });
});
