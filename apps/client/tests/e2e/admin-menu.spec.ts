import type { Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';
import { blockLocalStorage } from './support/blocked-storage';
import { expectMinTargetSize } from './support/target-size';
import { inBothThemes } from './support/themes';

// Feature 002 (T080, US4 AS2/AS4, SC-004): the owner's admin menu against a deployed stack with
// test sign-in, plus the T112 assertion that no admin screen offers colour, font, or theme
// customisation (FR-045), apart from the owner's studio appearance editor that feature 005
// added under Studio settings (it supersedes FR-045 for the owner).
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

const SECTIONS = [
  ['Vue d’ensemble', '/admin'],
  ['Planning', '/admin/schedule'],
  ['Cours et présences', '/admin/rosters'],
  ['Réservations et listes d’attente', '/admin/bookings'],
  ['Contenus', '/admin/content'],
  ['Apparence', '/admin/appearance'],
  ['Cartes et bons', '/admin/offers'],
  ['Finances et rapports', '/admin/finance'],
  ['Équipe', '/admin/team'],
  ['Journal de sécurité', '/admin/security'],
  ['Réglages du studio', '/admin/settings'],
  ['Mon compte', '/admin/account'],
] as const;

/** Where the owner edits the public site's colours (feature 005); every other screen must not. */
const APPEARANCE_EDITOR_ROUTES = ['/admin/appearance'];

function isWide(page: Page): boolean {
  return (page.viewportSize()?.width ?? 0) >= 1024;
}

/** Open the collapsed menu when the viewport is narrow (the sidebar is always open when wide). */
async function openMenu(page: Page): Promise<void> {
  if (isWide(page)) return;
  await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
}

function menu(page: Page) {
  return page.getByRole('navigation', { name: 'Menu d’administration' });
}

const STORAGE_KEY = 'iris.adminMenu';
const COLLAPSE = 'Réduire le menu';
const EXPAND = 'Déplier le menu';

function sidebar(page: Page) {
  return page.getByTestId('admin-sidebar');
}

async function sidebarWidth(page: Page): Promise<number> {
  const box = await sidebar(page).boundingBox();
  expect(box).not.toBeNull();
  return box?.width ?? 0;
}

async function collapse(page: Page): Promise<void> {
  await page.getByRole('button', { name: COLLAPSE }).click();
  await expect(page.getByRole('button', { name: EXPAND })).toBeVisible();
}

async function asOwner(page: Page, route = '/admin'): Promise<void> {
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);
  await page.goto(route);
}

test('lists the 12 sections in order and marks the current one (AS2)', async ({ page }) => {
  await asOwner(page);
  await openMenu(page);
  const links = menu(page).getByRole('link');
  await expect(links).toHaveCount(SECTIONS.length + 1); // + "Voir le site public"
  for (const [index, [label, href]] of SECTIONS.entries()) {
    await expect(links.nth(index)).toContainText(label);
    await expect(links.nth(index)).toHaveAttribute('href', href);
  }
  await expect(menu(page).locator('[aria-current="page"]')).toHaveCount(1);
  await expect(menu(page).locator('[aria-current="page"]')).toContainText('Vue d’ensemble');
});

test('the current section follows the screen (AS2)', async ({ page }) => {
  await asOwner(page, '/admin/finance');
  await openMenu(page);
  await expect(menu(page).locator('[aria-current="page"]')).toContainText('Finances et rapports');
});

