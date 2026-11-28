import { expect, test, type Page } from '@playwright/test';

import { expectNoAxeViolations } from './support/axe';
import { LEVELS, SECOND_TEACHER_ID, mockCatalog } from './support/catalog-mocks';
import { expectMinTargetSize } from './support/target-size';
import { inBothThemes } from './support/themes';

/** Studio (Paris) calendar date `offset` days from today, as YYYY-MM-DD. */
function parisDate(offset: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
}

function shift(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Monday of the week holding `date`. */
function mondayOf(date: string): string {
  return shift(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
}

/**
 * The day a schedule URL without `day` opens on (T149): the first day of the week with upcoming
 * classes. The mock classes start tomorrow, so it is tomorrow when that is in this week, else
 * today (the week is empty and the page stays on today).
 */
function openingDay(): string {
  const today = parisDate(0);
  const tomorrow = parisDate(1);
  return mondayOf(tomorrow) === mondayOf(today) ? tomorrow : today;
}

/** Opens a filter select (web: a listbox in a portal) and picks the option with that name. */
async function chooseOption(page: Page, selectTestId: string, name: string) {
  await page.getByTestId(selectTestId).click();
  await page.getByRole('option', { name, exact: true }).click();
}

/**
 * Filters sit behind the "Filtres" button at every width (T089): a popover from 768 px, a phone
 * sheet below. Opens the panel, runs `act`, then closes it so the rest of the page is usable
 * (the sheet is modal).
 */
async function inFilters(page: Page, act: () => Promise<void>) {
  const panel = page.getByTestId('schedule-filters-panel');
  if (!(await panel.isVisible())) {
    await page.getByTestId('schedule-filters-button').click();
    await expect(panel).toBeVisible();
  }
  await act();
  await page.getByTestId('schedule-filters-close').click();
  await expect(panel).toBeHidden();
}

// US2: browse the schedule and understand a class (T057, quickstart walkthrough 2).
inBothThemes('schedule', () => {
  test('week by day, time zone named, filters, Clear (AS1, AS2)', async ({ page }) => {
    await mockCatalog(page);
    // The mock classes start tomorrow; show the day of the evening beginner class (day + 3).
    const evening = parisDate(3);
    await page.goto(`/schedule?week=${mondayOf(evening)}&day=${evening}`);
    await expect(page.getByRole('heading', { name: 'Planning', level: 1 })).toBeVisible();
    await expect(page.getByText(/Horaires affichés à l’heure du studio/)).toBeVisible();

    await inFilters(page, async () => {
      await page.getByTestId('filter-time-evening').click();
      await chooseOption(page, 'filter-level', 'Débutant');
    });
    await expect(page).toHaveURL(/time=evening/);
    await expect(page).toHaveURL(new RegExp(`level=${LEVELS.beginner.id}`));
    const results = page.getByTestId(
      /^class-row-(?!book-|time-|description-|meta-|availability-|location-|avatar-)/,
    );
    await expect(page.getByTestId('class-row-class-beginner-evening')).toBeVisible();
    await expect(page.getByTestId('class-row-class-dawn')).toHaveCount(0);
    await expectNoAxeViolations(page);

    await page.getByTestId('filter-clear').click();
    await expect(page).not.toHaveURL(/[?&]time=[^&]/);
    await expect(results.first()).toBeVisible();

    await page.getByRole('button', { name: /Semaine suivante/ }).click();
    await expect(page).toHaveURL(/week=\d{4}-\d{2}-\d{2}/);
    await expect(page.getByRole('button', { name: 'Cette semaine' })).toBeVisible();
  });

  // US4 (T037): each filter on a day, combined, Clear keeping week and day, and reload.
  test('filters: each one and combined on a day, Clear keeps week and day, reload restores (US4)', async ({
    page,
  }) => {
    await mockCatalog(page);
    // Day + 1 holds class-dawn (beginner, 07:30) and class-almost (intermediate, 18:30), both Maya.
    // Day + 2 holds class-noon (12:15) and class-full (19:00), both Léo, level "all".
    const day = parisDate(1);
    const week = mondayOf(day);
    await page.goto(`/schedule?week=${week}&day=${day}`);
    await expect(page.getByTestId('class-row-class-dawn')).toBeVisible();
    await expect(page.getByTestId('class-row-class-almost')).toBeVisible();
    await inFilters(page, async () => {
      await expect(page.getByTestId('filter-time-all')).toBeChecked();
    });

    // Time of day alone.
    await inFilters(page, () => page.getByTestId('filter-time-morning').click());
    await expect(page).toHaveURL(/time=morning/);
    await expect(page.getByTestId('class-row-class-dawn')).toBeVisible();
    await expect(page.getByTestId('class-row-class-almost')).toHaveCount(0);
    await inFilters(page, () => page.getByTestId('filter-time-all').click());
    await expect(page).not.toHaveURL(/[?&]time=[^&]/);
    await expect(page.getByTestId('class-row-class-almost')).toBeVisible();

    // Level alone.
    await inFilters(page, () => chooseOption(page, 'filter-level', 'Intermédiaire'));
    await expect(page).toHaveURL(new RegExp(`level=${LEVELS.intermediate.id}`));
    await expect(page.getByTestId('class-row-class-almost')).toBeVisible();
    await expect(page.getByTestId('class-row-class-dawn')).toHaveCount(0);

    // Combined: the intermediate class is not in the morning.
    await inFilters(page, () => page.getByTestId('filter-time-morning').click());
    await expect(page).toHaveURL(/time=morning/);
    await expect(
      page.getByText('Aucun cours ne correspond à ces filtres cette semaine.'),
    ).toBeVisible();
    await inFilters(page, () => page.getByTestId('filter-time-evening').click());
    await expect(page.getByTestId('class-row-class-almost')).toBeVisible();

    // A reload restores the filters from the address.
    await page.reload();
    await expect(page).toHaveURL(/time=evening/);
    await inFilters(page, async () => {
      await expect(page.getByTestId('filter-time-evening')).toBeChecked();
      await expect(page.getByTestId('filter-level')).toContainText('Intermédiaire');
    });
    await expect(page.getByTestId('class-row-class-almost')).toBeVisible();
    await expect(page.getByTestId('class-row-class-dawn')).toHaveCount(0);

    // Clear removes the three filters and keeps week and day.
    await page.getByTestId('filter-clear').click();
    await expect(page).not.toHaveURL(/[?&](time|level|teacher)=[^&]/);
    await expect(page).toHaveURL(new RegExp(`week=${week}`));
    await expect(page).toHaveURL(new RegExp(`day=${day}`));
    await expect(page.getByTestId('class-row-class-dawn')).toBeVisible();
    await expect(page.getByTestId('class-row-class-almost')).toBeVisible();
    await expect(page.getByTestId('filter-clear')).toHaveCount(0);

    // Teacher, on the next day (Léo teaches both classes there, Maya none).
    const next = parisDate(2);
    await page.goto(`/schedule?week=${mondayOf(next)}&day=${next}`);
    await inFilters(page, () => chooseOption(page, 'filter-teacher', 'Léo Martin'));
    await expect(page).toHaveURL(new RegExp(`teacher=${SECOND_TEACHER_ID}`));
    await expect(page.getByTestId('class-row-class-noon')).toBeVisible();
    await expect(page.getByTestId('class-row-class-full')).toBeVisible();
    await inFilters(page, () => chooseOption(page, 'filter-teacher', 'Maya Chen'));
    await expect(page.getByTestId('class-row-class-noon')).toHaveCount(0);
    await expect(page.getByTestId('class-row-class-full')).toHaveCount(0);
    await expectNoAxeViolations(page);
  });

  test('filters at 375 px: the first two classes stay in view, time of day and selects behind a Filters button (SC-001)', async ({
    page,
  }) => {
    await mockCatalog(page);
    await page.setViewportSize({ width: 375, height: 667 });
    // Day + 1 and day + 2 each hold two classes.
    const day = parisDate(2);
    await page.goto(`/schedule?week=${mondayOf(day)}&day=${day}`);
    const first = page.getByTestId('class-row-class-noon');
    const second = page.getByTestId('class-row-class-full');
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();

    // SC-001: without scrolling, before any filter is opened, the first row is fully inside the
    // first viewport and the second row starts in it: below 768 px time of day, level and
    // teacher sit behind the "Filtres" button.
    const firstBox = await first.boundingBox();
    expect(firstBox).toBeTruthy();
    expect(firstBox!.y).toBeGreaterThanOrEqual(0);
    expect(firstBox!.y + firstBox!.height).toBeLessThanOrEqual(667);
    const secondBox = await second.boundingBox();
    expect(secondBox).toBeTruthy();
    expect(secondBox!.y).toBeLessThan(667);
    await expect(page.getByTestId('filter-level')).toHaveCount(0);
    await expect(page.getByTestId('filter-time-all')).toHaveCount(0);

    // Opened, the time toggle shows, and level and teacher share one row below it.
    const toggle = page.getByTestId('schedule-filters-button');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const time = await page.getByTestId('filter-time-all').boundingBox();
    const level = await page.getByTestId('filter-level').boundingBox();
    const teacher = await page.getByTestId('filter-teacher').boundingBox();
    expect(time && level && teacher).toBeTruthy();
    expect(Math.abs(level!.y - teacher!.y)).toBeLessThanOrEqual(2);
    expect(level!.y).toBeGreaterThan(time!.y);
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled).toBe(0);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('filters on desktop: popover next to the button, applies at once, focus returns (T089)', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'The popover is the desktop presentation');
    await mockCatalog(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    const day = parisDate(2);
    await page.goto(`/schedule?week=${mondayOf(day)}&day=${day}`);
    const button = page.getByTestId('schedule-filters-button');
    const panel = page.getByTestId('schedule-filters-panel');
    await expect(button).toHaveAccessibleName('Filtres');

    // A popover anchored to the button, not a full-width sheet.
    await button.click();
    await expect(panel).toBeVisible();
    const buttonBox = await button.boundingBox();
    const panelBox = await panel.boundingBox();
    expect(buttonBox && panelBox).toBeTruthy();
    expect(panelBox!.width).toBeLessThan(640);
    expect(panelBox!.y).toBeGreaterThanOrEqual(buttonBox!.y);
    expect(panelBox!.y - (buttonBox!.y + buttonBox!.height)).toBeLessThanOrEqual(48);
    expect(Math.abs(panelBox!.x - buttonBox!.x)).toBeLessThanOrEqual(48);

    // A time of day applies at once, without closing the panel.
    await page.getByTestId('filter-time-evening').click();
    await expect(page).toHaveURL(/time=evening/);
    await expect(button).toContainText('Filtres · 1');
    await expect(page.getByTestId('schedule-filters-summary')).toBeVisible();

    // The level and teacher selects open inside the popover and their options can be picked.
    await chooseOption(page, 'filter-level', 'Débutant');
    await expect(page).toHaveURL(new RegExp(`level=${LEVELS.beginner.id}`));
    await expect(button).toContainText('Filtres · 2');
    await expect(panel).toBeVisible();
    await chooseOption(page, 'filter-teacher', 'Léo Martin');
    await expect(page).toHaveURL(new RegExp(`teacher=${SECOND_TEACHER_ID}`));
    await expect(button).toContainText('Filtres · 3');
    await expect(page.getByTestId('schedule-filters-summary')).toContainText('Léo Martin');

    // Escape closes the panel and focus returns to the button.
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(button).toBeFocused();

    // The close button does the same.
    await button.click();
    await expect(panel).toBeVisible();
    await page.getByTestId('schedule-filters-close').click();
    await expect(panel).toBeHidden();
    await expect(button).toBeFocused();

    // Clear all resets the count and the URL.
    await page.getByTestId('filter-clear').click();
    await expect(button).toHaveText('Filtres');
    await expect(page.getByTestId('schedule-filters-summary')).toHaveCount(0);
    await expect(page).not.toHaveURL(/time=|level=|teacher=/);
  });

  test('class rows: few spots, full, phone width and target size (US2)', async ({ page }) => {
    await mockCatalog(page);
    // The phone width is set before loading: resizing a loaded desktop page re-renders it and
    // races the checks below.
    await page.setViewportSize({ width: 375, height: 800 });
    // class-almost (day + 1, 2 of 10 spots) and class-full (day + 2, 0 of 8) are seeded.
    const almostDay = parisDate(1);
    await page.goto(`/schedule?week=${mondayOf(almostDay)}&day=${almostDay}`);
    const almost = page.getByTestId('class-row-class-almost');
    await expect(almost).toBeVisible();
    await expect(page.getByTestId('class-row-availability-class-almost')).toHaveText(
      /Plus que 2 places/,
    );
    const book = page.getByTestId('class-row-book-class-almost');
    await expect(book).toBeVisible();
    await expectMinTargetSize(book, 44);

    const fullDay = parisDate(2);
    await page.goto(`/schedule?week=${mondayOf(fullDay)}&day=${fullDay}`);
    await expect(page.getByTestId('class-row-availability-class-full')).toHaveText('Complet');
    await expect(page.getByTestId('class-row-book-class-full')).toContainText(/liste d’attente/i);
    // A normal row reads "N spots left".
    await expect(page.getByTestId('class-row-availability-class-noon')).toHaveText(
      /12 places restantes/,
    );
    // No cancelled class is seeded, and the mock drops cancelled classes: the unit tests of
    // ClassRow cover the Cancelled badge and the missing booking button.

    await expect(page.getByTestId('class-row-class-full')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expectMinTargetSize(page.getByTestId('class-row-book-class-full'), 44);
    await expectNoAxeViolations(page);
  });

  test('day strip: select a day, week buttons keep the weekday, this week resets (US1)', async ({
    page,
  }) => {
    await mockCatalog(page);
    const today = parisDate(0);
    const opened = openingDay();
    await page.goto('/schedule');
    const strip = page.getByTestId('day-strip');
    await expect(strip.getByRole('button')).toHaveCount(7);
    await expect(page.getByTestId(`day-strip-${mondayOf(today)}`)).toBeVisible();
    // T149: no `day` in the address opens on the first day of the week with upcoming classes.
    await expect(page.getByTestId(`day-strip-${opened}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('schedule-day-status')).toHaveText(/\d+ cours/);

    const other = shift(mondayOf(today), opened === mondayOf(today) ? 2 : 0);
    await page.getByTestId(`day-strip-${other}`).click();
    await expect(page).toHaveURL(new RegExp(`day=${other}`));
    await expect(page.getByTestId(`day-strip-${other}`)).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('schedule-week-next').click();
    await expect(page).toHaveURL(new RegExp(`week=${shift(mondayOf(today), 7)}`));
    await expect(page).toHaveURL(new RegExp(`day=${shift(other, 7)}`));
    await page.getByTestId('schedule-week-prev').click();
    // T141: the kept weekday (before today) holds no class, so the week change lands on the first
    // day with classes, which is the day the schedule opens on.
    await expect(page).toHaveURL(new RegExp(`day=${opened}`));

    await page.getByTestId('schedule-week-next').click();
    await page.getByTestId('schedule-week-current').click();
    // The address drops the week; the screen then opens on a day again (T149) and writes it.
    await expect(page).not.toHaveURL(/[?&]week=[^&]/);
    await expect(page.getByTestId(`day-strip-${opened}`)).toHaveAttribute('aria-pressed', 'true');
    await expectNoAxeViolations(page);
  });

  test('day strip: a shared link restores the week and day (US1 AS5)', async ({ page }) => {
    await mockCatalog(page);
    const day = shift(mondayOf(parisDate(0)), 9);
    await page.goto(`/schedule?week=${mondayOf(day)}&day=${day}`);
    await expect(page.getByTestId(`day-strip-${day}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId(`day-strip-${mondayOf(day)}`)).toBeVisible();
  });

  test('day strip: a day without class shows the empty state and its next action (US1 AS6)', async ({
    page,
  }) => {
    await mockCatalog(page);
    // Mock classes start tomorrow, so the Monday of a past-free week is empty: use a far week.
    const empty = shift(mondayOf(parisDate(0)), 21);
    await page.goto(`/schedule?week=${empty}&day=${empty}`);
    await expect(page.getByText('Aucun cours cette semaine.')).toBeVisible();
    await page.getByRole('button', { name: 'Semaine suivante' }).last().click();
    await expect(page).toHaveURL(new RegExp(`week=${shift(empty, 7)}`));

    // Today has no class in the mocks and is opened explicitly (a bare `/schedule` would open on
    // the first day with classes, T149): the next day with classes (or, late in the week, the
    // next week) is offered.
    const today = parisDate(0);
    await page.goto(`/schedule?week=${mondayOf(today)}&day=${today}`);
    await expect(page.getByText(/Aucun cours ce jour-là|Aucun cours cette semaine/)).toBeVisible();
    await page
      .getByRole('button', { name: /Prochain jour avec des cours|Semaine suivante/ })
      .last()
      .click();
    await expect(page).toHaveURL(/(day|week)=\d{4}-\d{2}-\d{2}/);
  });

  test('day strip: Tab reaches every day (US1 AS7)', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Keyboard navigation applies to desktop browsers.');
    await mockCatalog(page);
    await page.goto('/schedule');
    const days = page.getByTestId('day-strip').getByRole('button');
    await days.first().focus();
    for (let index = 0; index < 7; index += 1) {
      await expect(days.nth(index)).toBeFocused();
      await page.keyboard.press('Tab');
    }
  });

  test('class detail shows every FR-014 fact and one action (AS3)', async ({ page }) => {
    await mockCatalog(page);
    await page.goto('/classes/class-almost');
    await expect(page.getByRole('heading', { name: 'Vinyasa du soir', level: 1 })).toBeVisible();
    await expect(page.getByText('Intermédiaire')).toBeVisible();
    await expect(page.getByText(/18 h 30 · 1 h/)).toBeVisible();
    await expect(page.getByText('Salle Lumière')).toBeVisible();
    await expect(page.getByText(/15,00\s€ · réglable avec une carte de cours/)).toBeVisible();
    await expect(page.getByText('2 places restantes sur 10')).toBeVisible();
    await expect(page.getByText(/Annulation gratuite jusqu’à 24 heures/)).toBeVisible();
    await expect(page.getByText('Maya Chen')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Se connecter pour réserver' })).toHaveCount(1);
    await expectNoAxeViolations(page);
  });
});

test('signed out, "Sign in to book" carries returnTo (AS4, FR-015)', async ({ page }) => {
  await mockCatalog(page);
  await page.goto('/classes/class-dawn');
  await page.getByRole('button', { name: 'Se connecter pour réserver' }).click();
  await expect(page).toHaveURL(/\/sign-in\?returnTo=%2Fclasses%2Fclass-dawn/);
});

test('an unknown or cancelled class explains itself and links to the schedule (AS5)', async ({
  page,
}) => {
  await mockCatalog(page);
  await page.goto('/classes/does-not-exist');
  await expect(
    page.getByRole('heading', { name: 'Ce cours n’est plus disponible', level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Voir le planning' }).click();
  await expect(page).toHaveURL(/\/schedule/);
});

test('a live change shows the updated notice', async ({ page }) => {
  await mockCatalog(page, {
    overrides: {
      '/api/v1/realtime-tickets': {
        status: 201,
        body: { ticket: 't', expiresAt: '2099-01-01T00:00:00Z' },
      },
    },
  });
  await page.routeWebSocket(/\/api\/v1\/events/, (socket) => {
    socket.onMessage(() => {
      socket.send(JSON.stringify({ type: 'ready' }));
      setTimeout(
        () =>
          socket.send(
            JSON.stringify({
              type: 'event',
              eventId: 'e1',
              eventType: 'studio.class.updated',
              aggregateType: 'class',
              aggregateId: 'class-dawn',
              aggregateVersion: 2,
              occurredAt: new Date().toISOString(),
              data: {},
            }),
          ),
        300,
      );
    });
  });
  await page.goto('/classes/class-dawn');
  await expect(page.getByTestId('updated-notice')).toBeVisible();
});
