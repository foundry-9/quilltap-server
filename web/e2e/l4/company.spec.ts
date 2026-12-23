/**
 * Who is at the table (5.0 port, lane L4): a character is brought in, with what
 * they wear and carry told in the Green Room, and shown out again; a character
 * is made on the spot; lines are given from one to another.
 */

import { expect, test } from '../support/harness';
import { PLAYED, THIRD, VOICED, card, line, makeCharacter, makeChat, openChat, openDrawer, openSection, quiet, seatOf, speak } from './support';

const OPENING = 'The kettle is on.';

test('a character is added, packs in the Green Room, and is removed', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'A Third Cup');
  const mabel = await makeCharacter(instance, THIRD);
  const { json } = await instance.api<{ item: { id: string } }>(`/api/v1/characters/${mabel}/inventory`, { method: 'POST', body: { name: 'opera glasses' } });
  await instance.api(`/api/v1/characters/${mabel}/inventory`, { method: 'POST', body: { name: 'stuffed owl' } });
  speak(provider, OPENING);
  const ordinary = provider.reply;
  provider.reply = (body) =>
    JSON.stringify(body.messages).includes('property master') ? JSON.stringify({ carry: [json!.item.id] }) : typeof ordinary === 'function' ? ordinary(body) : ordinary;
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await page.getByRole('button', { name: 'Add Character', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Add Character to Chat' });
  await expect(dialog.getByRole('button', { name: new RegExp(VOICED) })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Add Character', exact: true })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Search characters' }).fill('thrush');
  await dialog.getByRole('button', { name: new RegExp(THIRD) }).click();
  await expect(dialog.getByRole('combobox', { name: 'Controlled By' })).not.toHaveValue('');
  await dialog.getByRole('radio', { name: /^Let character choose/ }).check();
  await dialog.getByRole('button', { name: 'Add Character', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`${THIRD} has joined the chat`).first()).toBeVisible();

  const greenRoom = page.getByRole('region', { name: `${THIRD} arrives` });
  await expect(greenRoom).toContainText('— the curtain is up.');
  await greenRoom.getByRole('button', { name: /the curtain is up/ }).click();
  await expect(greenRoom).toContainText(`${THIRD} carries opera glasses`);
  await expect(greenRoom).not.toContainText('stuffed owl');
  // Closed, it is a card at the head of its part of the conversation, record and all.
  await greenRoom.getByRole('button', { name: /^Close the Green Room/ }).click();
  await expect(greenRoom.getByRole('button', { name: /^Close the Green Room/ })).toHaveCount(0);
  await greenRoom.getByRole('button', { name: /the curtain is up/ }).click();
  await expect(greenRoom).toContainText(`${THIRD} carries opera glasses`);

  await expect(card(page, THIRD)).toBeVisible();
  await card(page, THIRD).getByRole('button', { name: `Remove ${THIRD} from chat` }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText(`Remove ${THIRD} from this chat?`);
  await ask.getByRole('button', { name: 'Remove from chat' }).click();
  await expect(page.getByText(`${THIRD} has been removed from the chat`)).toBeVisible();
  await expect.poll(async () => (await seatOf(instance, chatId, THIRD))?.status ?? 'removed').toBe('removed');
  // With one character left to answer, there is nobody to spare.
  await expect(card(page, VOICED).getByRole('button', { name: `Remove ${VOICED} from chat` })).toHaveCount(0);
});

test('what a character carries is set from their card', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Turn Out Your Pockets');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  const seat = (await seatOf(instance, chatId, VOICED))!;
  await instance.api(`/api/v1/characters/${seat.character!.id}/inventory`, { method: 'POST', body: { name: 'pocket watch' } });
  await openDrawer(page);
  await card(page, VOICED).getByRole('button', { name: `Open ${VOICED}'s inventory` }).click();
  const dialog = page.getByRole('dialog', { name: /Inventory/ });
  await dialog.getByRole('button', { name: /^Equip/ }).first().click();
  await expect
    .poll(async () => JSON.stringify((await instance.api(`/api/v1/chats/${chatId}?action=inventory`)).json))
    .toContain('pocket watch');
});

test('a character is made on the spot, and joins', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Enter a Footman');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await openDrawer(page);
  await page.getByRole('button', { name: 'Add Character', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add Character to Chat' });
  await dialog.getByRole('button', { name: /^Create New NPC/ }).click();
  const making = page.getByRole('dialog', { name: 'Create Ad-hoc NPC' });
  await making.getByRole('textbox', { name: /^Name/ }).fill('Horace Pym');
  await making.getByRole('textbox', { name: 'NPC description' }).click();
  await page.keyboard.type('A footman of few words.');
  await making.getByRole('button', { name: 'Create NPC' }).click();
  await expect(making).toBeHidden();
  await expect(page.getByText('NPC "Horace Pym" created successfully')).toBeVisible();
  // Chosen already.
  await expect(dialog.getByRole('combobox', { name: 'Controlled By' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Add Character', exact: true }).click();
  await expect(card(page, 'Horace Pym')).toBeVisible();
});

test('one character’s lines are given to another', async ({ page, instance, provider }) => {
  const chatId = await makeChat(instance, 'Credit Where Due');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await expect(line(page, OPENING)).toContainText(VOICED);
  await openDrawer(page);
  await openSection(page, 'Edit Content');
  await page.getByRole('button', { name: 'Bulk Replace' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bulk Character Replace' });
  await dialog.getByRole('combobox', { name: 'Re-attribute from:' }).selectOption(`${VOICED} (Character)`);
  await dialog.getByRole('combobox', { name: 'Re-attribute to:' }).selectOption(`${PLAYED} (Played by you)`);
  await expect(dialog).toContainText('1 message will be re-attributed');
  await dialog.getByRole('button', { name: 'Re-attribute Messages' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`1 message re-attributed to ${PLAYED}.`)).toBeVisible();
  await expect(line(page, OPENING)).toContainText(PLAYED);
  await quiet(page);
});
