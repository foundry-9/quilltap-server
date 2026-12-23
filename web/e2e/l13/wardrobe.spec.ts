/**
 * The Wardrobe (5.0 port, lane L13): a piece is made and worn, a set is made
 * of several and worn whole, and pieces are filed, handed on, designed from a
 * brief and taken down, each checked on the screen and in what the server
 * kept.
 *
 * In the Wardrobe's own tab there is no chat to wear anything in: what is put
 * on goes to the Outfit Builder. Wearing in a chat is `in-a-chat.spec.ts`.
 */

import type { Locator } from '@playwright/test';

import { expect, test } from '../support/harness';
import { plainPicture } from '../support/provider-stand-in';
import { GENERAL, WEARER, choose, hang, kept, openWardrobe, row, slot, wearerId } from './support';

// Tall enough for the longest row menu to open clear of the footer, which is drawn over it.
test.use({ viewport: { width: 1280, height: 1000 } });

test('a piece is made, and worn', async ({ page, instance }) => {
  const wearer = await wearerId(instance);
  await openWardrobe(page, WEARER);
  await expect(page.getByText('Nothing hangs here yet.')).toBeVisible();

  await test.step('make it', async () => {
    await page.getByRole('button', { name: '+ New Item' }).click();
    const editor = page.getByRole('dialog', { name: 'New Wardrobe Item' });
    await expect(editor.getByText('Only this character can wear it.')).toBeVisible();
    await expect(editor.getByText('Save the item first; then it may sit for its portrait.')).toBeVisible();
    await expect(editor.getByRole('button', { name: 'Create' })).toBeDisabled();
    await editor.getByRole('textbox', { name: 'Title' }).fill('Oilskin Coat');
    await editor.getByRole('checkbox', { name: 'Top' }).check();
    await editor.getByRole('textbox', { name: 'Appropriateness' }).fill('foul weather');
    await expect(editor.getByText('12/200')).toBeVisible();
    await editor.getByRole('textbox', { name: 'Wardrobe item description' }).click();
    await page.keyboard.type('It smells of tar.');
    await editor.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByText('Wardrobe item created')).toBeVisible();
    await expect(editor).toBeHidden();
  });
  await expect(row(page, 'Oilskin Coat')).toContainText('Never worn');
  await expect(row(page, 'Oilskin Coat')).toContainText('foul weather');
  expect(await kept(instance, wearer)).toMatchObject([
    { title: 'Oilskin Coat', types: ['top'], description: 'It smells of tar.' },
  ]);

  await test.step('wear it', async () => {
    await expect(slot(page, 'top')).toContainText('Empty');
    await row(page, 'Oilskin Coat').getByRole('button', { name: 'Try on' }).click();
    await expect(slot(page, 'top')).toContainText('Oilskin Coat');
    await slot(page, 'top').getByRole('button', { name: 'Remove Oilskin Coat' }).click();
    await expect(slot(page, 'top')).toContainText('Empty');

    // The slot's own picker, by the keyboard: Escape shuts it and nothing else.
    await slot(page, 'top').getByRole('button', { name: '+' }).click();
    await expect(page.getByRole('searchbox', { name: 'Search top items' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('searchbox', { name: 'Search top items' })).toBeHidden();
    await slot(page, 'top').getByRole('button', { name: '+' }).click();
    await page.keyboard.type('oil');
    await slot(page, 'top').getByRole('button', { name: /^Oilskin Coat/ }).click();
    await expect(slot(page, 'top')).toContainText('Oilskin Coat');
  });
});

test('a set is saved from what is being worn, and worn whole', async ({ page, instance }) => {
  const wearer = await wearerId(instance);
  await hang(instance, { title: 'Canvas Trousers', types: ['bottom'] }, wearer);
  await hang(instance, { title: 'Sea Boots', types: ['footwear'] }, wearer);
  await openWardrobe(page, WEARER);

  await test.step('compose it, and save it', async () => {
    await row(page, 'Canvas Trousers').getByRole('button', { name: 'Add to bottom' }).click();
    await row(page, 'Sea Boots').getByRole('button', { name: 'Add to footwear' }).click();
    await expect(slot(page, 'footwear')).toContainText('Sea Boots');
    await page.getByRole('button', { name: 'Save as outfit' }).click();
    const editor = page.getByRole('dialog', { name: 'New Wardrobe Item' });
    await expect(editor.getByRole('tab', { name: 'Outfit bundle' })).toHaveAttribute('aria-selected', 'true');
    await expect(editor.getByRole('textbox', { name: 'Title' })).toBeFocused();
    await expect(editor.getByRole('button', { name: 'Remove Sea Boots' })).toBeVisible();
    await expect(editor.getByRole('checkbox', { name: 'Footwear', exact: true })).toBeDisabled();
    await page.keyboard.type('Deckhand');
    await editor.getByRole('button', { name: 'Create' }).click();
    await expect(editor).toBeHidden();
  });
  const set = (await kept(instance, wearer)).find((item) => item.title === 'Deckhand');
  expect(set?.types).toEqual(['bottom', 'footwear']);
  expect(set?.componentItemIds).toHaveLength(2);

  await test.step('empty the composition', async () => {
    await page.getByRole('button', { name: 'Reset…' }).click();
    await page.getByRole('menuitem', { name: 'Clear all' }).click();
    const ask = page.getByRole('alertdialog');
    await expect(ask).toContainText('Empty every slot in the Outfit Builder?');
    await ask.getByRole('button', { name: 'Replace outfit' }).click();
    await expect(slot(page, 'bottom')).toContainText('Empty');
  });

  await test.step('wear the set', async () => {
    await page.getByRole('button', { name: 'Wear an outfit…' }).click();
    await page.getByRole('option', { name: /^Deckhand/ }).click();
    await expect(slot(page, 'bottom')).toContainText('Canvas Trousers');
    await expect(slot(page, 'footwear')).toContainText('Sea Boots');
    await expect(slot(page, 'top')).toContainText('Empty');
  });

  await page.getByRole('tab', { name: 'Outfits' }).click();
  await row(page, 'Deckhand').getByRole('button', { name: 'Expand components' }).click();
  await expect(row(page, 'Deckhand').first()).toContainText('Canvas Trousers');
});

test('an edit is kept, and a stray click does not lose one', async ({ page, instance }) => {
  await hang(instance, { title: 'Straw Boater', types: ['accessories'] });
  await openWardrobe(page, GENERAL);
  await expect(page.getByText(/^Browsing a shared wardrobe — items here can be worn by every character who can reach this library/)).toBeVisible();

  await choose(page, 'Straw Boater', 'Edit');
  const editor = page.getByRole('dialog', { name: 'Edit Wardrobe Item' });
  await expect(editor.getByText('Changes to shared items affect all characters')).toBeVisible();
  await expect(editor.getByText('Times worn')).toBeVisible();
  await editor.getByRole('textbox', { name: 'Title' }).fill('Straw Hat');
  await page.keyboard.press('Escape');
  const ask = page.getByRole('alertdialog');
  await ask.getByRole('button', { name: 'Keep editing' }).click();
  await editor.getByRole('checkbox', { name: 'She/Her' }).check();
  await editor.getByRole('button', { name: 'Update' }).click();
  await expect(page.getByText('Wardrobe item updated')).toBeVisible();
  await expect(row(page, 'Straw Hat')).toContainText('For She/Her/Her');
  expect((await kept(instance)).map((item) => item.title)).toContain('Straw Hat');
});

test('pronoun guidance is changed for an outfit and its pieces', async ({ page, instance }) => {
  const cuffs = await hang(instance, { title: 'Lace Cuffs', types: ['accessories'] });
  await hang(instance, { title: 'Recital', types: ['accessories'], componentItemIds: [cuffs.id] });
  await openWardrobe(page, GENERAL);
  await page.getByRole('tab', { name: 'Outfits' }).click();
  await choose(page, 'Recital', 'Pronoun guidance');
  await page.getByRole('menuitemcheckbox', { name: 'She/Her' }).click();
  const ask = page.getByRole('dialog', { name: 'A Matter of Tailoring' });
  await expect(ask.getByRole('button', { name: 'The outfit and its pieces' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^"Recital" is henceforth cut for .*, and 1 piece with it$/)).toBeVisible();
  await page.getByRole('tab', { name: 'Items' }).click();
  await expect(row(page, 'Lace Cuffs')).toContainText('For She/Her/Her');
});

test('pieces are filed in a folder, handed on, and deleted', async ({ page, instance }) => {
  const wearer = await wearerId(instance);
  await hang(instance, { title: 'Wool Scarf', types: ['accessories'] });
  await hang(instance, { title: 'Felt Mittens', types: ['accessories'] });
  await openWardrobe(page, GENERAL);

  await page.getByRole('button', { name: 'New folder' }).click();
  await expect(page.getByRole('textbox', { name: 'New folder name' })).toBeFocused();
  await page.keyboard.type('Winter');
  await page.keyboard.press('Enter');
  await expect(page.getByText('The folder "Winter" is ready for hanging things in')).toBeVisible();

  await page.getByRole('button', { name: 'Select' }).click();
  await page.getByRole('checkbox', { name: 'Select Wool Scarf' }).check();
  await page.getByRole('checkbox', { name: 'Select Felt Mittens' }).check();
  await page.getByRole('button', { name: 'Move to folder…' }).click();
  const picker = page.getByRole('dialog', { name: 'Move 2 items to a folder' });
  await picker.getByRole('option', { name: 'Winter' }).click();
  await picker.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(row(page, 'Wool Scarf')).toBeHidden();
  await page.getByRole('button', { name: 'Winter', exact: true }).click();
  await expect(row(page, 'Wool Scarf')).toBeVisible();

  await choose(page, 'Wool Scarf', 'Move to another wardrobe…');
  const transfer = page.getByRole('dialog', { name: 'Move wardrobe item' });
  await transfer.getByRole('combobox', { name: 'Destination' }).selectOption({ label: WEARER });
  await transfer.getByRole('button', { name: 'Move item' }).click();
  await expect(page.getByText('Moved "Wool Scarf"')).toBeVisible();
  expect((await kept(instance, wearer)).map((item) => item.title)).toContain('Wool Scarf');

  await choose(page, 'Felt Mittens', 'Delete');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('Delete "Felt Mittens"? This cannot be undone.');
  await ask.getByRole('button', { name: 'Delete item' }).click();
  await expect(page.getByText('Deleted "Felt Mittens"')).toBeVisible();
  expect((await kept(instance)).map((item) => item.title)).not.toContain('Felt Mittens');
});

test('dressing instructions are written, and found again', async ({ page }) => {
  await openWardrobe(page, GENERAL);
  const section = page.getByRole('button', { name: /^Dressing Instructions/ });
  await expect(section).toContainText('None on file');
  await section.click();
  const text = page.getByRole('textbox', { name: 'Dressing instructions' });
  await expect(text).toBeEditable();
  await text.click();
  await page.keyboard.type('You favour stout boots.');
  await page.getByRole('button', { name: 'Save Instructions' }).click();
  await expect(page.getByText('Dressing instructions saved')).toBeVisible();
  await expect(section).toContainText('On file');
  await expect(page.getByRole('button', { name: 'Save Instructions' })).toBeDisabled();
  await page.reload();
  await page.getByRole('combobox', { name: 'Wardrobe:' }).selectOption({ label: GENERAL });
  await section.click();
  await expect(text).toHaveText('You favour stout boots.');
});

test('the portrait cues are reviewed, and one is written', async ({ page, instance, provider }) => {
  const wearer = await wearerId(instance);
  const veil = await hang(
    instance,
    { title: 'Motoring Veil', types: ['accessories'], description: 'Grey gauze, tied under the chin.' },
    wearer,
  );
  // Every garment is asked about by number; each blank cue is filled with the same words.
  provider.reply = JSON.stringify({
    items: Array.from({ length: 12 }, (_, at) => ({
      n: at + 1,
      verdict: 'revise',
      imagePrompt: 'a plain test cue',
      reason: 'It was blank.',
    })),
  });
  await openWardrobe(page, WEARER);
  await page.getByRole('button', { name: 'Polish portrait cues' }).click();
  const wizard = page.getByRole('dialog', { name: 'Polish the Portrait Cues' });
  await expect(wizard).toContainText(`go through ${WEARER}'s wardrobe`);
  await wizard.getByRole('button', { name: 'Begin the review' }).click();
  await wizard.getByRole('button', { name: 'Let me choose' }).click();
  await wizard.getByRole('button', { name: 'Untick all' }).click();
  // The boxes empty on the next render; a check before it would find them still ticked.
  await expect(wizard.getByRole('button', { name: 'Tick all', exact: true })).toBeVisible();
  await wizard.getByRole('checkbox', { name: 'Apply the new cue for Motoring Veil' }).check();
  await wizard.getByRole('button', { name: 'Apply 1 chosen' }).click();
  await expect(page.getByText('One portrait cue freshly inked.')).toBeVisible();
  const { json } = await instance.api<{ wardrobeItem: { imagePrompt: string } }>(
    `/api/v1/characters/${wearer}/wardrobe/${veil.id}`,
  );
  expect(json?.wardrobeItem.imagePrompt).toBe('a plain test cue');
});

test('a piece keeps every picture it has had, and the walk through them has two ends', async ({ page, instance }) => {
  await hang(instance, { title: 'Carriage Cloak', types: ['top'] }, await wearerId(instance));
  await openWardrobe(page, WEARER);
  await choose(page, 'Carriage Cloak', 'Edit');
  const editor = page.getByRole('dialog', { name: 'Edit Wardrobe Item' });
  const history = editor.getByRole('list', { name: 'Picture history' });
  for (const [count, colour] of [[1, [200, 40, 40]], [2, [40, 40, 200]]] as const) {
    const chooser = page.waitForEvent('filechooser');
    await editor.getByRole('button', { name: 'Upload', exact: true }).click();
    await (await chooser).setFiles({ name: `cloak-${count}.png`, mimeType: 'image/png', buffer: plainPicture(colour) });
    await expect(history.getByRole('listitem')).toHaveCount(count);
  }

  await editor.getByRole('button', { name: 'View the picture of Carriage Cloak full size' }).click();
  const viewer = page.getByRole('dialog', { name: 'Picture of Carriage Cloak' });
  await expect(viewer).toContainText('Current picture · 1 of 2');
  await expect(viewer.getByTitle(/^Previous image/)).toBeHidden();
  await viewer.getByTitle(/^Next image/).click();
  await expect(viewer).toContainText('Earlier picture · 2 of 2');
  await expect(viewer.getByTitle(/^Next image/)).toBeHidden();
  await page.keyboard.press('ArrowRight');
  await expect(viewer).toContainText('Earlier picture · 2 of 2');
  await page.keyboard.press('ArrowLeft');
  await expect(viewer).toContainText('Current picture · 1 of 2');
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await editor.getByRole('button', { name: 'Cancel' }).click();

  await row(page, 'Carriage Cloak').getByRole('button', { name: 'View the picture of Carriage Cloak' }).click();
  await expect(viewer).toBeVisible();
});

test('the two columns stand side by side, and the rows and slots do not touch', async ({ page, instance }) => {
  const wearer = await wearerId(instance);
  await hang(instance, { title: 'Linen Apron', types: ['top'] }, wearer);
  await hang(instance, { title: 'Linen Cap', types: ['accessories'] }, wearer);
  await openWardrobe(page, WEARER);
  await expect(row(page, 'Linen Apron')).toBeVisible();
  // Each distance is polled: a page still hydrating or loading a font reports pieces out of place for a moment.
  await expect.poll(async () => (await box(slot(page, 'top'))).x - right(await box(row(page, 'Linen Apron')))).toBeGreaterThan(0);
  await expect.poll(() => gap(row(page, 'Linen Apron'), row(page, 'Linen Cap'))).toBe(4);
  await expect.poll(() => gap(slot(page, 'top'), slot(page, 'bottom'))).toBe(8);
  await expect.poll(() => gap(slot(page, 'bottom'), slot(page, 'footwear'))).toBe(8);
});

type Box = { x: number; y: number; width: number; height: number };
async function box(piece: Locator): Promise<Box> {
  const found = await piece.boundingBox();
  if (!found) throw new Error('a piece to measure is not on screen');
  return found;
}
const right = (piece: Box) => piece.x + piece.width;
/** The pixels from the foot of one piece to the head of the next. */
async function gap(above: Locator, below: Locator): Promise<number> {
  const [first, second] = [await box(above), await box(below)];
  return Math.round(second.y - (first.y + first.height));
}
