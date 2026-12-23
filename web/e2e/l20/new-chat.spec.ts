/**
 * The New Chat dialog's scenario box (5.0 port, lane L20): the dropdown, the
 * browser behind "Browse all scenarios…", and the Host's scene used as the
 * chat's own. The dialog is lane L2's; what is mounted in it is this lane's.
 */

import { expect, notPortedYet, test } from '../support/harness';
import { builder, file, sendTheHost } from './shelf';

notPortedYet('L2', "the New Chat dialog's scenario slots");

const ODILE = 'Odile Marchbanks';
const TOBIAS = 'Tobias Fenn';

test.beforeEach(async ({ page, instance }) => {
  const { json } = await instance.api<{ characters: Array<{ name: string }> }>('/api/v1/characters');
  if (!json?.characters.some((character) => character.name === ODILE)) {
    for (const name of [ODILE, TOBIAS]) {
      const made = await instance.api<{ character: { id: string } }>('/api/v1/characters', {
        method: 'POST',
        body: { name, description: `${name}, of the company.`, controlledBy: 'llm' },
      });
      if (name === TOBIAS) {
        await instance.api(`/api/v1/characters/${made.json?.character.id}/scenarios`, {
          method: 'POST',
          body: { title: 'The Lamp Room', content: 'Brass, oil and a *very* small stool.' },
        });
      }
    }
    await file(instance, { filename: 'moor', name: 'The Moor', body: 'Fog to the knees.' });
  }
  await page.goto('/workspace?open=salon-list');
  await page.getByRole('link', { name: 'New Chat', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(ODILE) }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'More options' }).click();
});

test('a scenario is picked from the list, and another from every shelf', async ({ page }) => {
  const picker = page.getByRole('combobox', { name: 'Starting Scenario (Optional)' });
  await picker.selectOption({ label: 'The Moor' });
  await expect(page.getByText('Fog to the knees.')).toBeVisible();

  await picker.selectOption({ label: 'Browse all scenarios…' });
  const shelves = page.getByRole('dialog', { name: 'Every scene on every shelf' });
  await expect(shelves.getByRole('searchbox', { name: 'Search scenarios' })).toBeFocused();
  // Asking to browse is not a pick.
  await expect(picker).toHaveValue('general:Scenarios/moor.md');
  await page.keyboard.type('lamp');
  await expect(shelves.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(shelves.getByRole('option', { name: /The Lamp Room/ })).toHaveAttribute('aria-selected', 'true');
  await expect(shelves.getByRole('emphasis')).toHaveText('very');
  await shelves.getByRole('button', { name: 'Use this scenario' }).click();
  await expect(shelves).toBeHidden();
  await expect(picker.getByRole('option', { selected: true })).toHaveText('Tobias Fenn › The Lamp Room');
  await expect(page.getByText('Brass, oil and a *very* small stool.')).toBeVisible();
});

test("the Host's scene becomes the chat's own", async ({ page, provider }) => {
  await page.getByRole('button', { name: 'Ask the Host to set the scene' }).click();
  await expect(builder(page).getByRole('radio', { name: 'In-world' })).toBeChecked();
  provider.reply = 'A kettle ticks on the stove.';
  await sendTheHost(page, 'the pilot house', 'before dawn');
  await expect(builder(page).getByRole('textbox', { name: 'The scene', exact: true })).toHaveText('A kettle ticks on the stove.');
  await builder(page).getByRole('button', { name: 'Use this scene' }).click();
  await expect(builder(page)).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Starting scenario', exact: true })).toHaveText('A kettle ticks on the stove.');
});
