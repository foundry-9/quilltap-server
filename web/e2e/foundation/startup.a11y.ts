/**
 * axe over start-up's pages (5.0 port, row A8): the key page, the recovery
 * key, the profile step, the provider step in its states, and the unlock
 * page at rest and with a refusal showing. These are the pages
 * `first-run.spec.ts` and `unlock.spec.ts` visit.
 */

import { randomBytes } from 'node:crypto';

import { audit, type KnownFinding } from '../support/axe';
import { expect, notPortedYetStep, STAND_IN_MODELS, STAND_IN_PROVIDER_NAME, test } from '../support/harness';

/** Nothing known: every page here passes on both UIs. */
const KNOWN: readonly KnownFinding[] = [];

test.describe('first run', () => {
  test.use({ startAs: 'new' });

  test('every step of first run passes axe', async ({ page, ui, provider }) => {
    const passphrase = randomBytes(18).toString('base64url');
    const wizardStep = (name: string) =>
      notPortedYetStep(ui, 'L25', `the provider wizard's "${name}"`, () => page.getByRole('button', { name, exact: true }).click());

    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Welcome to Quilltap' })).toBeVisible();
    await audit(page, ui, 'the key page at rest', KNOWN);

    await page.getByLabel('Passphrase (optional)').fill(passphrase);
    await page.getByLabel('Confirm passphrase').fill(`${passphrase}-not`);
    await page.getByRole('button', { name: 'Set Up with Passphrase' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Passphrases do not match' })).toBeVisible();
    await audit(page, ui, 'the key page with a refusal', KNOWN);

    await page.getByLabel('Confirm passphrase').fill(passphrase);
    await page.getByRole('button', { name: 'Set Up with Passphrase' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Save your recovery key' })).toBeVisible();
    await audit(page, ui, 'the recovery key', KNOWN);

    await page.getByRole('button', { name: 'Details' }).click();
    await page.getByRole('checkbox', { name: "I've saved it" }).check();
    await expect(page.getByRole('button', { name: 'Continue to Quilltap' })).toBeEnabled();
    await audit(page, ui, 'the recovery key, details open and acknowledged', KNOWN);

    await page.getByRole('button', { name: 'Continue to Quilltap' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Set Up Your Profile' })).toBeVisible();
    await audit(page, ui, 'the profile step at rest', KNOWN);

    await page.getByLabel('What should we call you?').fill('Barnaby Quince');
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    await audit(page, ui, 'the profile step filled in', KNOWN);

    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const tile = page.getByRole('button', { name: new RegExp(`^${STAND_IN_PROVIDER_NAME}`) });
    await expect(tile).toBeVisible();
    await audit(page, ui, 'the provider step at rest', KNOWN);

    await tile.click();
    await wizardStep('Next');
    await expect(page.getByLabel('Base URL')).toBeVisible();
    await audit(page, ui, 'the provider step asking for an address', KNOWN);

    await page.getByLabel('Base URL').fill(provider.baseUrl);
    await page.getByRole('button', { name: 'Validate', exact: true }).click();
    await expect(page.getByText('Connection validated successfully.')).toBeVisible();
    await wizardStep('Next');
    const model = page.getByRole('combobox', { name: `${STAND_IN_PROVIDER_NAME} chat model` });
    await model.selectOption(STAND_IN_MODELS[0]);
    await audit(page, ui, 'the provider step with a model chosen', KNOWN);
  });
});

test.describe('unlock', () => {
  test.beforeEach(async ({ instance }) => {
    await instance.lock();
  });

  test('the unlock page passes axe at rest and with a refusal', async ({ page, ui, instance }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Quilltap Awaits Your Credentials' })).toBeVisible();
    await audit(page, ui, 'the unlock page at rest', KNOWN);

    await page.getByLabel('Passphrase').fill(`${instance.passphrase}-not`);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Incorrect passphrase' })).toBeVisible();
    await audit(page, ui, 'the unlock page with a refusal', KNOWN);
  });
});
