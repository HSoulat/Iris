import type { Page } from '@playwright/test';

import { expect, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';

// Feature 004: admin Planning journeys against a deployed stack with test sign-in.
// Skipped elsewhere.
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

/** A date far enough ahead to be free of demo classes, as dd/mm/yyyy, unique per run. */
function futureDate(daysAhead: number): string {
  const date = new Date(Date.now() + daysAhead * 86_400_000);
  return `${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}/${date.getUTCFullYear()}`;
}

async function scheduleWithPickers(page: Page, title: string, date: string, time: string) {
  await page.goto('/admin/schedule');
  await page.getByRole('link', { name: 'Programmer un cours' }).click();
  await expect(page).toHaveURL(/\/admin\/schedule\/new/);
  await page.getByLabel(/^Titre \*?$/).fill(title);
  const dateField = page.getByPlaceholder('Date au format jj/mm/aaaa');
  await dateField.fill(date);
  await dateField.blur();
  const timeField = page.getByPlaceholder('Heure au format 18:30');
  await timeField.fill(time);
  await timeField.blur();
  await page.getByRole('radio', { name: '60 min' }).click();
  await expect(page.getByText(/^Fin : \d{1,2} h \d{2}/)).toBeVisible();
}

/** A new class is in Planning; the list shows every class (the week view caps lanes at 3). */
async function expectInPlanning(page: Page, title: string) {
  const list = page.getByRole('radio', { name: 'Liste' });
  if (await list.isVisible()) await list.click();
  await expect(page.getByText(title)).toBeVisible();
}

for (const who of ['owner', 'professor'] as const) {
  test(`${who} schedules a class with the pickers only (US1)`, async ({ page }) => {
    await signInAs(page, who);
    await reverifyIfNeeded(page);
    const title = `E2E ${who} ${Date.now()}`;
    await scheduleWithPickers(page, title, futureDate(who === 'owner' ? 61 : 62), '18:00');
    if (who === 'professor') {
      await expect(page.getByTestId('teacher-readonly')).toBeVisible();
    }
    await expectNoAxeViolations(page);
    await page.getByRole('button', { name: 'Programmer le cours' }).click();
    await expect(page.getByText('Cours programmé')).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/schedule\?week=\d{4}-\d{2}-\d{2}/);
    await expectInPlanning(page, title);
  });
}

test('an overlapping class shows a warning and can still be scheduled (FR-017)', async ({
  page,
}) => {
  await signInAs(page, 'professor');
  await reverifyIfNeeded(page);
  const date = futureDate(63);
  const first = `E2E overlap A ${Date.now()}`;
  await scheduleWithPickers(page, first, date, '10:00');
  await page.getByRole('button', { name: 'Programmer le cours' }).click();
  await expect(page.getByText('Cours programmé')).toBeVisible();

  const second = `E2E overlap B ${Date.now()}`;
  await scheduleWithPickers(page, second, date, '10:30');
  // Same teacher at an overlapping time: the warning names the first class.
  await expect(page.getByText('Chevauchement')).toBeVisible();
  await expect(page.getByText(new RegExp(`Chevauche « ${first} »`))).toBeVisible();
  await page.getByRole('button', { name: 'Programmer le cours' }).click();
  await expect(page.getByText('Cours programmé')).toBeVisible();
  await expectInPlanning(page, second);
});

