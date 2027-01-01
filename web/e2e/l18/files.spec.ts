/**
 * The Files tab (5.0 port, lane L18): Quilltap Uploads in the Library browser.
 * A file is uploaded, read, renamed, moved to a folder and deleted; the same
 * file is not filed twice; and strays in the files directory are settled.
 */

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { escapeFrom } from '../support/dialogs';
import { expect, test } from '../support/harness';
import { chooseAction, filesIn, picture, textFile, uploadHere, uploadsStore } from './library';

const open = (name: string) => ({ name, exact: true }) as const;

test.beforeEach(async ({ page }) => {
  await page.goto('/workspace?open=files');
  await expect(page.getByRole('heading', { name: 'Files', level: 1 })).toBeVisible();
});

test('a file is uploaded, moved and deleted', async ({ page, instance }) => {
  const store = await uploadsStore(instance);
  const row = page.getByRole('button', open('ledger.txt'));

  await test.step('upload', async () => {
    await uploadHere(page).setInputFiles(textFile('ledger.txt', 'Tea, two shillings.'));
    await expect(page.getByText('1 file filed')).toBeVisible();
    await expect(row).toBeVisible();
    expect(await filesIn(instance, store)).toEqual(['ledger.txt']);
  });

  await test.step('the same bytes are not filed twice', async () => {
    await uploadHere(page).setInputFiles(textFile('copy.txt', 'Tea, two shillings.'));
    await expect(page.getByText('copy.txt is already in this store, at ledger.txt')).toBeVisible();
    expect(await filesIn(instance, store)).toEqual(['ledger.txt']);
  });

  await test.step('read it', async () => {
    await row.click();
    const viewer = page.getByRole('dialog', { name: 'ledger.txt' });
    await expect(viewer.getByText('Tea, two shillings.')).toBeVisible();
    await escapeFrom(page, viewer);
    await expect(viewer).toBeHidden();
  });

  await test.step('move it into a new folder', async () => {
    await chooseAction(page, 'ledger.txt', 'Move to…');
    const dialog = page.getByRole('dialog', { name: 'Move "ledger.txt" to a folder' });
    await expect(dialog.getByRole('option', { name: /Top of the store/ })).toBeDisabled();
    await dialog.getByRole('button', { name: 'New folder…' }).click();
    await dialog.getByLabel('New folder name').fill('accounts');
    await dialog.getByRole('button', open('Create')).click();
    await expect(dialog.getByRole('option', { name: 'accounts' })).toHaveAttribute('aria-selected', 'true');
    await dialog.getByRole('button', open('Move')).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('1 file moved')).toBeVisible();
    await expect(row).toBeHidden();
    expect(await filesIn(instance, store)).toEqual(['accounts/ledger.txt']);
  });

  await test.step('find it by search, and rename it', async () => {
    const search = page.getByRole('searchbox', { name: /search/i });
    await search.fill('ledg');
    await expect(row).toBeVisible();
    await chooseAction(page, 'ledger.txt', 'Rename');
    await page.getByLabel('Rename ledger.txt').fill('teas.txt');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Renamed to "teas.txt"')).toBeVisible();
    expect(await filesIn(instance, store)).toEqual(['accounts/teas.txt']);
    await search.fill('');
  });

  await test.step('delete it, after a no', async () => {
    await page.getByRole('button', { name: /^accounts/ }).first().click();
    await chooseAction(page, 'teas.txt', 'Delete');
    const question = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'Delete "teas.txt"? It goes for good' });
    await question.getByRole('button', open('Cancel')).click();
    await expect(question).toBeHidden();
    expect(await filesIn(instance, store)).toEqual(['accounts/teas.txt']);
    await chooseAction(page, 'teas.txt', 'Delete');
    await question.getByRole('button', open('Delete file')).click();
    await expect(page.getByText('1 file deleted')).toBeVisible();
    await expect(page.getByRole('button', open('teas.txt'))).toBeHidden();
    expect(await filesIn(instance, store)).toEqual([]);
  });
});

test('pictures show as tiles, and the choice is kept', async ({ page }) => {
  await uploadHere(page).setInputFiles(await picture('lamp.png', '#7a5c2e'));
  await expect(page.getByRole('button', open('lamp.webp'))).toBeVisible();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Pictures' }).click();
  await expect(page.getByRole('button', open('Open lamp.webp'))).toBeVisible();
  await page.reload();
  await page.getByRole('button', open('Open lamp.webp')).click();
  await expect(page.getByRole('dialog', { name: 'lamp.webp' }).getByRole('img')).toBeVisible();
});

test('strays in the files directory are counted, then filed', async ({ page, instance }) => {
  await writeFile(join(instance.dataDir, 'files', 'found-in-a-drawer.txt'), 'A receipt for one brass owl.');
  await page.reload();
  await expect(page.getByText(/1 stray file .*turned up loose in the files directory/)).toBeVisible();
  await page.getByRole('button', { name: /^File (it|them)$/ }).click();
  await expect(page.getByText(/Strays settled: 1 file filed under recovered/)).toBeVisible();
  await expect(page.getByText(/turned up loose/)).toBeHidden();
  expect(await filesIn(instance, await uploadsStore(instance))).toContain('recovered/found-in-a-drawer.txt');
});
