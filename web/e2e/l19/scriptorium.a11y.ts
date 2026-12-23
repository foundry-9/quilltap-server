/** axe over the Scriptorium (5.0 port, lane L19): the store list, its dialogs, and a store's page. */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { uploadHere } from '../l18/library';
import { cardOf, makeStore, markdownFile, openScriptorium, openStore, pdfFile } from './scriptorium';

const KNOWN: readonly KnownFinding[] = [
  {
    state: 'deleting a store',
    ui: 'react',
    rule: 'aria-roles',
    target: /alert-dialog-content/,
    reason: "React's confirmation wraps its message in role=\"alert-dialog-content\", which is not a role; Angular's does not.",
  },
];

test('the store list and its dialogs', async ({ page, instance, ui }) => {
  const shelf = join(instance.dataDir, 'e2e-shelf');
  await mkdir(join(shelf, 'logbook'), { recursive: true });
  await writeFile(join(shelf, 'monday.md'), '# Monday\n\nFog.\n');
  await makeStore(instance, 'Logbook', shelf);
  await makeStore(instance, 'Spare Keys');
  await openScriptorium(page);
  const folder = cardOf(page, 'Logbook');
  const kept = cardOf(page, 'Spare Keys');
  await expect(folder.getByRole('button', { name: 'Scan' })).toBeEnabled();
  await audit(page, ui, 'the store list', KNOWN);

  await page.getByRole('button', { name: 'Add Document Store' }).click();
  const making = page.getByRole('dialog', { name: 'Add Document Store' });
  await making.getByLabel('Directory path').fill(shelf);
  await making.getByRole('button', { name: 'Browse' }).click();
  await expect(making.getByRole('button', { name: 'logbook' })).toBeVisible();
  await audit(page, ui, 'making a store, walking the disk', KNOWN);
  await making.getByRole('radio', { name: /^Database-backed/ }).check();
  await audit(page, ui, 'making a database store', KNOWN);
  await page.keyboard.press('Escape');
  await expect(making).toBeHidden();

  await folder.getByRole('button', { name: 'Edit document store' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit Document Store' })).toBeVisible();
  await audit(page, ui, 'editing a store', KNOWN);
  await page.keyboard.press('Escape');

  await folder.getByRole('button', { name: 'Convert' }).click();
  await expect(page.getByRole('dialog', { name: /^Convert/ })).toBeVisible();
  await audit(page, ui, 'converting a store', KNOWN);
  await page.keyboard.press('Escape');

  await kept.getByRole('button', { name: 'Deconvert' }).click();
  await expect(page.getByRole('dialog', { name: /^Deconvert/ })).toBeVisible();
  await audit(page, ui, 'deconverting a store', KNOWN);
  await page.keyboard.press('Escape');

  await kept.getByRole('button', { name: 'Delete document store' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'deleting a store', KNOWN);
});

test("a store's page and its previews", async ({ page, instance, ui }) => {
  const shelf = join(instance.dataDir, 'e2e-patterns');
  await mkdir(shelf, { recursive: true });
  await makeStore(instance, 'Patterned', shelf);
  await makeStore(instance, 'Lighthouse Papers');
  await openScriptorium(page);
  await openStore(page, 'Patterned');
  await expect(page.getByRole('heading', { name: 'Include Patterns' })).toBeVisible();
  await audit(page, ui, "a folder's store", KNOWN);

  await page.getByRole('button', { name: 'Back to The Scriptorium' }).click();
  await openStore(page, 'Lighthouse Papers');
  await uploadHere(page).setInputFiles([markdownFile('keeper.md', '# The Keeper\n\nTrims the wick.\n'), pdfFile('tides.pdf', ['High water at six'])]);
  await expect(page.getByText('2 files filed')).toBeVisible();
  await audit(page, ui, "a database's store", KNOWN);

  await page.getByRole('button', { name: 'keeper.md', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'The Keeper' })).toBeVisible();
  await audit(page, ui, 'a Markdown file open', KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'tides.pdf', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('1 / 1')).toBeVisible();
  await audit(page, ui, 'a PDF open', KNOWN);
});