// US2 (T045): browse the week, open the form from a slot, scope and roles, small screens.
test.describe('browse planning (US2)', () => {
  test('week navigation and opening the form from a slot', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await signInAs(page, 'professor');
    await reverifyIfNeeded(page);
    await page.goto('/admin/schedule');
    const range = page.getByTestId('week-range');
    const thisWeek = (await range.textContent()) ?? '';
    expect(thisWeek).toMatch(/^\d{1,2}( [a-zéû.]+)? – \d{1,2} [a-zéû.]+ \d{4}$/);
    await page.getByRole('button', { name: 'Semaine suivante' }).click();
    await expect(range).not.toHaveText(thisWeek);
    await expect(page).toHaveURL(/week=\d{4}-\d{2}-\d{2}/);
    await page.getByRole('button', { name: 'Semaine précédente' }).click();
    await page.getByRole('button', { name: 'Semaine suivante' }).click();
    await page.getByRole('button', { name: 'Aujourd’hui' }).click();
    await expect(range).toHaveText(thisWeek);

    // Next week's Tuesday 18:00 is always in the future.
    await page.getByRole('button', { name: 'Semaine suivante' }).click();
    await page.getByRole('radio', { name: 'Semaine' }).click();
    await expect(page.getByTestId('week-view')).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByRole('radio', { name: 'Liste' }).click();
    await expectNoAxeViolations(page);
    await page.getByRole('radio', { name: 'Semaine' }).click();
    await page
      .getByRole('button', { name: /^Programmer un cours le mardi \d{1,2} \S+ à 18 h 00$/ })
      .click();
    await expect(page).toHaveURL(/\/admin\/schedule\/new\?.*time=18(%3A|:)00/);
    await expect(page.getByPlaceholder('Heure au format 18:30')).toHaveValue('18:00');
  });

  test('the owner narrows Planning to "Mes cours"', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const owner = await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    await page.goto('/admin/schedule');
    await page.getByRole('radio', { name: 'Mes cours' }).click();
    await expect(page).toHaveURL(/scope=mine/);
    await page.getByRole('radio', { name: 'Liste' }).click();
    for (const label of await page
      .getByRole('link', { name: / – / })
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label') ?? ''))) {
      expect(label).toContain(owner.displayName);
    }
  });

  test('keyboard: one tab stop into the week, arrows move, Enter opens the form', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await signInAs(page, 'professor');
    await reverifyIfNeeded(page);
    await page.goto('/admin/schedule');
    await page.getByRole('button', { name: 'Semaine suivante' }).click();
    await page.getByRole('radio', { name: 'Semaine' }).click();
    const slots = page
      .getByTestId('week-grid')
      .getByRole('button', { name: /^Programmer un cours le / });
    await slots.first().waitFor();
    // Only one slot is in the tab order (class blocks are links, reachable on their own).
    const tabStop = slots.and(page.locator('[tabindex="0"]'));
    expect(await tabStop.count()).toBe(1);
    await tabStop.focus();
    const before = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    const after = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    expect(after).not.toBe(before);
    expect(after).toMatch(/^Programmer un cours le /);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/admin\/schedule\/new\?/);
  });

  test('a professor sees only their classes, under "Mes cours"', async ({ page }) => {
    const professor = await signInAs(page, 'professor');
    await reverifyIfNeeded(page);
    await page.goto('/admin/schedule');
    await expect(page.getByRole('heading', { name: 'Mes cours', level: 1 })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Tous les cours' })).toHaveCount(0);
    for (const label of await page
      .getByRole('link', { name: / – / })
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label') ?? ''))) {
      expect(label).toContain(professor.displayName);
    }
  });

  test('no horizontal scroll at 360 px, list only', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await signInAs(page, 'professor');
    await reverifyIfNeeded(page);
    await page.goto('/admin/schedule');
    await expect(page.getByTestId('week-range')).toBeVisible();
    await expect(page.getByTestId('week-view')).toHaveCount(0);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expectNoAxeViolations(page);
  });
});

// US3 (T060): Planning, the form with every validation error, a class detail and the start of
// a cancellation, entirely in one language (SC-005).
const ENGLISH_SENTINELS = [
  'Schedule a',
  'Cancel',
  'Save',
  'Title',
  'Start',
  'Duration',
  'Capacity',
  'Price',
  'Teacher',
  'Location',
  'Roster',
  'Attendance',
  'booked',
  'Loading',
];
const FRENCH_SENTINELS = [
  'Programmer',
  'Annuler',
  'Enregistrer',
  'Titre',
  'Début',
  'Durée',
  'Capacité',
  'Prix',
  'Professeur',
  'Lieu',
  'Présences',
  'élève',
  'Chargement',
];

async function mainText(page: Page): Promise<string> {
  return page.getByRole('main').innerText();
}

