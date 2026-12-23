/**
 * Starting a chat (5.0 port, lane L2): with one character, as two characters,
 * and an autonomous room; and the chat list that shows what was made. A new
 * chat's tab is the Salon's, so the flows prove the chat by the list and by
 * the server.
 */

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
  inRoster,
  makeCompany,
  openChatList,
  playTick,
} from './cast';

test('an empty list says so, and its link opens the dialog', async ({ page, instance }) => {
  await makeCompany(instance);
  await openChatList(page);
  await expect(page.getByText('No chats yet')).toBeVisible();
  await page.getByRole('link', { name: 'Start a new chat' }).click();
  await expect(page.getByRole('dialog', { name: 'Start Chat', exact: true })).toBeVisible();
  await expect(dialog(page).getByRole('status')).toHaveText('Choose the characters for this chat.');
  await expect(dialog(page).getByRole('button', { name: 'Start Chat' })).toBeDisabled();

  await test.step('the form keeps its distance from the cast picker above it', async () => {
    const mode = await dialog(page).getByRole('group', { name: 'Your part in this chat' }).boundingBox();
    const options = await dialog(page).getByRole('button', { name: 'More options' }).boundingBox();
    expect(options!.y - (mode!.y + mode!.height)).toBeCloseTo(24, 0);
  });

  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText('No chats yet')).toBeVisible();
});

test('a chat with one character', async ({ page, instance }) => {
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

  await dialog(page).getByRole('button', { name: 'Start Chat' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText('Chat created!')).toBeVisible();
  await expect(page).toHaveURL(/\/workspace\?open=salon&chatId=/);

  const [chat] = await chatsOf(instance);
  expect(await castOf(instance, chat!.id)).toEqual([`${ODILE}: llm`, `${OPERATOR_NAME}: user`]);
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

  await test.step('the fold opens, and what it holds is named once it is closed', async () => {
    const fold = dialog(page).getByRole('button', { name: 'More options' });
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await fold.click();
    await dialog(page).getByRole('combobox', { name: 'The Concierge' }).selectOption({ label: 'Locked' });
    await dialog(page).getByRole('textbox', { name: 'Starting scenario' }).click();
    await page.keyboard.type('A lamp room above a foggy quay.');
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

  await dialog(page).getByRole('button', { name: 'Start Chat' }).click();
  await expect(dialog(page)).toBeHidden();

  // The two played seats, and the one the AI voices.
  await expect.poll(async () => (await chatsOf(instance)).length).toBe(2);
  const chat = (await chatsOf(instance)).find((one) => one.participants.length === 3);
  expect(await castOf(instance, chat!.id)).toEqual([`${ODILE}: llm`, `${OPERATOR_NAME}: user`, `${TOBIAS}: user`]);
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
    const boxes = await cards(page).evaluateAll((all) => all.map((card) => card.getBoundingClientRect().toJSON() as DOMRect));
    expect(boxes[1]!.top - boxes[0]!.bottom).toBeCloseTo(16, 0);
    expect(boxes[0]!.width).toBeGreaterThan(400);
    expect(boxes[0]!.width).toBeCloseTo(boxes[1]!.width, 0);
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
