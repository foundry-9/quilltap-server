/**
 * "Generate with AI" (5.0 port, lane L30): the image upload dialog opens the
 * quick Generate Image dialog, and what is painted there is filed for the
 * person who asked. The upload dialog is reached the way people reach it, from
 * an avatar picker: here the Profile page's.
 */

import { expect, notPortedYet, test } from '../support/harness';
import { furnish } from './studio';

test.describe('from the Profile page', () => {
  notPortedYet('L32', 'the Profile page, whose avatar picker opens the image upload dialog');

  test('a portrait is generated from the image upload dialog, and filed', async ({ page, instance, provider }) => {
    await furnish(instance);
    await page.goto('/workspace?open=profile');
    await page.getByRole('button', { name: 'Change avatar' }).first().click();
    await page.getByRole('dialog', { name: 'Select Avatar' }).getByRole('button', { name: 'Import Image' }).click();
    const upload = page.getByRole('dialog', { name: 'Import Image' });
    await upload.getByRole('button', { name: 'Generate with AI' }).click();

    const quick = page.getByRole('dialog', { name: 'Generate Image' });
    await expect(quick.getByText('Portrait — taller than wide, as befits a likeness')).toBeVisible();
    await expect(upload).toBeHidden();
    await test.step('Cancel goes back to the upload dialog', async () => {
      await quick.getByRole('button', { name: 'Cancel' }).click();
      await expect(quick).toBeHidden();
      await upload.getByRole('button', { name: 'Generate with AI' }).click();
    });

    await quick.getByRole('combobox', { name: 'Quality' }).selectOption('high');
    await quick.getByRole('textbox', { name: 'Prompt' }).fill('A likeness in oils');
    await quick.getByRole('button', { name: 'Generate', exact: true }).click();
    await expect(quick.getByRole('img', { name: 'Generated' })).toBeVisible();
    expect(provider.imageRequests).toMatchObject([
      { model: 'gpt-image-1', prompt: 'A likeness in oils', quality: 'high', size: '1024x1536' },
    ]);

    await quick.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText('Filed in My Photos. Choose it to make it the avatar.')).toBeVisible();
    await expect(quick).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Select Avatar' })).toBeVisible();
  });
});
