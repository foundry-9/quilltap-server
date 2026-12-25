/** The Commonplace Book on a character's page, and a project's running history (5.0 port, lane L7). */

import { card, makeCharacter, openPage, section } from '../l11/arrange';
import { makeProject, openCard, openProject } from '../l17/arrange';
import { expect, test } from '../support/harness';

test('a memory is written by hand, corrected and torn out', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Harriet Sorrel');
  await openPage(page, made, 'Harriet Sorrel');
  await section(page, 'History');
  await page.getByRole('button', { name: /^Memories/ }).click();
  const memories = card(page, 'Memories');
  await expect(memories.getByText('No memories yet')).toBeVisible();
  await memories.getByRole('button', { name: 'Add Memory' }).click();
  const editor = page.getByRole('dialog', { name: 'Add Memory' });
  await editor.getByRole('textbox', { name: /^Summary/ }).fill('The ferry runs late on Tuesdays');
  await editor.getByRole('textbox', { name: 'Memory content' }).click();
  await page.keyboard.type('It has done so since the bell was stolen.');
  await editor.getByRole('textbox', { name: 'Keywords' }).fill('ferry, bell');
  await editor.getByRole('button', { name: 'Create Memory' }).click();
  await expect(editor).toHaveCount(0);
  await expect(memories.getByText('It has done so since the bell was stolen.')).toBeVisible();
  await expect(memories.locator('.qt-card').getByText('Manual', { exact: true })).toBeVisible();

  await memories.getByRole('button', { name: 'Edit', exact: true }).click();
  const again = page.getByRole('dialog', { name: 'Edit Memory' });
  await again.getByRole('textbox', { name: /^Summary/ }).fill('The ferry runs late on Fridays');
  await again.getByRole('button', { name: 'Save Changes' }).click();
  await expect(memories.getByText('The ferry runs late on Fridays')).toBeVisible();

  await memories.getByRole('textbox', { name: 'Search memories' }).fill('zeppelin');
  await expect(memories.getByText('No memories match your search')).toBeVisible();
  await memories.getByRole('textbox', { name: 'Search memories' }).fill('');
  await memories.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete memory' }).click();
  await expect(memories.getByText('No memories yet')).toBeVisible();
});

test('maintenance is rehearsed for a character', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Edwin Sorrel');
  await instance.api('/api/v1/memories', {
    method: 'POST',
    body: { characterId: made.id, summary: 'The bell is brass', content: 'The bell is brass, and dented.' },
  });
  await openPage(page, made, 'Edwin Sorrel');
  await section(page, 'History');
  await page.getByRole('button', { name: /^Memories/ }).click();
  await card(page, 'Memories').getByRole('button', { name: 'Maintenance' }).click();
  const dialog = page.getByRole('dialog', { name: 'Memory Maintenance' });
  await dialog.getByRole('button', { name: 'Dry run' }).click();
  await expect(dialog.getByText(/^rehearsed · /).first()).toBeVisible();
});

test('a project begins to keep a history, and its sweep is switched off', async ({ page, instance }) => {
  const id = await makeProject(instance, 'The Lighthouse Papers');
  await openProject(page, id, 'The Lighthouse Papers');
  const history = await openCard(page, 'History');
  await history.getByRole('button', { name: 'Keep a history' }).click();
  const daily = history.getByRole('checkbox', { name: 'Sweep daily' });
  await expect(daily).toBeChecked();
  await expect(history.getByText('Nothing awaits your review.')).toBeVisible();
  await daily.click();
  await expect(daily).not.toBeChecked();
  await expect
    .poll(async () => (await instance.api<{ history: { sweepEnabled: boolean } }>(`/api/v1/projects/${id}?action=history`)).json!.history.sweepEnabled)
    .toBe(false);
});

test('Search & Replace rewrites a character’s memories', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Edith Sorrel');
  await instance.api('/api/v1/memories', {
    method: 'POST',
    body: { characterId: made.id, summary: 'The lamp is out', content: 'The lamp in the boathouse is out.' },
  });
  await openPage(page, made, 'Edith Sorrel');
  await section(page, 'History');
  await page.getByRole('button', { name: /^Search & Replace/ }).click();
  const dialog = page.getByRole('dialog', { name: /Search/ });
  await dialog.getByRole('textbox', { name: /Find/ }).fill('boathouse');
  await dialog.getByRole('textbox', { name: /Replace/ }).fill('greenhouse');
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.getByRole('checkbox', { name: /understand/ }).click();
  await dialog.getByRole('button', { name: 'Replace All' }).click();
  await expect(dialog.getByText(/Successfully updated/)).toBeVisible();
  const { json } = await instance.api<{ memories: Array<{ content: string }> }>(`/api/v1/memories?characterId=${made.id}`);
  expect(json!.memories.map(({ content }) => content)).toEqual(['The lamp in the greenhouse is out.']);
});
