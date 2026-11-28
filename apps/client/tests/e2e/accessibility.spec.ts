import type { Page } from '@playwright/test';
import { test as plain } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';
import { mockCatalog, parisTime, PASS_OFFERS } from './support/catalog-mocks';
import { mondayOf, parisDate } from './support/schedule-links';
import { asStudent, booking } from './support/student-mocks';
import { expectMinTargetSize } from './support/target-size';
import { inBothThemes } from './support/themes';

// Feature 002 (T143, SC-005, SC-011, FR-003, FR-005): axe in both themes on every named screen,
// the keyboard-only booking journey, and 200% text / reduced motion at 320 px. The public
// screens run against route mocks everywhere; signed-in screens need a deployed stack with
// test sign-in (PLAYWRIGHT_BASE_URL) and skip otherwise. Playwright runs this on the five
// projects configured in playwright.config.ts.

const DEPLOYED = Boolean(process.env.PLAYWRIGHT_BASE_URL);

/** The id of any bookable class on the deployed stack (signed-in screens need one). */
async function someClassId(page: Page): Promise<string | null> {
  const from = new Date().toISOString();
  const response = await page.request.get(
    `/api/v1/classes?from=${encodeURIComponent(from)}&limit=1`,
  );
  if (!response.ok()) return null;
  return ((await response.json()) as { items: { id: string }[] }).items[0]?.id ?? null;
}

// Feature 007 (T141, US10, SC-008): axe on every screen the rework changes, in both themes.
// One test per route, so a failure names the route and the theme. Select a group with
// --grep "accessibility: public screens", "accessibility: student screens", or
// "accessibility: admin screens".
//
// Left out because they need a record the test accounts do not have, and this spec does not
// write to the deployed database: /invitations/accept (invitation token), /bookings/[bookingId],
// /passes/[passId], /admin/content/news/[id], /admin/content/pages/[id].
const PUBLIC_SCREENS: [string, string][] = [
  ['home', '/'],
  ['schedule', '/schedule'],
  ['classes', '/classes'],
  ['class detail', '/classes/class-almost'],
  ['teachers', '/teachers'],
  ['news', '/news'],
  ['page by slug', '/pages/about'],
  ['about', '/about'],
  ['legal: terms', '/legal/terms'],
  ['legal: privacy', '/legal/privacy'],
  ['legal: cancellation', '/legal/cancellation'],
  ['sign in', '/sign-in'],
  ['register', '/register'],
];

const STUDENT_SCREENS: [string, string][] = [
  ['bookings', '/bookings'],
  ['waitlist', '/waitlist'],
  ['passes', '/passes'],
  ['apply a voucher', '/vouchers/apply'],
  ['account', '/account'],
  ['account: notifications', '/account/notifications'],
  ['account: download my data', '/account/data'],
  ['account: delete my account', '/account/delete'],
  ['agreement', '/agreement'],
];

const OWNER_SCREENS: [string, string][] = [
  ['overview', '/admin'],
  ['schedule', '/admin/schedule'],
  ['schedule: new', '/admin/schedule/new'],
  ['schedule: levels', '/admin/schedule/levels'],
  ['rosters', '/admin/rosters'],
  ['bookings', '/admin/bookings'],
  ['content', '/admin/content'],
  ['content: media', '/admin/content/media'],
  ['offers', '/admin/offers'],
  ['finance', '/admin/finance'],
  ['finance: adjustments', '/admin/finance/adjustments'],
  ['team', '/admin/team'],
  ['security', '/admin/security'],
  ['settings', '/admin/settings'],
  ['settings: agreement', '/admin/settings/agreement'],
  ['appearance', '/admin/appearance'],
  ['account', '/admin/account'],
  ['account: notification preferences', '/admin/account/notification-preferences'],
];

