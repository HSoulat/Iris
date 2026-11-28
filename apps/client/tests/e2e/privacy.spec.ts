import { expect, test, type Page, type Route } from '@playwright/test';

import { MOCK_USERS } from './support/auth';
import { defaultClasses, mockCatalog } from './support/catalog-mocks';
import { expectNoRawErrors } from './support/no-raw-errors';

// US3 privacy (T135, FR-059 to FR-063), on route mocks with a signed-in student so the
// outcomes are deterministic. The parts that need the real services (the owner's roster showing
// "Former student", the owner publishing version 2 and the student's next real sign-in) are
// covered by the deployed end-to-end smoke run.

type State = {
  signedIn: boolean;
  agreementRequired: boolean;
  deletions: string[];
  accepted: number[];
  exportStatus: number;
};

async function asStudent(page: Page, initial: Partial<State> = {}): Promise<State> {
  const state: State = {
    signedIn: true,
    agreementRequired: false,
    deletions: [],
    accepted: [],
    exportStatus: 200,
    ...initial,
  };
  await mockCatalog(page, { classes: defaultClasses() });
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/v1/me') {
      return state.signedIn
        ? json(200, { ...MOCK_USERS.student, agreementAcceptanceRequired: state.agreementRequired })
        : json(401, { title: 'Unauthorized', status: 401 });
    }
    if (path === '/api/v1/auth/csrf') return json(200, { csrfToken: 'csrf' });
    if (path === '/api/v1/auth/web-session') return route.fulfill({ status: 204 });
    if (path === '/api/v1/realtime-tickets') {
      return json(201, { ticket: 't', expiresAt: '2099-01-01T00:00:00Z' });
    }
    if (path === '/api/v1/bookings' || path === '/api/v1/waitlist') {
      if (state.agreementRequired) {
        return json(428, { status: 428, code: 'agreement.acceptance_required' });
      }
      return json(200, { items: [], page: { nextCursor: null } });
    }
    if (path === '/api/v1/agreement/current') {
      return json(200, {
        version: 2,
        state: 'published',
        terms: { fr: 'Conditions v2', en: 'Terms v2' },
        privacy: { fr: 'Confidentialité v2', en: 'Privacy v2' },
        publishedAt: '2026-10-20T10:00:00Z',
      });
    }
    if (path === '/api/v1/me/agreement-acceptances' && request.method() === 'POST') {
      state.accepted.push((request.postDataJSON() as { version: number }).version);
      state.agreementRequired = false;
      return route.fulfill({ status: 204 });
    }
    if (path === '/api/v1/me/data-export') {
      const format = new URL(request.url()).searchParams.get('format');
      if (state.exportStatus !== 200) {
        return json(state.exportStatus, {
          status: state.exportStatus,
          code: 'privacy.export_rate_limited',
        });
      }
      return route.fulfill({
        status: 200,
        contentType: format === 'pdf' ? 'application/pdf' : 'application/json',
        headers: { 'Content-Disposition': `attachment; filename="iris-data.${format}"` },
        body: format === 'pdf' ? '%PDF-1.4' : '{}',
      });
    }
    if (path === '/api/v1/me/deletion' && request.method() === 'POST') {
      state.deletions.push(
        (request.postDataJSON() as { confirmationPhrase: string }).confirmationPhrase,
      );
      state.signedIn = false;
      return route.fulfill({ status: 202 });
    }
    return route.fallback();
  });
  await page.routeWebSocket(/\/api\/v1\/events/, (socket) => {
    socket.onMessage(() => socket.send(JSON.stringify({ type: 'ready' })));
  });
  return state;
}

