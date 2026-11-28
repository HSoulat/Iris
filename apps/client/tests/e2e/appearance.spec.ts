import { type Browser, type Locator, type Page } from '@playwright/test';

import { expect, refreshCsrfToken, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import {
  defaultSections,
  getEditor,
  IRIS_LIGHT_PRIMARY,
  OCEAN_LIGHT_PRIMARY,
  colourVariable,
  primaryColour,
  publish,
  publishIrisDefault,
  restoreAppearance,
  snapshotPublishedAppearance,
  type AppearanceSnapshot,
  saveColourDraft,
  saveDraft,
  someBackgroundIs,
  tryPublish,
} from './support/appearance';
import { expectNoAxeViolations } from './support/axe';
import { THEMES } from './support/themes';

// Feature 005 (T031, T045, T053, T062): the owner's Appearance editor, against a deployed
// stack with test sign-in. The suite
// changes the studio's one appearance: run with --workers=1 (support/appearance.ts). Each
// story starts from, and ends on, the published Iris default.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');
test.describe.configure({ mode: 'serial' });

const EDITOR = '/admin/appearance';
// 300 × 100 transparent PNG and 64 × 64 PNG.
const LOGO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAASwAAABkCAYAAAA8AQ3AAAAA9ElEQVR42u3UsREAEAAEQTSiNH0oQB9KUwkVGBKBmd34ow8uBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAduLtMJc63QW8Mno79ii5CfiFYAGCBSBYgGABCBaAYAGCBSBYAIIFCBaAYAEIFiBYAIIFIFiAYAEIFoBgAYIFIFgAggUIFoBgAQgWIFgAggUgWIBgAQgWIFguAAQLQLAAwQIQLADBAgQLQLAABAsQLADBAhAsQLAABAtAsADBAhAsAMECBAtAsAAECxAsAMECECxAsAAEC0CwAMECECxAsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2Fkr4AR6ZQmcygAAAABJRU5ErkJggg==',
  'base64',
);
const ICON_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAUUlEQVR42u3PMQ0AMAgAMJgphKATj1PBQdI6aE5XXPbiOAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAYF9H+AiAbfAFEJMAAAAAElFTkSuQmCC',
  'base64',
);

function rgb(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

async function asOwner(browser: Browser, body: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await signInAs(page, 'owner');
    // The loaded app rotates the CSRF token; writes with the stored one get 401 (T189).
    await refreshCsrfToken(page);
    await reverifyIfNeeded(page);
    await body(page);
  } finally {
    await context.close();
  }
}

async function openEditor(page: Page): Promise<void> {
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);
  await page.goto(EDITOR);
  await expect(page.getByRole('heading', { name: 'Apparence', exact: true })).toBeVisible();
}

/** The preview frame for a theme (side by side from 1024 px; desktop frame by default). */
function previewFrame(page: Page, theme: 'light' | 'dark' = 'light'): Locator {
  return page.getByRole('group', {
    name: new RegExp(`Aperçu de l'apparence \\(${theme === 'light' ? 'Clair' : 'Sombre'}`),
  });
}

/** Background of the preview's primary button: the draft's `primary` token. */
async function previewPrimary(page: Page, theme: 'light' | 'dark' = 'light'): Promise<string> {
  return previewFrame(page, theme)
    .getByRole('button', { name: 'Réserver', exact: true })
    .first()
    .evaluate((node) => getComputedStyle(node).backgroundColor);
}

async function waitForSaved(page: Page): Promise<void> {
  await expect(page.getByText('Brouillon enregistré')).toBeVisible();
}

async function publishFromEditor(page: Page): Promise<void> {
  // Edits show "saving" at once and Publish flushes them first; uploads save directly and
  // leave the status "up to date", so either settled state is fine here.
  await expect(page.getByText(/^Brouillon (enregistré|à jour)$/)).toBeVisible();
  await page.getByRole('button', { name: 'Publier', exact: true }).click();
  await expect(page.getByText("L'apparence est publiée.")).toBeVisible();
}

async function visitor(browser: Browser, width = 1280): Promise<Page> {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  return context.newPage();
}

// The owner's appearance is kept and put back (T189); the suite itself starts from the Iris default.
let snapshot: AppearanceSnapshot | undefined;

test.beforeAll(async ({ browser }) => {
  await asOwner(browser, async (page) => {
    snapshot = await snapshotPublishedAppearance(page);
    await publishIrisDefault(page);
  });
});

