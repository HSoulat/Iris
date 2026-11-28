import type { Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';
import { expectMinTargetSize } from './support/target-size';
import { inBothThemes } from './support/themes';

// Feature 007: US3 (T040) navigation between the class list and a class, reworked by feature 012
// (merged list, no tabs); US1 (T024, quickstart walkthrough 1, SC-002) taking attendance.
//
// The attendance scenarios use the classes of `studio.demo_seed.seed_attendance_demo` (T031),
// found through the Planning API. Texts are matched in English: the tests choose it with
// `iris.language`. They are written to be re-runnable: boxes are set explicitly rather than
// toggled, and the "3 present, 2 absent" confirmation is only checked on a fresh seed.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

test.describe('Class list and merged attendance navigation', () => {
  test('class list → class (one merged list, no tabs) → back; old /attendance URL redirects', async ({
    page,
  }) => {
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await page.goto('/admin/rosters');

    // One entry point per class (FR-006): a single link to the class, none to attendance.
    const entries = page.locator('a[href^="/admin/rosters/"]');
    await expect(entries.first()).toBeVisible();
    await expect(page.locator('a[href$="/attendance"]')).toHaveCount(0);

    // One step: the class opens on the merged list (feature 012), with no tab controls.
    await entries.first().click();
    await expect(page).toHaveURL(/\/admin\/rosters\/[^/]+$/);
    const classUrl = page.url();
    await expect(page.getByRole('tab')).toHaveCount(0);

    // The former attendance URL lands on the merged list.
    await page.goto(`${classUrl}/attendance`);
    await expect(page).toHaveURL(classUrl);
    await expect(page.getByRole('tab')).toHaveCount(0);

    await page
      .getByRole('link', { name: /(Back|Retour)/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/admin\/rosters$/);
  });

  // T041: long class titles wrap in the header; their full text is also a tooltip that opens on
  // hover and on keyboard focus.
  test('the class title shows its full text in a tooltip on hover and on focus', async ({
    page,
  }) => {
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await page.goto('/admin/rosters');
    await page.locator('a[href^="/admin/rosters/"]').first().click();
    await expect(page).toHaveURL(/\/admin\/rosters\/[^/]+$/);

    // On web the tooltip trigger is a button whose accessible name is the full title, and the
    // first button of the header band (the back link sits above it).
    const title = page.getByTestId('page-header-row').getByRole('button').first();
    await expect(title).toBeVisible();
    const fullTitle = (
      (await title.getAttribute('aria-label')) ??
      (await title.textContent()) ??
      ''
    ).trim();
    expect(fullTitle.length).toBeGreaterThan(0);
    const tooltip = page.getByRole('tooltip').filter({ hasText: fullTitle });

    await title.hover();
    await expect(tooltip).toBeVisible();

    // Dismissable without moving the pointer (WCAG 1.4.13).
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();
    await page.mouse.move(0, 0);

    await title.focus();
    await expect(title).toBeFocused();
    await expect(tooltip).toBeVisible();
  });
});

const CLASS_TODAY = "Présences: aujourd'hui (5)";
const CLASS_CLOSED = 'Présences: terminé il y a 8 jours';
const CLASS_CANCELLED = 'Présences: annulé';
const CLASS_FUTURE = 'Présences: à venir';
const CLASS_20 = 'Présences: 20 réservations';
const CLASS_25 = 'Présences: 25 réservations';

async function useEnglish(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('iris.language', 'en'));
}

/**
 * The class's merged list: roster and attendance together, no tab (feature 012). The class id comes from the Planning API:
 * the Rosters list only offers scheduled classes of the next two weeks, so it never shows the
 * seeded closed or cancelled class, and one that started earlier today may be missing from it.
 * The list-to-class path is covered by the navigation test above.
 */
async function openAttendance(page: Page, title: string): Promise<void> {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const query = new URLSearchParams({
    from: new Date(now - 30 * day).toISOString(),
    to: new Date(now + 30 * day).toISOString(),
    q: title,
    limit: '50',
  });
  const response = await page.request.get(`/api/v1/admin/classes?${query}`);
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { items: { id: string; title: { fr: string } }[] };
  const match = body.items.find((item) => item.title.fr === title);
  if (!match) throw new Error(`Seeded class not found: ${title}`);
  await page.goto(`/admin/rosters/${match.id}`);
  await expect(page).toHaveURL(/\/admin\/rosters\/[^/]+$/);
}

const boxes = (page: Page) => page.getByRole('checkbox');
const saveButton = (page: Page) => page.getByRole('button', { name: /^Save$/ });
const bulk = (page: Page, name: 'Tick all' | 'Clear all') => page.getByRole('button', { name });

/** Tick the first `present` boxes and untick the rest. */
async function setPresent(page: Page, present: number): Promise<void> {
  const all = boxes(page);
  // The list loads after the page opens: counting before it is there would tick nothing.
  await expect(all.first()).toBeVisible();
  const count = await all.count();
  for (let index = 0; index < count; index += 1) {
    await all.nth(index).setChecked(index < present);
  }
}

async function checkedCount(page: Page): Promise<number> {
  const all = boxes(page);
  await expect(all.first()).toBeVisible();
  let checked = 0;
  for (let index = 0; index < (await all.count()); index += 1) {
    if (await all.nth(index).isChecked()) checked += 1;
  }
  return checked;
}

test.describe('Taking attendance (US1)', () => {
  // These tests save to the same seeded classes; run in parallel they overwrite each other's marks
  // and make a save fail with a stale-version conflict (412) that the test did not cause.
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => {
    await useEnglish(page);
  });

  test('tick 3 of 5 and save; the ticks are kept after a reload', async ({ page }) => {
    await signInAs(page, 'professor');
    await openAttendance(page, CLASS_TODAY);
    await expect(boxes(page)).toHaveCount(5);
    // The saved state is part of each box's accessible name (FR-009).
    for (const box of await boxes(page).all()) {
      await expect(box).toHaveAccessibleName(/(Present|Absent|Not marked)/);
    }
    // Payment labels sit on the same rows as the boxes (FR-001, same labels as the old roster).
    await expect(page.getByText(/Paid|Payment pending|No payment required/).first()).toBeVisible();
    const fresh = (await page.getByText('Not marked').count()) === 5;

    await setPresent(page, 3);
    await expect(page.getByText(/^3 present of 5$/)).toBeVisible();
    if (await saveButton(page).isEnabled()) {
      await saveButton(page).click();
      if (fresh) await expect(page.getByText('3 present, 2 absent')).toBeVisible();
      await expect(page.getByText('Changed')).toHaveCount(0);
    }
    await page.reload();
    await expect(boxes(page)).toHaveCount(5);
    expect(await checkedCount(page)).toBe(3);
    await expect(page.getByText(/^3 present of 5$/)).toBeVisible();
  });

  test('Tick all then Undo restores the boxes from before', async ({ page }) => {
    await signInAs(page, 'professor');
    await openAttendance(page, CLASS_TODAY);
    await setPresent(page, 3);
    if (await saveButton(page).isEnabled()) await saveButton(page).click();
    await expect(page.getByText('Changed')).toHaveCount(0);

    await bulk(page, 'Tick all').click();
    expect(await checkedCount(page)).toBe(5);
    await page.getByRole('button', { name: 'Undo' }).click();
    expect(await checkedCount(page)).toBe(3);
    await expect(page.getByText(/^3 present of 5$/)).toBeVisible();
  });

  test('a second device saving first makes the later save fail and keeps its ticks', async ({
    page,
    browser,
  }) => {
    await signInAs(page, 'professor');
    await openAttendance(page, CLASS_TODAY);
    const other = await browser.newPage();
    await useEnglish(other);
    try {
      await signInAs(other, 'professor');
      await openAttendance(other, CLASS_TODAY);

      // Both devices are open on the same version; the other one saves first.
      const before = await checkedCount(page);
      await boxes(other)
        .first()
        .setChecked(!(await boxes(other).first().isChecked()));
      await saveButton(other).click();
      await expect(other.getByText('Changed')).toHaveCount(0);
      const otherCount = await checkedCount(other);

      await boxes(page)
        .nth(1)
        .setChecked(!(await boxes(page).nth(1).isChecked()));
      const ticksBeforeSave = await checkedCount(page);
      expect(ticksBeforeSave).not.toBe(before);
      await saveButton(page).click();
      await expect(page.getByRole('button', { name: 'Reload list' })).toBeVisible();
      expect(await checkedCount(page)).toBe(ticksBeforeSave);
      await page.getByRole('button', { name: 'Reload list' }).click();
      // Reloading unmounts the list while it loads: wait for it (and the notice) to come back
      // before counting, or the count reads an empty list.
      await expect(page.getByRole('button', { name: 'Reload list' })).toHaveCount(0);
      await expect(boxes(page)).toHaveCount(5);
      expect(await checkedCount(page)).toBe(otherCount);
    } finally {
      await other.close();
    }
  });

  test('read-only classes show their own message and no check boxes', async ({ page }) => {
    await signInAs(page, 'professor');
    for (const [title, message] of [
      [CLASS_CLOSED, /Closed on .*; only the owner can change it now/],
      [CLASS_CANCELLED, /Cancelled class/],
      [CLASS_FUTURE, /Attendance opens at /],
    ] as const) {
      await openAttendance(page, title);
      await expect(page.getByText(message)).toBeVisible();
      await expect(boxes(page)).toHaveCount(0);
      for (const hidden of ['Tick all', 'Clear all', 'Save']) {
        await expect(page.getByRole('button', { name: hidden, exact: true })).toHaveCount(0);
      }
    }
  });

  test('20 bookings are all marked and saved with one request (SC-002)', async ({ page }) => {
    await signInAs(page, 'professor');
    await openAttendance(page, CLASS_20);
    await expect(boxes(page)).toHaveCount(20);
    // Name search appears only above 20 bookings.
    await expect(page.getByRole('searchbox')).toHaveCount(0);

    // Start from a saved "all absent" so that Tick all changes every row, on any re-run.
    await setPresent(page, 0);
    if (await saveButton(page).isEnabled()) await saveButton(page).click();
    await expect(page.getByText('Changed')).toHaveCount(0);

    const writes: string[] = [];
    page.on('request', (request) => {
      if (/\/attendance/.test(request.url()) && request.method() !== 'GET') {
        writes.push(request.url());
      }
    });
    await bulk(page, 'Tick all').click();
    await expect(page.getByText(/^20 present of 20$/)).toBeVisible();
    await saveButton(page).click();
    await expect(page.getByText('Changed')).toHaveCount(0);
    expect(writes).toHaveLength(1);
  });

  test('25 bookings offer the name search', async ({ page }) => {
    await signInAs(page, 'professor');
    await openAttendance(page, CLASS_25);
    await expect(boxes(page)).toHaveCount(25);
    await expect(page.getByRole('searchbox')).toBeVisible();
  });

  test('the owner changes one row and clears another; both reach the Security log', async ({
    page,
  }) => {
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await openAttendance(page, CLASS_TODAY);
    await expect(boxes(page)).toHaveCount(5);
    // Make sure there is a saved mark to clear, then change the first row.
    await setPresent(page, 3);
    if (await saveButton(page).isEnabled()) await saveButton(page).click();
    await expect(page.getByText('Changed')).toHaveCount(0);

    await boxes(page).first().setChecked(false);
    await saveButton(page).click();
    await expect(page.getByText('Changed')).toHaveCount(0);

    const row = page
      .getByRole('listitem')
      .filter({ has: boxes(page) })
      .nth(1);
    await row.getByRole('button', { name: /more|actions|menu/i }).click();
    await page.getByRole('button', { name: 'Clear mark' }).click();
    await expect(row.getByText('Not marked')).toBeVisible();

    await page.goto('/admin/security');
    await expect(page.getByText(/attendance/i).first()).toBeVisible();
  });

  test('a professor is not offered Clear mark', async ({ page }) => {
    await signInAs(page, 'professor');
    await openAttendance(page, CLASS_TODAY);
    await expect(page.getByRole('button', { name: 'Clear mark' })).toHaveCount(0);
  });
});

inBothThemes('attendance: accessibility and target size', () => {
  test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

  test('no axe violations; check boxes are at least 24 px at 390 and 1280 px', async ({ page }) => {
    await useEnglish(page);
    await signInAs(page, 'professor');
    await openAttendance(page, CLASS_TODAY);
    await expect(boxes(page).first()).toBeVisible();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expectNoAxeViolations(page);
      await expectMinTargetSize(boxes(page), 24);
    }
  });
});