test.describe('personal data', () => {
  test('the PDF and JSON downloads start', async ({ page }) => {
    await asStudent(page);
    await page.goto('/account/data');
    for (const [label, extension] of [
      [/PDF/, 'pdf'],
      [/JSON/, 'json'],
    ] as const) {
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: label }).click();
      expect((await download).suggestedFilename()).toContain(extension);
    }
  });

  test('a refused download says why in plain language', async ({ page }) => {
    await asStudent(page, { exportStatus: 429 });
    await page.goto('/account/data');
    await page.getByRole('button', { name: /PDF/ }).click();
    await expect(page.getByRole('alert')).toContainText(/limite/);
    await expectNoRawErrors(page);
  });

  test('deletion lists the consequences and needs SUPPRIMER, then signs out', async ({ page }) => {
    const state = await asStudent(page);
    await page.goto('/account/delete');
    await expect(page.getByTestId('delete-consequences').getByText(/•/)).toHaveCount(5);
    const confirm = page.getByRole('button', { name: 'Supprimer mon compte' });
    await expect(confirm).toBeDisabled();
    await page.getByLabel('Phrase de confirmation').fill('DELETE');
    await expect(confirm).toBeDisabled();
    await page.getByLabel('Phrase de confirmation').fill('SUPPRIMER');
    await confirm.click();
    await expect(page).toHaveURL(/\/$/);
    expect(state.deletions).toEqual(['SUPPRIMER']);
    await page.goto('/bookings');
    await expect(page).toHaveURL(/sign-in/);
  });

  test('in English the phrase is DELETE', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('iris.language', 'en'));
    const state = await asStudent(page);
    await page.goto('/account/delete');
    await page.getByLabel('Confirmation phrase').fill('DELETE');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(state.deletions).toEqual(['DELETE']);
  });

  test('the owner has no delete action in My account', async ({ page }) => {
    await asStudent(page);
    await page.route('**/api/v1/me', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(MOCK_USERS.owner),
      }),
    );
    await page.goto('/admin/account');
    await expect(page.getByRole('heading', { name: 'Mon compte' })).toBeVisible();
    await expect(page.getByText(/Supprimer mon compte/)).toHaveCount(0);
  });
});

test.describe('agreement gate', () => {
  test('every student route leads to /agreement until the new version is accepted', async ({
    page,
  }) => {
    const state = await asStudent(page, { agreementRequired: true });
    for (const route of ['/bookings', '/account', '/account/data', '/account/delete']) {
      await page.goto(route);
      await expect(page).toHaveURL(/\/agreement$/);
    }
    // Reading the agreement stays possible.
    await page.goto('/legal/terms');
    await expect(page).toHaveURL(/\/legal\/terms$/);
    await expect(page.getByText('Conditions v2')).toBeVisible();
    await page.goto('/agreement');
    await page.getByRole('button', { name: "J'accepte" }).click();
    await expect(page).toHaveURL(/\/bookings$/);
    expect(state.accepted).toEqual([2]);
  });

  test('a 428 from the API sends a student who was already inside to /agreement', async ({
    page,
  }) => {
    const state = await asStudent(page);
    await page.goto('/bookings');
    await expect(page).toHaveURL(/\/bookings$/);
    // My waitlist is an entry of the personal menu (FR-016), not a link on the page.
    // Below 1024 px the personal menu sits behind the header's menu button.
    // Wait for the header first: isVisible() does not wait, so it would race the render and skip
    // the click on a phone.
    await expect(page.getByTestId('header-brand')).toBeVisible();
    const openMenu = page.getByRole('button', { name: 'Ouvrir le menu' });
    if (await openMenu.isVisible()) await openMenu.click();
    await page.getByRole('button', { name: /Mon espace/ }).click();
    // The agreement changes only once the menu is open: a refetch of the page behind it (a phone
    // refetches when its menu opens) would send the student to the gate before the menu item.
    state.agreementRequired = true;
    await page.getByRole('menuitem', { name: /liste d.attente|waitlist/i }).click();
    await expect(page).toHaveURL(/\/agreement$/);
  });

  test('signing out stays possible from the gate', async ({ page }) => {
    await asStudent(page, { agreementRequired: true });
    await page.goto('/agreement');
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await expect(page).toHaveURL(/\/$/);
  });
});
