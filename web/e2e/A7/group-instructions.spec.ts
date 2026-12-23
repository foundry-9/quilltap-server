/**
 * The rich editor where a surface mounts it for a document (5.0 port, row A7):
 * a group's instructions, which open empty on a new group. Both apps have the
 * field, and both must save the same Markdown for the same keys.
 */

import { expect, test } from '../support/harness';

test('Enter in a new group\'s empty instructions, then a letter, saves a blank line and the letter', async ({ page, instance }) => {
  const { json } = await instance.api<{ group: { id: string } }>('/api/v1/groups', { method: 'POST', body: { name: 'The Lamplighters' } });
  await page.goto(`/aurora/groups/${json!.group.id}`);
  await expect(page.getByLabel('Group Name *')).toHaveValue('The Lamplighters');

  await page.getByRole('textbox', { name: 'Group instructions' }).click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('x');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Group updated successfully!')).toBeVisible();

  const saved = await instance.api<{ groups: Array<{ instructions: string }> }>('/api/v1/groups');
  expect(saved.json!.groups.map((group) => group.instructions)).toEqual(['\nx']);
});