test('below 1024 px the menu collapses behind one button and still reaches every section (AS4)', async ({
  page,
}) => {
  await asOwner(page);
  if (isWide(page)) {
    await expect(page.getByRole('button', { name: 'Ouvrir le menu' })).toHaveCount(0);
    await expect(menu(page)).toBeVisible();
    return;
  }
  await expect(menu(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
  for (const [label] of SECTIONS) {
    await expect(menu(page).getByRole('link', { name: label })).toBeVisible();
  }
});

test('every section is at most two selections away from any admin screen (SC-004)', async ({
  page,
}) => {
  await asOwner(page, '/admin/settings');
  for (const [label, href] of SECTIONS) {
    await openMenu(page);
    await menu(page).getByRole('link', { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`${href}/?$`));
  }
});

inBothThemes('admin menu accessibility', () => {
  test('the Overview and its open menu have no axe violations', async ({ page }) => {
    await asOwner(page);
    await expect(page.getByRole('main')).toBeVisible();
    await expectNoAxeViolations(page);
    if (!isWide(page)) {
      await openMenu(page);
      await expect(menu(page)).toBeVisible();
      await expectNoAxeViolations(page);
    }
  });
});

test('no admin screen offers colour, font, or theme customisation (FR-045)', async ({ page }) => {
  await asOwner(page);
  const customisation =
    /couleur|colou?r|police|font|palette|préréglage|preset|personnalis\w* le thème|customi[sz]e the theme/i;
  for (const [, href] of SECTIONS) {
    if (APPEARANCE_EDITOR_ROUTES.includes(href)) continue;
    await page.goto(href);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('main').getByText(customisation)).toHaveCount(0);
    await expect(page.getByRole('main').locator('input[type="color"]')).toHaveCount(0);
  }
});

// Feature 007 (T034, US2): the reworked admin menu. These tests need the layout of >= 1024 px or
// 390 px, so each one sets its own viewport.
const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 800 };