test.afterAll(async ({ browser }) => {
  const saved = snapshot;
  if (saved) await asOwner(browser, (page) => restoreAppearance(page, saved));
});

// --- US1: brand colours (T031) -----------------------------------------------------------------

test.describe('US1 brand colours', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a preset changes the preview only, not the public site (AS1)', async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await page.getByRole('radio', { name: 'Océan' }).click();
    await expect.poll(() => previewPrimary(page, 'light')).toBe(rgb(OCEAN_LIGHT_PRIMARY));
    await expect.poll(() => previewPrimary(page, 'dark')).not.toBe(rgb(OCEAN_LIGHT_PRIMARY));
    const outsider = await visitor(browser);
    await outsider.emulateMedia({ colorScheme: 'light' });
    await outsider.goto('/');
    expect(await primaryColour(outsider)).toBe(IRIS_LIGHT_PRIMARY);
    await outsider.context().close();
  });

  test('custom colours are derived and fixed in one action (AS2, AS3, AS6)', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('radio', { name: 'Couleurs personnalisées' }).click();
    const main = page.getByRole('textbox', { name: 'Couleur principale' });
    const accent = page.getByRole('textbox', { name: "Couleur d'accent" });
    await main.fill('#1f5f7a');
    await accent.fill('#b4532a');
    await expect.poll(() => previewPrimary(page)).toBe(rgb('#1f5f7a'));
    await expect(
      page.getByText('Toutes les combinaisons sont lisibles en mode clair et sombre.'),
    ).toBeVisible();

    // AS3: a near-white main colour is named in plain language and blocks publishing.
    await main.fill('#f2f2f2');
    const publishButton = page.getByRole('button', { name: 'Publier', exact: true });
    await expect(
      page.getByText('Corrigez les contrastes signalés avant de publier.').first(),
    ).toBeVisible();
    await expect(page.getByText(/en mode clair\.?$/).first()).toBeVisible();
    await expect(publishButton).toBeDisabled();
    await page
      .getByRole('button', { name: /^Utiliser #[0-9a-f]{6} comme couleur principale$/ })
      .click();
    await expect(
      page.getByText('Toutes les combinaisons sont lisibles en mode clair et sombre.'),
    ).toBeVisible();
    await expect(publishButton).toBeEnabled();

    // AS6: the Iris preset brings the original palette back.
    await page.getByRole('radio', { name: 'Iris' }).click();
    await expect.poll(() => previewPrimary(page)).toBe(rgb(IRIS_LIGHT_PRIMARY));
    await waitForSaved(page);
  });

  for (const theme of THEMES) {
    test(`the editor is accessible [${theme}]`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await openEditor(page);
      await expectNoAxeViolations(page);
    });
  }

  test('the editor column keeps its width beside the admin menu', async ({ page }) => {
    // Regression: the layout once split columns by window width, which left the editor 0 px
    // wide at 1280 px because the admin sidebar takes part of the window.
    for (const width of [1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await openEditor(page);
      const box = await page.getByRole('tabpanel').first().boundingBox();
      // At 1024 px the admin content area itself is under 300 px wide; the bug gave 0.
      expect(box?.width ?? 0).toBeGreaterThan(240);
    }
  });

  test('no horizontal scroll at 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await openEditor(page);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    // Below 1024 px the preview shows one theme at a time, with a Light / Dark switch.
    await expect(previewFrame(page, 'light')).toBeVisible();
    await expect(previewFrame(page, 'dark')).toHaveCount(0);
  });
});

// --- US2: menu order and visibility (T045) ------------------------------------------------------

