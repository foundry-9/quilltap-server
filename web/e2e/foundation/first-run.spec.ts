/**
 * First run (5.0 port, row A8): on an instance with nothing set up, the app
 * asks for an encryption key, shows the recovery key, takes the operator's
 * name, sets up one provider, and opens the workspace.
 *
 * The third step is not the same screen on both UIs. React's is the six-step
 * provider wizard; the Angular app's is one page that covers one provider,
 * its address, a model and the save, by the owner's ruling, until lane L25
 * ports the wizard (spec 2 §9, A5). The fields and their names are the same,
 * so the spec fills them the same way; the wizard's own moves between its
 * steps are `notPortedYetStep`s.
 */

import { randomBytes } from 'node:crypto';

import { expect, notPortedYetStep, STAND_IN_MODELS, STAND_IN_PROVIDER, STAND_IN_PROVIDER_NAME, test } from '../support/harness';

test.use({ startAs: 'new' });

/** A made-up operator for this spec: the instance has none until the spec gives it one. */
const OPERATOR = 'Barnaby Quince';

test('first run sets a key, a profile and a provider, and opens the workspace', async ({ page, ui, instance, provider }) => {
  const passphrase = randomBytes(18).toString('base64url');
  const wizardStep = (name: string) =>
    notPortedYetStep(ui, 'L25', `the provider wizard's "${name}"`, () => page.getByRole('button', { name, exact: true }).click());

  await test.step('a new instance opens on the key page', async () => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Welcome to Quilltap' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Set Up without Passphrase' })).toBeEnabled();
  });

  await test.step('a passphrase that is not confirmed is refused', async () => {
    await page.getByLabel('Passphrase (optional)').fill(passphrase);
    await page.getByLabel('Confirm passphrase').fill(`${passphrase}-not`);
    await page.getByRole('button', { name: 'Set Up with Passphrase' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Passphrases do not match' })).toBeVisible();
  });

  await test.step('step 1: the recovery key is shown once, and must be acknowledged', async () => {
    await page.getByLabel('Confirm passphrase').fill(passphrase);
    await page.getByRole('button', { name: 'Set Up with Passphrase' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Save your recovery key' })).toBeVisible();
    await expect(page.getByText('Step 1 of 3')).toBeVisible();
    await expect(page.getByText('Save this recovery key now. It will not be shown again.')).toBeVisible();

    const onward = page.getByRole('button', { name: 'Continue to Quilltap' });
    await expect(onward).toBeDisabled();
    await page.getByRole('checkbox', { name: "I've saved it" }).check();
    await onward.click();
  });

  await test.step('step 2: the operator gives a name and a role', async () => {
    await expect(page).toHaveURL(/\/setup\/profile$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Set Up Your Profile' })).toBeVisible();
    await expect(page.getByText('Step 2 of 3')).toBeVisible();

    const onward = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(onward).toBeDisabled();
    await page.getByLabel('What should we call you?').fill(OPERATOR);

    const roles = page.getByRole('group', { name: 'How would you describe your role?' });
    await expect(roles.getByRole('button', { name: /^The Resident/ })).toHaveAttribute('aria-pressed', 'true');
    await roles.getByRole('button', { name: /^The Author/ }).click();
    await expect(roles.getByRole('button', { name: /^The Author/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(roles.getByRole('button', { name: /^The Resident/ })).toHaveAttribute('aria-pressed', 'false');
    await onward.click();
  });

  await test.step('step 3: one provider, its address, and a model', async () => {
    await expect(page).toHaveURL(/\/setup\/providers$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Choose Your Providers' })).toBeVisible();
    await expect(page.getByText('Step 3 of 3')).toBeVisible();

    const tile = page.getByRole('button', { name: new RegExp(`^${STAND_IN_PROVIDER_NAME}`) });
    await tile.click();
    await expect(tile).toHaveAttribute('aria-pressed', 'true');
    await wizardStep('Next');

    await expect(page.getByRole('heading', { name: 'Present Your Credentials' })).toBeVisible();
    await page.getByLabel('Base URL').fill(provider.baseUrl);
    await page.getByRole('button', { name: 'Validate', exact: true }).click();
    await expect(page.getByText('Connection validated successfully.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Re-validate' })).toBeVisible();
    await wizardStep('Next');

    await expect(page.getByRole('heading', { name: 'Primary Chat Model' })).toBeVisible();
    const model = page.getByRole('combobox', { name: `${STAND_IN_PROVIDER_NAME} chat model` });
    await expect(model.getByRole('option')).toHaveText(['Select or search a model', ...STAND_IN_MODELS]);
    await model.selectOption(STAND_IN_MODELS[0]);
    await wizardStep('Next');
    await wizardStep('Skip'); // embeddings
    await wizardStep('Skip'); // images

    await page.getByRole('button', { name: 'Save & Complete' }).click();
    await wizardStep('Continue to Quilltap');
  });

  await test.step('the workspace opens on Home', async () => {
    await expect(page).toHaveURL(/\/workspace\?open=home$/);
    await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('navigation', { name: 'Quick navigation' })).toBeVisible();
  });

  await test.step('the instance holds what first run set', async () => {
    const unlock = await instance.api<{ state: string; hasUserPassphrase: boolean }>('/api/v1/system/unlock');
    expect(unlock.json).toMatchObject({ state: 'resolved', hasUserPassphrase: true });

    const characters = await instance.api<{ characters: Array<{ name: string }> }>('/api/v1/characters?controlledBy=user');
    expect(characters.json?.characters.map((character) => character.name)).toEqual([OPERATOR]);

    const profiles = await instance.api<{ profiles: Array<Record<string, unknown>> }>('/api/v1/connection-profiles');
    expect(profiles.json?.profiles).toHaveLength(1);
    expect(profiles.json?.profiles[0]).toMatchObject({
      name: `${STAND_IN_PROVIDER_NAME} - ${STAND_IN_MODELS[0]}`,
      provider: STAND_IN_PROVIDER,
      baseUrl: provider.baseUrl,
      modelName: STAND_IN_MODELS[0],
      isDefault: true,
    });

    // The model list on screen came from the stand-in, not from a list the app carries.
    expect(provider.requests.some((request) => request.method === 'GET' && request.path === '/v1/models')).toBe(true);
  });
});
