/**
 * The Wardrobe's two import wizards (5.0 port, lane L13), against the
 * provider stand-in: pieces designed from a brief, and pieces read from a
 * photograph, reviewed and then made.
 */

import { expect, test } from '../support/harness';
import { WEARER, kept, openWardrobe, row, wearerId } from './support';

/** A one-pixel PNG, for a photograph. */
const PHOTOGRAPH = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('the brief wizard says what it may do, and what went wrong', async ({ page, instance }) => {
  await wearerId(instance);
  await openWardrobe(page, WEARER);
  await page.getByRole('button', { name: 'Import from instructions' }).click();
  const wizard = page.getByRole('dialog', { name: 'Import from Instructions' });
  await expect(wizard.getByText(`Will be hung in ${WEARER}`)).toBeVisible();
  await expect(wizard.getByRole('combobox', { name: 'Model' })).toContainText('stand-in-chat');
  // No search provider and no page-fetching on a new instance.
  await expect(wizard.getByRole('checkbox', { name: 'Consult the wider web' })).toBeDisabled();
  await expect(wizard.getByRole('status')).toContainText('the wider world is out of reach');
  await expect(wizard.getByRole('button', { name: 'Set Aurora to work' })).toBeDisabled();
  await wizard.getByRole('textbox', { name: 'What shall Aurora design?' }).fill('Two plain working garments');
  await expect(wizard.getByRole('button', { name: 'Set Aurora to work' })).toBeEnabled();
  // A stray click outside does not shut it.
  await page.mouse.click(5, 300);
  await expect(wizard).toBeVisible();
  await wizard.getByRole('button', { name: 'Cancel' }).click();
  await expect(wizard).toBeHidden();
});

test('the photograph wizard takes a picture and only a picture', async ({ page, instance }) => {
  await wearerId(instance);
  await openWardrobe(page, WEARER);
  await page.getByRole('button', { name: 'Import from image' }).click();
  const wizard = page.getByRole('dialog', { name: 'Import from Image' });
  await expect(wizard.getByRole('button', { name: 'Analyze Image' })).toBeDisabled();
  await expect(wizard.getByRole('combobox', { name: 'Reading the photograph' })).toBeVisible();

  const attach = async (file: { name: string; mimeType: string; buffer: Buffer }) => {
    const chooser = page.waitForEvent('filechooser');
    await wizard.getByRole('button', { name: 'Choose an image: drop one here or press to browse' }).press('Enter');
    await (await chooser).setFiles(file);
  };
  await attach({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a picture') });
  await expect(page.getByText('Unsupported file type. Use JPEG, PNG, WebP, or GIF.')).toBeVisible();
  await attach({ name: 'portrait.png', mimeType: 'image/png', buffer: PHOTOGRAPH });
  await expect(wizard.getByRole('img', { name: 'Selected reference image' })).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Analyze Image' })).toBeEnabled();
  await wizard.getByRole('button', { name: 'Remove image' }).click();
  await expect(wizard.getByRole('button', { name: 'Analyze Image' })).toBeDisabled();
});
