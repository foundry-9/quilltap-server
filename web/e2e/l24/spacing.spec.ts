/** The space between the pieces of lane L24's dialogs (see `foundation/spacing.spec.ts`): each distance was measured
 * in the old React UI. */

import type { Locator } from '@playwright/test';

import { expect, test } from '../support/harness';
import { browse, madeByApi, openCard, press, wizard } from './data';

/** The pixels from the foot of one piece to the head of the next. */
async function gap(above: Locator, below: Locator): Promise<number> {
  const [first, second] = [await above.boundingBox(), await below.boundingBox()];
  if (!first || !second) throw new Error('a piece to measure is not on screen');
  return Math.round(second.y - (first.y + first.height));
}

test('the restore dialog keeps its pieces apart', async ({ page, instance }) => {
  await openCard(page, 'backup-restore');
  await page.getByRole('button', { name: 'Restore from Backup' }).click();
  const dialog = wizard(page, 'Restore Backup');
  const zone = dialog.getByRole('button', { name: /press to (browse|choose another)/i });
  await browse(page, dialog, { name: 'notes.txt', buffer: Buffer.from('not a backup') });
  // The box round the words has 12 pixels of padding and a border of one.
  await expect.poll(() => gap(zone, dialog.getByText('is not a .zip backup file'))).toBe(16 + 13);

  await browse(page, dialog, { name: 'quilltap-backup.zip', buffer: await madeByApi(instance, 'backup') });
  await press(dialog, 'Next');
  await expect(dialog).toContainText('Step 2 of 4');
  await press(dialog, 'Next');
  const replace = dialog.getByRole('radio', { name: /^Replace Existing Data/ });
  const beside = dialog.getByRole('radio', { name: /^Import as New Data/ });
  await replace.check();
  // From one choice's words to the next's: padding, border and the 12 pixels between the cards.
  await expect.poll(() =>
    gap(dialog.getByText('Delete all your current data and replace with backup'), dialog.getByText('Import as New Data', { exact: true })),
  ).toBe(18 + 12 + 18);
  await expect(beside).toBeVisible();
  await expect.poll(() =>
    gap(dialog.getByText('Keep your existing data and import backup with regenerated IDs'), dialog.getByText('Warning: This will DELETE all your current data!')),
  ).toBe(18 + 16 + 17);
});

test('the import dialog keeps its outcome and its account apart', async ({ page, instance }) => {
  const bundle = { name: 'everyone.qtap', buffer: await madeByApi(instance, 'characters') };
  await openCard(page, 'import-export');
  await page.getByRole('button', { name: 'Import Data' }).click();
  const dialog = wizard(page, 'Import Data');
  await browse(page, dialog, bundle);
  await expect.poll(() => gap(dialog.getByRole('button', { name: /press to browse/ }), dialog.getByText('everyone.qtap'))).toBe(16 + 16);
  await press(dialog, 'Next');
  await press(dialog, 'Next');
  await press(dialog, 'Import');
  const title = dialog.getByRole('heading', { name: 'Import Complete' });
  await expect(title).toBeVisible();
  // Everyone in the file is already here, so nothing is added: the first row of the account is a skipped one.
  await expect.poll(() => gap(title, dialog.getByText(/ \(skipped\)$/).first())).toBe(24 + 16 + 16);
});
