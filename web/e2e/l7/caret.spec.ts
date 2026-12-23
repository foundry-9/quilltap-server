/**
 * "Keep editing" goes back to the words, with the caret where it was: the
 * discard question over a dialog with a rich editor in it (5.0 port, lane L7).
 */

import type { Locator, Page } from '@playwright/test';

import { card, makeCharacter, openPage, section } from '../l11/arrange';
import { expect, recordedDifference, test } from '../support/harness';
import { OPENING, keepRecord, openNewChat } from './support';

recordedDifference('React throws the words of these three away at an Escape (web/port/L7/divergences.md, "What a person has written")');

/** Type, with the caret left inside the words; Escape; keep editing; and type on without a click. */
async function typeOn(page: Page, body: Locator): Promise<void> {
  await body.click();
  await page.keyboard.type('The ferry late');
  await expect(body).toHaveText('The ferry late');
  for (let step = 0; step < 4; step += 1) await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Escape');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(body).toBeFocused();
  await page.keyboard.type('is ');
  await expect(body).toHaveText('The ferry is late');
}

test('a paste with an Escape on its heels is asked about, not lost', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Edwin Sorrel');
  await openPage(page, made, 'Edwin Sorrel');
  await section(page, 'History');
  await page.getByRole('button', { name: /^Memories/ }).click();
  await card(page, 'Memories').getByRole('button', { name: 'Add Memory' }).click();
  const body = page.getByRole('dialog', { name: 'Add Memory' }).getByRole('textbox', { name: 'Memory content' });
  await body.click();
  // Both in one task, which no two of Playwright's own keys are.
  await body.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'The bell was stolen.');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  await page.getByRole('alertdialog').getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(body).toHaveText('The bell was stolen.');
});

test('in a letter', async ({ page, instance, provider }) => {
  keepRecord(provider, OPENING, {});
  await openNewChat(page, instance, 'Interrupted');
  await page.getByRole('button', { name: 'Post a letter', exact: true }).click();
  await typeOn(page, page.getByRole('dialog', { name: 'Compose Mail' }).getByRole('textbox', { name: 'The body of your letter' }));
});

test('in a note to the cast', async ({ page, instance, provider }) => {
  keepRecord(provider, OPENING, {});
  await openNewChat(page, instance, 'A Word in Your Ear');
  await page.getByRole('button', { name: 'Inform the cast', exact: true }).click();
  await typeOn(page, page.getByRole('dialog', { name: 'Inform the cast' }).getByRole('textbox', { name: 'What they are told', exact: true }));
});

test('in a memory', async ({ page, instance }) => {
  const made = await makeCharacter(instance, 'Harriet Sorrel');
  await openPage(page, made, 'Harriet Sorrel');
  await section(page, 'History');
  await page.getByRole('button', { name: /^Memories/ }).click();
  await card(page, 'Memories').getByRole('button', { name: 'Add Memory' }).click();
  await typeOn(page, page.getByRole('dialog', { name: 'Add Memory' }).getByRole('textbox', { name: 'Memory content' }));
});
