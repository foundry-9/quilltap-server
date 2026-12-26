/**
 * Unlock (5.0 port, row A8): an instance whose key is under a passphrase asks
 * for it on the next page load, refuses a wrong one in the server's own
 * words, and opens the workspace on the right one.
 */

import { expect, test } from '../support/harness';

test.beforeEach(async ({ instance }) => {
  await instance.lock();
});

test('a locked instance asks for its passphrase and opens on the right one', async ({ page, instance }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/unlock$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Quilltap Awaits Your Credentials' })).toBeVisible();

  const passphrase = page.getByLabel('Passphrase');
  const unlock = page.getByRole('button', { name: 'Unlock' });

  await test.step('an empty passphrase is refused on the page', async () => {
    await unlock.click();
    await expect(page.getByRole('alert').filter({ hasText: 'A passphrase is required to unlock.' })).toBeVisible();
  });

  await test.step('a wrong passphrase is refused by the server', async () => {
    await passphrase.fill(`${instance.passphrase}-not`);
    await unlock.click();
    const refusal = page.getByRole('alert').filter({ hasText: 'Incorrect passphrase' });
    await expect(refusal).toBeVisible();
    await expect(passphrase).toHaveAttribute('aria-invalid', 'true');
    await expect(passphrase).toHaveAccessibleDescription('Incorrect passphrase');
    expect(await instance.isLocked()).toBe(true);
  });

  await test.step('the right passphrase opens the workspace', async () => {
    await passphrase.fill(instance.passphrase);
    await passphrase.press('Enter');
    await expect(page).toHaveURL(/\/workspace\?open=home$/);
    await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true');
    expect(await instance.isLocked()).toBe(false);
  });
});

test('an address asked for while locked goes to the unlock page', async ({ page }) => {
  await page.goto('/workspace?open=settings');
  await expect(page).toHaveURL(/\/unlock$/);
  await expect(page.getByLabel('Passphrase')).toBeVisible();
});

test('three wrong passphrases close the form, until the instance is unlocked elsewhere', async ({ page, instance }) => {
  await page.goto('/unlock');
  const passphrase = page.getByLabel('Passphrase');
  const unlock = page.getByRole('button', { name: 'Unlock' });

  for (const attempt of [1, 2, 3]) {
    await passphrase.fill(`${instance.passphrase}-wrong-${attempt}`);
    await unlock.click();
    // Wait for this attempt's answer before the next: the third one's is a sentence of its own.
    await expect(page.getByRole('alert').filter({ hasText: attempt < 3 ? 'Incorrect passphrase' : 'Three attempts exhausted.' })).toBeVisible();
    if (attempt < 3) await expect(unlock).toBeEnabled();
  }

  await expect(passphrase).toBeDisabled();
  await expect(unlock).toBeDisabled();

  await instance.unlock();
  await expect(page).toHaveURL(/\/workspace\?open=home$/);
  await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true');
});