inBothThemes('accessibility: public screens', () => {
  for (const [name, path] of PUBLIC_SCREENS) {
    plain(`${name} (${path}) has no axe violations`, async ({ page }) => {
      await mockCatalog(page);
      await page.goto(path);
      await expect(page.getByRole('heading').first()).toBeVisible();
      await expectNoAxeViolations(page);
    });
  }
});

inBothThemes('accessibility: student screens', () => {
  test.skip(!DEPLOYED, 'requires a deployed stack with test sign-in');

  for (const [name, path] of STUDENT_SCREENS) {
    test(`${name} (${path}) has no axe violations`, async ({ page }) => {
      await signInAs(page, 'student1');
      await page.goto(path);
      await expect(page.getByRole('heading').first(), name).toBeVisible();
      await expectNoAxeViolations(page);
    });
  }

  // Screens that need a bookable class: its id comes from the public API of the stack.
  for (const [name, suffix] of [
    ['booking summary', ''],
    ['payment return', '/return'],
  ] as const) {
    test(`${name} (/book/[classId]${suffix}) has no axe violations`, async ({ page }) => {
      await signInAs(page, 'student1');
      const classId = await someClassId(page);
      expect(classId, 'the seed has a bookable class').toBeTruthy();
      await page.goto(`/book/${classId}${suffix}`);
      await expect(page.getByRole('heading').first(), name).toBeVisible();
      await expectNoAxeViolations(page);
    });
  }
});

inBothThemes('accessibility: admin screens', () => {
  test.skip(!DEPLOYED, 'requires a deployed stack with test sign-in');

  for (const [name, path] of OWNER_SCREENS) {
    test(`${name} (${path}) has no axe violations`, async ({ page }) => {
      await signInAs(page, 'owner');
      await reverifyIfNeeded(page);
      await page.goto(path);
      await expect(page.getByRole('heading').first(), name).toBeVisible();
      await expectNoAxeViolations(page);
    });
  }

  // Screens of one class: its id comes from the public API of the stack.
  for (const [name, build] of [
    ['roster', (id: string) => `/admin/rosters/${id}`],
    ['attendance', (id: string) => `/admin/rosters/${id}/attendance`],
    ['schedule: class', (id: string) => `/admin/schedule/${id}`],
  ] as const) {
    test(`${name} (class screen) has no axe violations`, async ({ page }) => {
      await signInAs(page, 'owner');
      await reverifyIfNeeded(page);
      const classId = await someClassId(page);
      expect(classId, 'the seed has a class').toBeTruthy();
      await page.goto(build(classId!));
      await expect(page.getByRole('heading').first(), name).toBeVisible();
      await expectNoAxeViolations(page);
    });
  }
});

