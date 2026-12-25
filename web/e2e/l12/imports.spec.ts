/** Summon From Lore, and a SillyTavern chat. */

import { expect, test } from '../support/harness';
import { chatImport, chooseFile, makeCharacter, readNamed, SILLYTAVERN_CHAT, summon, summonReply } from './arrange';

test('a character is summoned from pasted lore, once it is asked for', async ({ page, instance, provider }) => {
  provider.reply = summonReply;
  await page.goto('/workspace?open=aurora');
  await page.getByRole('button', { name: 'Summon From Lore' }).click();
  const dialog = summon(page);
  await dialog.getByRole('textbox', { name: 'Freeform text' }).fill('Hesper Vane lights the lamps on Quay Street.');
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.getByRole('checkbox', { name: /^Generate Memories/ }).uncheck();
  await dialog.getByRole('button', { name: 'Generate Character' }).click();
  await expect(dialog.getByRole('heading', { name: 'Character Summary' })).toBeVisible();
  await expect(dialog.getByText('Name: Hesper Vane')).toBeVisible();
  await expect(dialog.getByText('Pronouns: she/her/her')).toBeVisible();
  expect(await readNamed(instance, 'Hesper Vane')).toBeUndefined();

  await dialog.getByRole('button', { name: 'Import Character' }).click();
  await expect(dialog.getByRole('heading', { name: 'Import Successful!' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { level: 2, name: /Hesper Vane/ })).toBeVisible();
  expect(await readNamed(instance, 'Hesper Vane')).toMatchObject({ identity: 'Lights the lamps on Quay Street.', aliases: ['Hes'] });
});

test('a SillyTavern chat is read, mapped and imported', async ({ page, instance }) => {
  await makeCharacter(instance, 'Orrin Pike');
  await page.goto('/workspace?open=salon-list');
  await page.getByRole('button', { name: 'Import SillyTavern Chat' }).click();
  const dialog = chatImport(page);
  await chooseFile(page, dialog.getByRole('button', { name: /^Choose a chat file/ }), 'quay.jsonl', SILLYTAVERN_CHAT);
  await dialog.getByRole('button', { name: 'Analyze File' }).click();
  await expect(dialog.getByText('Found 3 messages from 2 speaker(s)')).toBeVisible();
  // Nobody here is called Tobit, so he is to be made.
  await expect(dialog.getByRole('radio', { name: 'Create new character named “Tobit”' })).toBeChecked();
  expect(await readNamed(instance, 'Tobit')).toBeUndefined();

  await dialog.getByRole('button', { name: 'Import Chat' }).click();
  await expect(dialog.getByRole('heading', { name: 'Import Complete!' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
  expect(await readNamed(instance, 'Tobit')).toBeDefined();
  const { json: listed } = await instance.api<{ chats: Array<{ id: string }> }>('/api/v1/chats');
  expect(listed!.chats).toHaveLength(1);
  const { json: made } = await instance.api<{ chat: { messages: Array<{ content?: string }> } }>(`/api/v1/chats/${listed!.chats[0].id}`);
  const said = made!.chat.messages.map((message) => message.content);
  for (const line of ['Mind the step.', 'I shall.', 'Good.']) expect(said).toContain(line);
});
