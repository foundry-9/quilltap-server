/**
 * One press of the mouse on Send sends (5.0 port, lane L3), however soon after
 * the last letter it comes. The presses are the mouse's own: a locator's click
 * would wait for the button to be lit.
 */

import type { Page } from '@playwright/test';

import { expect, recordedDifference, test, type Instance } from '../support/harness';
import type { ProviderStandIn } from '../support/provider-stand-in';
import { composer, latch, line, makeChat, openChat, quiet, say, sendButton, speak, stopButton } from './support';

const OPENING = 'The kettle is on.';
/** Plain words, a name still being completed, an emoji's, and a slash. */
const LINES = ['One.', 'A second line, rather longer.', 'Three, for @Perc', 'Four :smi', 'Five, and/or six'];

async function press(when: 'lit' | 'at once', { page, instance, provider }: { page: Page; instance: Instance; provider: ProviderStandIn }) {
  const chatId = await makeChat(instance, 'One Press');
  speak(provider, OPENING, 'Quite so.');
  await openChat(page, chatId, OPENING);
  for (const words of LINES) {
    await expect(composer(page)).toBeEditable();
    await composer(page).click();
    const at = (await sendButton(page).boundingBox())!;
    await page.keyboard.type(words);
    if (when === 'lit') await expect(sendButton(page)).toBeEnabled();
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await expect(line(page, words)).toHaveCount(1);
    await expect(composer(page)).toHaveText('');
    await quiet(page);
  }
}

test('a click on Send sends the line, once it is lit', async ({ page, instance, provider }) => {
  await press('lit', { page, instance, provider });
});

test.describe('straight after the last letter', () => {
  recordedDifference('React lights Send 100 ms after the last letter, and a click before that is lost (web/port/L3/divergences.md, "Send is lit")');

  test('a click on Send sends the line', async ({ page, instance, provider }) => {
    await press('at once', { page, instance, provider });
  });
});

test.describe('while the last turn is closing', () => {
  recordedDifference('React dims Send, and shuts the composer after a send, until the chat has been read again (web/port/L3/divergences.md, "A line sent as the last turn closes")');

  test('a line is typed and sent, and goes when the floor is free', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'Hard on the Heels');
    speak(provider, OPENING, 'Quite so.', 'If you insist.');
    await openChat(page, chatId, OPENING);
    await expect(sendButton(page)).toBeDisabled();
    // The read that ends a turn, held back.
    const held = latch();
    await page.route(
      (url) => url.pathname === `/api/v1/chats/${chatId}` && url.search === '',
      async (route) => {
        await held.settled;
        await route.fallback();
      },
    );
    await say(page, 'First.');
    await expect(line(page, 'Quite so.')).toBeVisible();
    await expect(stopButton(page)).toBeDisabled();

    await composer(page).click();
    await page.keyboard.type('And another thing.');
    const at = (await sendButton(page).boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    held.release();
    await expect(line(page, 'If you insist.')).toBeVisible();
    await expect(line(page, 'And another thing.')).toHaveCount(1);
    await expect(composer(page)).toHaveText('');
  });
});
