/**
 * The Disguises library (5.0 port, lane L16): a disguise is made and altered,
 * given a portrait, filed, moved to a character's shelf, packed away and
 * burned; and one is copied from a character. Each is checked on the screen
 * and in what the server kept.
 */

import type { Locator } from '@playwright/test';

import { expect, notPortedYet, test } from '../support/harness';
import { PORTRAIT, character, choose, hang, kept, named, openLibrary, row } from './arrange';

const VIVIENNE = 'Vivienne Marlowe';

test('a disguise is made, altered, and given a portrait', async ({ page, instance }) => {
  await instance.api('/api/v1/wardrobe', { method: 'POST', body: { title: 'Sable coat', types: ['top'] } });
  const library = await openLibrary(page);
  await expect(library.getByText('Not so much as a false moustache on this shelf yet.')).toBeVisible();
  await library.getByRole('button', { name: '+ New Disguise' }).click();
  const editor = page.getByRole('dialog', { name: 'New disguise' });
  await expect(editor.getByText(/^Will hang in /)).toBeVisible();
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByRole('alert')).toHaveText('Every disguise needs a name to answer to.');

  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Count Orlov');
  const aliases = editor.getByRole('textbox', { name: 'Aliases' });
  await aliases.pressSequentially('the Count,');
  await expect(editor.getByRole('button', { name: 'Remove alias the Count' })).toBeVisible();
  await editor.getByRole('textbox', { name: 'Age' }).fill('ageless');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByRole('alert')).toHaveText('An age is a whole number of years, or nothing at all.');
  await editor.getByRole('textbox', { name: 'Age' }).fill('54');
  await editor.getByRole('textbox', { name: /^Identity/ }).fill('A Russian count in exile.');
  await editor.getByText('Image prompts (optional)').click();
  await editor.getByRole('textbox', { name: 'Short' }).fill('grey beard');
  await expect(editor.getByText('10 / 350 characters')).toBeVisible();
  await editor.getByRole('checkbox', { name: /^Has a body that can be drawn as one/ }).uncheck();
  await editor.getByRole('combobox', { name: 'Add a piece from the wardrobe' }).selectOption({ label: 'Sable coat' });
  await expect(editor.getByRole('button', { name: 'Remove Sable coat from the outfit' })).toBeVisible();
  await editor.getByRole('textbox', { name: "Or type a piece's title" }).fill('Monocle');
  await editor.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Remove Monocle from the outfit' })).toBeVisible();
  await editor.getByRole('textbox', { name: /^Notes for the wearer/ }).fill('You roll your Rs.');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('"Count Orlov" is stitched and hung')).toBeVisible();
  await expect(editor).toBeHidden();

  const made = row(library, 'Count Orlov');
  await expect(made).toContainText('also the Count');
  await expect(made).toContainText('A Russian count in exile.');
  await expect(made).toContainText('no body to draw');
  expect(await named(instance, 'Count Orlov')).toMatchObject({
    aliases: ['the Count'],
    pronouns: null,
    age: 54,
    identity: 'A Russian count in exile.',
    physicalPrompts: { short: 'grey beard' },
    humanoid: false,
    outfit: [expect.any(String), 'Monocle'],
    wearerNotes: 'You roll your Rs.',
  });

  await choose(library, 'Count Orlov', 'Edit');
  const again = page.getByRole('dialog', { name: 'Edit Count Orlov' });
  await expect(again.getByText('No portrait yet.')).toBeVisible();
  await expect(again.getByRole('region', { name: 'Letters waiting' })).toContainText(
    'No letters are waiting. Post addressed to Count Orlov while nobody wears the part is kept here until someone does.',
  );
  await expect(again.getByRole('button', { name: 'Remove Sable coat from the outfit' })).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await again.getByRole('button', { name: 'Upload a portrait of Count Orlov' }).click();
  await (await chooser).setFiles(PORTRAIT);
  await expect(again.getByRole('button', { name: 'View portrait 1 of Count Orlov full screen' })).toBeVisible();
  await again.getByRole('checkbox', { name: /^Has a body that can be drawn as one/ }).check();
  await again.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(made).not.toContainText('no body to draw');
  expect((await named(instance, 'Count Orlov'))?.imageFileId).toBeTruthy();

  await made.getByRole('button', { name: 'View the portrait of Count Orlov full size' }).click();
  const viewer = page.getByRole('dialog', { name: 'Picture of Count Orlov' });
  await expect(viewer.getByRole('img', { name: 'Picture of Count Orlov' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await expect(made).toBeVisible();
});

test('a taken name is refused under the name', async ({ page, instance }) => {
  await hang(instance, 'Mrs Brown');
  const library = await openLibrary(page);
  await library.getByRole('button', { name: '+ New Disguise' }).click();
  const editor = page.getByRole('dialog', { name: 'New disguise' });
  const name = editor.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('mrs brown');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor.getByRole('alert')).toContainText('already hangs on this shelf. Choose another name for the newcomer.');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await name.fill('Mrs Green');
  await expect(editor.getByRole('alert')).toBeHidden();
});

