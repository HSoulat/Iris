import { type Browser, type Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';

// Feature 002 (T121, US6): the owner personalises the public presentation, against a deployed
// stack with test sign-in. The suite changes the studio's one presentation, so run with
// --workers=1. Every run uses a unique tagline and bio so it can tell its own change apart.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');
test.describe.configure({ mode: 'serial' });

const EDITOR = '/admin/content';
const RUN = Date.now().toString(36);
const TAGLINE = `Respirer, bouger, ralentir ${RUN}`;
const BIO = `Professeure depuis dix ans ${RUN}`;
// A valid 1 × 1 PNG.
const HERO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
// Names the accepted formats and the limit, in the message the owner reads.
const FORMATS_AND_SIZE = /JPEG, PNG et WebP.*5 Mo/;

async function openEditor(page: Page): Promise<void> {
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);
  await page.goto(EDITOR);
  await expect(
    page.getByRole('heading', { name: "Présentation de la page d'accueil", exact: true }),
  ).toBeVisible();
}

function presentation(page: Page) {
  return page.getByRole('region', { name: "Présentation de la page d'accueil" });
}

/** A signed-out visitor on the home page, in a context of its own. */
async function visitorSees(browser: Browser, text: string, visible: boolean): Promise<void> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    if (visible) await expect(page.getByText(text)).toBeVisible();
    else await expect(page.getByText(text)).toHaveCount(0);
  } finally {
    await context.close();
  }
}

test('AS1: the preview shows the draft while visitors still see the published version', async ({
  page,
  browser,
}) => {
  await openEditor(page);
  const editor = presentation(page);

  await editor.getByLabel('Français').first().fill(TAGLINE);
  await editor.getByRole('button', { name: 'Enregistrer le brouillon' }).click();
  await expect(editor.getByText(/Brouillon enregistré/)).toBeVisible();

  // Hero image with its French alternative text.
  await editor.locator('input[type=file]').first().setInputFiles({
    name: 'hero.png',
    mimeType: 'image/png',
    buffer: HERO_PNG,
  });
  await editor.getByLabel('Texte alternatif (français)').fill('Une salle lumineuse avec des tapis');
  await editor.getByRole('button', { name: "Téléverser l'image" }).click();
  await expect(
    editor.getByRole('img', { name: 'Une salle lumineuse avec des tapis' }),
  ).toBeVisible();

  // The draft preview of the page (next to Publier), not the rich-text editor's own preview toggle.
  await editor
    .getByRole('button', { name: 'Aperçu' })
    .and(editor.locator(':not([data-testid="preview-toggle"])'))
    .click();
  await expect(editor.getByLabel("Aperçu de la page d'accueil").getByText(TAGLINE)).toBeVisible();

  await visitorSees(browser, TAGLINE, false);

  // A teacher biography, saved straight to the profile (the region lives on the team page).
  await page.goto('/admin/team');
  const teachers = page.getByRole('region', { name: 'Profils des professeurs' });
  const card = teachers.getByRole('group').first();
  await card.getByLabel('Français').fill(BIO);
  await card.getByRole('button', { name: 'Enregistrer le profil' }).click();
  await expect(card.getByText('Profil enregistré.')).toBeVisible();
});

test('AS2: publishing makes the change visible to visitors', async ({ page, browser }) => {
  await openEditor(page);
  const editor = presentation(page);
  await editor.getByRole('button', { name: 'Publier' }).click();
  await expect(editor.getByText(/Publié\. Les visiteurs voient/)).toBeVisible();

  await visitorSees(browser, TAGLINE, true);
});

test('AS3: a 6 MB image and a renamed text file are refused with a clear message', async ({
  page,
}) => {
  await openEditor(page);
  const editor = presentation(page);
  const picker = editor.locator('input[type=file]').first();

  await picker.setInputFiles({
    name: 'big.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(6 * 1024 * 1024),
  });
  await expect(editor.getByRole('alert').filter({ hasText: FORMATS_AND_SIZE })).toBeVisible();

  // A text file renamed to .png: the server decodes the content, whatever the name says.
  await picker.setInputFiles({
    name: 'notes.png',
    mimeType: 'image/png',
    buffer: Buffer.from('ceci est du texte, pas une image'),
  });
  await editor.getByLabel('Texte alternatif (français)').fill('Texte');
  await editor.getByRole('button', { name: "Téléverser l'image" }).click();
  await expect(editor.getByRole('alert').filter({ hasText: FORMATS_AND_SIZE })).toBeVisible();
});

// Feature 007 (T141, US10): the reworked editor keeps its heading and both regions (the ones the
// tests above rely on), has one h1, and fits a phone without sideways scrolling (SC-015).
test('the reworked editor keeps its regions and fits 390 px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openEditor(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(presentation(page)).toBeVisible();
  await expect(
    presentation(page).getByRole('button', { name: 'Enregistrer le brouillon' }),
  ).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  // The teacher profiles moved to the team page.
  await page.goto('/admin/team');
  await expect(page.getByRole('region', { name: 'Profils des professeurs' })).toBeVisible();
});