inBothThemes('accessibility: admin dialogs', () => {
  test.skip(!DEPLOYED, 'requires a deployed stack with test sign-in');

  test('adjustments dialog', async ({ page }) => {
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await page.goto('/admin/finance/adjustments');
    await page.getByRole('button', { name: 'Enregistrer un ajustement' }).click();
    await expect(page.getByTestId('adjustment-dialog')).toBeVisible();
    await expectNoAxeViolations(page, '[data-testid="adjustment-dialog"]');
  });

  test('support-action dialog (cancel for the student)', async ({ page }) => {
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    // This spec does not write to the deployed database, and the seed's bookings come and go with
    // other runs: the first class of the list reports one booking, and its roster has one
    // confirmed attendee, whatever the seed holds. Only the dialog's markup is under test.
    await page.route(/\/api\/v1\/admin\/classes\?/, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { items: { bookedCount: number }[] };
      if (body.items[0]) body.items[0].bookedCount = 1;
      await route.fulfill({ response, json: body });
    });
    await page.route(/\/api\/v1\/classes\/[^/]+\/roster/, async (route) => {
      const url = route.request().url();
      const classId = /\/classes\/([^/]+)\/roster/.exec(url)?.[1] ?? '';
      await route.fulfill({
        json: {
          classId,
          class: {
            id: classId,
            title: { fr: 'Cours' },
            startsAt: new Date(Date.now() + 86_400_000).toISOString(),
            endsAt: new Date(Date.now() + 90_000_000).toISOString(),
            status: 'scheduled',
            attendanceEditableUntil: null,
            readOnlyReason: null,
          },
          attendees: [
            {
              bookingId: '3f1c2a52-0a47-4a8e-9f55-6f0d2c1b7e11',
              name: 'Élève de test',
              email: 'eleve@example.test',
              attendanceStatus: null,
              bookingStatus: 'confirmed',
              paymentStatus: 'paid',
            },
          ],
          page: { nextCursor: null },
        },
      });
    });
    await page.goto('/admin/bookings');
    const open = page
      .getByRole('listitem')
      // The teacher name and the meter are adjacent text nodes ("Test owner1 / 2"), so no \b.
      .filter({ hasText: /(?<!\d)[1-9]\d* \/ \d+/ })
      .getByRole('button', { name: /^Ouvrir/ })
      .first();
    await expect(open, 'the seed has a class this week').toBeVisible();
    await open.click();
    const cancel = page.getByRole('button', { name: /^Annuler la réservation de/ }).first();
    await expect(cancel, 'the mocked roster has a cancellable booking').toBeVisible();
    await cancel.click();
    await expect(page.getByTestId('cancel-for-student-dialog')).toBeVisible();
    await expectNoAxeViolations(page, '[data-testid="cancel-for-student-dialog"]');
  });

  test('partial-refund dialog', async ({ page }) => {
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await page.goto('/admin/bookings');
    // Opening the dialog makes no request, so any well-formed payment ID reaches it.
    await page
      .getByLabel('Référence du paiement')
      .fill(process.env.E2E_PAYMENT_ID ?? '3f1c2a52-0a47-4a8e-9f55-6f0d2c1b7e10');
    await page.getByRole('button', { name: 'Ouvrir le remboursement partiel' }).click();
    await expect(page.getByTestId('partial-refund-dialog')).toBeVisible();
    await expectNoAxeViolations(page, '[data-testid="partial-refund-dialog"]');
  });
});

// Feature 010 (T075, SC-007, FR-003): axe and target size on the refreshed screens (schedule with
// the day strip and the booking pop-up, pricing, teachers, My pass, footer) at a desktop and a
// phone width. Route mocks keep it deterministic. Elements are found by test ID, not layout.
const LATER_DAY = parisDate(5);
const SCHEDULE = `/schedule?week=${mondayOf(LATER_DAY)}&day=${LATER_DAY}`;
const WIDTHS = [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 390, height: 844 }],
] as const;
const ONE_PASS = [
  {
    id: 'pass-1',
    remainingSessions: 3,
    status: 'active',
    expiresAt: parisTime(60, 12).toISOString(),
  },
];

async function openMenuIfCollapsed(page: Page) {
  // Wait for the header first: isVisible() does not wait, so it would race the render.
  await expect(page.getByTestId('header-brand')).toBeVisible();
  const openMenu = page.getByRole('button', { name: 'Ouvrir le menu' });
  if (await openMenu.isVisible()) await openMenu.click();
}