test('a character is copied under a false name', async ({ page, instance }) => {
  await character(instance, VIVIENNE, { identity: 'A singer at the Blue Lantern.' });
  const library = await openLibrary(page);
  await library.getByRole('button', { name: 'Copy from a Character…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Copy from a Character' });
  await expect(dialog.getByRole('button', { name: 'Copy', exact: true })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Character' }).selectOption({ label: VIVIENNE });
  await dialog.getByRole('textbox', { name: 'New name (optional)' }).fill('Miss Smith');
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByText('"Miss Smith" is cut and stitched')).toBeVisible();
  // The copy is opened in the editor, with the character's own particulars.
  const editor = page.getByRole('dialog', { name: 'Edit Miss Smith' });
  await expect(dialog).toBeHidden();
  await expect(editor.getByRole('textbox', { name: /^Identity/ })).toHaveValue('A singer at the Blue Lantern.');
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await expect(row(library, 'Miss Smith')).toBeVisible();
});

test('a disguise is found by who it claims to be, filed, and moved to a character’s shelf', async ({ page, instance }) => {
  const vivienne = await character(instance, VIVIENNE);
  await hang(instance, 'Night Porter', { identity: 'Minds the door of the Hotel Splendide.' });
  const library = await openLibrary(page);
  const search = library.getByRole('searchbox', { name: 'Search the disguises by name, alias or identity' });
  await search.fill('SPLENDIDE');
  await expect(library.getByText('Searching everywhere')).toBeVisible();
  await expect(row(library, 'Night Porter')).toBeVisible();
  await search.fill('');

  await library.getByRole('button', { name: 'New folder' }).click();
  await expect(page.getByRole('textbox', { name: 'New folder name' })).toBeFocused();
  await page.keyboard.type('Tradesmen');
  await page.keyboard.press('Enter');
  await expect(page.getByText('The folder "Tradesmen" is hung on the shelf')).toBeVisible();
  await choose(library, 'Night Porter', 'Move to folder…');
  const picker = page.getByRole('dialog', { name: 'Move "Night Porter" to a folder' });
  await picker.getByRole('option', { name: 'Tradesmen' }).click();
  await picker.getByRole('button', { name: 'Move' }).click();
  await expect(page.getByText('"Night Porter" now hangs in "Tradesmen"')).toBeVisible();
  await library.getByRole('button', { name: 'Tradesmen', exact: true }).click();
  await expect(row(library, 'Night Porter')).toBeVisible();
  const before = await named(instance, 'Night Porter');
  expect(before?.folder).toBe('Tradesmen');

  await choose(library, 'Night Porter', 'Move to another shelf…');
  const transfer = page.getByRole('dialog', { name: 'Move "Night Porter" to another shelf' });
  await transfer.getByRole('combobox', { name: 'Destination' }).selectOption({ label: VIVIENNE });
  await transfer.getByRole('button', { name: 'Move' }).click();
  await expect(page.getByText('"Night Porter" has changed lodgings')).toBeVisible();
  // The same disguise, in the same folder.
  expect(await kept(instance, `/api/v1/characters/${vivienne}`)).toMatchObject([{ id: before?.id, folder: 'Tradesmen' }]);
  await library.getByRole('combobox', { name: 'Disguises:' }).selectOption({ label: VIVIENNE });
  await library.getByRole('button', { name: 'Tradesmen', exact: true }).click();
  await expect(row(library, 'Night Porter')).toBeVisible();
});

