/**
 * Starting a chat (5.0 port, lane L2): with one character, as two characters,
 * and an autonomous room; and the chat list that shows what was made. A new
 * chat's tab is the Salon's, so the flows prove the chat by the list and by
 * the server.
 */

import type { Locator } from '@playwright/test';

import { expect, test } from '../support/harness';
import { OPERATOR_NAME } from '../support/instance';
import {
  ODILE,
  PERPETUA,
  TOBIAS,
  cards,
  castOf,
  chatsOf,
  dialog,
  fileSubprompt,
  inRoster,
  makeCompany,
  openChatList,
  playTick,
  subpromptsOf,
} from './cast';

/** The gap, in pixels, between the bottom of one thing and the top of the next. */
const gap = async (above: Locator, below: Locator) => {
  const [first, second] = [await above.boundingBox(), await below.boundingBox()];
  return first && second ? Math.round(second.y - (first.y + first.height)) : null;
};

test('an empty list says so, and its link opens the dialog', async ({ page, instance }) => {
  await makeCompany(instance);
  await openChatList(page);
  await expect(page.getByText('No chats yet')).toBeVisible();
  await page.getByRole('link', { name: 'Start a new chat' }).click();
  await expect(page.getByRole('dialog', { name: 'Start Chat', exact: true })).toBeVisible();
  await expect(dialog(page).getByRole('status')).toHaveText('Choose the characters for this chat.');
  await expect(dialog(page).getByRole('button', { name: 'Start Chat' })).toBeDisabled();

  await test.step('the form keeps its distance from the cast picker above it', async () => {
    const mode = dialog(page).getByRole('group', { name: 'Your part in this chat' });
    await expect.poll(() => gap(mode, dialog(page).getByRole('button', { name: 'More options' }))).toBe(24);
  });

  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText('No chats yet')).toBeVisible();
});

test('a chat with one character', async ({ page, instance }) => {
  const brief = await fileSubprompt(instance, ODILE, 'Keep it brief');
  await openChatList(page);
  await page.getByRole('link', { name: 'New Chat', exact: true }).click();

  await test.step('the roster is found by name or title', async () => {
    await dialog(page).getByRole('textbox', { name: 'Search characters' }).fill('pilot');
    await expect(inRoster(page, TOBIAS)).toBeHidden();
    await inRoster(page, ODILE).click();
  });

  await test.step('the operator’s own character joins, ticked', async () => {
    await expect(page.getByRole('dialog', { name: 'Start Chat (2 characters)' })).toBeVisible();
    await expect(playTick(page, OPERATOR_NAME)).toBeChecked();
    await expect(playTick(page, ODILE)).not.toBeChecked();
    await expect(dialog(page).getByText('You play this character.')).toBeVisible();
    await expect(dialog(page).getByRole('combobox', { name: 'Connection Profile' })).not.toHaveValue('');
  });

  await test.step('a subprompt is put in play, among the options', async () => {
    await dialog(page).getByRole('button', { name: 'More options' }).click();
    await dialog(page).getByRole('button', { name: /^Subprompts/ }).click();
    await dialog(page).getByRole('checkbox', { name: 'Subprompt Keep it brief' }).check();
    await expect(dialog(page).getByRole('button', { name: /^Subprompts\s*· 1 of 1 in play/ })).toBeVisible();
  });

  await dialog(page).getByRole('button', { name: 'Start Chat' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText('Chat created!')).toBeVisible();
  await expect(page).toHaveURL(/\/workspace\?open=salon&chatId=/);

  const [chat] = await chatsOf(instance);
  expect(await castOf(instance, chat!.id)).toEqual([`${ODILE}: llm`, `${OPERATOR_NAME}: user`]);
  expect(await subpromptsOf(instance, chat!.id, ODILE)).toEqual([brief]);
  expect(page.url()).toContain(chat!.id);

  await openChatList(page);
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).getByRole('heading', { name: `Chat with ${ODILE}` })).toBeVisible();
});

