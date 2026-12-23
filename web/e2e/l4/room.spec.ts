/**
 * The company at the table (5.0 port, lane L4): whose turn it is and how turns
 * are taken, asking somebody to speak, raising a hand, and speaking as a
 * character of the company.
 */

import type { Page } from '@playwright/test';

import { expect, recordedDifference, test } from '../support/harness';
import { turnClosed, card, composer, drawer, kept, latch, line, makeChat, mode, openChat, openDrawer, PLAYED, quiet, say, seatOf, speak, THIRD, VOICED } from './support';

/** The banner's Skip. The operator's own card in the drawer, which comes after it, has another. */
const skipOverComposer = (page: Page) => page.getByRole('button', { name: 'Skip', exact: true }).first();

const OPENING = 'The kettle is on.';

test('Turns mode gives everybody one turn, and Next Round gives them another', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Round the Table', [THIRD]);
  speak(provider, OPENING, 'One.', 'Two.', 'Three.');
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await expect(mode(page, 'Normal')).toBeChecked();
  await mode(page, 'Turns').click();
  await expect(mode(page, 'Turns')).toBeChecked();
  await expect(page.getByText('Turns: everyone has their say once, then the room waits for you')).toBeVisible();
  await expect.poll(async () => (await kept(instance, chatId)).turnMode).toBe('turns');

  await say(page, 'Your news, everybody?');
  // Whoever spoke first in the opening has had their say, so one line ends the round.
  await expect(line(page, 'One.')).toBeVisible();
  await expect(page.getByText('The round is complete — everyone has had their say. Post a line, or press Next Round in the sidebar.')).toBeVisible();
  await quiet(page);
  await expect(line(page, 'Two.')).toHaveCount(0);

  await drawer(page).getByRole('button', { name: 'Next Round' }).click();
  // The round opens on whoever it opens on: where that is the operator, they pass, and somebody else speaks.
  const mine = page.getByText('The floor is yours — post a line, or skip your turn.');
  await expect(line(page, 'Two.').or(mine)).toBeVisible();
  if (await mine.isVisible()) await skipOverComposer(page).click();
  await expect(line(page, 'Two.')).toBeVisible();
  await quiet(page);
});

test('Next Round has a character speak, where the operator plays nobody', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'Without a Chair', [THIRD]);
  speak(provider, OPENING, 'One.', 'Two.', 'Three.');
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await turnClosed(page, ui);
  await mode(page, 'Turns').click();
  await expect.poll(async () => (await kept(instance, chatId)).turnMode).toBe('turns');
  await card(page, PLAYED).getByRole('combobox', { name: `Connection profile for ${PLAYED}` }).selectOption({ index: 2 });
  await expect(page.getByRole('note').filter({ hasText: 'You have not taken a seat at this table' })).toBeVisible();
  await expect(line(page, 'One.')).toHaveCount(0);
  await drawer(page).getByRole('button', { name: 'Next Round' }).click();
  await expect(line(page, 'One.')).toBeVisible();
});

test('a room is paused, and set going again', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'A Pause for Breath');
  speak(provider, OPENING, 'I thought you would never ask.', 'As I was saying.');
  await openChat(page, chatId, OPENING);
  await page.getByRole('button', { name: 'Pause auto-responses' }).click();
  await expect(page.getByRole('button', { name: 'Resume auto-responses' })).toBeVisible();
  await say(page, 'Is anybody there?');
  await expect(page.getByText('Your remark is in the record. The room stays paused — nudge a character for a single turn, or press Resume.')).toBeVisible();
  await quiet(page);
  await expect(line(page, 'I thought you would never ask.')).toHaveCount(0);

  await openDrawer(page);
  await expect(mode(page, 'Manual')).toBeChecked();
  await card(page, VOICED).getByRole('button', { name: 'Nudge' }).click();
  await expect(line(page, 'I thought you would never ask.')).toBeVisible();
  await quiet(page);
  expect((await kept(instance, chatId)).isPaused).toBe(true);

  await mode(page, 'Normal').click();
  await expect.poll(async () => (await kept(instance, chatId)).isPaused).toBe(false);
  await say(page, 'Do go on.');
  await expect(line(page, 'As I was saying.')).toBeVisible();
  await quiet(page);
});

