/**
 * The Scriptorium (5.0 port, lane L19): a store is made, its files are read,
 * it is renamed; a folder's store is found by walking the disk, scanned,
 * moved into the database and written out again; and one is deleted.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Locator } from '@playwright/test';

import { DEFAULT_SUBSYSTEM_DEFINITIONS } from '../../../lib/foundry/subsystem-defaults';

import { escapeFrom } from '../support/dialogs';
import { expect, test } from '../support/harness';
import { uploadHere } from '../l18/library';
import { cardOf, makeStore, markdownFile, openScriptorium, openStore, pdfFile, stores } from './scriptorium';
import { wordFile } from './word-file';

const exact = (name: string) => ({ name, exact: true }) as const;

test('a store is made, its files are read, and it is renamed', async ({ page, instance }) => {
  await openScriptorium(page);

  await test.step('make it', async () => {
    await page.getByRole('button', exact('Add Document Store')).click();
    const dialog = page.getByRole('dialog', { name: 'Add Document Store' });
    await dialog.getByLabel('Name', { exact: true }).fill('Lighthouse Papers');
    await dialog.getByRole('radio', { name: /^Database-backed/ }).check();
    await expect(dialog.getByText('no filesystem path required')).toBeVisible();
    await expect(dialog.getByLabel('Directory path')).toBeHidden();
    await dialog.getByRole('button', exact('Add Store')).click();
    await expect(page.getByText('Document store created successfully!')).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(cardOf(page, 'Lighthouse Papers')).toContainText('Database-backed — no path');
  });

  await test.step('file a Markdown document, a PDF and a Word document', async () => {
    await openStore(page, 'Lighthouse Papers');
    await expect(page.getByText('Stored encrypted in the mount-index database.')).toBeVisible();
    await uploadHere(page).setInputFiles([
      markdownFile('keeper.md', '# The Keeper\n\nTrims the **wick** at dusk.\n'),
      pdfFile('tides.pdf', ['High water at six', 'Low water at noon']),
      wordFile('stores.docx', 'Oil, rope and biscuit.'),
    ]);
    await expect(page.getByText('3 files filed')).toBeVisible();
  });

  await test.step('read the Markdown', async () => {
    await page.getByRole('button', exact('keeper.md')).click();
    const viewer = page.getByRole('dialog', { name: 'keeper.md' });
    await expect(viewer.getByRole('heading', { name: 'The Keeper' })).toBeVisible();
    await expect(viewer.getByText('wick')).toBeVisible();
    await expect(viewer.getByText('keeper.md · read-only')).toBeVisible();
    await viewer.getByRole('button', exact('Close')).last().click();
    await expect(viewer).toBeHidden();
  });

  await test.step('read the PDF', async () => {
    await page.getByRole('button', exact('tides.pdf')).click();
    const viewer = page.getByRole('dialog', { name: 'tides.pdf' });
    await expect(viewer.getByText('1 / 2')).toBeVisible();
    await viewer.getByRole('button', { name: 'Next page' }).click();
    await expect(viewer.getByText('2 / 2')).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Next page' })).toBeDisabled();
    // The button that held focus is now off: its opposite has it, so Escape still answers (#853).
    await expect(viewer.getByRole('button', { name: 'Previous page' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
  });

  await test.step('read the Word document', async () => {
    await page.getByRole('button', exact('stores.docx')).click();
    const viewer = page.getByRole('dialog', { name: 'stores.docx' });
    await expect(viewer.getByText('Oil, rope and biscuit.')).toBeVisible();
    await escapeFrom(page, viewer);
    await expect(viewer).toBeHidden();
  });

  await test.step('rename it', async () => {
    await page.getByRole('button', exact('Edit')).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Document Store' });
    await expect(dialog.getByText(/This store keeps its documents within Quilltap's own ledgers/)).toBeVisible();
    await dialog.getByLabel('Name', { exact: true }).fill('Harbour Papers');
    await dialog.getByRole('button', exact('Save Changes')).click();
    await expect(page.getByText('Document store updated successfully!')).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Harbour Papers' })).toBeVisible();
    expect((await stores(instance)).map((store) => store.name)).toContain('Harbour Papers');
  });

  await test.step('back on the list, the card says what it holds and what it was called', async () => {
    await page.getByRole('button', { name: 'Back to The Scriptorium' }).click();
    const card = cardOf(page, 'Harbour Papers');
    await expect(card).toContainText(/3\s*Files/);
    await card.getByRole('button', { name: 'Edit document store' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Document Store' });
    await expect(dialog.getByText(/Formerly “Lighthouse Papers”/)).toBeVisible();
    await dialog.getByRole('button', exact('Cancel')).click();
    await expect(dialog).toBeHidden();
  });
});

test("a folder's store is found by walking the disk, converted, and written out again", async ({ page, instance }) => {
  const shelf = join(instance.dataDir, 'e2e-shelf');
  await mkdir(join(shelf, 'logbook'), { recursive: true });
  await writeFile(join(shelf, 'logbook', 'monday.md'), '# Monday\n\nFog.\n');
  await openScriptorium(page);

  await test.step('make it, walking to the folder', async () => {
    await page.getByRole('button', exact('Add Document Store')).click();
    const dialog = page.getByRole('dialog', { name: 'Add Document Store' });
    await dialog.getByLabel('Name', { exact: true }).fill('Logbook');
    await dialog.getByLabel('Directory path').fill(shelf);
    await dialog.getByRole('button', { name: 'Browse' }).click();
    await dialog.getByRole('button', exact('logbook')).click();
    await expect(dialog.getByText('No subdirectories')).toBeVisible();
    await dialog.getByRole('button', exact('Select')).click();
    await expect(dialog.getByLabel('Directory path')).toHaveValue(join(shelf, 'logbook'));
    await dialog.getByRole('button', exact('Add Store')).click();
    await expect(page.getByText('Document store created successfully!')).toBeVisible();
  });

  const card = cardOf(page, 'Logbook');
  await test.step('scan it', async () => {
    await expect(card).toContainText('Filesystem');
    // The scan a new store starts by itself holds the buttons until it is done.
    await expect(card.getByRole('button', { name: 'Scan' })).toBeEnabled();
    await card.getByRole('button', { name: 'Scan' }).click();
    await expect(page.getByText(/Scan complete: 1 file scanned/)).toBeVisible();
    await expect(card).toContainText(/1\s*Files/);
  });

  await test.step('move it into the database', async () => {
    await card.getByRole('button', { name: 'Convert' }).click();
    const dialog = page.getByRole('dialog', { name: 'Convert “Logbook” to Database-Backed Storage' });
    await expect(dialog.getByText('Your files on disk are left exactly where they are.')).toBeVisible();
    await dialog.getByRole('button', exact('Convert')).click();
    await expect(page.getByText(/Converted to database: 1 file migrated/)).toBeVisible();
    await expect(card).toContainText('Database-backed — no path');
  });

  await test.step('write it out to a new folder', async () => {
    const out = join(shelf, 'fair-copy');
    await card.getByRole('button', { name: 'Deconvert' }).click();
    const dialog = page.getByRole('dialog', { name: 'Deconvert “Logbook” to Filesystem Storage' });
    await expect(dialog.getByRole('button', exact('Deconvert'))).toBeDisabled();
    await dialog.getByLabel('Directory path').fill(out);
    await dialog.getByRole('button', exact('Deconvert')).click();
    await expect(page.getByText(/Deconverted to filesystem: 1 document written to/)).toBeVisible();
    await expect(card).toContainText(out);
    expect(await readFile(join(out, 'monday.md'), 'utf8')).toContain('Fog.');
  });
});

test('a store is deleted only once it is confirmed, and a taken name is refused', async ({ page, instance }) => {
  await makeStore(instance, 'Spare Keys');
  await openScriptorium(page);
  const card = cardOf(page, 'Spare Keys');

  await page.getByRole('button', exact('Add Document Store')).click();
  const dialog = page.getByRole('dialog', { name: 'Add Document Store' });
  await dialog.getByLabel('Name', { exact: true }).fill('spare keys');
  await dialog.getByRole('radio', { name: /^Database-backed/ }).check();
  await dialog.getByRole('button', exact('Add Store')).click();
  await expect(page.getByText(/A document store named .*already exists/i)).toBeVisible();
  await expect(dialog).toBeVisible();
  // A name was typed, so Escape asks before it is thrown away.
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
  await expect(dialog).toBeHidden();

  const ask = page.getByRole('alertdialog');
  await card.getByRole('button', { name: 'Delete document store' }).click();
  await expect(ask).toContainText('so deleting it destroys the only copy of them.');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toBeHidden();
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Delete document store' }).click();
  await ask.getByRole('button', { name: 'Delete document store' }).click();
  await expect(page.getByText('Document store deleted successfully!')).toBeVisible();
  await expect(card).toHaveCount(0);
  expect((await stores(instance)).map((store) => store.name)).not.toContain('Spare Keys');
});

test('an address opens a store in place, in the one tab', async ({ page, instance }) => {
  const id = await makeStore(instance, 'Night Letters');
  await page.goto(`/scriptorium/${id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Night Letters' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Scriptorium/ })).toHaveCount(1);
  await page.getByRole('button', { name: 'Back to The Scriptorium' }).click();
  await expect(cardOf(page, 'Night Letters')).toBeVisible();
});

/** The pixels from the foot of one piece to the head of the next. */
async function gap(above: Locator, below: Locator): Promise<number> {
  const [first, second] = [await above.boundingBox(), await below.boundingBox()];
  if (!first || !second) throw new Error('a piece to measure is not on screen');
  return Math.round(second.y - (first.y + first.height));
}