test.describe('US2 menu', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.afterAll(async ({ browser }) => {
    await asOwner(browser, publishIrisDefault);
  });

  test('reorder by keyboard, hide News, and publish (AS1, AS2, AS4, AS7)', async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    const draftMenu = (await getEditor(page)).draft.menu;
    const firstPage = draftMenu.find((entry) => entry.page);
    await page.getByRole('tab', { name: 'En-tête' }).click();
    const list = page.getByRole('list', { name: 'Entrées du menu' });
    await expect(list).toBeVisible();

    // AS4: Home and Schedule are locked.
    await expect(page.getByRole('switch', { name: 'Afficher Accueil' })).toHaveCount(0);
    await expect(page.getByRole('switch', { name: 'Afficher Planning' })).toHaveCount(0);
    await expect(
      page.getByText('Toujours visible : les visiteurs en ont besoin pour réserver.'),
    ).toHaveCount(2);

    // AS7: keyboard only. Move Teachers below the first information page (or below News).
    const target = firstPage
      ? draftMenu.indexOf(firstPage)
      : draftMenu.findIndex((e) => e.id === 'news');
    const moves = target - draftMenu.findIndex((entry) => entry.id === 'teachers');
    for (let step = 0; step < moves; step += 1) {
      await page.getByRole('button', { name: 'Descendre Professeurs' }).focus();
      await page.keyboard.press('Enter');
    }
    await expect(page.getByText(/^Professeurs déplacé en position \d+ sur \d+$/)).toBeAttached();
    await page.getByRole('switch', { name: 'Afficher Actualités' }).click();
    // Only the preview header's menu loses News; the home outline keeps its News section (FR-025).
    const previewNav = previewFrame(page).getByRole('navigation');
    await expect(previewNav.getByText('Professeurs', { exact: true }).first()).toBeVisible();
    await expect(previewNav.getByText('Actualités', { exact: true })).toHaveCount(0);
    await publishFromEditor(page);

    const fixedLabels: Record<string, string> = {
      home: 'Accueil',
      schedule: 'Planning',
      teachers: 'Professeurs',
      news: 'Actualités',
      pricing: 'Tarifs',
    };
    const expected: string[] = (await getEditor(page)).draft.menu
      .filter((entry) => entry.visible)
      .map((entry) => entry.page?.label.fr ?? fixedLabels[entry.id] ?? entry.id);

    // AS1, AS2: the visitor's header, phone menu, and footer follow the published order.
    const wide = await visitor(browser, 1280);
    await wide.goto('/');
    const nav = wide.getByRole('navigation', { name: 'Navigation principale' });
    // Links render once the published appearance has settled (no flash of hidden entries).
    await expect(nav.getByRole('link').first()).toBeVisible();
    await expect(nav.getByRole('link')).toHaveText(
      expected.slice(0, await nav.getByRole('link').count()),
    );
    await expect(nav.getByRole('link', { name: 'Actualités', exact: true })).toHaveCount(0);
    if (firstPage) {
      // The Information column; the studio column may lead with the directions link.
      const footerLinks = wide.getByTestId('footer-section-information').getByRole('link');
      await expect(footerLinks.first()).toHaveText(firstPage.page!.label.fr);
    }
    // AS3: hidden entries stay reachable by direct link.
    await wide.goto('/news');
    await expect(wide).toHaveURL(/\/news$/);
    await expect(wide.getByRole('main')).toBeVisible();
    await wide.context().close();

    const phone = await visitor(browser, 360);
    await phone.goto('/');
    await phone.getByRole('button', { name: 'Ouvrir le menu' }).click();
    const phoneNav = phone.getByRole('navigation', { name: 'Navigation principale' });
    // The phone menu ends with the account link (Se connecter) after the published entries.
    await expect(phoneNav.getByRole('link').first()).toBeVisible();
    expect((await phoneNav.getByRole('link').allTextContents()).slice(0, expected.length)).toEqual(
      expected,
    );
    await phone.context().close();
  });

  test('overflowing entries go under More in the published order', async ({ page, browser }) => {
    await openEditor(page);
    const menu = (await getEditor(page)).draft.menu;
    test.skip(menu.length < 10, 'Needs 10 or more menu entries (publish more information pages)');
    await saveDraft(page, {
      menu: menu.map(({ kind, id, url, label }) => ({ kind, id, url, label, visible: true })),
    });
    await publish(page);
    // The draft also lists unpublished pages; the public menu leaves them out.
    const publicResponse = await page.request.get('/api/v1/appearance');
    expect(publicResponse.status()).toBe(200);
    const published = ((await publicResponse.json()) as { menu: unknown[] }).menu;
    const wide = await visitor(browser, 1024);
    await wide.goto('/');
    // Count the header links before opening "More": the open menu is modal and hides the
    // rest of the page from the accessibility tree.
    const header = wide.getByRole('navigation', { name: 'Navigation principale' });
    await expect(header.getByRole('link').first()).toBeVisible();
    const shown = await header.getByRole('link').count();
    await wide.getByRole('button', { name: 'Plus', exact: true }).click();
    const overflow = wide.getByRole('menuitem');
    await expect(overflow).toHaveCount(published.length - shown);
    await wide.context().close();
  });

  test('the menu tab is accessible', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('tab', { name: 'En-tête' }).click();
    await expectNoAxeViolations(page);
  });
});

