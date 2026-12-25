/**
 * Groups on the Aurora shelf (L10): one is made and opens in place, its form
 * and its members are saved, a deep link finds it, and it is dissolved.
 */

import type { Page } from '@playwright/test';

import { expect, test } from '../support/harness';
import { cardOf, makeCharacter, openShelf } from './arrange';

const editor = (page: Page) => page.getByRole('heading', { level: 1, name: 'Edit Group' });

test('a group is made, filled in and found on the shelf', async ({ page, instance }) => {
  await makeCharacter(instance, 'Philippa Wren');
  await openShelf(page);
  await expect(page.getByText('No groups yet')).toBeVisible();
  await page.getByRole('button', { name: 'Create your first group' }).click();

  const dialog = page.getByRole('dialog', { name: 'Create Group' });
  const name = dialog.getByLabel('Group Name *');
  await expect(name).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled();
  await name.fill('The Regatta Set');
  await dialog.getByLabel('Description (optional)').fill('Idle by the river.');
  await name.press('Enter');

  await expect(editor(page)).toBeVisible();
  await expect(page.getByLabel('Group Name *')).toHaveValue('The Regatta Set');
  await page.getByLabel('Description', { exact: true }).fill('Seldom out of the water.');
  await page.getByRole('textbox', { name: 'Group instructions' }).click();
  await page.keyboard.type('Keep time with the others.');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Group updated successfully!')).toBeVisible();

  await page.getByRole('button', { name: /^Members/ }).click();
  await expect(page.getByText('No members yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Add Member' }).click();
  await page.getByRole('combobox', { name: 'Character to add' }).selectOption({ label: 'Philippa Wren' });
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('Member added to group!')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Members\s*1 member$/ })).toBeVisible();

  await page.getByRole('button', { name: 'Go back' }).click();
  const card = cardOf(page, 'The Regatta Set');
  await expect(card).toContainText('1 member');
  await expect(card).toContainText('Seldom out of the water.');

  const { json } = await instance.api<{ groups: Array<{ instructions: string }> }>('/api/v1/groups');
  expect(json!.groups.map((group) => group.instructions)).toEqual(['Keep time with the others.']);
});

test('an address opens the group in place, and Edit does too', async ({ page, instance }) => {
  const { json } = await instance.api<{ group: { id: string } }>('/api/v1/groups', { method: 'POST', body: { name: 'The Night Post' } });
  await page.goto(`/aurora/groups/${json!.group.id}`);
  await expect(page.getByLabel('Group Name *')).toHaveValue('The Night Post');
  await page.getByRole('button', { name: 'Go back' }).click();
  await cardOf(page, 'The Night Post').getByRole('button', { name: 'Edit' }).click();
  await expect(editor(page)).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(2);
});

test('a group is dissolved only once it is confirmed', async ({ page, instance }) => {
  await instance.api('/api/v1/groups', { method: 'POST', body: { name: 'The Lapsed Choir' } });
  await openShelf(page);
  const card = cardOf(page, 'The Lapsed Choir');
  const ask = page.getByRole('alertdialog');
  await card.getByRole('button', { name: 'Delete The Lapsed Choir' }).click();
  await expect(ask).toContainText('Shall the group "The Lapsed Choir" be dissolved? This cannot be undone.');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Delete The Lapsed Choir' }).click();
  await ask.getByRole('button', { name: 'Delete group' }).click();
  await expect(page.getByText('Group deleted successfully!')).toBeVisible();
  await expect(card).toHaveCount(0);
});
