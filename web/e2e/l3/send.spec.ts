/**
 * One press of the mouse on Send sends (5.0 port, lane L3), however soon after
 * the last letter it comes. The presses are the mouse's own: a locator's click
 * would wait for the button to be lit.
 */

import type { Page } from '@playwright/test';

import { expect, recordedDifference, test, type Instance } from '../support/harness';
import type { ProviderStandIn } from '../support/provider-stand-in';
import { composer, line, makeChat, openChat, quiet, sendButton, speak } from './support';

const OPENING = 'The kettle is on.';
/** Plain words, a name still being completed, an emoji's, and a slash. */
const LINES = ['One.', 'A second line, rather longer.', 'Three, for @Perc', 'Four :smi', 'Five, and/or six'];

async function pressAfter(wait: number, { page, instance, provider }: { page: Page; instance: Instance; provider: ProviderStandIn }) {
  const chatId = await makeChat(instance, 'One Press');
  speak(provider, OPENING, 'Quite so.');
  await openChat(page, chatId, OPENING);
  for (const words of LINES) {
    await expect(composer(page)).toBeEditable();
    await composer(page).click();
    const at = (await sendButton(page).boundingBox())!;
    await page.keyboard.type(words);
    await page.waitForTimeout(wait);
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await expect(line(page, words)).toHaveCount(1);
    await expect(composer(page)).toHaveText('');
    await quiet(page);
  }
}

test('a click on Send sends the line, at a person’s pace', async ({ page, instance, provider }) => {
  await pressAfter(250, { page, instance, provider });
});

test.describe('straight after the last letter', () => {
  recordedDifference('React lights Send 100 ms after the last letter, and a click before that is lost (web/port/L3/divergences.md, "Send is lit")');

  test('a click on Send sends the line', async ({ page, instance, provider }) => {
    await pressAfter(50, { page, instance, provider });
  });
});