test.describe('admin menu layouts (feature 007)', () => {
  test('the sidebar takes at most 256 px at 1280 px, and at most 77 px collapsed (SC-001)', async ({
    page,
  }) => {
    await page.setViewportSize(WIDE);
    await asOwner(page);
    await expect(sidebar(page)).toBeVisible();
    expect(await sidebarWidth(page)).toBeLessThanOrEqual(256);
    await collapse(page);
    expect(await sidebarWidth(page)).toBeLessThanOrEqual(77);
  });

  test('the collapsed state survives a reload (FR-002)', async ({ page }) => {
    await page.setViewportSize(WIDE);
    await asOwner(page);
    await collapse(page);
    await page.reload();
    await expect(page.getByRole('button', { name: EXPAND })).toBeVisible();
    expect(await sidebarWidth(page)).toBeLessThanOrEqual(77);
    expect(await page.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY)).toBe(
      'collapsed',
    );
  });

  test('with storage blocked the menu starts expanded, collapses for the visit only (FR-002)', async ({
    browser,
  }) => {
    const blocked = await browser.newContext({ viewport: WIDE });
    await blockLocalStorage(blocked);
    const page = await blocked.newPage();
    await asOwner(page);
    await expect(page.getByRole('button', { name: COLLAPSE })).toBeVisible();
    await collapse(page);
    // The choice lasts while the page stays loaded (client-side navigation keeps the shell).
    await menu(page).getByRole('link', { name: 'Planning' }).click();
    await expect(page).toHaveURL(/\/admin\/schedule\/?$/);
    await expect(page.getByRole('button', { name: EXPAND })).toBeVisible();
    await blocked.close();

    const fresh = await browser.newContext({ viewport: WIDE });
    await blockLocalStorage(fresh);
    const next = await fresh.newPage();
    await asOwner(next);
    await expect(next.getByRole('button', { name: COLLAPSE })).toBeVisible();
    expect(await sidebarWidth(next)).toBeGreaterThan(77);
    await fresh.close();
  });

  test('collapsed, the groups are separated by dividers and named by their headings (FR-002)', async ({
    page,
  }) => {
    await page.setViewportSize(WIDE);
    await asOwner(page);
    await collapse(page);
    const groups = menu(page).getByRole('group');
    await expect(groups).toHaveCount(4);
    for (const name of ['Enseignement', 'Site public', 'Activité', 'Administration']) {
      await expect(menu(page).getByRole('group', { name, exact: true })).toBeVisible();
      await expect(menu(page).getByText(name, { exact: true })).toHaveCount(0);
    }
    await expect(page.getByTestId('admin-menu-divider')).toHaveCount(3);
  });

  test('rail entries meet the minimum target size', async ({ page }) => {
    await page.setViewportSize(WIDE);
    await asOwner(page);
    await collapse(page);
    await expectMinTargetSize(menu(page).getByRole('link'));
  });

  test('expanded, the groups show their headings and each entry is named in full', async ({
    page,
  }) => {
    await page.setViewportSize(WIDE);
    await asOwner(page);
    for (const name of ['Enseignement', 'Site public', 'Activité', 'Administration']) {
      await expect(menu(page).getByRole('group', { name, exact: true })).toBeVisible();
    }
    // A label cut to two lines keeps its full text as the accessible name and shows it in a
    // tooltip on hover and on keyboard focus.
    const longest = menu(page).getByRole('link', { name: 'Réservations et listes d’attente' });
    await longest.hover();
    await expect(page.getByRole('tooltip')).toContainText('Réservations et listes d’attente');
    // Move away in steps: the tooltip stays open while the pointer is inside the grace area
    // drawn from where it left the entry (so it can be hovered, WCAG 1.4.13); one jump to the
    // corner ends on that area's apex and never leaves it.
    await page.mouse.move(0, 0, { steps: 10 });
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await longest.focus();
    await expect(page.getByRole('tooltip')).toContainText('Réservations et listes d’attente');
  });

  test('rail entries show their label in a tooltip on hover and focus', async ({ page }) => {
    await page.setViewportSize(WIDE);
    await asOwner(page);
    await collapse(page);
    const entry = menu(page).getByRole('link', { name: 'Finances et rapports' });
    await entry.hover();
    await expect(page.getByRole('tooltip')).toContainText('Finances et rapports');
    await page.mouse.move(0, 0, { steps: 10 });
    await entry.focus();
    await expect(page.getByRole('tooltip')).toContainText('Finances et rapports');
  });

  test('at 390 px the sheet moves focus to the current entry and gives it back (FR-003)', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await asOwner(page, '/admin/finance');
    // The open sheet is modal, so the page behind it is aria-hidden: look the opener up with
    // hidden elements included to read its state while the sheet is open.
    const opener = page.getByRole('button', { name: 'Ouvrir le menu', includeHidden: true });
    const closers: Array<[string, () => Promise<void>]> = [
      ['Escape', () => page.keyboard.press('Escape')],
      [
        'outside tap',
        () => page.getByTestId('admin-menu-overlay').click({ position: { x: 190, y: 5 } }),
      ],
      ['close button', () => page.getByRole('button', { name: 'Fermer le menu' }).click()],
    ];
    for (const [, close] of closers) {
      await opener.click();
      await expect(menu(page)).toBeVisible();
      await expect(menu(page).locator('[aria-current="page"]')).toBeFocused();
      await expect(opener).toHaveAttribute('aria-expanded', 'true');
      await close();
      await expect(menu(page)).toHaveCount(0);
      await expect(opener).toBeFocused();
    }
  });

  test('every permitted section is within two selections in all three layouts (SC-009)', async ({
    page,
  }) => {
    await asOwner(page, '/admin/settings');
    for (const layout of ['expanded', 'collapsed', 'phone'] as const) {
      await page.setViewportSize(layout === 'phone' ? PHONE : WIDE);
      if (layout === 'collapsed') {
        await page.getByRole('button', { name: COLLAPSE }).click();
      }
      for (const [label, href] of SECTIONS) {
        await openMenu(page);
        await menu(page).getByRole('link', { name: label }).click();
        await expect(page).toHaveURL(new RegExp(`${href}/?$`));
      }
    }
  });

  test('a direct link to a hidden section explains it is reserved for the owner (FR-037)', async ({
    page,
  }) => {
    await signInAs(page, 'professor');
    await reverifyIfNeeded(page);
    const reserved = page.getByText('Section réservée au propriétaire du studio');
    for (const layout of ['expanded', 'collapsed', 'phone'] as const) {
      await page.setViewportSize(layout === 'phone' ? PHONE : WIDE);
      await page.goto('/admin/finance');
      if (layout === 'collapsed') await collapse(page);
      await expect(reserved).toBeVisible();
      await openMenu(page);
      await expect(menu(page).getByRole('link', { name: 'Finances et rapports' })).toHaveCount(0);
    }
  });

  inBothThemes('admin menu layouts accessibility', () => {
    test('the expanded, collapsed, and phone menus have no axe violations', async ({ page }) => {
      await page.setViewportSize(WIDE);
      await asOwner(page);
      await expectNoAxeViolations(page);
      await collapse(page);
      await expectNoAxeViolations(page);
      await page.setViewportSize(PHONE);
      await openMenu(page);
      await expect(menu(page)).toBeVisible();
      await expectNoAxeViolations(page);
    });
  });
});

