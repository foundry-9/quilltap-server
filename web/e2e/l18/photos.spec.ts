/**
 * The Photos tab, the picture viewer and choosing an avatar (5.0 port, lane
 * L18). A character's album is the Library over their vault's `photos/`
 * folder: its pictures open full-screen, page by the arrow keys, and become
 * the character's avatar; deleting the avatar lists what it is used for first.
 */

import type { Page } from '@playwright/test';

import { expect, notPortedYet, test } from '../support/harness';
import type { Instance } from '../support/instance';
import { characterWithAlbum, character, chooseAction, filesIn, openAlbum, picture, pictureViewer, uploadHere } from './library';

const exactly = (name: string) => ({ name, exact: true }) as const;

const avatarOf = async (instance: Instance, id: string) =>
  (await instance.api<{ character: { defaultImageId?: string | null } }>(`/api/v1/characters/${id}`)).json!.character.defaultImageId ?? null;

const questionSaying = (page: Page, text: string) => page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText: text });

test('a character’s album takes uploads', async ({ page, instance }) => {
  const { storeId } = await character(instance, 'Bertram Fell');
  await openAlbum(page, 'Bertram Fell');
  await uploadHere(page).setInputFiles([await picture('dawn.png', '#c2703d'), await picture('dusk.png', '#2b3a67')]);
  await expect(page.getByText('2 files filed')).toBeVisible();
  await expect(page.getByRole('button', exactly('Open dawn.webp'))).toBeVisible();
  expect((await filesIn(instance, storeId)).filter((path) => path.startsWith('photos/'))).toEqual(['photos/dawn.webp', 'photos/dusk.webp']);
});

test('a picture opens full-screen, and the keyboard pages and closes it', async ({ page, instance }) => {
  await characterWithAlbum(instance, 'Ada Quill');
  await openAlbum(page, 'Ada Quill');
  const dawn = pictureViewer(page, 'dawn.webp');
  const dusk = pictureViewer(page, 'dusk.webp');
  await page.getByRole('button', exactly('Open dawn.webp')).click();
  await expect(dawn.getByRole('img').first()).toBeVisible();
  await expect(dawn.getByTitle('Previous image (Left Arrow)')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(dusk).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(dawn).toBeVisible();
  await dawn.getByTitle('Next image (Right Arrow)').click();
  await expect(dusk).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dusk).toBeHidden();
});

test('a picture becomes the avatar, and deleting it lists that use first', async ({ page, instance }) => {
  const { id } = await characterWithAlbum(instance, 'Cosima Lark');
  await openAlbum(page, 'Cosima Lark');
  const tile = page.getByRole('button', exactly('Open dawn.webp'));

  await test.step('set the avatar from the full-screen viewer', async () => {
    await tile.click();
    const viewer = pictureViewer(page, 'dawn.webp');
    await viewer.getByTitle('Set as avatar').click();
    await expect(page.getByText('Set as avatar for character')).toBeVisible();
    expect(await avatarOf(instance, id)).not.toBeNull();
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
    // The viewer reads who wears the picture when it opens, so the mark shows from the next opening.
    await tile.click();
    await expect(viewer.getByText('Avatar', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
  });

  const askToDelete = async () => {
    await chooseAction(page, 'dawn.webp', 'Delete');
    await questionSaying(page, 'Delete "dawn.webp"?').getByRole('button', exactly('Delete file')).click();
  };
  const uses = questionSaying(page, '“dawn.webp” is still in use:');

  await test.step('a no to the list of uses keeps it', async () => {
    await askToDelete();
    await expect(uses).toContainText('Cosima Lark’s portrait');
    await uses.getByRole('button', exactly('Cancel')).click();
    await expect(uses).toBeHidden();
    await expect(tile).toBeVisible();
    expect(await avatarOf(instance, id)).not.toBeNull();
  });

  await test.step('a yes deletes it and takes the avatar away', async () => {
    await askToDelete();
    await uses.getByRole('button', exactly('Delete file')).click();
    await expect(page.getByText('1 file deleted')).toBeVisible();
    await expect(tile).toBeHidden();
    expect(await avatarOf(instance, id)).toBeNull();
  });
});

test.describe('the avatar picker', () => {
  // The picker is Angular's too, but the screens that open it are other lanes'.
  notPortedYet('L11', 'the character page, whose avatar menu opens the avatar picker');

  test('picks an avatar from the character’s album', async ({ page, instance }) => {
    const { id } = await characterWithAlbum(instance, 'Desmond Pike');
    await page.goto(`/aurora/${id}`);
    await page.getByRole('button', exactly("Change Desmond Pike's avatar")).click();
    await page.getByRole('menuitem', { name: 'Choose from photos…' }).click();
    const picker = page.getByRole('dialog').filter({ hasText: 'Choose a picture to use as the avatar.' });
    await picker.getByRole('button', exactly('Open dusk.webp')).click();
    await expect.poll(() => avatarOf(instance, id)).not.toBeNull();
    await expect(picker).toBeHidden();
  });
});