test('a disguise is packed away, brought back, and burned only when that is confirmed', async ({ page, instance }) => {
  await hang(instance, 'Old Sailor');
  const library = await openLibrary(page);
  await choose(library, 'Old Sailor', 'Archive');
  await expect(page.getByText('"Old Sailor" is packed away')).toBeVisible();
  await expect(row(library, 'Old Sailor')).toBeHidden();
  await library.getByRole('checkbox', { name: 'Show archived' }).check();
  await expect(row(library, 'Old Sailor')).toContainText('archived');
  await choose(library, 'Old Sailor', 'Restore');
  await expect(page.getByText('"Old Sailor" is back on the shelf')).toBeVisible();

  await choose(library, 'Old Sailor', 'Delete');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText(
    'Burn "Old Sailor" for good? Its portraits go with it, and the face can never be worn again. No letters are waiting for it.',
  );
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(row(library, 'Old Sailor')).toBeVisible();
  await choose(library, 'Old Sailor', 'Delete');
  await ask.getByRole('button', { name: 'Delete disguise' }).click();
  await expect(page.getByText('"Old Sailor" has gone up the chimney')).toBeVisible();
  expect(await named(instance, 'Old Sailor')).toBeUndefined();
});

test('the rows and the editor keep their spacing', async ({ page, instance }) => {
  for (const name of ['Twin One', 'Twin Two']) await hang(instance, name, { identity: 'One of a pair.' });
  const library = await openLibrary(page);
  await library.getByRole('searchbox').fill('twin');
  await expect(row(library, 'Twin')).toHaveCount(2);
  const gap = async (above: Locator, below: Locator) => {
    const [first, second] = await Promise.all([above.boundingBox(), below.boundingBox()]);
    return Math.round((second?.y ?? 0) - (first?.y ?? 0) - (first?.height ?? 0));
  };
  await expect.poll(() => gap(row(library, 'Twin One'), row(library, 'Twin Two'))).toBe(4);

  await library.getByRole('button', { name: '+ New Disguise' }).click();
  const editor = page.getByRole('dialog', { name: 'New disguise' });
  // Groups stand 16 pixels apart: from one field's box to the next one's label.
  const identity = editor.getByRole('textbox', { name: /^Identity/ });
  const description = editor.getByText('Description (Optional)', { exact: true });
  await expect.poll(async () => { const space = await gap(identity, description); return space >= 16 && space <= 26; }).toBe(true);
});

test.describe('pronouns', () => {
  notPortedYet('L11', 'the pronouns picker, in the disguise editor');

  test('a disguise is given its pronouns', async ({ page, instance }) => {
    await hang(instance, 'The Fortune-Teller');
    const library = await openLibrary(page);
    await choose(library, 'The Fortune-Teller', 'Edit');
    const editor = page.getByRole('dialog', { name: 'Edit The Fortune-Teller' });
    await editor.getByRole('combobox', { name: 'Pronouns' }).selectOption({ label: 'She/Her/Her' });
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    expect(await named(instance, 'The Fortune-Teller')).toMatchObject({ pronouns: { subject: 'she', object: 'her', possessive: 'her' } });
  });
});