// Feature 015 (T021, US1, FR-001 to FR-006): the admin header and sheet on small phones, and the
// sheet closing when the window grows to a wide layout.
test.describe('admin menu on a phone (feature 015)', () => {
  const SMALL_PHONES = [
    { width: 320, height: 640 },
    { width: 360, height: 640 },
  ];

  for (const viewport of SMALL_PHONES) {
    test(`the owner's header stays on one row and every section is reachable at ${viewport.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await asOwner(page);
      const banner = page.getByRole('banner');
      const opener = page.getByRole('button', { name: 'Ouvrir le menu' });
      await expect(banner).toBeVisible();
      await expect(opener).toBeVisible();
      const personal = banner.getByTestId('header-personal-menu');
      await expect(personal).toBeVisible();
      const [bannerBox, openerBox, personalBox] = await Promise.all([
        banner.boundingBox(),
        opener.boundingBox(),
        personal.boundingBox(),
      ]);
      expect(bannerBox && openerBox && personalBox).toBeTruthy();
      // One row: both buttons share a line and sit inside the header and the viewport.
      expect(Math.abs((openerBox?.y ?? 0) - (personalBox?.y ?? 99))).toBeLessThan(4);
      expect((openerBox?.x ?? 0) + (openerBox?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
      expect((bannerBox?.height ?? 0) + (bannerBox?.y ?? 0)).toBeGreaterThan(
        (openerBox?.y ?? 0) + (openerBox?.height ?? 0) - 1,
      );
      const scrolls = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(scrolls).toBe(false);

      await opener.click();
      for (const [label, href] of SECTIONS) {
        const link = menu(page).getByRole('link', { name: label });
        await link.scrollIntoViewIfNeeded();
        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute('href', href);
      }
    });

    test(`the close button stays visible with the list scrolled to its end at ${viewport.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await asOwner(page);
      await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
      const close = page.getByRole('button', { name: 'Fermer le menu' });
      await menu(page).getByRole('link', { name: 'Voir le site public' }).scrollIntoViewIfNeeded();
      await expect(menu(page).getByRole('link', { name: 'Voir le site public' })).toBeInViewport();
      await expect(close).toBeInViewport();
    });

    test(`the sheet is full width, bottom-anchored and fits the viewport at ${viewport.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await asOwner(page);
      await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
      const box = await page.getByTestId('admin-menu-sheet').boundingBox();
      expect(box).not.toBeNull();
      expect(box?.x ?? 99).toBeLessThanOrEqual(1);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(viewport.width - 1);
      expect(box?.height ?? 9999).toBeLessThanOrEqual(viewport.height);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThanOrEqual(viewport.height - 1);
    });
  }

  test('a professor sees only their sections in the sheet', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await signInAs(page, 'professor');
    await reverifyIfNeeded(page);
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
    await expect(menu(page).getByRole('link', { name: 'Planning' })).toBeVisible();
    for (const owner of ['Finances et rapports', 'Équipe', 'Réglages du studio']) {
      await expect(menu(page).getByRole('link', { name: owner })).toHaveCount(0);
    }
  });

  test('the sheet closes when the window grows to 1280 px and the page stays visible', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await asOwner(page, '/admin/schedule');
    await page.getByRole('button', { name: 'Ouvrir le menu' }).click();
    await expect(page.getByRole('button', { name: 'Fermer le menu' })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByRole('button', { name: 'Fermer le menu' })).toHaveCount(0);
    await expect(page.getByTestId('admin-sidebar')).toBeVisible();
    await expect(page.getByRole('main')).toBeVisible();
    // Back to a phone: the sheet does not come back open.
    await page.setViewportSize({ width: 360, height: 640 });
    await expect(page.getByRole('button', { name: 'Ouvrir le menu' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Fermer le menu' })).toHaveCount(0);
  });
});

// Feature 007 (T047, US4, SC-004): the staff My account, reached from the personal menu.
test.describe('staff My account (feature 007)', () => {
  const WAITLIST_EMAIL = { name: /Places en liste d’attente : E-mail/ };

  test('an owner without the student role changes a notification preference and keeps it (SC-004)', async ({
    page,
  }) => {
    await asOwner(page);
    const me = await page.request.get('/api/v1/me');
    expect(me.ok()).toBeTruthy();
    const roles = ((await me.json()) as { roles?: string[] }).roles ?? [];
    // Role-dependent precondition (not a data gap): the case only applies to an owner without
    // the student role, so a stack whose test owner also holds it cannot run it.
    test.skip(
      roles.includes('student'),
      'the test owner also holds the student role; this case needs an owner without it',
    );

    await page.getByRole('button', { name: /Mon espace/ }).click();
    await page.getByRole('menuitem', { name: 'Mon compte' }).click();
    await expect(page).toHaveURL(/\/admin\/account\/?$/);

    const toggle = page.getByRole('switch', WAITLIST_EMAIL);
    await expect(toggle).toBeVisible();
    const before = await toggle.getAttribute('aria-checked');
    const flipped = before === 'true' ? 'false' : 'true';
    try {
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-checked', flipped);
      await page.reload();
      await expect(page.getByRole('switch', WAITLIST_EMAIL)).toHaveAttribute(
        'aria-checked',
        flipped,
      );
    } finally {
      // Restore the original value so the test can be repeated.
      const again = page.getByRole('switch', WAITLIST_EMAIL);
      if ((await again.getAttribute('aria-checked')) !== before) {
        await again.click();
        await expect(again).toHaveAttribute('aria-checked', before ?? 'true');
      }
    }
  });

  test('signed out, /admin/account goes to sign-in and returns after sign-in', async ({ page }) => {
    await page.goto('/admin/account');
    await expect(page).toHaveURL(/sign-in/);
    expect(decodeURIComponent(page.url())).toContain('/admin/account');
    await asOwner(page, '/admin/account');
    await expect(page).toHaveURL(/\/admin\/account\/?$/);
  });
});

// Feature 007 (T120, FR-066, SC-014): every admin menu entry and personal menu entry carries
// an icon, at 390 and 1280 px, in both themes.
inBothThemes('menu icons', () => {
  const WIDTHS = [
    { width: 390, height: 800 },
    { width: 1280, height: 800 },
  ];

  for (const viewport of WIDTHS) {
    test(`every admin menu entry has an icon at ${viewport.width} px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await asOwner(page);
      await openMenu(page);
      const links = menu(page).getByRole('link');
      await expect(links).toHaveCount(SECTIONS.length + 1);
      for (let i = 0; i < SECTIONS.length + 1; i += 1) {
        await expect(links.nth(i).locator('svg').first()).toBeVisible();
      }
      if (isWide(page)) {
        // The rail shows the icon alone, so it must still be there once collapsed.
        await collapse(page);
        for (let i = 0; i < SECTIONS.length + 1; i += 1) {
          await expect(links.nth(i).locator('svg').first()).toBeVisible();
        }
      }
    });

    test(`every personal menu entry has an icon at ${viewport.width} px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await asOwner(page);
      // The trigger sits in the header at every width, so there is nothing to open first. (An
      // `isVisible()` check right after the load does not wait, answered false while the shell
      // was still loading, and opened the sheet, which aria-hides the trigger.)
      await page.getByRole('button', { name: /Mon espace/ }).click();
      // Below the wide breakpoint the entries are buttons in the personal menu sheet; wide, they
      // are dropdown menu items.
      const items = isWide(page)
        ? page.getByRole('menuitem')
        : page
            .getByTestId('personal-menu-sheet')
            .locator('[data-testid^="personal-menu-sheet-item-"]');
      const count = await items.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        await expect(items.nth(i).locator('svg').first()).toBeVisible();
      }
    });
  }
});
