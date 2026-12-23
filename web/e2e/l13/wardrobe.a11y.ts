/**
 * axe over the Wardrobe (5.0 port, lane L13): the browser and the Outfit
 * Builder at rest and in use, the item editor for a garment, an outfit and an
 * existing item, the dressing instructions, the pickers and wizards, a
 * confirmation, and the whole at a phone's width.
 */

import type { Page } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { WEARER, choose, hang, openWardrobe, row, slot, wearerId } from './support';

/**
 * Markup React has too, ported as it is (spec 3 §2) and reported by L13:
 * the "Wear an outfit…" pull-down is an unnamed listbox that also holds its
 * search box, and wraps each option in an <li>.
 */
const OUTFIT_LISTBOX = {
  state: 'choosing an outfit',
  ui: 'both',
  reason: 'React draws the outfit pull-down this way, and Angular keeps its markup until both change; reported by L13.',
} as const;
/** The 16-pixel checkboxes and the outfit row's 12-pixel arrow, where they stand close together. */
const SMALL_TARGET = {
  rule: 'target-size',
  ui: 'both',
  reason: "The shared stylesheet's checkbox is 16 pixels and the row's arrow 12, in both UIs; reported by L13.",
} as const;

const KNOWN: readonly KnownFinding[] = [
  { ...OUTFIT_LISTBOX, rule: 'aria-input-field-name', target: /left-0/ },
  { ...OUTFIT_LISTBOX, rule: 'aria-required-children', target: /left-0/ },
  { ...OUTFIT_LISTBOX, rule: 'aria-required-parent', target: /qt-bg-muted|role="option"/ },
  { ...SMALL_TARGET, state: 'an outfit opened', target: /mt-1|checkbox/ },
  { ...SMALL_TARGET, state: 'an outfit opened', target: /Collapse components/ },
  // How the toggles wrap, and so which are close together, depends on the font.
  { ...SMALL_TARGET, state: 'narrow: the Wardrobe', target: /checkbox/, sometimes: true },
  {
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-button/,
    state: 'the dressing instructions',
    ui: 'both',
    reason: "The Markdown field's toolbar: a button reading \"H1\" is named \"Heading 1 (H1)\", in both UIs (`markdownButtonName`, `lib/editor/formatting-toolbar.ts`).",
  },
  {
    rule: 'label-content-name-mismatch',
    target: /border-2/,
    state: 'import from an image',
    ui: 'both',
    reason: 'The drop zone is named by a sentence other than the one it shows, in both UIs; reported by L13.',
  },
  {
    rule: 'aria-roles',
    target: /alert-dialog-content/,
    state: 'the delete confirmation',
    ui: 'react',
    reason: "React's confirmation wraps its message in role=\"alert-dialog-content\", which is not a role; Angular's does not.",
  },
];

let stocked = false;

// Tall enough that a row's menu is not drawn under the page's footer, which React has too (reported by L13).
test.use({ viewport: { width: 1280, height: 1000 } });

test.beforeEach(async ({ page, instance }) => {
  const wearer = await wearerId(instance);
  if (!stocked) {
    stocked = true;
    const coat = await hang(
      instance,
      { title: 'Oilskin Coat', types: ['top'], isDefault: true, appropriateness: 'foul weather', pronounGuidance: ['she'] },
      wearer,
    );
    const boots = await hang(instance, { title: 'Sea Boots', types: ['footwear'] }, wearer);
    await hang(instance, { title: 'Deckhand', types: ['top', 'footwear'], componentItemIds: [coat.id, boots.id] }, wearer);
    await hang(instance, { title: 'Straw Hat', types: ['accessories', 'hair'] });
    await hang(instance, { title: 'Tail Coat', types: ['top'], pronounGuidance: ['he'], folder: 'Formal' }, wearer);
  }
  await openWardrobe(page, WEARER);
  await expect(row(page, 'Oilskin Coat')).toBeVisible();
});

const menuOf = (page: Page, title: string) => row(page, title).getByRole('button', { name: 'More actions' });

