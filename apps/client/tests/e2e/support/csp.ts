import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type Page } from '@playwright/test';

// The production Content-Security-Policy, read from the nginx snippet the image ships.
const SECURITY_HEADERS = readFileSync(join(__dirname, '../../../security-headers.conf'), 'utf8');
const match = /add_header Content-Security-Policy "([^"]+)"/.exec(SECURITY_HEADERS);
if (!match) throw new Error('security-headers.conf has no Content-Security-Policy');
export const PRODUCTION_CSP = match[1];

/**
 * Serve every document with the production CSP and collect violations, so a test fails if
 * the app needs anything the policy forbids (plan Constraints, research §2).
 * Call before `page.goto`; assert `violations` is empty at the end of the test.
 */
export async function enforceProductionCsp(page: Page): Promise<{ violations: string[] }> {
  const violations: string[] = [];
  await page.exposeFunction('__irisCspViolation', (detail: string) => violations.push(detail));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { __irisCspViolation(detail: string): void }).__irisCspViolation(
        `${event.violatedDirective} ${event.blockedURI}`,
      );
    });
  });
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), 'content-security-policy': PRODUCTION_CSP },
    });
  });
  return { violations };
}