// --- US3: preview, publish, and roll back safely (T053) ----------------------------------------

test.describe('US3 drafts and rollback', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a draft stays private and is noticed until discarded (AS1, AS2, AS3)', async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await page.getByRole('radio', { name: 'Océan' }).click();
    await waitForSaved(page);

    const outsider = await visitor(browser);
    await outsider.emulateMedia({ colorScheme: 'light' });
    await outsider.goto('/');
    expect(await primaryColour(outsider)).toBe(IRIS_LIGHT_PRIMARY);
    await outsider.context().close();

    // Leaving and coming back shows the notice (the settings card that also showed it is gone
    // since 010 T113).
    await page.goto('/admin/settings');
    await page.goto(EDITOR);
    await expect(page.getByText('Vous avez des modifications non publiées.')).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Océan' })).toBeChecked();

    await page.getByRole('button', { name: 'Annuler les modifications' }).click();
    await expect(
      page.getByText("Le brouillon redeviendra identique à l'apparence publiée."),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Confirmer' }).click();
    await expect(page.getByText('Les modifications ont été annulées.')).toBeVisible();
    await expect(page.getByText('Vous avez des modifications non publiées.')).toHaveCount(0);
    await expect.poll(() => previewPrimary(page)).toBe(rgb(IRIS_LIGHT_PRIMARY));
  });

  test('restore the previous version and see it in the security log (AS4, AS5)', async ({
    page,
  }) => {
    await openEditor(page);
    await saveDraft(page, { palette: { kind: 'preset', presetId: 'ocean' } });
    await publish(page);
    await saveDraft(page, { palette: { kind: 'preset', presetId: 'terracotta' } });
    await publish(page);
    await page.reload();
    // The editor's actions menu comes first; the previews' headers can have their own "Plus".
    await page.getByRole('button', { name: 'Plus', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Restaurer la version précédente' }).click();
    await expect(
      page.getByText(/Le brouillon sera remplacé par l'apparence publiée précédemment/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Confirmer' }).click();
    await expect(page.getByText('La version précédente est prête à être publiée.')).toBeVisible();
    await expect.poll(() => previewPrimary(page)).toBe(rgb(OCEAN_LIGHT_PRIMARY));

    await page.goto('/admin/security');
    await expect(page.getByText('Apparence du site publiée').first()).toBeVisible();
  });

  test('two owners never overwrite each other (FR-018)', async ({ page, browser }) => {
    await openEditor(page);
    const other = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await openEditor(other);
    await page.getByRole('radio', { name: 'Ardoise' }).click();
    await waitForSaved(page);
    await other.getByRole('radio', { name: 'Lavande' }).click();
    await expect(
      other.getByText("L'apparence a été modifiée par quelqu'un d'autre.").first(),
    ).toBeVisible();
    await expect(other.getByRole('button', { name: 'Recharger' })).toBeVisible();
    await other.getByRole('button', { name: 'Recharger' }).click();
    await expect(other.getByRole('radio', { name: 'Ardoise' })).toBeChecked();
    await other.context().close();
  });

  test.afterAll(async ({ browser }) => {
    await asOwner(browser, publishIrisDefault);
  });
});

// --- US4: logo, icon, and home sections (T062) ------------------------------------------------

