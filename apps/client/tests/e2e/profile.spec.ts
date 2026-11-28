import { expect, signInAs, test } from './fixtures/sign-in-as';
import { expectNoAxeViolations } from './support/axe';
import { expectMinTargetSize } from './support/target-size';

// Feature 011 (T045, FR-006, SC-008): My profile on the deployed stack, with a test-signed-in
// student (no recent-MFA prompt). Email change is not tested: it is unavailable without the
// Keycloak admin client. Each run writes a unique phone number, so reruns never depend on old values.
// The tests share student1's profile version, so they run serially: a save from a parallel worker
// would turn the conflict test's first save into a 412.
test.describe.configure({ mode: 'serial' });

const PROFILE = '/account/profile';
const PHONE = /^(Phone|Téléphone)$/;
const SAVE = /^(Save|Enregistrer)$/;
/** A valid phone number, unique per run and per call. */
const digits = (n: number) => `+3367${String(Date.now()).slice(-6)}${n}`;
const SAVED = /Profile saved|Profil enregistré/;

test.describe('My profile', () => {
  test('saves the profile and keeps the values after a reload', async ({ page }) => {
    await signInAs(page, 'student1');
    await page.goto(PROFILE);
    const phone = digits(1);
    await page.getByLabel(PHONE).fill(phone);
    await page.getByRole('button', { name: SAVE }).click();
    await expect(page.getByText(SAVED).first()).toBeVisible();
    await page.reload();
    await expect(page.getByLabel(PHONE)).toHaveValue(phone);
  });

  test('shows the conflict dialog when another page saved first', async ({ page }) => {
    await signInAs(page, 'student1');
    await page.goto(PROFILE);
    const other = await page.context().newPage();
    await other.goto(PROFILE);
    await expect(other.getByLabel(PHONE)).toBeVisible();
    await expect(page.getByLabel(PHONE)).toBeVisible();

    await page.getByLabel(PHONE).fill(digits(2));
    await page.getByRole('button', { name: SAVE }).click();
    await expect(page.getByText(SAVED).first()).toBeVisible();

    await other.getByLabel(PHONE).fill(digits(3));
    await other.getByRole('button', { name: SAVE }).click();
    const dialog = other.getByTestId('profile-conflict');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('listitem')).toHaveText([/^(Phone|Téléphone)$/]);
  });

  test('has no axe violations and meets the target sizes', async ({ page }) => {
    await signInAs(page, 'student1');
    await page.goto(PROFILE);
    await expect(page.getByLabel(PHONE)).toBeVisible();
    await expectNoAxeViolations(page);
    await expectMinTargetSize(page.getByRole('button'));
  });
});
