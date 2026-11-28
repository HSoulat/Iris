import type { Browser, Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';

// Feature 007 (T106, US7, FR-052, FR-053, quickstart walkthrough 7): the owner turns English off
// in Studio settings, confirms the dialog, and saves; the visitor then sees French only and the
// editors drop their English fields; turning English back on brings the earlier English back.
// It changes the studio's one language setting, so it runs serially (use --workers=1) and
// always puts English back on, also when a test fails. Needs a deployed stack with test sign-in.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');
test.describe.configure({ mode: 'serial' });

const SAVE = 'Enregistrer les modifications';
const SWITCH_LABEL = /^(Langue|Language)$/;
const CONSEQUENCES = [
  'Le site public, l’espace élève et l’espace d’administration seront uniquement en français, sans sélecteur de langue.',
  'Les personnes qui avaient choisi l’anglais verront le français ; leur choix revient si l’anglais est réactivé.',
  'Les textes anglais déjà saisis sont conservés, masqués, et réapparaissent si l’anglais est réactivé.',
  'Les éditeurs n’afficheront que les champs en français.',
  'Les e-mails et notifications passent en français en moins d’une minute ; les pages déjà ouvertes au prochain chargement.',
];

async function asOwner(browser: Browser, body: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await body(page);
  } finally {
    await context.close();
  }
}

function englishSwitch(page: Page) {
  return page.getByRole('switch', { name: 'Anglais' });
}

async function openSettings(page: Page): Promise<void> {
  await page.goto('/admin/settings');
  await expect(englishSwitch(page)).toBeVisible({ timeout: 15_000 });
}

async function save(page: Page): Promise<void> {
  await page.getByRole('button', { name: SAVE, exact: true }).click();
  await expect(
    page.getByText('Enregistré. Le site public affiche les nouvelles informations.'),
  ).toBeVisible();
}

/** Turn English off through the dialog and save. */
async function turnEnglishOff(page: Page): Promise<void> {
  await openSettings(page);
  await englishSwitch(page).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Désactiver l’anglais' }).click();
  await expect(englishSwitch(page)).not.toBeChecked();
  await save(page);
}

/** Turn English on and save; no confirmation dialog is expected. */
async function turnEnglishOn(page: Page): Promise<void> {
  await openSettings(page);
  if (await englishSwitch(page).isChecked()) return;
  await englishSwitch(page).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(englishSwitch(page)).toBeChecked();
  await save(page);
}

async function chooseEnglish(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('iris.language', 'en'));
}

// The studio is left with English on, as it was found, whatever happened.
test.afterAll(async ({ browser }) => {
  await asOwner(browser, turnEnglishOn);
});

test('Cancel in the dialog changes nothing', async ({ browser }) => {
  await asOwner(browser, async (page) => {
    await openSettings(page);
    await expect(englishSwitch(page)).toBeChecked();
    await englishSwitch(page).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('Désactiver l’anglais ?')).toBeVisible();
    await dialog.getByRole('button', { name: 'Annuler' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(englishSwitch(page)).toBeChecked();
    await page.reload();
    await expect(englishSwitch(page)).toBeChecked();
  });
});

test('turning English off lists its effects, then a visitor sees French only', async ({
  browser,
}) => {
  await asOwner(browser, async (page) => {
    await openSettings(page);
    await englishSwitch(page).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText('Désactiver l’anglais ?')).toBeVisible();
    for (const line of CONSEQUENCES) await expect(dialog.getByText(line)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Désactiver l’anglais' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Annuler' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Désactiver l’anglais' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(englishSwitch(page)).not.toBeChecked();
    await save(page);
  });

  // A signed-out visitor who stored English earlier still gets French and no switch.
  const visitor = await browser.newContext();
  try {
    const page = await visitor.newPage();
    await chooseEnglish(page);
    await page.goto('/schedule');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(page.getByRole('heading', { name: 'Planning', level: 1 })).toBeVisible();
    await expect(page.getByLabel(SWITCH_LABEL)).toHaveCount(0);
    await page.goto('/teachers');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(page.getByRole('heading', { name: 'Professeurs' }).first()).toBeVisible();
  } finally {
    await visitor.close();
  }
});

test('the admin editors are French only', async ({ browser }) => {
  await asOwner(browser, async (page) => {
    await page.goto('/admin/content/news/new');
    await expect(page.getByLabel('Titre de l’actualité (français)')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByLabel('Titre de l’actualité (anglais)')).toHaveCount(0);
    await expect(page.getByLabel(SWITCH_LABEL)).toHaveCount(0);
  });
});

test('English back on brings the earlier English back, with no confirmation', async ({
  browser,
}) => {
  await asOwner(browser, async (page) => {
    await turnEnglishOn(page);
    await page.goto('/admin/content/news/new');
    await expect(page.getByLabel('Titre de l’actualité (anglais)')).toBeVisible({
      timeout: 15_000,
    });
  });

  const visitor = await browser.newContext();
  try {
    const page = await visitor.newPage();
    await chooseEnglish(page);
    await page.goto('/schedule');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { name: 'Schedule', level: 1 })).toBeVisible();
    await expect(page.getByLabel(SWITCH_LABEL)).toBeVisible();
  } finally {
    await visitor.close();
  }
});

test('an open page changes only after a reload', async ({ browser }) => {
  const visitor = await browser.newContext();
  try {
    const page = await visitor.newPage();
    await chooseEnglish(page);
    await page.goto('/schedule');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByLabel(SWITCH_LABEL)).toBeVisible();

    await asOwner(browser, turnEnglishOff);

    // Navigating inside the open page keeps the language it was loaded with.
    await page.getByRole('link', { name: 'Teachers' }).first().click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByLabel(SWITCH_LABEL)).toBeVisible();

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(page.getByLabel(SWITCH_LABEL)).toHaveCount(0);
  } finally {
    await visitor.close();
    await asOwner(browser, turnEnglishOn);
  }
});
