import { expect, test } from '@playwright/test';

import { expectNoAxeViolations } from './support/axe';
import { expectNoRawErrors } from './support/no-raw-errors';
import { parisTime, TEACHER_ID } from './support/catalog-mocks';
import { mondayOf, parisDate } from './support/schedule-links';
import { inBothThemes } from './support/themes';
import { asStudent, booking } from './support/student-mocks';

// US3: a student books, pays, and manages bookings with confidence (T069, quickstart
// walkthrough 3). Everything runs on route mocks with a signed-in student, so the outcomes are
// deterministic: one class more than 24 hours away, one less than 24 hours away.

inBothThemes('booking', () => {
  test('the summary lists class, price, payment choices and the policy (AS1)', async ({ page }) => {
    await asStudent(page, {
      passes: [
        {
          id: 'pass-1',
          remainingSessions: 3,
          status: 'active',
          expiresAt: parisTime(60, 12).toISOString(),
        },
      ],
    });
    await page.goto('/book/class-later');
    await expect(page.getByRole('heading', { name: 'Réserver', level: 1 })).toBeVisible();
    await expect(page.getByText('Hatha du samedi')).toBeVisible();
    await expect(page.getByText(/15,00\s€/).first()).toBeVisible();
    await expect(page.getByText('Paiement en ligne')).toBeVisible();
    await expect(page.getByText('Ma carte (3 séances restantes)')).toBeVisible();
    await expect(page.getByText('Bon de réduction')).toBeVisible();
    await expect(page.getByText(/Annulation gratuite jusqu’à 24 heures/)).toBeVisible();
    await expectNoAxeViolations(page);

    await page.getByRole('radio', { name: 'Bon de réduction' }).click();
    await page.getByLabel('Code du bon').fill('PRINTEMPS');
    await page.getByRole('button', { name: 'Vérifier' }).click();
    await expect(page.getByText(/Bon accepté : total 12,00\s€/)).toBeVisible();
  });

  test('cancelling more than 24 h ahead states the refund before confirming (AS4)', async ({
    page,
  }) => {
    const state = await asStudent(page, { bookings: [booking('b-later', 'class-later')] });
    await page.goto('/bookings/b-later');
    await page.getByRole('button', { name: 'Annuler la réservation' }).click();
    await expect(
      page.getByText(/Plus de 24 heures avant le cours : vous serez remboursé·e/),
    ).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByRole('button', { name: 'Confirmer l’annulation' }).click();
    await expect.poll(() => state.cancelled).toEqual(['b-later']);
    await expect(
      page.getByText('Un remboursement sur votre moyen de paiement d’origine a été demandé.'),
    ).toBeVisible();
  });
});

test('cancelling within 24 h states that no refund applies (AS4)', async ({ page }) => {
  await asStudent(page, { bookings: [booking('b-soon', 'class-soon')] });
  await page.goto('/bookings/b-soon');
  await page.getByRole('button', { name: 'Annuler la réservation' }).click();
  await expect(
    page.getByText(/Moins de 24 heures avant le cours : aucun remboursement/),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Garder ma réservation' }).click();
  await expect(page.getByRole('button', { name: 'Annuler la réservation' })).toBeVisible();
});

test('a pending reservation counts down and then says it expired (AS2, FR-018)', async ({
  page,
}) => {
  await page.clock.install();
  await asStudent(page, {
    bookings: [
      booking('b-pending', 'class-later', {
        status: 'pending_payment',
        paymentStatus: 'pending',
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      }),
    ],
  });
  await page.goto('/bookings/b-pending');
  await expect(page.getByText('En attente de paiement')).toBeVisible();
  await expect(page.getByText(/Temps restant :/)).toBeVisible();
  await page.clock.runFor(6 * 60_000);
  await expect(
    page.getByText('Votre réservation a expiré et la place a été libérée.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Réserver à nouveau' })).toBeVisible();
});