test.describe('US4 brand touches', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.afterAll(async ({ browser }) => {
    await asOwner(browser, publishIrisDefault);
  });

  test('upload a logo and an icon, then remove the logo (AS1, AS2, AS3)', async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await page.getByRole('tab', { name: 'Logo et icône' }).click();
    const inputs = page.locator('input[type="file"]');
    await inputs
      .nth(0)
      .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: LOGO_PNG });
    await expect(page.getByRole('img', { name: 'Logo actuel' })).toBeVisible();
    await inputs
      .nth(1)
      .setInputFiles({ name: 'icon.png', mimeType: 'image/png', buffer: ICON_PNG });
    await expect(page.getByRole('img', { name: 'Icône actuelle' })).toBeVisible();
    await publishFromEditor(page);

    const studioName = (
      (await (await page.request.get('/api/v1/studio')).json()) as { name: string }
    ).name;
    for (const width of [360, 1280]) {
      for (const theme of THEMES) {
        const guest = await visitor(browser, width);
        await guest.emulateMedia({ colorScheme: theme });
        await guest.goto('/');
        await expect(
          guest.getByRole('banner').getByRole('img', { name: studioName }),
        ).toBeVisible();
        await guest.context().close();
      }
    }
    const icon = await page.request.get('/api/v1/appearance/icon', { maxRedirects: 0 });
    expect(icon.status()).toBe(200);
    expect(icon.headers()['content-type']).toContain('image/png');

    await page.getByRole('button', { name: 'Retirer' }).first().click();
    await expect(page.getByText('Aucun logo : le nom du studio est affiché.')).toBeVisible();
    await publishFromEditor(page);
    const guest = await visitor(browser);
    await guest.goto('/');
    await expect(guest.getByRole('banner').getByRole('img', { name: studioName })).toHaveCount(0);
    await expect(guest.getByRole('banner').getByText(studioName)).toBeVisible();
    await guest.context().close();
  });

  test('refused files show a message and keep the previous logo (AS6)', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('tab', { name: 'Logo et icône' }).click();
    const logoInput = page.locator('input[type="file"]').nth(0);
    await logoInput.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: LOGO_PNG });
    await expect(page.getByRole('img', { name: 'Logo actuel' })).toBeVisible();

    const refusals: [string, string, Buffer, string][] = [
      ['big.png', 'image/png', Buffer.alloc(2_200_000, 7), 'Ce fichier est trop lourd.'],
      [
        'fake.png',
        'image/png',
        Buffer.from('not an image'),
        "Ce format d'image n'est pas accepté.",
      ],
      [
        'logo.svg',
        'image/svg+xml',
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        "Ce format d'image n'est pas accepté.",
      ],
    ];
    for (const [name, mimeType, buffer, message] of refusals) {
      await logoInput.setInputFiles({ name, mimeType, buffer });
      await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
      await expect(page.getByRole('img', { name: 'Logo actuel' })).toBeVisible();
    }
    await expectNoAxeViolations(page);
  });

  test('reorder and hide home sections; the introduction stays first (AS4, AS5)', async ({
    page,
    browser,
  }) => {
    await openEditor(page);
    await saveDraft(page, { homeSections: defaultSections() });
    await page.reload();
    await page.getByRole('tab', { name: "Page d'accueil" }).click();
    const introduction = page.getByTestId('introduction-row');
    await expect(introduction).toContainText('Toujours en premier');
    await expect(introduction.getByRole('button')).toHaveCount(0);
    await expect(introduction.getByRole('switch')).toHaveCount(0);

    await page.getByRole('switch', { name: 'Afficher Actualités' }).click();
    await page.getByRole('button', { name: 'Monter Professeurs' }).click();
    await publishFromEditor(page);

    const guest = await visitor(browser);
    await guest.goto('/');
    const headings = guest.getByRole('main').getByRole('heading', {
      name: /^(Prochains cours|Nos professeurs|Actualités|Infos pratiques)$/,
    });
    // Sections render as their data arrives; poll until the order settles.
    await expect
      .poll(async () =>
        (await headings.allTextContents()).filter((title) => title !== 'Infos pratiques'),
      )
      .toEqual(['Nos professeurs', 'Prochains cours']);
    await guest.context().close();
    await expectNoAxeViolations(page);
  });
});

// --- US14: colour roles, intensity, header and footer (T136) ------------------------------------

