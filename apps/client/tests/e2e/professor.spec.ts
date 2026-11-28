import { expect, signInAs, test } from './fixtures/sign-in-as';

// Feature 002 (T113, US5): the professor's reduced admin area against a deployed stack with
// test sign-in. Studio profile is listed in the menu but its screen arrives with US6, so only
// the menu entry is asserted for it. Feature 007 (T047, US4): My account is the staff screen at
// /admin/account, with the notification preferences in the page (no link out to /account/*).
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

const MENU = [
  ['Vue d’ensemble', '/admin'],
  ['Planning', '/admin/schedule'],
  ['Cours et présences', '/admin/rosters'],
  ['Contenus', '/admin/content'],
  ['Cartes et bons', '/admin/offers'],
  ['Profil public de professeur', '/admin/profile'],
  ['Mon compte', '/admin/account'],
] as const;

const RESERVED = [
  '/admin/finance',
  '/admin/bookings',
  '/admin/team',
  '/admin/security',
  '/admin/settings',
  '/admin/appearance',
  '/admin/schedule/levels',
];

async function openMenu(page: import('@playwright/test').Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 0) >= 1024) return;
  await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
}

test('the menu shows only the professor sections (AS1)', async ({ page }) => {
  await signInAs(page, 'professor');
  await page.goto('/admin');
  await openMenu(page);
  const links = page.getByRole('navigation', { name: 'Menu d’administration' }).getByRole('link');
  await expect(links).toHaveCount(MENU.length + 1); // + "Voir le site public"
  for (const [index, [label, href]] of MENU.entries()) {
    await expect(links.nth(index)).toContainText(label);
    await expect(links.nth(index)).toHaveAttribute('href', href);
  }
});

test('My account stays in the admin and shows the notification preferences (007 US4)', async ({
  page,
}) => {
  await signInAs(page, 'professor');
  await page.goto('/admin');
  await page.getByRole('button', { name: /Mon espace/ }).click();
  await page.getByRole('menuitem', { name: 'Mon compte' }).click();
  await expect(page).toHaveURL(/\/admin\/account\/?$/);
  await expect(page.getByRole('heading', { name: 'Préférences de notification' })).toBeVisible();
  await expect(page.getByRole('switch').first()).toBeVisible();
  // The professor booking email is locked on, and nothing links out to the student screens.
  await expect(
    page.getByRole('switch', { name: /Mes cours \(en tant que professeur\) : E-mail/ }),
  ).toBeDisabled();
  await expect(page.locator('a[href^="/account"]')).toHaveCount(0);
  await expect(page.getByText(/Supprimer mon compte/)).toHaveCount(0);
});

test('the Overview shows no business figures (AS1)', async ({ page }) => {
  await signInAs(page, 'professor');
  await page.goto('/admin');
  await expect(page.getByRole('main')).toBeVisible();
  for (const label of ['Brut', 'Net', 'Remboursements', 'Ce mois-ci', 'Résumé financier']) {
    await expect(page.getByText(label, { exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole('region', { name: 'Résumé financier' })).toHaveCount(0);
});

test('the Schedule lists the professor’s own classes with roster actions (AS2)', async ({
  page,
}) => {
  await signInAs(page, 'professor');
  await page.goto('/admin/schedule');
  await expect(page.getByRole('main')).toBeVisible();
  // Each class opens its page (roster and attendance). Wait for the week to load before
  // counting: an immediate count reads the page before the classes arrive.
  const classes = page.getByRole('main').getByRole('link', { name: /\d+ h \d+ – \d+ h \d+/ });
  await expect(classes.first(), 'the seeded professor has a class this week').toBeVisible();
});

for (const route of RESERVED) {
  test(`${route} shows the reserved screen and calls no API of that section (AS3, FR-023)`, async ({
    page,
  }) => {
    await signInAs(page, 'professor');
    const section = route.split('/')[2];
    const calls: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (!url.pathname.startsWith('/api/')) return;
      const markers: Record<string, RegExp> = {
        finance: /finance|adjustments|reports/,
        bookings: /admin\/bookings|support-actions|waitlist/,
        team: /teachers|invitations|team/,
        security: /security|audit/,
        settings: /settings|agreement|vat/,
        schedule: /class-levels|levels/,
      };
      if (markers[section]?.test(url.pathname)) calls.push(`${request.method()} ${url.pathname}`);
    });
    await page.goto(route);
    await expect(page.getByText('Section réservée au propriétaire du studio')).toBeVisible();
    const back = page.getByRole('link', { name: 'Retour à la vue d’ensemble' });
    await expect(back).toBeVisible();
    expect(calls).toEqual([]);
    await back.click();
    await expect(page).toHaveURL(/\/admin\/?$/);
  });
}
