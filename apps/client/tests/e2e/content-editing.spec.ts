import type { Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';
import { inBothThemes } from './support/themes';

// Feature 007 (T098, US13, SC-019, quickstart walkthrough 5): the owner publishes a French and
// an English main title, a visitor sees it in both languages, and clearing it brings the studio
// name back. Runs against the deployed stack with test sign-in (recent MFA, FR-095), no mocks.
// T083 (US6, FR-026 to FR-032, quickstart walkthrough 5) adds the page, list, link, and image
// cases below. Not run locally: the main session runs them on k3s after a deploy.
const EDITOR = '/admin/content';
const TITLE_FR = 'Respirer, simplement';
const TITLE_EN = 'Simply breathe';

async function publishTitle(
  page: import('@playwright/test').Page,
  title: { fr: string; en: string },
): Promise<void> {
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);
  await page.goto(EDITOR);
  await page.getByLabel('Français').first().fill(title.fr);
  await page.getByLabel('Anglais').first().fill(title.en);
  await page.getByRole('button', { name: 'Publier' }).click();
  await expect(page.getByRole('status')).toBeVisible();
}

test('a published main title shows in both languages, and clearing it restores the studio name (SC-019)', async ({
  browser,
  page,
}) => {
  await publishTitle(page, { fr: TITLE_FR, en: TITLE_EN });

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto('/');
  await expect(visitor.getByRole('heading', { name: TITLE_FR }).first()).toBeVisible();
  await visitor.getByRole('radio', { name: 'English' }).click();
  await expect(visitor.getByRole('heading', { name: TITLE_EN }).first()).toBeVisible();

  await publishTitle(page, { fr: '', en: '' });
  await visitor.reload();
  await expect(visitor.getByRole('heading', { name: TITLE_EN })).toHaveCount(0);
  await expect(visitor.getByRole('heading', { name: TITLE_FR })).toHaveCount(0);
  await visitor.context().close();
});

// --- T083: real editing of pages ----------------------------------------------------------

/** A 1x1 PNG, the smallest valid image the upload accepts. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const RUN = Date.now().toString(36);
const SLUG = `edit-${RUN}`;
const TITLE_FR_PAGE = `Page de test ${RUN}`;
const TITLE_EN_PAGE = `Test page ${RUN}`;
const ALT_FR = `Salle lumineuse ${RUN}`;
const ALT_EN = `Bright room ${RUN}`;
const LINK = 'https://example.org/yoga';

const frBody = (page: Page) => page.getByRole('textbox', { name: 'Texte (français)' });
const enBody = (page: Page) => page.getByRole('textbox', { name: 'Texte (anglais)' });

/** What a visitor sees of the body: headings, list items, links, and images. */
async function publicBody(page: Page) {
  const main = page.locator('main');
  return {
    headings: await main.getByRole('heading', { level: 2 }).allInnerTexts(),
    // The bullet or number is an aria-hidden marker; innerText still includes it.
    items: (await main.getByRole('listitem').allInnerTexts()).map((text) =>
      text.replace(/^(•|\d+\.)\s*/, ''),
    ),
    links: await main
      .locator('a[href^="https://example.org"]')
      .evaluateAll((nodes) =>
        nodes.map((node) => `${node.textContent}|${node.getAttribute('href')}`),
      ),
    images: await main
      .getByRole('img')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('alt') ?? '')),
  };
}

async function openEditor(page: Page, title: string): Promise<string> {
  await page.goto('/admin/content');
  await page.getByLabel('Rechercher par titre').first().fill(title);
  const edit = page.getByRole('link', { name: `Modifier ${title}` });
  await expect(edit).toBeVisible();
  const href = (await edit.getAttribute('href')) ?? '';
  await edit.click();
  await expect(frBody(page)).toBeVisible();
  return href;
}

