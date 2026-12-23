/**
 * axe over the Inventory (5.0 port, lane L14): the browser at rest, empty and
 * in select mode, a row's menu, the editor (new, and an existing object with
 * its pictures), the folder picker, the transfer and archetype dialogs, a
 * confirmation, and the browser at a phone's width.
 */

import type { Page } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';

/**
 * React's markup, ported as it is: a chooser is a `<ul role="listbox">` whose
 * options are buttons inside `<li>`s, and a listbox may hold only options and
 * groups (`DestinationPickerDialog.tsx`, `InventoryInstantiateDialog.tsx`).
 */
const LISTBOX_OF_LIST_ITEMS = {
  state: /^(the folder picker|choosing an archetype)$/,
  ui: 'both',
  reason: 'React wraps each option of the listbox in an <li>, and Angular keeps its markup until both change; reported by L14.',
} as const;

const KNOWN: readonly KnownFinding[] = [
  { ...LISTBOX_OF_LIST_ITEMS, rule: 'aria-required-children', target: /^ul/ },
  { ...LISTBOX_OF_LIST_ITEMS, rule: 'aria-required-parent', target: /^\.px-2|role="option"|\.qt-bg-muted/ },
  { ...LISTBOX_OF_LIST_ITEMS, rule: 'listitem', target: /^li/ },
  {
    rule: 'aria-roles',
    target: /alert-dialog-content/,
    state: 'the delete confirmation',
    ui: 'react',
    reason: "React's confirmation wraps its message in role=\"alert-dialog-content\", which is not a role; Angular's does not.",
  },
];

const whose = (page: Page) => page.getByRole('combobox', { name: 'Inventory:' });
const menuOf = (page: Page, label: string) =>
  page
    .locator('.qt-card')
    .filter({ has: page.getByRole('button', { name: 'More actions' }), hasText: label })
    .getByRole('button', { name: 'More actions' });

let stocked = false;

test.beforeEach(async ({ page, instance }) => {
  if (!stocked) {
    stocked = true;
    for (const body of [
      { name: 'lantern', title: 'The Storm Lantern', emoji: '🏮', canCopy: true, equippedByDefault: true },
      { name: 'brass key', isArchetype: true, description: 'Opens one door.' },
      { name: 'old map', folder: 'Papers' },
    ]) {
      await instance.api('/api/v1/inventory', { method: 'POST', body });
    }
  }
  await page.goto('/workspace?open=inventory');
  await whose(page).selectOption({ label: 'Quilltap General' });
  await expect(page.getByText('The Storm Lantern')).toBeVisible();
});

test('the browser', async ({ page, ui }) => {
  await audit(page, ui, 'the Inventory at rest', KNOWN);

  await menuOf(page, 'The Storm Lantern').click();
  await expect(page.getByRole('menu')).toBeVisible();
  await audit(page, ui, "a row's menu open", KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'New folder' }).click();
  await audit(page, ui, 'naming a new folder', KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Select' }).click();
  await page.getByRole('checkbox', { name: 'Select The Storm Lantern' }).check();
  await expect(page.getByText('1 selected')).toBeVisible();
  await audit(page, ui, 'select mode', KNOWN);

  await page.getByRole('tab', { name: 'Archetypes' }).click();
  await expect(page.getByText('brass key')).toBeVisible();
  await audit(page, ui, 'the archetypes', KNOWN);

  await page.getByRole('searchbox', { name: 'Search the inventory by name' }).fill('zzzz');
  await expect(page.getByText('Nothing matches this filter.')).toBeVisible();
  await audit(page, ui, 'nothing found', KNOWN);
});

test('the editor', async ({ page, ui }) => {
  await page.getByRole('button', { name: '+ New Item' }).click();
  await expect(page.getByRole('dialog', { name: 'New object' })).toBeVisible();
  await audit(page, ui, 'a new object', KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '+ New Kit' }).click();
  await expect(page.getByRole('dialog', { name: 'New kit' }).getByText('brass key')).toBeVisible();
  await audit(page, ui, 'a new kit', KNOWN);
  await page.keyboard.press('Escape');

  await menuOf(page, 'The Storm Lantern').click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.getByText('No pictures yet.')).toBeVisible();
  await audit(page, ui, 'an object being edited', KNOWN);
});

test('the pickers and the confirmation', async ({ page, ui }) => {
  const choose = async (action: string) => {
    await menuOf(page, 'The Storm Lantern').click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
  };
  await choose('Copy to folder…');
  await page.getByRole('option', { name: 'Papers' }).click();
  await page.getByRole('button', { name: 'New folder…' }).click();
  await expect(page.getByRole('textbox', { name: 'New folder name' })).toBeFocused();
  await audit(page, ui, 'the folder picker', KNOWN);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).last().click();
  await expect(page.getByRole('dialog')).toBeHidden();

  await choose('Move to another inventory…');
  await expect(page.getByRole('combobox', { name: 'Destination' })).toBeVisible();
  await audit(page, ui, 'the transfer dialog', KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '+ From archetype' }).click();
  await page.getByRole('option', { name: 'brass key' }).click();
  // The button fades in as it is enabled; its colours are judged at the end.
  await expect(page.getByRole('button', { name: 'Instantiate' })).toHaveCSS('opacity', '1');
  await audit(page, ui, 'choosing an archetype', KNOWN);
  await page.keyboard.press('Escape');

  await choose('Delete');
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'the delete confirmation', KNOWN);
});

test('at a phone width', async ({ page, ui }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(page.getByText('The Storm Lantern')).toBeVisible();
  await audit(page, ui, 'narrow: the Inventory', KNOWN);
});