inBothThemes('accessibility: refreshed screens (010)', () => {
  for (const [width, viewport] of WIDTHS) {
    plain(`schedule with the day strip [${width}]`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await asStudent(page, { signedOut: true, passes: [] });
      await page.goto(SCHEDULE);
      await expect(page.getByTestId('day-strip')).toBeVisible();
      await expectNoAxeViolations(page);
      await expectMinTargetSize(page.getByTestId('day-strip').getByRole('button'));
    });

    plain(`schedule with an open booking dialog [${width}]`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await asStudent(page, { passes: ONE_PASS });
      await page.goto(SCHEDULE);
      await page.getByTestId('class-row-book-class-later').click();
      const dialog = page.getByTestId('booking-dialog');
      await expect(dialog).toBeVisible();
      await expectNoAxeViolations(page, '[data-testid="booking-dialog"]');
      await expectMinTargetSize(dialog.getByRole('button'));
    });

    plain(`pricing [${width}]`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await asStudent(page, { signedOut: true, offers: PASS_OFFERS });
      await page.goto('/pricing');
      await expect(page.getByTestId('offer-card-offer-1')).toBeVisible();
      await expectNoAxeViolations(page);
      await expectMinTargetSize(page.getByTestId('offer-card-offer-1').getByRole('button'));
    });

    plain(`teachers [${width}]`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await mockCatalog(page);
      await page.goto('/teachers');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expectNoAxeViolations(page);
    });

    plain(`my pass panel [${width}]`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await asStudent(page, { passes: ONE_PASS, bookings: [booking('b-cal', 'class-later')] });
      await page.goto('/');
      await openMenuIfCollapsed(page);
      await page.getByRole('banner').getByTestId('my-pass-button').click();
      const panel = page.getByTestId('my-pass-panel');
      await expect(panel).toBeVisible();
      await expectNoAxeViolations(page, '[data-testid="my-pass-panel"]');
      await expectMinTargetSize(panel.getByRole('button'));
    });

    plain(`footer [${width}]`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await mockCatalog(page);
      await page.goto('/');
      const footer = page.getByRole('contentinfo');
      await footer.scrollIntoViewIfNeeded();
      await expect(footer).toBeVisible();
      await expectNoAxeViolations(page);
      await expectMinTargetSize(footer.getByRole('link'));
    });
  }
});

plain('keyboard only: home to schedule to class to booking (FR-003)', async ({ page }) => {
  await mockCatalog(page);
  await page.goto('/');
  // Keys pressed before hydration are lost: wait until the app is interactive.
  await expect(page.getByRole('button', { name: /Trouver un cours/ }).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  const press = async (key: string, times = 1) => {
    for (let i = 0; i < times; i += 1) await page.keyboard.press(key);
  };
  // Tab until the focused element is the target (bounded, so a trap fails rather than hangs).
  const tabTo = async (matches: (page: Page) => Promise<boolean>) => {
    for (let i = 0; i < 80; i += 1) {
      await press('Tab');
      if (await matches(page)) return;
    }
    throw new Error('target never received keyboard focus');
  };
  const focusedName = (page: Page) =>
    page.evaluate(() =>
      (
        document.activeElement?.getAttribute('aria-label') ??
        document.activeElement?.textContent ??
        ''
      ).trim(),
    );

  await tabTo(async (p) => /Trouver un cours/.test(await focusedName(p)));
  await expect(page.locator(':focus')).toContainText(/Trouver un cours/);
  await press('Enter');
  await expect(page).toHaveURL(/\/schedule/);

  await expect(page.locator('h1').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await tabTo(async (p) => /Vinyasa du soir/.test(await focusedName(p)));
  await expect(page.locator(':focus')).toContainText(/Vinyasa du soir/);
  await press('Enter');
  await expect(page).toHaveURL(/\/classes\/class-almost$/);
  // The situational primary action ("Se connecter pour réserver") is reachable and operable.
  await expect(page.locator('h1').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await tabTo(async (p) => /réserver|Réserver/.test(await focusedName(p)));
  await expect(page.locator(':focus')).toContainText(/réserver|Réserver/);
  await press('Enter');
  await expect(page).toHaveURL(/\/(sign-in|book)\b/);
});

plain.describe('200% text and reduced motion at 320 px (FR-003, FR-005)', () => {
  plain.use({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' });

  for (const [name, path] of [
    ['home', '/'],
    ['schedule', '/schedule'],
  ] as const) {
    plain(`${name} does not scroll sideways and stays accessible`, async ({ page }) => {
      await mockCatalog(page);
      await page.goto(path);
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
      await expect(page.getByRole('heading').first()).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
      const animated = await page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((animation) => (animation.effect?.getComputedTiming().duration as number) > 1)
            .length,
      );
      expect(animated).toBe(0);
      await expectNoAxeViolations(page);
    });
  }
});
