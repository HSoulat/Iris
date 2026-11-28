import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

// Feature 007 (T006, FR-068, SC-016): the links and buttons every public screen offers a
// signed-out visitor, in French and English. The snapshot in fixtures/links-inventory.json was
// captured before the rework; later runs fail when a recorded link or button disappears. New
// entries (such as owner links) are allowed.
//
// Runs against a deployed stack (PLAYWRIGHT_BASE_URL) because the
// snapshot records the real seeded content. To re-capture the snapshot instead of comparing:
// run this spec with IRIS_CAPTURE_LINKS_INVENTORY=1; the test writes
// /tmp/links-inventory.json (Playwright wipes test-results), which you then copy to
// tests/e2e/fixtures/links-inventory.json.
//
// Normalisation, so the snapshot does not depend on the day or the seeded schedule:
// - whitespace in names is collapsed and trimmed; entries are de-duplicated and sorted;
// - a link to /classes/<uuid> is recorded as href "/classes/:id" with the name "(class)",
//   because class cards carry a title, a date, and a time that change with the schedule;
// - the brand link to / is recorded as "Iris Yoga" (it reads "Iris" until the profile loads);
// - query strings and fragments are dropped from hrefs; absolute same-origin hrefs become paths.

test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed web app with seeded content');

const LANGUAGES = ['fr', 'en'] as const;
type Lang = (typeof LANGUAGES)[number];

/** Public routes of apps/client/app/(public); the class detail is discovered from /schedule. */
const ROUTES = [
  '/',
  '/schedule',
  '/classes',
  '/classes/:id',
  '/teachers',
  '/news',
  '/pages/a-propos',
  '/about',
  '/legal/terms',
  '/legal/privacy',
  '/legal/cancellation',
];

const FIXTURE = join(__dirname, 'fixtures', 'links-inventory.json');
const CAPTURE = process.env.IRIS_CAPTURE_LINKS_INVENTORY === '1';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

interface Inventory {
  links: string[];
  buttons: string[];
}
type Snapshot = Record<string, Record<Lang, Inventory>>;

async function collect(page: Page): Promise<Inventory> {
  const raw = await page.evaluate(() => {
    const visible = (el: HTMLElement) => {
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const nameOf = (el: HTMLElement) => {
      const labelledBy = el.getAttribute('aria-labelledby');
      return (
        el.getAttribute('aria-label') ||
        (labelledBy && document.getElementById(labelledBy)?.textContent) ||
        el.textContent ||
        el.getAttribute('title') ||
        el.querySelector('img[alt]:not([alt=""])')?.getAttribute('alt') ||
        ''
      );
    };
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')]
      .filter(visible)
      .map((a) => ({ name: nameOf(a), href: a.getAttribute('href') ?? '' }));
    const buttons = [...document.querySelectorAll<HTMLElement>('button, [role=button]')]
      .filter(visible)
      .map((b) => nameOf(b));
    return { links, buttons };
  });
  const squash = (value: string) => value.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
  const links = raw.links.map(({ name, href }) => {
    let path = href.replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '') || '/';
    let label = squash(name);
    if (new RegExp(`^/classes/${UUID}$`).test(path)) {
      path = '/classes/:id';
      label = '(class)';
    }
    // The header brand reads "Iris" until the studio profile loads, then "Iris Yoga".
    if (path === '/' && label === 'Iris') label = 'Iris Yoga';
    return `${label} -> ${path}`;
  });
  const buttons = raw.buttons.map(squash).filter(Boolean);
  const unique = (values: string[]) => [...new Set(values)].sort();
  return { links: unique(links), buttons: unique(buttons) };
}

async function firstClassPath(page: Page): Promise<string> {
  // The schedule only shows the current week and the seed may have no class then, so ask the
  // public classes API from now on; the class page is recorded as /classes/:id either way.
  const from = new Date().toISOString();
  const response = await page.request.get(
    `/api/v1/classes?from=${encodeURIComponent(from)}&limit=1`,
  );
  expect(response.ok()).toBeTruthy();
  const [first] = ((await response.json()) as { items: { id: string }[] }).items;
  expect(first?.id, 'the seeded schedule lists a class').toBeTruthy();
  return `/classes/${first!.id}`;
}

test('public routes keep every recorded link and button', async ({ page }) => {
  test.setTimeout(240_000);
  const current: Snapshot = {};
  let classPath = '';

  for (const language of LANGUAGES) {
    await page.addInitScript(
      (choice) => window.localStorage.setItem('iris.language', choice),
      language,
    );
    if (!classPath) classPath = await firstClassPath(page);
    for (const route of ROUTES) {
      await page.goto(route === '/classes/:id' ? classPath : route);
      await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 15_000 });
      await page.waitForLoadState('networkidle');
      (current[route] ??= {} as Record<Lang, Inventory>)[language] = await collect(page);
    }
  }

  if (CAPTURE) {
    const out = join(tmpdir(), 'links-inventory.json');
    writeFileSync(out, `${JSON.stringify(current, null, 2)}\n`);
    return;
  }

  const recorded = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Snapshot;
  const missing: string[] = [];
  for (const [route, perLanguage] of Object.entries(recorded)) {
    for (const language of LANGUAGES) {
      const now = current[route]?.[language] ?? { links: [], buttons: [] };
      for (const link of perLanguage[language].links) {
        if (!now.links.includes(link)) missing.push(`${route} [${language}] link: ${link}`);
      }
      for (const button of perLanguage[language].buttons) {
        if (!now.buttons.includes(button)) missing.push(`${route} [${language}] button: ${button}`);
      }
    }
  }
  expect(missing, 'recorded links or buttons that disappeared').toEqual([]);
});