test('Stop pauses a room, and Resume lets the next line be answered', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Interrupted');
  const held = latch();
  speak(provider, OPENING, { text: 'It was a long and winding road, my dear.', after: 3, until: held.settled }, 'Quite right.');
  await openChat(page, chatId, OPENING);
  await say(page, 'Tell me a story.');
  await expect(page.getByText('It was a')).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('Stopped. The floor is yours, and the room is paused.')).toBeVisible();
  held.release();
  await quiet(page);
  await page.getByRole('button', { name: 'Resume auto-responses' }).click();
  await expect(page.getByText('Auto-responses resumed')).toBeVisible();
  await say(page, 'A shorter one.');
  await expect(line(page, 'Quite right.')).toBeVisible();
  await quiet(page);
});

test('a raised hand is shown, and lowered', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Point of Order');
  const held = latch();
  speak(provider, OPENING, { text: 'Now where was I, before all this?', after: 3, until: held.settled }, 'Then I shall be brief.');
  await openChat(page, chatId, OPENING);
  await say(page, 'The minutes, please.');
  await expect(page.getByText('Now where was')).toBeVisible();
  await page.getByRole('button', { name: 'Raise your hand to interrupt' }).click();
  await expect(page.getByText('Hand raised — the next speaker will be asked to yield')).toBeVisible();
  // The composer's own button and the chip's both lower it.
  await expect(page.getByRole('button', { name: 'Lower your hand', exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: 'Lower your hand', exact: true }).first().click();
  await expect(page.getByText('Hand raised — the next speaker will be asked to yield')).toBeHidden();

  // The server has the hand before the line ends: one that comes after it is told that nobody is speaking.
  const raised = page.waitForResponse((response) => new URL(response.url()).searchParams.get('action') === 'raise-hand' && response.request().postDataJSON().raised === true);
  await page.getByRole('button', { name: 'Raise your hand to interrupt' }).click();
  await raised;
  held.release();
  await quiet(page);
  await expect(page.getByText('The room fell quiet before anyone was asked — the floor is yours')).toBeVisible();
  await page.getByRole('button', { name: 'Dismiss the raised-hand note' }).click();
  await expect(page.getByText('The room fell quiet before anyone was asked — the floor is yours')).toBeHidden();
});

test('a character is spoken as, and given back', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Understudy', [THIRD]);
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await turnClosed(page, ui);
  await card(page, VOICED).getByRole('button', { name: `Speak as ${VOICED}`, exact: true }).click();
  await expect(page.getByText(`Now speaking as ${VOICED}`)).toBeVisible();
  // Taken over, they are queued and never nudged.
  await expect(card(page, VOICED).getByRole('button', { name: 'Queue', exact: true })).toBeVisible();
  const seat = (await seatOf(instance, chatId, VOICED))!;
  expect(seat.controlledBy).toBe('llm');
  expect((await kept(instance, chatId)).impersonatingParticipantIds).toEqual([seat.id]);

  await card(page, VOICED).getByRole('button', { name: `Stop speaking as ${VOICED}` }).click();
  await expect(page.getByText(`Stopped speaking as ${VOICED}`)).toBeVisible();
  await expect(card(page, VOICED)).not.toContainText('Speaking as');
  expect((await kept(instance, chatId)).impersonatingParticipantIds).toEqual([]);
  await expect(composer(page)).toBeEditable();
});