for (const language of ['fr', 'en'] as const) {
  test(`language walk-through in ${language === 'fr' ? 'French' : 'English'} (US3)`, async ({
    page,
  }) => {
    await page.addInitScript(
      (choice) => window.localStorage.setItem('iris.language', choice),
      language,
    );
    await signInAs(page, 'professor');
    await reverifyIfNeeded(page);
    const forbidden = language === 'fr' ? ENGLISH_SENTINELS : FRENCH_SENTINELS;
    const check = async () => {
      const text = await mainText(page);
      for (const word of forbidden) expect(text, `"${word}" in ${language}`).not.toContain(word);
      if (language === 'fr') expect(text).not.toMatch(/\b\d{1,2}:\d{2}\b/);
    };

    await page.goto('/admin/schedule');
    await expect(page.getByTestId('week-range')).toBeVisible();
    await check();

    // Every validation error of the form.
    await page.goto('/admin/schedule/new');
    const submit = language === 'fr' ? 'Programmer le cours' : 'Schedule the class';
    await page.getByRole('button', { name: submit }).click();
    await page.getByRole('radio', { name: language === 'fr' ? 'Autre' : 'Other' }).click();
    await page
      .getByLabel(language === 'fr' ? 'Durée en minutes' : 'Duration in minutes')
      .fill('900');
    await page.getByLabel(language === 'fr' ? /^Capacité/ : /^Capacity/).fill('0');
    await page.getByLabel(language === 'fr' ? /^Prix/ : /^Price/).fill('-1');
    const dateField = page.getByPlaceholder(
      language === 'fr' ? 'Date au format jj/mm/aaaa' : 'Date as dd/mm/yyyy',
    );
    await dateField.fill('99/99/2026');
    await dateField.blur();
    await page.getByRole('button', { name: submit }).click();
    for (const message of language === 'fr'
      ? [
          'Indiquez un titre.',
          'Choisissez une heure de début.',
          'Indiquez une durée entre 5 et 720 minutes.',
          'Indiquez un nombre entier de places, au moins 1.',
          'Indiquez un prix positif ou nul.',
          'Date non reconnue. Utilisez jj/mm/aaaa.',
        ]
      : [
          'Enter a title.',
          'Choose a start time.',
          'Enter a duration between 5 and 720 minutes.',
          'Enter a whole number of places, at least 1.',
          'Enter a price of zero or more.',
          'Date not recognised. Use dd/mm/yyyy.',
        ]) {
      await expect(page.getByText(message)).toBeVisible();
    }
    const formText = await mainText(page);
    for (const word of forbidden.filter((word) => word !== 'Annuler' && word !== 'Cancel')) {
      expect(formText, `"${word}" in ${language}`).not.toContain(word);
    }

    // A class detail and the start of a cancellation (not confirmed).
    await page.goto('/admin/schedule');
    const list = page.getByRole('radio', { name: language === 'fr' ? 'Liste' : 'List' });
    if (await list.isVisible()) await list.click();
    let link = page.getByRole('link', { name: / – / }).first();
    for (let week = 0; week < 12 && !(await link.isVisible().catch(() => false)); week += 1) {
      await page
        .getByRole('button', { name: language === 'fr' ? 'Semaine suivante' : 'Next week' })
        .click();
      link = page.getByRole('link', { name: / – / }).first();
      await page.waitForTimeout(300);
    }
    await link.click();
    await expect(page).toHaveURL(/\/admin\/schedule\/[0-9a-f-]{36}$/);
    await page
      .getByLabel(language === 'fr' ? 'Motif de l’annulation' : 'Cancellation reason')
      .fill('Test');
    const text = await mainText(page);
    for (const word of forbidden.filter(
      (word) => !['Annuler', 'Cancel', 'élève', 'booked'].includes(word),
    )) {
      expect(text, `"${word}" in ${language}`).not.toContain(word);
    }
    expect(text).toMatch(
      language === 'fr'
        ? /\d{1,2} h \d{2} – \d{1,2} h \d{2}/
        : /\d{1,2}:\d{2} [ap]m – \d{1,2}:\d{2} [ap]m/,
    );
  });
}

// US4 (T072): a weekly series, "this and following" edits and cancellation, and Duplicate
// (quickstart steps 5–9). Class IDs are looked up through the admin list; every change goes
// through the screens.
type ListedClass = {
  id: string;
  title: { fr: string };
  seriesPosition: number | null;
  status: string;
};