test('the pieces of the list, a dialog and a page keep their distance', async ({ page, instance }) => {
  await makeStore(instance, 'Ferry Times');
  await openScriptorium(page);
  const card = cardOf(page, 'Ferry Times');
  await expect.poll(() => gap(page.getByText(/^Your document stores, every one/), card)).toBeGreaterThanOrEqual(24);

  await page.getByRole('button', exact('Add Document Store')).click();
  const dialog = page.getByRole('dialog', { name: 'Add Document Store' });
  await expect.poll(() => gap(dialog.getByRole('heading', { name: 'Add Document Store' }), dialog.getByText('Name', { exact: true }))).toBe(16);
  await expect.poll(() => gap(dialog.getByLabel('Directory path'), dialog.getByText('Absolute filesystem path to the document directory'))).toBe(4);
  await dialog.getByRole('button', exact('Cancel')).click();

  await openStore(page, 'Ferry Times');
  await expect.poll(() => gap(page.getByRole('button', { name: 'Back to The Scriptorium' }), page.getByRole('heading', { level: 1, name: 'Ferry Times' }))).toBeGreaterThanOrEqual(16);
});

test("the Scriptorium's picture is behind the list and behind a store's page", async ({ page, instance }) => {
  await makeStore(instance, 'Attic Shelf');
  const picture = DEFAULT_SUBSYSTEM_DEFINITIONS.scriptorium.backgroundImage;
  const layer = page.locator('.qt-workspace-backdrop-layer');
  const painted = async () => {
    await expect(layer).toHaveCSS('background-image', new RegExp(`${picture.replaceAll('.', '\\.')}"\\)$`));
    await expect.poll(async () => (await layer.boundingBox())?.height ?? 0).toBeGreaterThan(300);
  };
  await openScriptorium(page);
  await painted();
  await openStore(page, 'Attic Shelf');
  await painted();
  expect((await page.request.get(picture)).ok()).toBe(true);
});
