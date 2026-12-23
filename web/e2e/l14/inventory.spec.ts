/**
 * The Inventory (5.0 port, lane L14): an object is added to the shared
 * inventory, given to a character, filed in a folder, made from an archetype
 * and deleted, each checked on the screen and in what the server kept.
 *
 * "Give" here is *Move to another inventory…*, the way to hand an object to a
 * character outside a chat. *Give to…*, between two characters seated in a
 * chat, needs the Salon's participant card, which the Salon's lane ports.
 */

import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../support/harness';
import type { Instance } from '../support/instance';

const HOLDER = 'Percival Dunmore';
const GENERAL = 'Quilltap General';

interface Kept {
  id: string;
  name: string;
  title: string | null;
  folder: string;
  parentId: string | null;
}

let holderId = '';

async function kept(instance: Instance, base: string): Promise<Kept[]> {
  const answer = await instance.api<{ items: Kept[] }>(`${base}/inventory`);
  return answer.json?.items ?? [];
}
const inGeneral = (instance: Instance) => kept(instance, '/api/v1');
const withHolder = (instance: Instance) => kept(instance, `/api/v1/characters/${holderId}`);

const whose = (page: Page) => page.getByRole('combobox', { name: 'Inventory:' });
const row = (page: Page, label: string): Locator =>
  page.locator('.qt-card').filter({ has: page.getByRole('button', { name: 'More actions' }), hasText: label });

async function browse(page: Page, inventory: string): Promise<void> {
  await whose(page).selectOption({ label: inventory });
}

async function choose(page: Page, label: string, action: string): Promise<void> {
  await row(page, label).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

test.beforeEach(async ({ page, instance }) => {
  if (!holderId) {
    const answer = await instance.api<{ character: { id: string } }>('/api/v1/characters', {
      method: 'POST',
      body: { name: HOLDER, description: 'A careful man with deep pockets.' },
    });
    holderId = answer.json?.character.id ?? '';
    expect(holderId).not.toBe('');
  }
  await page.goto('/workspace?open=inventory');
  await expect(page.getByRole('tab', { name: 'Inventory' })).toHaveAttribute('aria-selected', 'true');
  await expect(whose(page)).toBeVisible();
});

test('an object is added, and given to a character', async ({ page, instance }) => {
  await browse(page, GENERAL);
  await expect(page.getByText('A shared inventory — every character who can reach this library')).toBeVisible();

  await test.step('add it', async () => {
    await page.getByRole('button', { name: '+ New Item' }).click();
    const editor = page.getByRole('dialog', { name: 'New object' });
    await expect(editor.getByText(`Will be kept in ${GENERAL}`)).toBeVisible();
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('An object needs a name')).toBeVisible();
    await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('lantern');
    await editor.getByRole('textbox', { name: 'Title' }).fill('The Storm Lantern');
    await editor.getByRole('textbox', { name: 'What the characters know about it' }).fill('It never blows out.');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('"The Storm Lantern" is laid on the table')).toBeVisible();
    await expect(editor).toBeHidden();
    await expect(row(page, 'The Storm Lantern')).toContainText('(lantern)');
  });
  const [lantern] = await inGeneral(instance);
  expect(lantern).toMatchObject({ name: 'lantern', title: 'The Storm Lantern', folder: '' });

  await test.step('give it', async () => {
    await choose(page, 'The Storm Lantern', 'Move to another inventory…');
    const transfer = page.getByRole('dialog', { name: 'Move "The Storm Lantern" to another inventory' });
    await expect(transfer.getByRole('button', { name: 'Move' })).toBeDisabled();
    await transfer.getByRole('combobox', { name: 'Destination' }).selectOption({ label: HOLDER });
    await transfer.getByRole('button', { name: 'Move' }).click();
    await expect(page.getByText('"The Storm Lantern" has changed hands')).toBeVisible();
    await expect(page.getByText('Nothing on this shelf yet.')).toBeVisible();
  });

  await browse(page, HOLDER);
  await expect(row(page, 'The Storm Lantern')).toBeVisible();
  // The same object, not a copy of it.
  expect(await withHolder(instance)).toMatchObject([{ id: lantern.id, title: 'The Storm Lantern' }]);
  expect(await inGeneral(instance)).toEqual([]);
});