test.describe('US14 colour roles', () => {
  test.afterAll(async ({ browser }) => {
    await asOwner(browser, publishIrisDefault);
  });

  test('a failing combination is blocked, a nearest shade is offered, and applying it publishes (FR-101)', async ({
    browser,
  }) => {
    await asOwner(browser, async (page) => {
      // A near-white main colour cannot carry text, whatever the intensity.
      await saveColourDraft(page, '#f2f2f2', '#b4532a', {
        colorIntensity: 'vivid',
        headerColor: 'main',
      });
      const refused = await tryPublish(page);
      expect(refused.status).toBe(422);
      expect(refused.body.code).toBe('appearance.contrast_failed');
      expect(refused.body.items.length).toBeGreaterThan(0);
      const fixes = refused.body.suggestions as Record<string, string>;
      expect(fixes.main).toMatch(/^#[0-9a-f]{6}$/i);

      await saveColourDraft(page, fixes.main, fixes.accent ?? '#b4532a', {
        colorIntensity: 'vivid',
        headerColor: 'main',
      });
      const accepted = await tryPublish(page);
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    });
  });

  test('the editor blocks publishing and applies the offered shade (FR-101)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openEditor(page);
    await page.getByRole('radio', { name: 'Couleurs personnalisées' }).click();
    await page.getByRole('textbox', { name: 'Couleur principale' }).fill('#f2f2f2');
    await page.getByRole('textbox', { name: "Couleur d'accent" }).fill('#b4532a');
    await page.getByLabel('Vive', { exact: true }).click();
    const publishButton = page.getByRole('button', { name: 'Publier', exact: true });
    await expect(
      page.getByText('Corrigez les contrastes signalés avant de publier.').first(),
    ).toBeVisible();
    await expect(publishButton).toBeDisabled();
    await page
      .getByRole('button', { name: /^Utiliser #[0-9a-f]{6} comme couleur principale$/ })
      .click();
    await expect(publishButton).toBeEnabled();
    await publishFromEditor(page);
  });

  for (const theme of THEMES) {
    test(`vivid with the header in the main colour reaches public, student, and admin screens [${theme}]`, async ({
      browser,
    }) => {
      await asOwner(browser, async (owner) => {
        await saveColourDraft(owner, '#1f5f7a', '#b4532a', {
          colorIntensity: 'vivid',
          headerColor: 'main',
        });
        await publish(owner);
      });
      const tokens = (await asOwnerTokens(browser))[theme];

      const context = await browser.newContext({
        colorScheme: theme,
        viewport: { width: 390, height: 844 },
      });
      const page = await context.newPage();
      try {
        // Public: the roles are on <html> and the header band paints the header role.
        await page.goto('/');
        await expect(page.getByRole('banner')).toBeVisible();
        expect(await colourVariable(page, 'header-bg')).toBe(tokens['header-bg'].toLowerCase());
        expect(await colourVariable(page, 'header-ink')).toBe(tokens['header-ink'].toLowerCase());
        // In dark mode the header is a deep tint of the main colour, not the colour itself (010
        // T173).
        if (theme === 'light') {
          expect(tokens['header-bg'].toLowerCase()).toBe(tokens.primary.toLowerCase());
        } else {
          expect(tokens['header-bg'].toLowerCase()).not.toBe(tokens.primary.toLowerCase());
        }
        await expect
          .poll(() =>
            page.getByRole('banner').evaluate((node) => getComputedStyle(node).backgroundColor),
          )
          .toBe(rgb(tokens['header-bg']));
        await expect
          .poll(() =>
            page
              .getByRole('contentinfo')
              .evaluate((node) => getComputedStyle(node).backgroundColor),
          )
          .toBe(rgb(tokens['footer-bg']));

        // Student area and admin area: same roles, painted somewhere on the screen.
        for (const [who, path] of [
          ['student1', '/bookings'],
          ['owner', '/admin'],
        ] as const) {
          await signInAs(page, who);
          if (who === 'owner') await reverifyIfNeeded(page);
          await page.goto(path);
          await expect(page.getByRole('main')).toBeVisible();
          expect(await colourVariable(page, 'header-bg')).toBe(tokens['header-bg'].toLowerCase());
          expect(await colourVariable(page, 'page-header-bg')).toBe(
            tokens['page-header-bg'].toLowerCase(),
          );
          await expect
            .poll(
              async () =>
                (await someBackgroundIs(page, tokens['header-bg'])) ||
                (await someBackgroundIs(page, tokens['page-header-bg'])),
              { message: `${who} ${path} paints a header role` },
            )
            .toBe(true);
        }
      } finally {
        await context.close();
      }
    });
  }
});

// --- US12: header and footer (T128, quickstart walkthrough 9) -------------------------------------

/** Today's date in the studio time zone (the demo studio is on Paris time), as YYYY-MM-DD. */
function studioToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
}

const ANNOUNCEMENT_TEXT = 'Portes ouvertes ce samedi';

test.describe('US12 header and footer', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test.afterAll(async ({ browser }) => {
    // Restoring the default clears the menu labels, announcement, and footer as well.
    await asOwner(browser, publishIrisDefault);
  });

  test('rename Teachers, add links and an announcement, preview, and publish (AS1 to AS3)', async ({
    page,
    browser,
  }) => {
    await openEditor(page);

    // Header tab: rename Teachers, add an external link, add today's announcement.
    await page.getByRole('tab', { name: 'En-tête' }).click();
    await page
      .getByRole('textbox', { name: /^Libellé de Professeurs/ })
      .first()
      .fill('Équipe');
    await page
      .getByRole('textbox', { name: /^Libellé du nouveau lien/ })
      .first()
      .fill('Blog partenaire');
    await page
      .getByRole('textbox', { name: /^Adresse du nouveau lien/ })
      .fill('https://example.org/blog');
    await page.getByRole('button', { name: 'Ajouter le lien', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Retirer Blog partenaire', exact: true }),
    ).toBeVisible();
    await page
      .getByRole('textbox', { name: /^Annonce/ })
      .first()
      .fill(ANNOUNCEMENT_TEXT);
    await page
      .getByRole('textbox', { name: 'Afficher à partir du (AAAA-MM-JJ)', exact: true })
      .fill(studioToday());
    await page
      .getByRole('textbox', { name: "Afficher jusqu'au (AAAA-MM-JJ)", exact: true })
      .fill(studioToday());

    // Footer tab: two columns, two social links, then move the second column up by keyboard.
    await page.getByRole('tab', { name: 'Pied de page' }).click();
    for (const title of ['Infos', 'Studio']) {
      await page
        .getByRole('textbox', { name: /^Titre de la nouvelle colonne/ })
        .first()
        .fill(title);
      await page.getByRole('button', { name: 'Ajouter la colonne', exact: true }).click();
    }
    const columns = page.getByRole('list', { name: 'Colonnes du pied de page' });
    await expect(columns).toBeVisible();
    for (const [network, url] of [
      ['Instagram', 'https://instagram.com/iris.studio'],
      ['Facebook', 'https://facebook.com/iris.studio'],
    ] as const) {
      await page.getByRole('button', { name: network, exact: true }).click();
      await page.getByRole('textbox', { name: 'Adresse du lien social', exact: true }).fill(url);
      await page.getByRole('button', { name: 'Ajouter le lien social', exact: true }).click();
      await expect(
        page.getByRole('button', { name: `Retirer ${network}`, exact: true }),
      ).toBeVisible();
    }
    // Edit the Instagram URL in place, then switch Facebook off: it stays saved but hidden.
    await page.getByRole('button', { name: 'Modifier Instagram', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Adresse du lien Instagram', exact: true })
      .fill('https://instagram.com/iris.studio.edited');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page.getByText('https://instagram.com/iris.studio.edited')).toBeVisible();
    const facebookSwitch = page.getByRole('switch', { name: 'Afficher Facebook', exact: true });
    await expect(facebookSwitch).toBeChecked();
    await facebookSwitch.click();
    await expect(facebookSwitch).not.toBeChecked();
    await page.getByRole('button', { name: 'Monter la colonne Studio', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText(/^Studio déplacé en position 1 sur 2$/)).toBeAttached();
    await expect(
      page.getByRole('button', { name: 'Monter la colonne Studio', exact: true }),
    ).toBeDisabled();

    // Preview: the draft shows in the header and footer frames, the public site is unchanged.
    await expect(
      previewFrame(page).getByRole('navigation').getByText('Équipe', { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page
        .getByRole('group', { name: 'Pied de page' })
        .first()
        .getByText('Studio', { exact: true })
        .first(),
    ).toBeVisible();
    const before = await visitor(browser);
    await before.goto('/');
    await expect(before.getByRole('contentinfo')).toBeVisible();
    await expect(before.getByRole('region', { name: 'Annonce' })).toHaveCount(0);
    await before.context().close();

    await publishFromEditor(page);

    // Visitor: renamed entry, external link, announcement, columns in the saved order, social.
    const wide = await visitor(browser);
    await wide.goto('/');
    const nav = wide.getByRole('navigation', { name: 'Navigation principale' });
    await expect(nav.getByRole('link', { name: 'Équipe', exact: true })).toBeVisible();
    // The external entry is last in the menu, so with many published pages it sits under "More".
    const external = nav.getByRole('link', { name: /^Blog partenaire/ });
    if (await external.count()) {
      await expect(external).toHaveAttribute('href', 'https://example.org/blog');
      await expect(external).toHaveAttribute('target', '_blank');
      await expect(external).toHaveAttribute('rel', /noopener/);
    } else {
      await wide.getByRole('button', { name: 'Plus', exact: true }).click();
      const item = wide.getByRole('menuitem', {
        name: /^Blog partenaire, s'ouvre en dehors de l'application$/,
      });
      await wide.context().route('https://example.org/**', (route) => route.fulfill({ body: '' }));
      const [popup] = await Promise.all([wide.waitForEvent('popup'), item.click()]);
      await popup.waitForURL(/^https:\/\/example\.org\/blog/);
      await popup.close();
      await wide.keyboard.press('Escape');
    }
    const banner = wide.getByRole('region', { name: 'Annonce' });
    await expect(banner).toContainText(ANNOUNCEMENT_TEXT);
    const footer = wide.getByRole('contentinfo');
    const titles = await footer.getByText(/^(Infos|Studio)$/).allTextContents();
    expect(titles).toEqual(['Studio', 'Infos']);
    // Instagram (edited in place) shows; Facebook was switched off and stays hidden.
    const socials = footer.getByRole('group', { name: 'Réseaux sociaux' });
    await expect(socials.getByRole('link')).toHaveCount(1);
    await expect(footer.getByTestId('footer-social-instagram')).toHaveAttribute(
      'href',
      'https://instagram.com/iris.studio.edited',
    );
    await expect(footer.getByTestId('footer-social-facebook')).toHaveCount(0);
    await expect(socials.getByRole('link', { name: /Facebook/ })).toHaveCount(0);

    // Close the announcement: it stays closed in a new tab of the same browser session.
    await banner.getByRole('button', { name: "Fermer l'annonce" }).click();
    await expect(wide.getByRole('region', { name: 'Annonce' })).toHaveCount(0);
    const another = await wide.context().newPage();
    await another.goto('/');
    await expect(
      another.getByRole('navigation', { name: 'Navigation principale' }).getByRole('link').first(),
    ).toBeVisible();
    await expect(another.getByRole('region', { name: 'Annonce' })).toHaveCount(0);
    await wide.context().close();

    // A new browser session sees it again.
    const fresh = await visitor(browser);
    await fresh.goto('/');
    await expect(fresh.getByRole('region', { name: 'Annonce' })).toContainText(ANNOUNCEMENT_TEXT);
    await fresh.context().close();
  });

  const LOCKED_LINKS = {
    fr: ['Conditions d’utilisation', 'Confidentialité', /^Code source/],
    en: ['Terms of use', 'Privacy', /^Source code/],
  } as const;
  // An information page can share the About title ("À propos"), so About is found by its id.
  const ABOUT_LABEL = { fr: "À propos d'Iris", en: 'About Iris' } as const;

  for (const language of ['fr', 'en'] as const) {
    test(`the legal, Source code, and About links stay in the footer [${language}]`, async ({
      browser,
    }) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await context.addInitScript(
        (choice) => window.localStorage.setItem('iris.language', choice),
        language,
      );
      const page = await context.newPage();
      await page.goto('/');
      const footer = page.getByRole('contentinfo');
      for (const name of LOCKED_LINKS[language]) {
        await expect(footer.getByRole('link', { name })).toBeVisible();
      }
      const about = footer.getByTestId('footer-about');
      await expect(about).toBeVisible();
      await expect(about).toHaveAccessibleName(ABOUT_LABEL[language]);
      await expect(about).toHaveAttribute('href', '/about');
      await context.close();
    });
  }

  for (const theme of THEMES) {
    test(`the header and footer tabs and the public site are accessible [${theme}]`, async ({
      page,
      browser,
    }) => {
      await page.emulateMedia({ colorScheme: theme });
      await openEditor(page);
      for (const tab of ['En-tête', 'Pied de page']) {
        await page.getByRole('tab', { name: tab }).click();
        await expectNoAxeViolations(page);
      }
      const context = await browser.newContext({
        viewport: { width: 1280, height: 900 },
        colorScheme: theme,
      });
      const visit = await context.newPage();
      await visit.goto('/');
      await expect(visit.getByRole('contentinfo')).toBeVisible();
      await expectNoAxeViolations(visit);
      await context.close();
    });
  }
});

async function asOwnerTokens(
  browser: Browser,
): Promise<Record<'light' | 'dark', Record<string, string>>> {
  const context = await browser.newContext();
  try {
    const response = await context.request.get('/api/v1/appearance');
    expect(response.status()).toBe(200);
    return ((await response.json()) as { tokens: Record<'light' | 'dark', Record<string, string>> })
      .tokens;
  } finally {
    await context.close();
  }
}
