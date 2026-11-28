import { type Page } from '@playwright/test';

import { totp } from './totp';

export type TestRole = 'owner' | 'professor' | 'student';

const MOCK_USERS: Record<
  TestRole,
  { id: string; email: string; displayName: string; roles: TestRole[] }
> = {
  owner: {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'owner@iris.test',
    displayName: 'Camille Owner',
    roles: ['owner'],
  },
  professor: {
    id: '00000000-0000-4000-8000-000000000002',
    email: 'professor@iris.test',
    displayName: 'Noé Professor',
    roles: ['professor'],
  },
  student: {
    id: '00000000-0000-4000-8000-000000000003',
    email: 'student@iris.test',
    displayName: 'Lou Student',
    roles: ['student'],
  },
};

/**
 * Answer the Keycloak OTP page with the current code for a Base32 secret (feature 014).
 * The real sign-in lives in `fixtures/sign-in-as.ts`; this module only holds the route-mock
 * users and the second-factor helper.
 */
export async function enterTotp(page: Page, base32Secret: string): Promise<void> {
  // Keycloak rejects a code it has already accepted in the same 30 s window.
  await waitForFreshWindow(3_000);
  await page.locator('#otp').fill(totp(base32Secret));
  await page.locator('#kc-login').click();
  const rejected = page.getByText(/Invalid authenticator code|Code d.authentification invalide/i);
  if (await rejected.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await waitForFreshWindow(30_001);
    await page.locator('#otp').fill(totp(base32Secret));
    await page.locator('#kc-login').click();
  }
}

/** Wait for the next 30 s TOTP window when fewer than `minRemainingMs` of the current one remain. */
async function waitForFreshWindow(minRemainingMs: number): Promise<void> {
  const remaining = 30_000 - (Date.now() % 30_000);
  if (remaining < minRemainingMs) {
    await new Promise((resolve) => setTimeout(resolve, remaining + 200));
  }
}

export { MOCK_USERS };
