/** What the character page draws and opens that other lanes port. A declaration that something is not ported goes when its lane lands. */

import { expect, notPortedYet, test } from '../support/harness';
import { card, makeCharacter, openPage, read, section } from './arrange';

test.describe('the kind of character', () => {
  test('is chosen in Facts and saves at once', async ({ page, instance }) => {
    const made = await makeCharacter(instance, 'Edwin Sorrel');
    await openPage(page, made, 'Edwin Sorrel');
    await card(page, 'Facts').getByRole('radio', { name: /Assistant/ }).click();
    await expect.poll(async () => (await read(instance, made.id)).kind).toBe('assistant');
  });
});

test.describe('the AI Wizard', () => {
  test('opens from Generate', async ({ page, instance }) => {
    const made = await makeCharacter(instance, 'Edith Sorrel');
    await openPage(page, made, 'Edith Sorrel');
    await page.getByRole('button', { name: 'Generate' }).click();
    await page.getByRole('menuitem', { name: 'AI Wizard…' }).click();
    await expect(page.getByRole('dialog', { name: /Wizard/ })).toBeVisible();
  });
});

test.describe('the memories', () => {
  notPortedYet('L7', "the Commonplace Book's list, in the character page's History");
  test('are listed in History', async ({ page, instance }) => {
    const made = await makeCharacter(instance, 'Harriet Sorrel');
    await openPage(page, made, 'Harriet Sorrel');
    await section(page, 'History');
    await page.getByRole('button', { name: /^Memories/ }).click();
    await expect(card(page, 'Memories').getByPlaceholder(/Search memories/)).toBeVisible();
  });
});