test('an object is edited, and filed in a folder that is then removed', async ({ page, instance }) => {
  await instance.api(`/api/v1/characters/${holderId}/inventory`, { method: 'POST', body: { name: 'compass' } });
  await browse(page, HOLDER);

  await choose(page, 'compass', 'Edit');
  const editor = page.getByRole('dialog', { name: 'Edit compass' });
  await editor.getByRole('textbox', { name: 'Title' }).fill('True North');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(row(page, 'True North')).toBeVisible();

  await page.getByRole('button', { name: 'New folder' }).click();
  await expect(page.getByRole('textbox', { name: 'New folder name' })).toBeFocused();
  await page.keyboard.type('Instruments');
  await page.keyboard.press('Enter');
  await expect(page.getByText('The folder "Instruments" is ready for the stock')).toBeVisible();

  await choose(page, 'True North', 'Move to folder…');
  const picker = page.getByRole('dialog', { name: 'Move "True North" to a folder' });
  await expect(picker.getByRole('option', { name: 'Inventory (top level)' })).toBeDisabled();
  await picker.getByRole('option', { name: 'Instruments' }).click();
  await picker.getByRole('button', { name: 'Move' }).click();
  await expect(page.getByText('"True North" now sits in "Instruments"')).toBeVisible();
  await expect(row(page, 'True North')).toBeHidden();
  expect(await withHolder(instance)).toContainEqual(expect.objectContaining({ title: 'True North', folder: 'Instruments' }));

  await page.getByRole('button', { name: 'Instruments', exact: true }).click();
  await expect(row(page, 'True North')).toBeVisible();
  const crumbs = page.getByRole('navigation', { name: 'Inventory folders' });
  await expect(crumbs.getByRole('button', { name: 'Instruments' })).toHaveAttribute('aria-current', 'page');
  await crumbs.getByRole('button', { name: 'Inventory' }).click();

  await page.getByRole('button', { name: 'Folder actions for Instruments' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('Send its 1 object up to the top of the inventory? Only the folder itself goes.');
  await ask.getByRole('button', { name: 'Remove folder' }).click();
  await expect(page.getByText('Folder removed; 1 object moved up')).toBeVisible();
  await expect(row(page, 'True North')).toBeVisible();
});

test('a character is given an instance of an archetype, which follows it', async ({ page, instance }) => {
  await browse(page, GENERAL);
  await page.getByRole('button', { name: '+ New Archetype' }).click();
  const editor = page.getByRole('dialog', { name: 'New archetype' });
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('brass key');
  await editor.getByRole('textbox', { name: 'What the characters know about it' }).fill('Opens one door.');
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor).toBeHidden();

  await browse(page, HOLDER);
  await page.getByRole('button', { name: '+ From archetype' }).click();
  const picker = page.getByRole('dialog', { name: 'Make an object from an archetype' });
  await picker.getByRole('option', { name: 'brass key' }).click();
  await picker.getByRole('button', { name: 'Instantiate' }).click();
  await expect(page.getByText('"brass key" is made from its archetype')).toBeVisible();
  await expect(row(page, 'brass key')).toContainText('Instance of brass key');

  await choose(page, 'brass key', 'Edit');
  const instanceEditor = page.getByRole('dialog', { name: 'Edit brass key' });
  const known = instanceEditor.getByRole('textbox', { name: 'What the characters know about it' });
  await expect(known).toHaveValue('Opens one door.');
  await expect(instanceEditor.getByRole('checkbox', { name: 'Inherit description' })).toBeChecked();
  await known.fill('Opens two.');
  await expect(instanceEditor.getByRole('checkbox', { name: 'Inherit description' })).not.toBeChecked();
  await instanceEditor.getByRole('button', { name: 'Save' }).click();
  await expect(instanceEditor).toBeHidden();
  const made = (await withHolder(instance)).find((item) => item.name === 'brass key');
  expect(made).toMatchObject({ description: 'Opens two.' });
  expect(made?.parentId).toBeTruthy();
});

test('an object is deleted only when that is confirmed', async ({ page, instance }) => {
  await instance.api('/api/v1/inventory', { method: 'POST', body: { name: 'cracked teapot' } });
  await browse(page, GENERAL);

  await page.getByRole('searchbox', { name: 'Search the inventory by name' }).fill('TEAPOT');
  await expect(page.getByText('Searching everywhere')).toBeVisible();
  await choose(page, 'cracked teapot', 'Delete');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('Delete "cracked teapot"? Its pictures go with it, and it cannot be undone.');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(row(page, 'cracked teapot')).toBeVisible();

  await choose(page, 'cracked teapot', 'Delete');
  await ask.getByRole('button', { name: 'Delete object' }).click();
  await expect(page.getByText('"cracked teapot" is gone from the table')).toBeVisible();
  await expect(page.getByText('Nothing matches this filter.')).toBeVisible();
  expect((await inGeneral(instance)).map((item) => item.name)).not.toContain('cracked teapot');
});

test('the row menu is worked by the keyboard, and gives focus back', async ({ page, instance }) => {
  await instance.api('/api/v1/inventory', { method: 'POST', body: { name: 'opera glass' } });
  await browse(page, GENERAL);
  const button = row(page, 'opera glass').getByRole('button', { name: 'More actions' });
  await button.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(button).toBeFocused();
});
