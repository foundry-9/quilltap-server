/**
 * A conversation in the Salon (5.0 port, lane L3): sending a line and reading
 * the reply as it comes, stopping it, asking again and choosing between the
 * answers, changing a line, sending a file with one, and a reply that never
 * came.
 */

import { expect, recordedDifference, test } from '../support/harness';
import { action, composer, isTurn, latch, line, makeChat, openChat, quiet, say, sendButton, speak, stopButton } from './support';

const OPENING = 'The kettle is on.';

test('a line is sent, and the reply is read as it comes', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Tea at Four');
  const pause = latch();
  speak(provider, OPENING, { text: 'One lump or two, my dear?', after: 3, until: pause.settled });
  await openChat(page, chatId, OPENING);

  await say(page, 'Sugar, if you please.');
  await expect(line(page, 'Sugar, if you please.')).toBeVisible();
  await expect(composer(page)).toHaveText('');
  await expect(page.getByText('One lump or')).toBeVisible();
  await expect(page.getByText('two, my dear?')).toHaveCount(0);
  await expect(stopButton(page)).toBeEnabled();

  pause.release();
  await expect(line(page, 'One lump or two, my dear?')).toHaveCount(1);
  await quiet(page);

  await page.reload();
  await expect(line(page, 'Sugar, if you please.')).toHaveCount(1);
  await expect(line(page, 'One lump or two, my dear?')).toHaveCount(1);
});

test('Enter sends, and Shift+Enter breaks the line', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Long Letter');
  speak(provider, OPENING, 'Two lines, I see.');
  await openChat(page, chatId, OPENING);

  await composer(page).click();
  await page.keyboard.type('Dear sir,');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('the roof is off.');
  // The last turn has closed: until it has, React refuses Enter aloud.
  await expect(sendButton(page)).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(line(page, 'Two lines, I see.')).toBeVisible();
  await expect(line(page, 'Dear sir,')).toContainText('the roof is off.');
});

test('a reply is stopped, and what was said by then is kept', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'An Interruption');
  const never = latch();
  speak(provider, OPENING, { text: 'I was about to explain the whole affair of the emerald.', after: 5, until: never.settled });
  await openChat(page, chatId, OPENING);

  await say(page, 'Go on.');
  await expect(page.getByText('I was about to explain')).toBeVisible();
  await stopButton(page).click();
  await quiet(page);
  await expect(line(page, 'I was about to explain')).toHaveCount(1);
  await expect(page.getByText('emerald')).toHaveCount(0);

  await page.reload();
  await expect(line(page, 'I was about to explain')).toHaveCount(1);
  never.release();
});

test('a reply is asked for again, and each answer can be had back', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Second Thoughts');
  speak(provider, OPENING, 'Never on a Sunday.', 'Only on a Sunday.');
  await openChat(page, chatId, OPENING);
  await say(page, 'When may I call?');
  await expect(line(page, 'Never on a Sunday.')).toBeVisible();
  await quiet(page);

  await action(line(page, 'Never on a Sunday.'), 'Regenerate response').click();
  const second = line(page, 'Only on a Sunday.');
  await expect(second).toBeVisible();
  await expect(second).toContainText('2/2');
  // Re-rolled, and read again: until then React turns back to the new answer.
  await expect(composer(page)).toBeEditable();
  await expect(line(page, 'Never on a Sunday.')).toHaveCount(0);

  await action(second, 'Previous response').click();
  const first = line(page, 'Never on a Sunday.');
  await expect(first).toContainText('1/2');
  await expect(action(first, 'Previous response')).toBeDisabled();
  await action(first, 'Next response').click();
  await expect(line(page, 'Only on a Sunday.')).toBeVisible();
});

test('a line is changed, and one is deleted', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Corrections');
  speak(provider, OPENING, 'Noted.');
  await openChat(page, chatId, OPENING);
  await say(page, 'The train leaves at nine.');
  await expect(line(page, 'Noted.')).toBeVisible();
  await quiet(page);
  // The saved line, and not the bubble it was sent as.
  await expect(line(page, 'The train leaves at nine.')).not.toHaveAttribute('data-message-id', /^temp-/);

  await action(line(page, 'The train leaves at nine.'), 'Edit message').click();
  const editor = page.getByRole('textbox', { name: 'Edit message', exact: true });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('The train leaves at ten.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(line(page, 'The train leaves at ten.')).toHaveCount(1);
  await expect(editor).toHaveCount(0);

  await action(line(page, 'Noted.'), 'Delete message').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete message', exact: true }).click();
  await expect(line(page, 'Noted.')).toHaveCount(0);

  await page.reload();
  await expect(line(page, 'The train leaves at ten.')).toHaveCount(1);
  await expect(line(page, 'Noted.')).toHaveCount(0);
});

