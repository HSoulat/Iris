/**
 * Feature 014 (US4, R9): sign a Playwright browser in through the real Keycloak login form
 * with the documented development accounts. Staff skip the second factor ("Skip for now
 * (development only)"). The session cookies are kept once per role and worker and replayed
 * into later contexts, so only the first sign-in per role drives the form.
 */
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test as base, type BrowserContext, type Page } from '@playwright/test';

import { devAccount, type DevAccountKey } from '../support/dev-accounts';
import { enterTotp } from '../support/auth';

type Account = { key: DevAccountKey; email: string; displayName: string };
export type Who = 'owner' | 'professor' | 'student1' | 'student2' | (string & {});

const CSRF = new WeakMap<Page, string>();
type State = Awaited<ReturnType<BrowserContext['storageState']>>;
const STATES = new Map<DevAccountKey, State>();

const KEYS: DevAccountKey[] = ['owner', 'professor', 'student1', 'student2'];

// Keycloak's brute-force detection disables an account for a minute when the same account
// signs in from several workers at once (`user_temporarily_disabled`, 2026-11-19). Workers
// cannot share one session (`GET /api/v1/auth/csrf` rotates its CSRF token), so they take
// turns at the form instead: `mkdir` is atomic across processes.
const LOCK_DIR = join(tmpdir(), 'iris-e2e-keycloak-sign-in.lock');
const STALE_LOCK_MS = 30_000;

async function withSignInLock<T>(run: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      mkdirSync(LOCK_DIR);
      break;
    } catch {
      try {
        if (Date.now() - statSync(LOCK_DIR).mtimeMs > STALE_LOCK_MS) {
          rmSync(LOCK_DIR, { force: true, recursive: true });
        }
      } catch {
        // Released between the two calls: try again.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  try {
    return await run();
  } finally {
    rmSync(LOCK_DIR, { force: true, recursive: true });
  }
}

function appOrigin(page: Page): string {
  const base_ = page.url() === 'about:blank' ? (base.info().project.use.baseURL ?? '') : page.url();
  return new URL(base_).origin;
}

/**
 * Fill the Keycloak form and, for staff, skip (or answer) the second factor. One worker at a
 * time (see `withSignInLock`).
 */
export async function signInThroughKeycloak(
  page: Page,
  key: DevAccountKey,
  options: { totp?: boolean } = {},
): Promise<void> {
  await withSignInLock(() => fillKeycloakForm(page, key, options));
}

async function fillKeycloakForm(
  page: Page,
  key: DevAccountKey,
  options: { totp?: boolean },
): Promise<void> {
  const account = devAccount(key);
  const origin = appOrigin(page);
  await page.goto('/api/v1/auth/sign-in');
  await page.locator('#username').fill(account.email);
  await page.locator('#password').fill(account.password);
  await page.locator('#kc-login').click();
  if (account.staff) {
    await page.locator('#otp').waitFor({ state: 'visible' });
    if (options.totp && account.totpSecret) {
      await enterTotp(page, account.totpSecret);
    } else {
      await page.locator('#try-another-way').click();
      await page
        .getByText(/Skip for now|Ignorer pour l.instant/i)
        .first()
        .click();
    }
  }
  // Keycloak shares the app origin under /auth/, so wait until both it and the callback are left.
  await page.waitForURL(
    (url) =>
      url.origin === origin &&
      !url.pathname.startsWith('/api/') &&
      !url.pathname.startsWith('/auth/'),
  );
}

export async function signInAs(page: Page, who: Who): Promise<Account> {
  const key = KEYS.find((candidate) => candidate === who);
  base.skip(!key, `No development account for "${who}"`);
  const account = key as DevAccountKey;
  const saved = STATES.get(account);
  if (saved) await page.context().addCookies(saved.cookies);
  const probe = saved ? await page.request.get('/api/v1/me') : null;
  if (!probe?.ok()) {
    await page.context().clearCookies();
    await signInThroughKeycloak(page, account);
    STATES.set(account, await page.context().storageState());
  }
  await refreshCsrfToken(page);
  const me = await page.request.get('/api/v1/me');
  const displayName = me.ok() ? ((await me.json()) as { displayName?: string }).displayName : '';
  await page.goto('/');
  return { key: account, email: devAccount(account).email, displayName: displayName ?? '' };
}

/** The CSRF token of the page's session, for direct `page.request` writes. */
export function csrfToken(page: Page): string {
  return CSRF.get(page) ?? '';
}

/**
 * The loaded web app calls `GET /api/v1/auth/csrf`, which rotates the session's CSRF token, so
 * a stored token goes stale. Leave the app first (so it cannot rotate again), then fetch the
 * current token for later `page.request` writes; the context keeps the cookie.
 */
export async function refreshCsrfToken(page: Page): Promise<void> {
  await page.goto('about:blank');
  const response = await page.request.get('/api/v1/auth/csrf');
  expect(response.status()).toBe(200);
  CSRF.set(page, ((await response.json()) as { csrfToken: string }).csrfToken);
}

/** Kept for the specs that call it; development staff sessions need no re-verification. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function reverifyIfNeeded(_page: Page): Promise<void> {}

/** `test` with a `signedInAs` option: `test.use({ signedInAs: 'owner' })`. */
export const test = base.extend<{ signedInAs: Who | null }>({
  signedInAs: [null, { option: true }],
  page: async ({ page, signedInAs }, use) => {
    if (signedInAs) await signInAs(page, signedInAs);
    await use(page);
  },
});

export { expect };