test('a chat as two characters, from the rail, with more options', async ({ page, instance }) => {
  const { json: roster } = await instance.api<{ characters: Array<{ id: string; name: string }> }>('/api/v1/characters');
  const tobias = roster!.characters.find((one) => one.name === TOBIAS)!.id;
  const { json: made } = await instance.api<{ wardrobeItem: { id: string } }>(`/api/v1/characters/${tobias}/wardrobe`, {
    method: 'POST',
    body: { title: 'Lamp Black Coat', types: ['top'] },
  });

  await openChatList(page);
  await page.getByRole('complementary', { name: 'Main navigation' }).getByRole('button', { name: 'Conversations' }).click();
  await page.getByRole('menuitem', { name: 'New Chat…' }).click();
  await inRoster(page, ODILE).click();
  await inRoster(page, TOBIAS).click();
  await playTick(page, TOBIAS).check();
  await expect(dialog(page).getByText('You play this character.')).toHaveCount(2);
  await expect(page.getByRole('dialog', { name: 'Start Chat (3 characters)' })).toBeVisible();

  await test.step('the seat the AI plays has its subprompts', async () => {
    await dialog(page).getByRole('button', { name: /^Subprompts/ }).click();
    await dialog(page).getByRole('checkbox', { name: 'Subprompt Keep it brief' }).check();
  });

  await test.step('the fold opens, and what it holds is named once it is closed', async () => {
    const fold = dialog(page).getByRole('button', { name: 'More options' });
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await fold.click();
    await dialog(page).getByRole('combobox', { name: 'The Concierge' }).selectOption({ label: 'Locked' });
    await dialog(page).getByRole('textbox', { name: 'Starting scenario' }).click();
    await page.keyboard.type('A lamp room above a foggy quay.');
    await dialog(page).getByRole('radio', { name: /^Every message/i }).check();
    await dialog(page).getByRole('checkbox', { name: /^Use fictional time/ }).check();
    await dialog(page).getByRole('textbox', { name: 'Fictional Base Timestamp' }).fill('1926-10-13T19:30');
    await expect(dialog(page).getByText('(fictional time)')).toBeVisible();
    await test.step('a played seat is dressed piece by piece', async () => {
      // Nobody has a default outfit, so every seat opens by itself on Compose outfit; the others are folded away.
      const compose = dialog(page).getByRole('radio', { name: /^Compose outfit/ });
      await expect(compose).toHaveCount(3);
      for (const other of [ODILE, OPERATOR_NAME]) {
        await dialog(page).getByRole('button', { name: `${other} Composed` }).click();
      }
      await expect(compose).toHaveCount(1);
      await expect(compose).toBeChecked();
      await dialog(page).getByTitle('Wear something in top (fills every slot it covers)').click();
      await dialog(page).getByRole('button', { name: 'Lamp Black Coat Top' }).click();
      await expect(dialog(page).getByRole('button', { name: 'Remove Lamp Black Coat' })).toBeVisible();
    });
    await fold.click();
    await expect(dialog(page).getByText(/^Set inside: .*The Concierge, Starting Scenario/)).toBeVisible();
  });

  await test.step('Escape asks before the notes are lost', async () => {
    await page.keyboard.press('Escape');
    const ask = page.getByRole('alertdialog');
    await ask.getByRole('button', { name: 'Keep editing' }).click();
    await expect(ask).toBeHidden();
  });

  // What the clock was told goes with the request; no route hands it back.
  const asked = page.waitForRequest((request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/chats');
  await dialog(page).getByRole('button', { name: 'Start Chat' }).click();
  expect((await asked).postDataJSON()).toMatchObject({
    timestampConfig: { mode: 'EVERY_MESSAGE', useFictionalTime: true, fictionalBaseTimestamp: '1926-10-13T19:30' },
  });
  await expect(dialog(page)).toBeHidden();

  // The two played seats, and the one the AI voices.
  await expect.poll(async () => (await chatsOf(instance)).length).toBe(2);
  const chat = (await chatsOf(instance)).find((one) => one.participants.length === 3);
  expect(await castOf(instance, chat!.id)).toEqual([`${ODILE}: llm`, `${OPERATOR_NAME}: user`, `${TOBIAS}: user`]);
  expect(await subpromptsOf(instance, chat!.id, ODILE)).toHaveLength(1);
  const { json } = await instance.api<{ chat: { scenarioText?: string | null; conciergeState?: string } }>(`/api/v1/chats/${chat!.id}`);
  expect(json?.chat.conciergeState).toBe('locked');
  expect(json?.chat.scenarioText).toContain('A lamp room above a foggy quay.');
  // The cast is dressed when the chat is first opened, which is the Salon's to ask for; asking again does no harm.
  await instance.api(`/api/v1/chats/${chat!.id}?action=open`, { method: 'POST', body: {} });
  await expect
    .poll(async () => {
      const { json: worn } = await instance.api<{ equippedOutfit: Record<string, { top: string[] }> }>(`/api/v1/chats/${chat!.id}?action=outfit`);
      return worn?.equippedOutfit[tobias]?.top;
    })
    .toEqual([made!.wardrobeItem.id]);
});

test('the cards keep their distance, and a chat is deleted from its card', async ({ page, instance }) => {
  await openChatList(page);
  await expect(cards(page)).toHaveCount(2);

  await test.step('the cards fill the list and do not touch', async () => {
    const width = async (card: Locator) => Math.round((await card.boundingBox())?.width ?? 0);
    await expect.poll(() => gap(cards(page).first(), cards(page).last())).toBe(16);
    await expect.poll(() => width(cards(page).first())).toBeGreaterThan(400);
    await expect.poll(async () => (await width(cards(page).first())) - (await width(cards(page).last()))).toBe(0);
  });

  const doomed = cards(page).filter({ hasText: `${ODILE} + ` }).filter({ hasNotText: TOBIAS });
  await doomed.getByRole('button', { name: 'Delete chat' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete chat' }).click();
  await expect(cards(page)).toHaveCount(1);
  expect(await chatsOf(instance)).toHaveLength(1);
});

test('an autonomous room', async ({ page, instance }) => {
  await openChatList(page);
  await page.getByRole('link', { name: 'New Autonomous Room' }).click();
  await expect(page.getByRole('dialog', { name: 'New Autonomous Room' })).toBeVisible();
  await expect(dialog(page).getByRole('radio', { name: /^Autonomous room/ })).toBeChecked();

  await inRoster(page, ODILE).click();
  await expect(dialog(page).getByRole('status')).toHaveText('An autonomous room needs at least two characters.');
  await inRoster(page, PERPETUA).click();
  await dialog(page).getByRole('textbox', { name: 'Max turns' }).fill('6');
  await dialog(page).getByRole('textbox', { name: 'Schedule (cron, optional)' }).fill('0 4 * * *');
  await expect(dialog(page).getByText(/^Next run: /)).toBeVisible();

  await dialog(page).getByRole('button', { name: 'Create Autonomous Room' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText('Autonomous room created!')).toBeVisible();
  await expect(page).toHaveURL(/open=settings/);

  const room = (await chatsOf(instance)).find((one) => one.chatType === 'autonomous');
  expect(await castOf(instance, room!.id)).toEqual([`${ODILE}: llm`, `${PERPETUA}: llm`]);
  const { json } = await instance.api<{ budgetMaxTurns: number; scheduleCron: string }>(`/api/v1/chats/${room!.id}/autonomous-room`);
  expect(json).toMatchObject({ budgetMaxTurns: 6, scheduleCron: '0 4 * * *' });

  // Rooms are left out of the list by default, and it says so.
  await openChatList(page);
  await expect(page.getByText('You have autonomous rooms hidden by your visibility default.')).toBeVisible();
  await expect(cards(page)).toHaveCount(1);
});
