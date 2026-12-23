/** The Salon's tools (5.0 port, lane L6): run by the operator, called by a character, and seen at work. */

import { expect, recordedDifference, test } from '../support/harness';
import type { StandInChatBody } from '../support/provider-stand-in';
import { action, composer, isTurn, latch, line, makeChat, openChat, quiet, say, speak, sendButton } from '../l3/support';
import { LOCKPICK, command, dialog, diceCards, fileInGeneral, hasResult } from './support';

const OPENING = 'The kettle is on.';

test.describe('in a column with no room for the Call Board', () => {
  // On the Call Board React prints a run's stored JSON where the column draws its card, so the card is looked for in the column.
  test.use({ viewport: { width: 900, height: 800 } });

  test('a tool is run from the dialog, and its result stands in the chat', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'A Quiet Wager');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);

    await command(page, 'tool');
    const list = dialog(page, 'Run Tool');
    await list.getByRole('textbox', { name: 'Search tools' }).fill('random');
    await list.getByRole('button', { name: /Random Number/ }).click();
    const form = dialog(page, /^Run Tool: /);
    await expect(form.getByRole('button', { name: 'Run Tool', exact: true })).toBeDisabled();
    await form.getByRole('spinbutton').first().fill('20');
    await form.getByRole('checkbox', { name: /Private \(whisper\)/ }).check();
    await form.getByRole('button', { name: 'Run Tool', exact: true }).click();
    await expect(form).toBeHidden();

    await page.getByRole('button', { name: /^Prospero tool run/ }).click();
    const card = diceCards(page);
    await expect(card).toContainText('Success');
    await expect(card).toContainText('whisper');
    await card.getByRole('button', { name: /Tool Response/ }).click();
    await expect(card).toContainText(/d20/);
  });
});

test('a command and Enter, typed without a pause, run the command and leave nothing behind', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'In Haste');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  const box = composer(page);
  await expect(box).toBeEditable();
  await box.click();
  await page.keyboard.type('/tool');
  await page.keyboard.press('Enter');
  const list = dialog(page, 'Run Tool');
  await expect(list).toBeVisible();
  await expect(box).toHaveText('');
  await expect(page.locator('.qt-typeahead-menu')).toHaveCount(0);

  // In the middle of a line, only the command goes.
  await list.getByRole('button', { name: 'Close' }).first().click();
  await expect(list).toBeHidden();
  await box.click();
  await page.keyboard.type('Then /tool');
  await page.keyboard.press('Enter');
  await expect(list).toBeVisible();
  await expect(box).toHaveText('Then');
  await expect(page.locator('.qt-typeahead-menu')).toHaveCount(0);
});

test.describe('on the Call Board', () => {
  recordedDifference('web/port/L6/divergences.md, "Other differences": React prints the run’s stored JSON there');
  test.use({ viewport: { width: 1600, height: 900 } });

  test('a run of the operator’s is drawn as its card', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'The Long Odds');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await command(page, 'roll');
    const form = dialog(page, /^Run Tool: /);
    await form.getByRole('spinbutton').first().fill('20');
    await form.getByRole('checkbox', { name: /Private \(whisper\)/ }).check();
    await form.getByRole('button', { name: 'Run Tool', exact: true }).click();
    await page.getByRole('button', { name: /^Prospero tool run/ }).click();
    const words = page.getByRole('region', { name: /^Prospero tool run/ });
    await expect(words).toContainText('Success');
    await expect(words).not.toContainText('"tool"');
    await words.getByRole('button', { name: /Tool Response/ }).click();
    await expect(words).toContainText(/d20/);
  });
});

test.describe('a form half filled', () => {
  recordedDifference('web/port/L6/divergences.md, "What a person has written is not lost where React loses it"');

  test('is closed only when told to', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'Second Thoughts');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await command(page, 'roll');
    const sides = dialog(page, /^Run Tool: /).getByRole('spinbutton').first();
    await sides.fill('12');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(sides).toHaveValue('12');
  });
});

test('dice are rolled from the gutter, and go with the next line', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Snake Eyes');
  speak(provider, OPENING, 'You have the devil’s luck.');
  await openChat(page, chatId, OPENING);

  await page.getByRole('button', { name: 'Random number generator', exact: true }).click();
  await page.getByRole('button', { name: 'Increase d6 count' }).click();
  await page.getByRole('menuitem', { name: 'Roll 2d6' }).click();
  await expect(page.getByRole('menuitem', { name: 'Roll 2d6' })).toBeHidden();
  const waiting = page.getByRole('button', { name: /^Remove tool result .*2d6/ });
  await expect(waiting).toHaveCount(1);
  await sendButton(page).click();

  await expect(line(page, 'devil’s luck')).toBeVisible();
  await quiet(page);
  await expect(waiting).toHaveCount(0);
  await expect(diceCards(page)).toHaveCount(1);
  await expect(diceCards(page)).toContainText('Success');
});

