/**
 * What other lanes draw in the Salon's slots (5.0 port, lane L3; the slots are
 * in `web/src/app/surfaces/salon/salon-places.ts`). Each runs on React and is
 * declared for the lane that fills its slot on Angular.
 */

import { expect, notPortedYet, test } from '../support/harness';
import { composer, line, makeChat, openChat, quiet, sendButton, speak } from './support';

const OPENING = 'The kettle is on.';

test.describe('the formatting toolbar', () => {
  notPortedYet('L8', 'the formatting toolbar over the composer (qt-formatting-toolbar)');

  test('composition mode has a toolbar, which makes the words bold', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'Chapter One');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await page.getByRole('button', { name: 'Switch to composition mode', exact: true }).click();
    await composer(page).click();
    await page.keyboard.type('It was raining');
    await page.keyboard.press('ControlOrMeta+a');
    await page.getByRole('button', { name: /^Bold/ }).click();
    await expect(composer(page).getByRole('strong')).toHaveText('It was raining');
  });
});

test.describe('passing a turn', () => {
  notPortedYet('L4', 'the turn actions behind Skip');

  test('Skip gives the turn to somebody else', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'After You');
    speak(provider, OPENING, 'If nobody else will.');
    await openChat(page, chatId, OPENING);
    // The opening has closed: until it has, React takes the pass and refuses the
    // turn that follows. Send, with something to send, is lit when it has.
    await composer(page).click();
    await page.keyboard.type('On second thoughts,');
    await expect(sendButton(page)).toBeEnabled();
    await page.getByRole('button', { name: 'Skip', exact: true }).click();
    await expect(line(page, 'If nobody else will.')).toBeVisible();
    await quiet(page);
  });
});