test.describe('a line the server has not given back yet', () => {
  recordedDifference('React opens an editor that goes, with its words, when the saved line comes (web/port/L3/divergences.md, "What a person has written")');

  test('is changed only once it is saved, and the editor stays', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'Too Soon');
    speak(provider, OPENING, 'Noted.');
    await openChat(page, chatId, OPENING);
    // The reads that bring the saved line, held back.
    const held = latch();
    await page.route(
      (url) => url.searchParams.get('action') === 'transcript' || url.pathname === `/api/v1/chats/${chatId}`,
      async (route) => {
        await held.settled;
        await route.fallback();
      },
    );
    await say(page, 'The train leaves at nine.');
    const mine = line(page, 'The train leaves at nine.');
    await expect(action(mine, 'Edit message')).toBeDisabled();
    await expect(action(mine, 'Delete message')).toBeDisabled();
    held.release();

    await action(mine, 'Edit message').click();
    const editor = page.getByRole('textbox', { name: 'Edit message', exact: true });
    await editor.press('End');
    await page.keyboard.type(' Or so I am told.');
    await quiet(page);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(line(page, 'The train leaves at nine. Or so I am told.')).toHaveCount(1);
    await expect(editor).toHaveCount(0);
  });
});

test('a file goes with a line', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Enclosure');
  speak(provider, OPENING, 'I have read it twice.');
  await openChat(page, chatId, OPENING);

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Attach file', exact: true }).click();
  await (await chooser).setFiles({ name: 'inventory.txt', mimeType: 'text/plain', buffer: Buffer.from('Three umbrellas, one owner.') });
  await expect(page.getByRole('button', { name: 'Remove attachment inventory.txt' })).toBeVisible();
  await say(page, 'See the enclosed.');
  await expect(line(page, 'I have read it twice.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove attachment inventory.txt' })).toHaveCount(0);
  const heard = JSON.stringify(provider.chatRequests.filter(isTurn).at(-1)?.messages);
  expect(heard).toContain('Three umbrellas, one owner.');
});

test('a reply that never came says why, beside Resend', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Lost Post');
  speak(provider, OPENING, { status: 400, message: 'The line to the coast is down.' });
  await openChat(page, chatId, OPENING);

  await say(page, 'Any news from the coast?');
  const mine = line(page, 'Any news from the coast?');
  await expect(mine).toContainText('The reply went astray:');
  await expect(mine).toContainText('The line to the coast is down.');
  await expect(action(mine, 'Resend this message')).toBeVisible();

  speak(provider, 'All quiet on the coast.');
  await action(mine, 'Resend this message').click();
  await expect(composer(page)).toHaveText('Any news from the coast?');
  await sendButton(page).click();
  await expect(line(page, 'All quiet on the coast.')).toBeVisible();
  await expect(line(page, 'Any news from the coast?')).toHaveCount(1);
});

test.describe('stopped before it is sent', () => {
  recordedDifference('React loses a line stopped before the server has it (web/port/L3/divergences.md, "What a person has written")');

  test('a line stopped before the server has it is back in the composer', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'The Slow Post');
    speak(provider, OPENING, 'It arrived.');
    await openChat(page, chatId, OPENING);
    const held = latch();
    const isTurnPost = (url: URL) => url.pathname === '/api/v1/messages' && url.searchParams.get('chatId') === chatId;
    await page.route(isTurnPost, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await held.settled;
      return route.abort().catch(() => undefined);
    });
    await say(page, 'A precious paragraph.');
    await expect(line(page, 'A precious paragraph.')).toBeVisible();
    await stopButton(page).click();
    await expect(composer(page)).toHaveText('A precious paragraph.');
    await expect(line(page, 'A precious paragraph.')).toHaveCount(0);
    held.release();
    await page.unroute(isTurnPost);

    // Kept over a reload too, and sent like any other.
    await page.reload();
    await expect(composer(page)).toHaveText('A precious paragraph.');
    await sendButton(page).click();
    await expect(line(page, 'A precious paragraph.')).toHaveCount(1);
    await expect(composer(page)).toHaveText('');
  });
});