test('a character’s call is seen while it is made, and stays in the character’s line', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Oracle of the Die');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);

  const pause = latch();
  provider.reply = (body: StandInChatBody) => {
    if (!isTurn(body)) return '{}';
    if (!hasResult(body)) return { text: 'Let us consult the die.', toolCalls: [{ name: 'rng', arguments: { type: 6, rolls: 1 } }] };
    return { text: 'The die has spoken, and so have I.', after: 2, until: pause.settled };
  };
  await say(page, 'Shall we go to the coast?');
  const pending = page.locator('.qt-chat-pending-tools');
  await expect(pending).toContainText('rng');
  await expect(pending).toContainText('Complete');
  pause.release();
  await quiet(page);

  await expect(pending).toHaveCount(0);
  const reply = line(page, 'The die has spoken');
  await expect(reply.locator('.qt-chat-tool-embedded')).toHaveCount(1);
  await expect(reply).toContainText('Random Number Generator');
  await reply.getByRole('button', { name: /Tool Request/ }).click();
  await expect(reply).toContainText('"type": 6');
  await expect(action(reply, 'Copy message')).toBeVisible();
});

test('an answerer’s work is shown while the chat waits on it', async ({ page, instance, provider }) => {
  const { json } = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name: 'Inez Marrow' } });
  await instance.api(`/api/v1/characters/${json!.character.id}`, { method: 'PUT', body: { canBeCarina: true } });
  const chatId = await makeChat(instance, 'A Question for the Archive');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);

  const pause = latch();
  const isQuestion = (body: StandInChatBody) => isTurn(body) && JSON.stringify(body.messages).includes('Inez Marrow') && !JSON.stringify(body.messages).includes(OPENING);
  provider.reply = (body: StandInChatBody) => {
    if (!isQuestion(body)) return isTurn(body) ? 'Quite so.' : '{}';
    if (!hasResult(body)) return { toolCalls: [{ name: 'rng', arguments: { type: 'flip_coin' } }] };
    return { text: 'Third shelf, behind the almanacks.', after: 1, until: pause.settled };
  };
  await expect(composer(page)).toBeEditable();
  await composer(page).click();
  await page.keyboard.insertText('@Inez Marrow: Where is the lamp kept?');
  await sendButton(page).click();

  const log = page.getByRole('region', { name: 'Enquiries under way' });
  await expect(log).toContainText('Inez Marrow is looking into the matter…');
  await expect(log.getByRole('listitem')).toHaveCount(1);
  pause.release();
  await expect(page.getByText('Third shelf, behind the almanacks.')).toBeVisible();
  await expect(log).toBeHidden();
  await quiet(page);
});

test('a custom tool is set and run from the wand, and its settings are kept', async ({ page, instance, provider }) => {
  await fileInGeneral(instance, 'Tools/unlock.tool.json', LOCKPICK);
  const chatId = await makeChat(instance, 'The Strongroom');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);

  const wand = page.getByRole('button', { name: 'Custom tools', exact: true });
  await wand.click();
  await dialog(page, "Pascal's Table").getByRole('button', { name: /^Force the Lock Attempt|^Force the Lock.*Attempt/ }).first().click();
  const form = dialog(page, 'Run Force the Lock');
  // The fields stand apart: 24 pixels, and the four a box is set down in its line.
  const gap = async () => {
    const [above, below] = await Promise.all([form.getByRole('spinbutton', { name: /bonus/ }).boundingBox(), form.getByRole('checkbox', { name: /quiet/ }).boundingBox()]);
    return Math.round(below!.y - above!.y - above!.height);
  };
  await expect.poll(gap).toBe(28);
  await form.getByRole('spinbutton', { name: /bonus/ }).fill('5');
  await form.getByRole('button', { name: 'Run Force the Lock' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText('The lock clicks open.')).toBeVisible();

  await wand.click();
  await expect(dialog(page, 'Run Force the Lock').getByRole('spinbutton', { name: /bonus/ })).toHaveValue('5');
});

test('a preset is set aside and dealt back', async ({ page, instance, provider }) => {
  await fileInGeneral(instance, 'Tools/unlock.tool.json', LOCKPICK);
  const chatId = await makeChat(instance, 'Old Habits');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await command(page, 'unlock');
  const form = dialog(page, 'Run Force the Lock');
  const bonus = form.getByRole('spinbutton', { name: /bonus/ });
  await bonus.fill('7');
  await expect(bonus).toHaveValue('7');
  await form.getByRole('textbox', { name: 'Name to save this preset under' }).fill('bold');
  await form.getByRole('button', { name: 'Save preset' }).click();
  await expect(page.getByText(/Preset “bold” filed in/)).toBeVisible();
  await form.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect(bonus).toHaveValue('0');
  const saved = form.getByRole('combobox', { name: /Load a saved preset/ });
  await expect(saved).toContainText('bold');
  await saved.selectOption('bold');
  await expect(bonus).toHaveValue('7');
});