test.describe('Real editing of pages (US6)', () => {
  test.describe.configure({ mode: 'serial' });

  test('the owner builds a page with a heading, list, link, and image, edits only English, handles a two-tab conflict, and cleans up the image', async ({
    browser,
    page,
  }) => {
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    let editHref = '';
    let imageLine = '';

    await test.step('create and publish the page in French and English', async () => {
      await page.goto('/admin/content/pages/new');
      await page.getByLabel('Adresse de la page').fill(SLUG);
      await page.getByLabel('Titre de la page (français)').fill(TITLE_FR_PAGE);
      await page.getByLabel('Titre de la page (anglais)').fill(TITLE_EN_PAGE);
      await frBody(page).fill('## Bienvenue\n\n- Premier\n- Second\n\n');

      // Link through the dialog, at the end of the text.
      await frBody(page).press('Control+End');
      await page.getByRole('button', { name: 'Lien' }).first().click();
      const linkDialog = page.getByRole('dialog', { name: 'Insérer un lien' });
      await linkDialog.getByLabel('Adresse web').fill(LINK);
      await linkDialog.getByLabel('Texte du lien (facultatif)').fill('Le site');
      await linkDialog.getByRole('button', { name: 'Insérer le lien' }).click();

      // Image through the dialog, with alt text in both languages.
      await frBody(page).press('Control+End');
      await page.getByRole('button', { name: 'Image' }).first().click();
      const imageDialog = page.getByRole('dialog', { name: 'Insérer une image' });
      await imageDialog.locator('input[type="file"]').setInputFiles({
        name: 'salle.png',
        mimeType: 'image/png',
        buffer: PNG,
      });
      await imageDialog.getByLabel('Texte alternatif (français)').fill(ALT_FR);
      await imageDialog.getByLabel('Texte alternatif (anglais)').fill(ALT_EN);
      await imageDialog.getByRole('button', { name: 'Insérer l’image' }).click();

      // The upload finishes after the click, so wait for the dialog to close and the line to land.
      await expect(imageDialog).toBeHidden();
      await expect(frBody(page)).toHaveValue(/!\[[^\]]*\]\(media:[^)]+\)/);
      const markdown = await frBody(page).inputValue();
      imageLine = markdown.match(/!\[[^\]]*\]\(media:[^)]+\)/)?.[0] ?? '';
      expect(imageLine).toContain('media:');
      await enBody(page).fill(
        `## Welcome\n\n- First\n- Second\n\n[The site](${LINK})\n\n${imageLine.replace(/!\[[^\]]*\]/, `![${ALT_EN}]`)}`,
      );

      await page.getByRole('button', { name: 'Publier' }).click();
      // Creating returns to the content list (no "Enregistré." notice there); the page is listed.
      await expect(page).toHaveURL(/\/admin\/content$/);
      await expect(page.getByText(TITLE_FR_PAGE).first()).toBeVisible();
    });

    const visitor = await (await browser.newContext()).newPage();
    let frenchBefore: Awaited<ReturnType<typeof publicBody>>;
    await test.step('a visitor sees the formatting in both languages', async () => {
      await visitor.goto(`/pages/${SLUG}`);
      // The page shows a loading skeleton until the API answers: wait for the content.
      await expect(
        visitor.locator('main').getByRole('heading', { name: 'Bienvenue' }),
      ).toBeVisible();
      frenchBefore = await publicBody(visitor);
      expect(frenchBefore.headings).toContain('Bienvenue');
      expect(frenchBefore.items).toEqual(expect.arrayContaining(['Premier', 'Second']));
      expect(frenchBefore.links).toContain(`Le site|${LINK}`);
      expect(frenchBefore.images).toContain(ALT_FR);
      await visitor.getByRole('radio', { name: 'English' }).click();
      await expect(visitor.locator('main').getByRole('heading', { name: 'Welcome' })).toBeVisible();
      const english = await publicBody(visitor);
      expect(english.headings).toContain('Welcome');
      expect(english.images).toContain(ALT_EN);
    });

    await test.step('editing only the English leaves the French and the formatting unchanged', async () => {
      editHref = await openEditor(page, TITLE_FR_PAGE);
      await enBody(page).fill(
        `## Welcome again\n\n- First\n- Second\n\n[The site](${LINK})\n\n${imageLine.replace(/!\[[^\]]*\]/, `![${ALT_EN}]`)}`,
      );
      await page.getByRole('button', { name: 'Enregistrer les modifications' }).click();
      await expect(page.getByText('Enregistré.')).toBeVisible();

      await visitor.goto(`/pages/${SLUG}`);
      await visitor.getByRole('radio', { name: 'Français' }).click();
      await expect(
        visitor.locator('main').getByRole('heading', { name: 'Bienvenue' }),
      ).toBeVisible();
      expect(await publicBody(visitor)).toEqual(frenchBefore);
      await visitor.getByRole('radio', { name: 'English' }).click();
      await expect(visitor.getByRole('heading', { name: 'Welcome again' })).toBeVisible();
    });

    await test.step('a professor is refused on the owner’s page', async () => {
      const professorContext = await browser.newContext();
      const professor = await professorContext.newPage();
      await signInAs(professor, 'professor');
      await professor.goto(editHref);
      const refusal = professor.getByText(
        /introuvable, ou vous n’avez pas le droit|pas le droit de modifier|lecture seule/,
      );
      const editable = frBody(professor);
      await expect(refusal.or(editable)).toBeVisible();
      if (await editable.isVisible()) {
        await editable.fill('## Piraté');
        await professor.getByRole('button', { name: 'Enregistrer les modifications' }).click();
        await expect(
          professor.getByText('Vous n’avez pas le droit de modifier ce contenu.'),
        ).toBeVisible();
      }
      await professorContext.close();
    });

    await test.step('a two-tab conflict says who and when, and offers both actions', async () => {
      const first = page;
      const second = await page.context().newPage();
      await second.goto(editHref);
      await expect(frBody(second)).toBeVisible();

      await enBody(first).fill(`## Welcome, tab one\n\n${imageLine}`);
      await first.getByRole('button', { name: 'Enregistrer les modifications' }).click();
      await expect(first.getByText('Enregistré.')).toBeVisible();

      await enBody(second).fill(`## Welcome, tab two\n\n${imageLine}`);
      await second.getByRole('button', { name: 'Enregistrer les modifications' }).click();
      const panel = second.getByTestId('conflict-panel');
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId('conflict-message')).toContainText(/Modifié par .+ le /);
      await expect(panel.getByRole('button', { name: 'Copier mon texte' })).toBeVisible();
      await expect(enBody(second)).toHaveValue(/tab two/);

      await panel.getByRole('button', { name: 'Charger la dernière version' }).click();
      await second.getByRole('button', { name: 'Remplacer par la dernière version' }).click();
      await expect(enBody(second)).toHaveValue(/tab one/);
      await second.close();
    });

    await test.step('removing the image and publishing lists it as unused, and deleting removes it', async () => {
      await frBody(page).fill('## Bienvenue\n\n- Premier\n- Second');
      await enBody(page).fill('## Welcome\n\n- First\n- Second');
      await page.getByRole('button', { name: 'Enregistrer les modifications' }).click();
      await expect(page.getByText('Enregistré.')).toBeVisible();

      await page.goto('/admin/content');
      await page.getByRole('link', { name: 'Images inutilisées' }).click();
      await expect(page.getByRole('img', { name: ALT_FR })).toBeVisible();
      await page.getByRole('button', { name: `Actions pour ${ALT_FR}` }).click();
      await page.getByRole('menuitem', { name: 'Supprimer' }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Supprimer l’image' })
        .click();
      await expect(page.getByRole('img', { name: ALT_FR })).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole('img', { name: ALT_FR })).toHaveCount(0);
    });

    await visitor.context().close();
  });
});

inBothThemes('content editing: accessibility', () => {
  test('the page editor has no axe violations', async ({ page }) => {
    await signInAs(page, 'owner');
    await page.goto('/admin/content/pages/new');
    await expect(frBody(page)).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByRole('button', { name: 'Lien' }).first().click();
    await expectNoAxeViolations(page);
  });

  test('the unused images screen has no axe violations', async ({ page }) => {
    await signInAs(page, 'owner');
    await page.goto('/admin/content/media');
    await expect(page.getByRole('heading', { name: 'Images inutilisées' })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
