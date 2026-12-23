/**
 * axe over the backup, restore, export and import cards and dialogs (5.0 port,
 * lane L24): each step of each wizard, the ones that warn, and the ones that
 * failed.
 */

import type { Locator } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { browse, madeByApi, makeTag, openCard, press, wizard } from './data';

const RED = 'React draws the same words on the same tint: the destructive colour on its own 10% tint is 3.99:1 in the default theme. The theme palette has it to fix, for both UIs.';
const TINT = 'React draws the same words on the same tint: the success and warning colours on their own 20% tints are under 4.5:1 in the default theme. The theme palette has it to fix, for both UIs.';
const ZONE = 'React gives the drop zone the same label over the same words inside it; the label says more than the words but does not repeat them.';

const KNOWN: readonly KnownFinding[] = [
  { state: /^(a backup that failed|a file that is no backup|an export that failed)$/, ui: 'both', rule: 'color-contrast', target: /text-sm|qt-text-destructive/, reason: RED },
  { state: 'restoring in its place', ui: 'both', rule: 'color-contrast', target: /mb-3|qt-text-destructive/, reason: RED },
  { state: 'a finished restore', ui: 'both', rule: 'color-contrast', target: /qt-text-success|mb-2|break-words|flex-shrink-0/, reason: TINT },
  { state: /^(a file that is no backup|a backup chosen|a file to import)$/, ui: 'both', rule: 'label-content-name-mismatch', target: /border-2/, reason: ZONE },
];

/** The forward button has finished brightening: half way there it reads as low contrast. */
const lit = (dialog: Locator) => expect(dialog.getByRole('button', { name: 'Next', exact: true })).toHaveCSS('opacity', '1');

test('backing up and restoring', async ({ page, ui, instance }) => {
  await makeTag(instance, 'lamplight');
  const backup = { name: 'quilltap-backup.zip', buffer: await madeByApi(instance, 'backup') };
  await openCard(page, 'backup-restore');
  await audit(page, ui, 'the Backup & Restore card', KNOWN);

  await page.route('**/api/v1/system/backup', (route) => route.fulfill({ status: 500, json: { error: 'The press is jammed' } }));
  await page.getByRole('button', { name: 'Create Backup' }).click();
  const making = wizard(page, 'Create Backup');
  await press(making, 'Download Backup');
  await expect(making).toContainText('The press is jammed');
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await audit(page, ui, 'a backup that failed', KNOWN);
  await press(making, 'Cancel');

  await page.getByRole('button', { name: 'Restore from Backup' }).click();
  const dialog = wizard(page, 'Restore Backup');
  await browse(page, dialog, { name: 'notes.txt', buffer: Buffer.from('not a backup') });
  await expect(dialog).toContainText('is not a .zip backup file');
  await audit(page, ui, 'a file that is no backup', KNOWN);
  await browse(page, dialog, backup);
  await expect(dialog).toContainText('Selected: quilltap-backup.zip');
  await lit(dialog);
  await audit(page, ui, 'a backup chosen', KNOWN);
  await press(dialog, 'Next');
  await expect(dialog).toContainText('Step 2 of 4');
  await audit(page, ui, 'what a backup holds', KNOWN);
  await press(dialog, 'Next');
  await expect(dialog).toContainText('Step 3 of 4');
  await audit(page, ui, 'restoring beside what is here', KNOWN);
  await dialog.getByRole('radio', { name: /^Replace Existing Data/ }).check();
  await expect(dialog).toContainText('Warning: This will DELETE all your current data!');
  await audit(page, ui, 'restoring in its place', KNOWN);
  await dialog.getByRole('checkbox', { name: 'I understand this action cannot be undone' }).check();
  await press(dialog, 'Start Restore');
  await expect(dialog).toContainText('Backup restored successfully!');
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await audit(page, ui, 'a finished restore', KNOWN);
});

test('exporting and importing', async ({ page, ui, instance }) => {
  const bundle = { name: 'everyone.qtap', buffer: await madeByApi(instance, 'characters') };
  await openCard(page, 'import-export');
  await audit(page, ui, 'the Import / Export card', KNOWN);

  await page.getByRole('button', { name: 'Export Data' }).click();
  const sending = wizard(page, 'Export Data');
  await sending.getByRole('radio', { name: 'Characters', exact: true }).check();
  await lit(sending);
  await audit(page, ui, 'the kinds to export', KNOWN);
  await press(sending, 'Next');
  await sending.getByRole('radio', { name: 'Select Specific' }).check();
  await sending.getByRole('checkbox').first().check();
  await lit(sending);
  await audit(page, ui, 'which to export', KNOWN);
  await press(sending, 'Next');
  await expect(sending).toContainText('Every character travels with their vault');
  await audit(page, ui, 'the export options', KNOWN);
  await page.route('**/api/v1/system/tools?action=export', (route) => route.fulfill({ status: 500, json: { error: 'The binder is out' } }));
  await press(sending, 'Export');
  await expect(sending).toContainText('The binder is out');
  await audit(page, ui, 'an export that failed', KNOWN);
  await press(sending, 'Cancel');

  await page.getByRole('button', { name: 'Import Data' }).click();
  const dialog = wizard(page, 'Import Data');
  await browse(page, dialog, bundle);
  await expect(dialog).toContainText('everyone.qtap');
  await lit(dialog);
  await audit(page, ui, 'a file to import', KNOWN);
  await press(dialog, 'Next');
  await expect(dialog.getByText('Exists', { exact: true }).first()).toBeVisible();
  await lit(dialog);
  await audit(page, ui, 'what a file holds', KNOWN);
  await press(dialog, 'Next');
  await expect(dialog.getByRole('combobox', { name: 'Conflict Strategy' })).toBeVisible();
  await audit(page, ui, 'the import options', KNOWN);
  await press(dialog, 'Import');
  await expect(dialog.getByRole('heading', { name: 'Import Complete' })).toBeVisible();
  await audit(page, ui, 'a finished import', KNOWN);
});