test.describe('a seat taken over', () => {
  recordedDifference('React gives the floor away at the next read of the chat (web/port/L4/divergences.md, "The floor")');

  test('the floor stays with a seat taken over until its line is spoken', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'The Prompt Corner', [THIRD]);
    speak(provider, OPENING, 'So you say.', 'And so do I.');
    await openChat(page, chatId, OPENING);
    await expect(page.getByRole('img', { name: `Speaking as ${PLAYED}` })).toBeVisible();
    await openDrawer(page);
    await card(page, VOICED).getByRole('button', { name: `Speak as ${VOICED}`, exact: true }).click();
    await expect(card(page, VOICED)).toContainText('Speaking as');
    await expect(page.getByRole('img', { name: `Speaking as ${VOICED}` })).toBeVisible();

    await say(page, 'I never touched the silver.');
    await expect(line(page, 'I never touched the silver.')).toContainText(VOICED);
    await quiet(page);

    // The composer follows the turn to the other seat they play, and may be handed back.
    await expect(page.getByRole('img', { name: `Speaking as ${PLAYED}` })).toBeVisible();
    await page.getByRole('button', { expanded: false }).filter({ hasText: `Speaking as ${PLAYED}` }).click();
    await page.getByRole('option', { name: VOICED }).click();
    await expect(page.getByRole('img', { name: `Speaking as ${VOICED}` })).toBeVisible();
    await say(page, 'Nor the gravy boat.');
    await expect(line(page, 'Nor the gravy boat.')).toContainText(VOICED);
    await quiet(page);
  });

  test('a seat taken over passes its turn, and the composer stays with whoever has it then', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'After You, Sir');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await openDrawer(page);
    await card(page, VOICED).getByRole('button', { name: `Speak as ${VOICED}`, exact: true }).click();
    await expect(page.getByRole('img', { name: `Speaking as ${VOICED}` })).toBeVisible();
    await expect(page.getByText(`${VOICED}'s turn — type as them, or skip to let someone else respond.`)).toBeVisible();
    await skipOverComposer(page).click();
    await expect(page.getByRole('img', { name: `Speaking as ${PLAYED}` })).toBeVisible();
    await say(page, 'Then I shall.');
    await expect(line(page, 'Then I shall.')).toContainText(PLAYED);
  });
});

test('a word aside is had with one of the company, from their card', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Behind a Fan', [THIRD]);
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await card(page, THIRD).getByRole('button', { name: `Whisper to ${THIRD}` }).click();
  const aside = page.getByRole('dialog', { name: /Whisper/ });
  await expect(aside).toContainText(THIRD);
  await aside.getByRole('textbox').fill('Mind the third stair.');
  await aside.getByRole('button', { name: 'Whisper', exact: true }).click();
  await expect(aside).toBeHidden();
  await expect(line(page, 'Mind the third stair.')).toBeVisible();
});

test('a seat’s settings are kept: who plays it, how it stands, how much it talks', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Matters of Precedence', [THIRD]);
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await card(page, THIRD).getByRole('combobox', { name: `Participation status for ${THIRD}` }).selectOption('Silent');
  await expect.poll(async () => (await seatOf(instance, chatId, THIRD))?.status).toBe('silent');
  await expect(card(page, THIRD).getByTitle('Silent', { exact: true })).toBeVisible();

  const talk = card(page, VOICED).getByRole('slider', { name: 'Talkativeness' });
  await talk.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await seatOf(instance, chatId, VOICED))?.talkativeness).toBe(0.7);
  await expect(card(page, VOICED)).toContainText('70%');

  await card(page, VOICED).getByRole('button', { name: 'Queue', exact: true }).or(card(page, VOICED).getByRole('button', { name: 'Nudge' })).waitFor();
  await card(page, PLAYED).getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(drawer(page).getByText('1 in queue')).toBeVisible();
  await card(page, PLAYED).getByRole('button', { name: 'Dequeue' }).click();
  await expect(drawer(page).getByText('1 in queue')).toBeHidden();
});
