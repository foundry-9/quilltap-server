/**
 * The Profile tab (5.0 port, lane L32): the operator's name and email are
 * edited, saved and kept, their picture is chosen and cleared, and the account and the data directory are shown.
 */

import type { Page } from '@playwright/test';
import sharp from 'sharp';

import { expect, OPERATOR_NAME, test, type Instance } from '../support/harness';

const nameField = (page: Page) => page.getByRole('textbox', { name: 'Display Name' });
const emailField = (page: Page) => page.getByRole('textbox', { name: 'Email Address' });
const save = (page: Page) => page.getByRole('button', { name: 'Save Changes' });

interface Profile {
  id: string;
  name: string | null;
  email: string | null;
  image?: string | null;
}

async function stored(instance: Instance): Promise<Profile> {
  const { json } = await instance.api<{ profile: Profile }>('/api/v1/user/profile');
  return json!.profile;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/workspace?open=profile');
  await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy path' })).toBeVisible();
});

test('the profile is edited, saved and kept', async ({ page, instance }) => {
  const before = await stored(instance);
  await expect(nameField(page)).toHaveValue(OPERATOR_NAME);
  await expect(save(page)).toBeDisabled();

  await nameField(page).fill('  Peregrine Vance  ');
  await emailField(page).fill('peregrine@example.com');
  await save(page).click();
  await expect(page.getByText('Profile updated successfully')).toBeVisible();
  // Shown at once, from what the save answered.
  await expect(page.getByRole('paragraph').filter({ hasText: /^Peregrine Vance$/ })).toBeVisible();
  await expect(page.getByRole('paragraph').filter({ hasText: /^peregrine@example\.com$/ })).toBeVisible();
  expect(await stored(instance)).toMatchObject({ name: 'Peregrine Vance', email: 'peregrine@example.com' });

  await test.step('an empty email is cleared', async () => {
    await page.reload();
    await expect(nameField(page)).toHaveValue('Peregrine Vance');
    await emailField(page).fill('');
    await save(page).click();
    await expect(page.getByText('No email set')).toBeVisible();
    await expect(save(page)).toBeDisabled();
    // A field with nothing in it is left out of the answer.
    expect((await stored(instance)).email ?? null).toBeNull();
  });

  await instance.api('/api/v1/user/profile', { method: 'PUT', body: { name: before.name, email: before.email } });
});

test('a refused address is said, and what was typed stays', async ({ page, instance }) => {
  const before = await stored(instance);
  await emailField(page).fill('nowhere at all');
  await save(page).click();
  // The server's own sentence, in a toast.
  await expect(page.getByRole('alert').filter({ hasText: /email/i })).toBeVisible();
  await expect(emailField(page)).toHaveValue('nowhere at all');
  await expect(save(page)).toBeEnabled();
  expect((await stored(instance)).email).toBe(before.email);
});

test('a picture is brought in, chosen, shown and cleared', async ({ page, instance }) => {
  // Two buttons have the name: the pencil on the picture and the words beside it.
  const change = page.getByRole('button', { name: 'Change avatar', exact: true });
  const picker = page.getByRole('dialog').filter({ hasText: 'Choose a picture to use as the avatar.' });
  const portrait = page.getByRole('img', { name: OPERATOR_NAME, exact: true });
  await expect(change).toHaveCount(2);
  await expect(portrait).toHaveCount(0);

  await test.step('bring one in', async () => {
    await change.last().click();
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('button', { name: 'Clear Avatar' })).toHaveCount(0);
    await picker.getByRole('button', { name: 'Import Image' }).click();
    const buffer = await sharp({ create: { width: 320, height: 240, channels: 3, background: '#3b6e8f' } }).png().toBuffer();
    await page.getByLabel('Select Image File').setInputFiles({ name: 'harbour.png', mimeType: 'image/png', buffer });
    await page.getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(page.getByText('Filed in My Photos. Choose it to make it the avatar.')).toBeVisible();
    // Filing it is not choosing it.
    expect((await stored(instance)).image ?? null).toBeNull();
  });

  await test.step('choose it', async () => {
    await picker.getByRole('button', { name: /^Open .*\.webp$/ }).click();
    await expect(page.getByText('Avatar updated successfully')).toBeVisible();
    await expect(picker).toBeHidden();
    // Shown, and really a picture: its bytes arrived.
    await expect.poll(() => portrait.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    expect((await stored(instance)).image).toMatch(/^\/api\/v1\/files\//);
  });

  await test.step('clear it', async () => {
    await change.first().click();
    await picker.getByRole('button', { name: 'Clear Avatar' }).click();
    await expect(portrait).toHaveCount(0);
    await expect(picker).toBeHidden();
    await expect.poll(async () => (await stored(instance)).image ?? null).toBeNull();
  });
});

test('the account and the data directory are shown', async ({ page, instance }) => {
  await expect(page.getByRole('term')).toHaveText(['User ID', 'Username', 'Account Created', 'Last Updated']);
  await expect(page.getByRole('definition').first()).toHaveText((await stored(instance)).id);
  await expect(page.getByRole('button', { name: 'Copy User ID' })).toBeVisible();
  await expect(page.getByRole('code').filter({ hasText: instance.dataDir })).toBeVisible();
  // Not pressed: it opens a window on the machine running the spec.
  await expect(page.getByRole('button', { name: 'Open in File Browser' })).toBeEnabled();
});

test('the cards stand apart', async ({ page }) => {
  const cards = page.locator('.qt-card');
  await expect(cards).toHaveCount(3);
  const gaps = async () => {
    const boxes = await cards.evaluateAll((all) => all.map((card) => card.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom })));
    return boxes.slice(1).map((box, i) => Math.round(box.top - boxes[i].bottom));
  };
  await expect.poll(gaps).toEqual([24, 24]);
});