async function seriesClasses(page: Page, title: string): Promise<ListedClass[]> {
  const found: ListedClass[] = [];
  const from = new Date().toISOString();
  const to = new Date(Date.now() + 200 * 86_400_000).toISOString();
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ from, to, limit: '100', ...(cursor ? { cursor } : {}) });
    const response = await page.request.get(`/api/v1/admin/classes?${query}`);
    expect(response.ok()).toBe(true);
    const body = (await response.json()) as {
      items: ListedClass[];
      page: { nextCursor: string | null };
    };
    found.push(...body.items.filter((item) => item.title.fr === title));
    cursor = body.page.nextCursor;
  } while (cursor);
  return found.sort((a, b) => (a.seriesPosition ?? 0) - (b.seriesPosition ?? 0));
}

async function chooseScope(page: Page, scope: RegExp) {
  const dialog = page.getByTestId('series-scope-dialog');
  await expect(dialog).toBeVisible();
  await expectNoAxeViolations(page, '[data-testid="series-scope-dialog"]');
  await dialog.getByText(scope).click();
  await dialog.getByRole('button', { name: 'Continuer' }).click();
  // The overlay fades out; checks that follow must not see the page through it.
  await expect(dialog).toBeHidden();
}

test.describe('series and duplicate (US4)', () => {
  test('create 10 weekly classes, edit from class 4, cancel from class 8, duplicate', async ({
    page,
    browser,
  }) => {
    test.slow();
    await signInAs(page, 'owner');
    await reverifyIfNeeded(page);
    const title = `E2E série ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    // Step 5: a 10-class series from the form.
    await scheduleWithPickers(page, title, futureDate(70), '18:00');
    await page.getByText('Répéter chaque semaine').click();
    await page.getByLabel('Nombre de cours').fill('10');
    await expect(page.getByTestId('series-dates').getByText('10 dates')).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByRole('button', { name: 'Programmer le cours' }).click();
    await expect(page.getByText('10 cours programmés')).toBeVisible();
    const classes = await seriesClasses(page, title);
    expect(classes.map((item) => item.seriesPosition)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    // Step 6: class 5 changed on its own, then class 4 "and following" overwrites it.
    await page.goto(`/admin/schedule/${classes[4].id}`);
    await page.getByRole('button', { name: 'Modifier ou reprogrammer' }).click();
    await chooseScope(page, /^Ce cours uniquement$/);
    await page.getByLabel(/^Capacité/).fill('8');
    await page.getByRole('button', { name: 'Enregistrer les modifications' }).click();
    await expect(page.getByText('Cours modifié')).toBeVisible();

    await page.goto(`/admin/schedule/${classes[3].id}`);
    await expect(page.getByTestId('series-badge')).toHaveText(
      /^Cours 4 sur 10 · chaque \S+ à 18 h 00$/,
    );
    await page.getByRole('button', { name: 'Modifier ou reprogrammer' }).click();
    await chooseScope(page, /^Ce cours et les suivants \(7 cours\)$/);
    await page.getByLabel(/^Capacité/).fill('12');
    await page.getByRole('button', { name: 'Enregistrer les modifications' }).click();
    const review = page.getByTestId('series-review');
    await expect(review).toBeVisible();
    await expect(review.getByText('modifié individuellement — sera remplacé')).toHaveCount(1);
    await expectNoAxeViolations(page);
    await review.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(page.getByText('Série modifiée')).toBeVisible();

    // Step 7: a student books class 8 (free), then the owner cancels classes 8–10.
    const studentContext = await browser.newContext();
    const student = await studentContext.newPage();
    await signInAs(student, 'student1');
    await student.goto(`/classes/${classes[7].id}`);
    await student
      .getByRole('button', { name: /^(Réserver|Book)/ })
      .first()
      .click();
    const confirmBooking = student.getByRole('button', {
      name: /Confirmer la réservation|Confirm booking/,
    });
    // The booking summary first (free class: confirming books it), then the booking.
    await expect(student).toHaveURL(/\/(book|bookings)\//);
    if (/\/book\//.test(student.url())) await confirmBooking.click();
    // The app stays on /book/<id> and shows the confirmation view.
    await expect(student.getByRole('heading', { name: 'Réservation confirmée' })).toBeVisible();
    await expect(student.getByRole('link', { name: 'Voir la réservation' })).toBeVisible();
    await studentContext.close();

    await page.goto(`/admin/schedule/${classes[7].id}`);
    await page.getByLabel('Motif de l’annulation').fill('Travaux dans la salle');
    await page.getByRole('button', { name: 'Je comprends — annuler ce cours' }).click();
    await chooseScope(page, /^Ce cours et les suivants \(3 cours\)$/);
    await expect(page.getByTestId('series-review').getByText('1 réservé')).toBeVisible();
    // The cancel button was dimmed while the proposal loaded; check contrast once it is back.
    await expect(page.getByRole('button', { name: 'Je comprends — annuler ce cours' })).toHaveCSS(
      'opacity',
      '1',
    );
    await expectNoAxeViolations(page);
    await page.getByRole('button', { name: 'Confirmer et prévenir les élèves' }).click();
    await expect(page.getByText('Cours de la série annulés')).toBeVisible();
    const after = await seriesClasses(page, title);
    expect(after.map((item) => item.status)).toEqual([
      ...Array(7).fill('scheduled'),
      'cancelled',
      'cancelled',
      'cancelled',
    ]);

    // Step 9: duplicate class 2 into a new class.
    await page.goto(`/admin/schedule/${classes[1].id}`);
    await page.getByRole('link', { name: `Dupliquer « ${title} »` }).click();
    await expect(page).toHaveURL(/\/admin\/schedule\/new\?from=/);
    await expect(page.getByRole('heading', { name: 'Dupliquer un cours' })).toBeVisible();
    await expect(page.getByLabel(/^Titre \*?$/)).toHaveValue(title);
    // Not next week (the default), so runs do not fill the week the SC-006 check measures.
    const dateField = page.getByPlaceholder('Date au format jj/mm/aaaa');
    await dateField.fill(futureDate(75));
    await dateField.blur();
    await page.getByRole('button', { name: 'Programmer le cours' }).click();
    await expect(page.getByText('Cours programmé')).toBeVisible();
  });
});

// Polish (T093, SC-006): a week with 100 classes shows within 2 s on "Fast 3G" and stays
// readable at 360 px. Seed the week first (development or test only), then pass its Monday:
//   python -m studio.demo_seed --teacher-id <owner> --planning-week 100
//   PLANNING_PERF_WEEK=2026-10-26 npx playwright test planning --project desktop-chromium
test('a week of 100 classes shows within 2 s on Fast 3G (SC-006)', async ({
  page,
  browserName,
}) => {
  const week = process.env.PLANNING_PERF_WEEK;
  test.skip(!week, 'set PLANNING_PERF_WEEK to a week seeded with --planning-week 100');
  test.skip(browserName !== 'chromium', 'network throttling uses the Chromium DevTools protocol');
  await signInAs(page, 'owner');
  await reverifyIfNeeded(page);
  // SC-006 is about weeks of up to 100 classes (one page); more would measure two requests.
  const monday = Date.parse(`${week}T00:00:00Z`);
  const listed = await page.request.get(
    `/api/v1/admin/classes?${new URLSearchParams({
      from: new Date(monday - 2 * 3_600_000).toISOString(),
      to: new Date(monday + 7 * 86_400_000).toISOString(),
      limit: '100',
    })}`,
  );
  const body = (await listed.json()) as { page: { nextCursor: string | null } };
  expect(
    body.page.nextCursor,
    `${week} holds more than 100 classes; seed a cleaner week`,
  ).toBeNull();
  const previous = new Date(Date.parse(`${week}T12:00:00Z`) - 7 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  await page.goto(`/admin/schedule?week=${previous}`);
  await expect(page.getByTestId('week-range')).toBeVisible();
  const list = page.getByRole('radio', { name: 'Liste' });
  if (await list.isVisible()) await list.click();

  // Measure the week switch alone, not the rest of the first page load.
  await page.waitForLoadState('networkidle');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  // Chrome DevTools' "Fast 3G" preset.
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 562.5,
    downloadThroughput: (1.44 * 1024 * 1024) / 8,
    uploadThroughput: (675 * 1024) / 8,
  });
  const started = Date.now();
  await page.getByRole('button', { name: 'Semaine suivante' }).click();
  await expect(page.getByText('Planning 100', { exact: true })).toBeVisible({ timeout: 10_000 });
  expect(Date.now() - started).toBeLessThan(2_000);
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });

  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByText('Planning 1', { exact: true })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