test('the payment return page waits, then confirms without reload, never early (AS3)', async ({
  page,
}) => {
  const pending = booking('b-pay', 'class-later', {
    status: 'pending_payment',
    paymentStatus: 'pending',
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  await asStudent(page, { bookings: [pending] });
  await page.goto('/book/class-later/return?bookingId=b-pay');
  await expect(page.getByText(/Nous attendons la confirmation de votre paiement/)).toBeVisible();
  await expect(page.getByText('Votre réservation est confirmée')).toHaveCount(0);
  Object.assign(pending, { status: 'confirmed', paymentStatus: 'confirmed', expiresAt: null });
  await expect(page.getByText('Votre réservation est confirmée')).toBeVisible({ timeout: 10_000 });
});

test('after 30 s the return page hands over to My bookings, which updates live (FR-019)', async ({
  page,
}) => {
  await page.clock.install();
  const pending = booking('b-slow', 'class-later', {
    status: 'pending_payment',
    paymentStatus: 'pending',
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  const state = await asStudent(page, { bookings: [pending] });
  await page.goto('/book/class-later/return?bookingId=b-slow');
  await expect(page.getByText(/Nous attendons la confirmation/)).toBeVisible();
  await page.clock.runFor(31_000);
  await expect(
    page.getByText(/Votre paiement est toujours en cours de confirmation/),
  ).toBeVisible();
  await expect(page.getByText('Votre réservation est confirmée')).toHaveCount(0);

  // The return page's socket closes on navigation; wait for My bookings' own connection.
  state.push = null;
  await page.getByRole('button', { name: 'Mes réservations' }).click();
  await expect(page).toHaveURL(/\/bookings$/);
  await expect(page.getByText('En attente de paiement')).toBeVisible();
  Object.assign(pending, { status: 'confirmed', paymentStatus: 'confirmed', expiresAt: null });
  await expect.poll(() => state.push !== null).toBe(true);
  state.push!({
    type: 'event',
    eventId: 'e-confirmed',
    eventType: 'studio.booking.confirmed',
    aggregateType: 'booking',
    aggregateId: 'b-slow',
    aggregateVersion: 2,
    occurredAt: new Date().toISOString(),
    data: {},
  });
  await expect(page.getByText('Confirmée')).toBeVisible();
});

test('an offered waitlist place is announced with its time left (AS5)', async ({ page }) => {
  await asStudent(page, {
    waitlist: [
      {
        id: 'w-1',
        classId: 'class-full',
        status: 'offered',
        queuePosition: null,
        offeredBookingId: 'b-offer',
        offerExpiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
        createdAt: new Date().toISOString(),
      },
    ],
  });
  await page.goto('/bookings');
  const notice = page.getByRole('alert').filter({ hasText: 'Une place s’est libérée pour vous' });
  await expect(notice).toBeVisible();
  await expect(notice.getByText(/Temps restant :/)).toBeVisible();
  await expect(notice.getByRole('button', { name: 'Voir l’offre' })).toBeVisible();
});

test('"Add to calendar" downloads the booking’s calendar entry (AS6)', async ({ page }) => {
  const state = await asStudent(page, { bookings: [booking('b-cal', 'class-later')] });
  await page.goto('/bookings/b-cal');
  await page.getByRole('button', { name: 'Ajouter à mon agenda' }).click();
  await expect.poll(() => state.calendarRequests).toEqual(['b-cal']);
});

test('the personal menu lists the FR-016 entries next to the preference controls', async ({
  page,
}) => {
  await asStudent(page);
  await page.goto('/bookings');
  // Below 1024 px the header actions sit behind the menu button (FR-024's public counterpart).
  await expect(page.getByRole('heading', { name: 'Mes réservations', level: 1 })).toBeVisible();
  const openMenu = page.getByRole('button', { name: 'Ouvrir le menu' });
  if (await openMenu.isVisible()) await openMenu.click();
  await expect(page.getByRole('button', { name: 'Apparence' })).toBeVisible();
  await expect(
    page
      .getByRole('radiogroup', { name: 'Langue' })
      .or(page.getByRole('group', { name: 'Langue' })),
  ).toBeVisible();
  await page.getByRole('button', { name: /Mon espace/ }).click();
  const items = page.getByRole('menuitem');
  await expect(items).toHaveText([
    'Mes réservations',
    'Ma liste d’attente',
    'Acheter une carte',
    'Préférences de notification',
    'Mon profil',
    'Mon compte',
    'Se déconnecter',
  ]);
});

test('My passes shows sessions left, status, and offers in the interface language (FR-046)', async ({
  page,
}) => {
  await asStudent(page, {
    passes: [
      {
        id: 'pass-1',
        remainingSessions: 3,
        status: 'active',
        expiresAt: parisTime(60, 12).toISOString(),
      },
    ],
    offers: [
      {
        id: 'offer-10',
        name: 'Carte 10 cours',
        sessionCount: 10,
        validityDays: 180,
        priceMinor: 12000,
        currency: 'EUR',
        status: 'published',
      },
    ],
  });
  await page.goto('/passes');
  await expect(page.getByRole('heading', { name: 'Acheter une carte', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mes cartes', level: 2 })).toBeVisible();
  await expect(page.getByText('3 séances restantes')).toBeVisible();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  await expect(page.getByText(/10 cours · valable 180 jours · 120,00\s€/)).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByRole('button', { name: 'Voir le détail' }).click();
  await expect(page).toHaveURL(/\/passes\/pass-1$/);
  await page.getByRole('button', { name: 'Rembourser la carte non utilisée' }).click();
  await expect(
    page.getByText(/Le prix total revient sur votre moyen de paiement d’origine/),
  ).toBeVisible();
});

test('My passes shows a friendly error with Retry when the service fails (SC-008)', async ({
  page,
}) => {
  const state = await asStudent(page, { passesStatus: 503 });
  await page.goto('/passes');
  await expect(
    page.getByText('Une erreur est survenue. Vérifiez votre connexion puis réessayez.'),
  ).toBeVisible();
  await expectNoRawErrors(page);
  state.passesStatus = undefined;
  await page.getByRole('button', { name: 'Réessayer' }).click();
  await expect(page.getByText('Vous n’avez pas encore de carte.')).toBeVisible();
});

test('notification preferences save each switch on its own (FR-016)', async ({ page }) => {
  const state = await asStudent(page);
  await page.goto('/account/notifications');
  await expect(
    page.getByRole('heading', { name: 'Préférences de notification', level: 1 }),
  ).toBeVisible();
  // A student never sees the professor-only category.
  await expect(page.getByText('Mes cours (en tant que professeur)')).toHaveCount(0);
  const bookingsEmail = page.getByRole('switch', { name: 'Mes réservations : E-mail' });
  await expect(bookingsEmail).toBeChecked();
  await bookingsEmail.click();
  await expect(bookingsEmail).not.toBeChecked();
  expect(state.savedPreferences).toEqual([
    { preferences: [{ category: 'bookings', channel: 'email', enabled: false }] },
  ]);
  await expectNoAxeViolations(page);
});

// Feature 010 (US3, T029): booking from a pop-up over the schedule. Runs on the five projects,
// so phones get the bottom sheet and desktops the centred dialog. Route mocks keep every
// outcome deterministic; `LATER` is the studio-local class five days ahead.
const LATER_DAY = parisDate(5);
const SCHEDULE = `/schedule?week=${mondayOf(LATER_DAY)}&day=${LATER_DAY}`;
const ROW = 'class-row-book-class-later';
const ONE_PASS = [
  {
    id: 'pass-1',
    remainingSessions: 3,
    status: 'active',
    expiresAt: parisTime(60, 12).toISOString(),
  },
];

test.describe('booking pop-up on the schedule (US3)', () => {
  test('signed out: Book leads to sign-in and back to the same view with the pop-up open (FR-034)', async ({
    page,
  }) => {
    const state = await asStudent(page, { signedOut: true });
    await page.goto(`${SCHEDULE}&teacher=${TEACHER_ID}`);
    await page.getByTestId(ROW).click();
    await expect(page).toHaveURL(/\/sign-in\?returnTo=/);
    const returnTo = new URL(page.url()).searchParams.get('returnTo') ?? '';
    const back = new URL(returnTo, 'http://iris.test');
    expect(back.pathname).toBe('/schedule');
    expect(back.searchParams.get('week')).toBe(mondayOf(LATER_DAY));
    expect(back.searchParams.get('day')).toBe(LATER_DAY);
    expect(back.searchParams.get('teacher')).toBe(TEACHER_ID);
    expect(back.searchParams.get('book')).toBe('class-later');

    // Signing in itself is covered elsewhere: the session now exists, so open the return address.
    state.signedOut = false;
    await page.goto(returnTo);
    await expect(page.getByTestId('booking-dialog')).toBeVisible();
    await expect(
      page.getByTestId('booking-dialog').getByRole('heading', { name: 'Hatha du samedi' }),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`teacher=${TEACHER_ID}`));
  });

  test('a pass booking shows the confirmation; Done returns focus and the spots drop by one', async ({
    page,
  }) => {
    const state = await asStudent(page, { passes: ONE_PASS });
    await page.goto(SCHEDULE);
    const availability = page.getByTestId('class-row-availability-class-later');
    await expect(availability).toHaveText(/12 places restantes/);
    await page.getByTestId(ROW).click();
    const dialog = page.getByTestId('booking-dialog');
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/book=class-later/);
    await expect(
      dialog.getByRole('radio', { name: 'Ma carte (3 séances restantes)' }),
    ).toBeChecked();
    await dialog.getByRole('button', { name: 'Confirmer la réservation' }).click();

    const confirmation = dialog.getByTestId('booking-confirmation');
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByText('Réservation confirmée')).toBeVisible();
    await expect(confirmation.getByText('Hatha du samedi')).toBeVisible();
    await expect(confirmation.getByText(/Maya Chen/)).toBeVisible();
    await expect(confirmation.getByText('Salle Lumière')).toBeVisible();
    await expect(confirmation.getByText(/2 séances restantes sur votre carte/)).toBeVisible();
    expect(state.bookingRequests).toEqual(['class-later']);
    await expect(page).toHaveURL(/\/schedule/);

    await confirmation.getByRole('button', { name: 'Terminé' }).click();
    await expect(page.getByTestId('booking-dialog')).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]book=[^&]/);
    await expect(page.getByTestId(ROW)).toBeFocused();
    await expect(availability).toHaveText(/11 places restantes/);
  });

  test('a required voucher blocks confirmation until it is accepted (FR-030)', async ({ page }) => {
    const state = await asStudent(page, { voucherAccepted: false });
    await page.goto(SCHEDULE);
    await page.getByTestId(ROW).click();
    const dialog = page.getByTestId('booking-dialog');
    const confirm = dialog.getByRole('button', { name: 'Confirmer la réservation' });
    await expect(confirm).toBeEnabled();
    await dialog.getByRole('radio', { name: 'Bon de réduction' }).click();
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Code du bon').fill('PRINTEMPS');
    await dialog.getByRole('button', { name: 'Vérifier' }).click();
    await expect(dialog.getByText('Ce bon ne peut pas être utilisé pour ce cours.')).toBeVisible();
    await expect(confirm).toBeDisabled();

    state.voucherAccepted = true;
    await dialog.getByRole('button', { name: 'Vérifier' }).click();
    await expect(dialog.getByText(/Bon accepté : total 12,00\s€/)).toBeVisible();
    await expect(confirm).toBeEnabled();
  });

  test('online payment hands over to the provider; the return reopens the pop-up and confirms (FR-032)', async ({
    page,
  }) => {
    const state = await asStudent(page);
    // The provider is another site: answer it with a blank page whether it opens here or in a tab.
    await page
      .context()
      .route('https://pay.iris.test/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Provider</title>' }),
      );
    await page.goto(SCHEDULE);
    await page.getByTestId(ROW).click();
    await page
      .getByTestId('booking-dialog')
      .getByRole('button', { name: 'Confirmer la réservation' })
      .click();
    await expect.poll(() => state.checkouts.length).toBe(1);
    // The app now leaves for the provider; let that navigation finish before opening the return.
    await page.waitForURL(/pay\.iris\.test/);

    // The address the provider sends the student back to is the schedule with the pop-up.
    const back = new URL(state.checkouts[0].returnUrl);
    expect(back.pathname).toBe('/schedule');
    expect(back.searchParams.get('week')).toBe(mondayOf(LATER_DAY));
    expect(back.searchParams.get('day')).toBe(LATER_DAY);
    expect(back.searchParams.get('book')).toBe('class-later');
    expect(back.searchParams.get('booking')).toBe(state.checkouts[0].purchaseReference);

    await page.goto(`${back.pathname}${back.search}`);
    const dialog = page.getByTestId('booking-dialog');
    await expect(
      dialog.getByText(/Nous attendons la confirmation de votre paiement/),
    ).toBeVisible();
    await expect(dialog.getByTestId('booking-confirmation')).toHaveCount(0);

    const pending = state.bookings.find((b) => b.id === state.checkouts[0].purchaseReference)!;
    Object.assign(pending, { status: 'confirmed', paymentStatus: 'confirmed', expiresAt: null });
    await expect(dialog.getByTestId('booking-confirmation')).toBeVisible({ timeout: 10_000 });
  });

  test('Escape and a press outside close the pop-up before confirming', async ({ page }) => {
    const state = await asStudent(page, { passes: ONE_PASS });
    await page.goto(SCHEDULE);
    const dialog = page.getByTestId('booking-dialog');

    await page.getByTestId(ROW).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]book=[^&]/);
    await expect(page.getByTestId(ROW)).toBeFocused();

    await page.getByTestId(ROW).click();
    await expect(dialog).toBeVisible();
    // The top-left corner is the dim backdrop on both the centred dialog and the phone sheet.
    await page.mouse.click(2, 2);
    await expect(dialog).toHaveCount(0);
    await expect(page).not.toHaveURL(/[?&]book=[^&]/);

    await page.getByTestId(ROW).click();
    await dialog.getByRole('button', { name: 'Annuler', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(state.bookingRequests).toEqual([]);
  });

  test('keyboard focus stays inside the pop-up while it is open (FR-036)', async ({ page }) => {
    await asStudent(page, { passes: ONE_PASS });
    await page.goto(SCHEDULE);
    await page.getByTestId(ROW).click();
    const dialog = page.getByTestId('booking-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('role', 'dialog');
    for (let step = 0; step < 14; step++) {
      await page.keyboard.press('Tab');
      expect(
        await page.evaluate(
          () =>
            document
              .querySelector('[data-testid="booking-dialog"]')
              ?.contains(document.activeElement) ?? false,
        ),
      ).toBe(true);
    }
  });

  test('the /book/[classId] page still books and shows the confirmation', async ({ page }) => {
    const state = await asStudent(page, { passes: ONE_PASS });
    await page.goto('/book/class-later');
    await page.getByRole('button', { name: 'Confirmer la réservation' }).click();
    await expect(page.getByTestId('booking-confirmation')).toBeVisible();
    await expect(page).toHaveURL(/\/book\/class-later/);
    expect(state.bookingRequests).toEqual(['class-later']);
  });
});