test('the browser and the builder', async ({ page, ui }) => {
  await expect(slot(page, 'top')).toContainText('Oilskin Coat');
  await audit(page, ui, 'the Wardrobe at rest', KNOWN);

  await menuOf(page, 'Oilskin Coat').click();
  await expect(page.getByRole('menu')).toBeVisible();
  await audit(page, ui, "a row's menu open", KNOWN);
  await page.getByRole('menuitem', { name: 'Pronoun guidance' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Everyone' })).toBeVisible();
  await audit(page, ui, 'the pronoun guidance submenu', KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Select' }).click();
  await page.getByRole('checkbox', { name: 'Select Sea Boots' }).check();
  await expect(page.getByText('1 selected')).toBeVisible();
  await audit(page, ui, 'select mode', KNOWN);

  await page.getByRole('tab', { name: 'Outfits' }).click();
  await row(page, 'Deckhand').getByRole('button', { name: 'Expand components' }).click();
  await expect(row(page, 'Sea Boots').last()).toBeVisible();
  await audit(page, ui, 'an outfit opened', KNOWN);
});

test("a shared wardrobe's own list", async ({ page, ui }) => {
  await page.getByRole('combobox', { name: 'Wardrobe:' }).selectOption({ label: 'Quilltap General' });
  await expect(row(page, 'Straw Hat')).toBeVisible();
  await audit(page, ui, 'a shared wardrobe', KNOWN);
});

test('the outfit pickers', async ({ page, ui }) => {
  await slot(page, 'footwear').getByRole('button', { name: '+' }).click();
  await expect(page.getByRole('searchbox', { name: 'Search footwear items' })).toBeFocused();
  await audit(page, ui, "a slot's picker", KNOWN);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Wear an outfit…' }).click();
  await expect(page.getByRole('option', { name: /^Deckhand/ })).toBeVisible();
  await audit(page, ui, 'choosing an outfit', KNOWN);
});

test('the dressing instructions', async ({ page, ui }) => {
  await page.getByRole('button', { name: /^Dressing Instructions/ }).click();
  await expect(page.getByRole('textbox', { name: 'Dressing instructions' })).toBeEditable();
  await audit(page, ui, 'the dressing instructions', KNOWN);
});

test('the editor', async ({ page, ui }) => {
  await page.getByRole('button', { name: '+ New Item' }).click();
  await expect(page.getByRole('dialog', { name: 'New Wardrobe Item' })).toBeVisible();
  await audit(page, ui, 'a new garment', KNOWN);
  await page.getByRole('tab', { name: 'Outfit bundle' }).click();
  await expect(page.getByRole('checkbox', { name: /^Oilskin Coat/ })).toBeVisible();
  await audit(page, ui, 'a new outfit', KNOWN);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await choose(page, 'Oilskin Coat', 'Edit');
  await expect(page.getByText('Times worn')).toBeVisible();
  await audit(page, ui, 'an item being edited', KNOWN);
});

test('the dialogs', async ({ page, ui }) => {
  await choose(page, 'Oilskin Coat', 'Copy to another wardrobe…');
  await expect(page.getByRole('combobox', { name: 'Destination' })).toBeVisible();
  await audit(page, ui, 'the transfer dialog', KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Import from image' }).click();
  await expect(page.getByRole('dialog', { name: 'Import from Image' })).toBeVisible();
  await audit(page, ui, 'import from an image', KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Import from instructions' }).click();
  await expect(page.getByRole('dialog', { name: 'Import from Instructions' }).getByRole('status')).toBeVisible();
  await audit(page, ui, 'import from instructions', KNOWN);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Polish portrait cues' }).click();
  await expect(page.getByRole('dialog', { name: 'Polish the Portrait Cues' })).toBeVisible();
  await audit(page, ui, 'the portrait cues', KNOWN);
  await page.keyboard.press('Escape');

  await choose(page, 'Oilskin Coat', 'Delete');
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'the delete confirmation', KNOWN);
});

test('at a phone width', async ({ page, ui }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(row(page, 'Oilskin Coat')).toBeVisible();
  await audit(page, ui, 'narrow: the Wardrobe', KNOWN);
});
