/** axe over the Library (5.0 port, lane L18): the Files and Photos tabs, their menus and dialogs, and the full-screen picture viewer. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { characterWithAlbum, chooseAction, openAlbum, picture, pictureViewer, textFile, uploadHere } from './library';

/**
 * Every row is markup or palette carried over from the old React UI, found by
 * these audits and reported to the port's coordinator.
 */
const KNOWN: readonly KnownFinding[] = [
  {
    state: /tiles|album|full-screen/,
    rule: 'label-content-name-mismatch',
    target: /button\[title=/,
    reason: 'A tile is named "Open <file>" and shows more than the name (its folder or note). Owner: coordinator.',
  },
  {
    state: /tiles|album|full-screen/,
    rule: 'target-size',
    target: /[Aa]ctions for/,
    reason: "A tile's or a folder tile's ⋮ button is 21.8 pixels wide on macOS, against 24; wide enough with Linux's fonts. Owner: coordinator.",
    sometimes: true,
  },
  ...(['aria-required-children', 'aria-required-parent', 'listitem'] as const).map((rule): KnownFinding => ({
    state: 'choosing where to move a file',
    rule,
    target: /space-y-0|li:nth-child|Already here/,
    reason: 'The folder list (the item browser\'s, lane L14) is a listbox whose options sit in list items without role="none". Owner: coordinator.',
  })),
];

test('the Files tab: empty, listed, as tiles, a menu, and the dialogs', async ({ page }) => {
  await page.goto('/workspace?open=files');
  await expect(page.getByText('0 files · 0 B')).toBeVisible();
  await audit(page, 'Files with nothing filed', KNOWN);

  await uploadHere(page).setInputFiles([textFile('notes.txt', 'Rain by four.'), await picture('lamp.png', '#7a5c2e')]);
  await expect(page.getByRole('button', { name: 'notes.txt', exact: true })).toBeVisible();
  await expect(page.getByText('2 files filed')).toBeVisible();
  await audit(page, 'Files with a list', KNOWN);

  await page.getByRole('button', { name: 'Actions for notes.txt' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move to…' })).toBeVisible();
  await audit(page, "a file's menu open", KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'notes.txt', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('Rain by four.')).toBeVisible();
  await audit(page, 'a text file open', KNOWN);
  await page.keyboard.press('Escape');

  await chooseAction(page, 'notes.txt', 'Move to…');
  await expect(page.getByRole('dialog').getByRole('option', { name: /Top of the store/ })).toBeVisible();
  await audit(page, 'choosing where to move a file', KNOWN);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await chooseAction(page, 'lamp.webp', 'Edit description…');
  await expect(page.getByRole('dialog', { name: 'Describe lamp.webp' })).toBeVisible();
  await audit(page, 'describing a file', KNOWN);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Select notes.txt' })).toBeVisible();
  await audit(page, 'choosing several files', KNOWN);
  await page.getByRole('button', { name: 'Select', exact: true }).click();

  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Pictures' }).click();
  await expect(page.getByRole('button', { name: 'Open lamp.webp' })).toBeVisible();
  await audit(page, 'Files as tiles', KNOWN);
});

test('the Photos tab: My Photos, an album, and a picture full-screen', async ({ page, instance }) => {
  await characterWithAlbum(instance, 'Ada Quill');
  await page.goto('/workspace?open=photos');
  await expect(page.getByText(/Nothing pinned to the wall yet/)).toBeVisible();
  await audit(page, 'My Photos with nothing kept', KNOWN);

  await openAlbum(page, 'Ada Quill');
  await expect(page.getByRole('button', { name: 'Open dawn.webp' })).toBeVisible();
  await audit(page, "a character's album", KNOWN);

  await page.getByRole('button', { name: 'Open dawn.webp' }).click();
  await expect(pictureViewer(page, 'dawn.webp').getByText('In Photo Albums')).toBeVisible();
  await audit(page, 'a picture full-screen', KNOWN);
});
