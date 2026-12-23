/**
 * Wearing in a chat (5.0 port, lane L13): the Wardrobe dialog as the Salon
 * opens it for one of the cast. A piece and a set go on at Done and not
 * before, each change of clothes is in the History, and an earlier one is
 * worn again.
 *
 * The dialog's Angular form is this lane's and is done; the participant card
 * that opens it is the Salon's (L4), so on Angular there is no way in yet. The
 * same behaviour is held there by `wardrobe-control-dialog.spec.ts`.
 */

import { expect, notPortedYet, test } from '../support/harness';
import type { Instance } from '../support/harness';
import { WEARER, hang, row, slot, wearerId } from './support';

notPortedYet('L4', "the participant card's Wardrobe button");

/** What the wearer has on in the chat, as the server keeps it. */
async function worn(instance: Instance, chatId: string, characterId: string): Promise<Record<string, string[]>> {
  const { json } = await instance.api<{ equippedOutfit: Record<string, Record<string, string[]>> }>(
    `/api/v1/chats/${chatId}?action=outfit`,
  );
  return json!.equippedOutfit[characterId];
}

test('a piece and a set are worn at Done, and an earlier outfit is worn again', async ({ page, instance }) => {
  const wearer = await wearerId(instance);
  const coat = await hang(instance, { title: 'Travelling Coat', types: ['top'] }, wearer);
  const skirt = await hang(instance, { title: 'Tweed Skirt', types: ['bottom'] }, wearer);
  const boots = await hang(instance, { title: 'Walking Boots', types: ['footwear'] }, wearer);
  await hang(
    instance,
    { title: 'Moorland', types: ['bottom', 'footwear'], componentItemIds: [skirt.id, boots.id] },
    wearer,
  );
  const { json: profiles } = await instance.api<{ profiles: { id: string }[] }>('/api/v1/connection-profiles');
  const { json: operator } = await instance.api<{ character: { id: string } }>('/api/v1/characters', {
    method: 'POST',
    body: { name: 'Barnaby Stock' },
  });
  const { json: made } = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
    method: 'POST',
    body: {
      title: 'A walk on the moor',
      participants: [
        { type: 'CHARACTER', characterId: operator!.character.id, controlledBy: 'user' },
        { type: 'CHARACTER', characterId: wearer, connectionProfileId: profiles!.profiles[0].id },
      ],
      outfitSelections: [{ characterId: wearer, mode: 'none' }],
    },
  });
  const chatId = made!.chat.id;
  const dialog = page.getByRole('dialog', { name: 'Wardrobe' });
  const open = async () => {
    await page.getByRole('button', { name: `Open ${WEARER}'s wardrobe` }).click();
    await expect(dialog.getByRole('button', { name: /^Live outfit/ })).toHaveAttribute('aria-pressed', 'true');
  };
  const done = async () => {
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toBeHidden();
  };

  await page.goto(`/salon/${chatId}`);
  await page.getByRole('button', { name: 'Expand chat sidebar' }).click();
  await open();
  await row(page, 'Travelling Coat').getByRole('button', { name: 'Wear' }).click();
  await expect(slot(page, 'top')).toContainText('Travelling Coat');
  expect((await worn(instance, chatId, wearer)).top).toEqual([]);
  await done();
  expect((await worn(instance, chatId, wearer)).top).toEqual([coat.id]);

  await open();
  await dialog.getByRole('button', { name: 'Wear an outfit…' }).click();
  await dialog.getByRole('option', { name: /^Moorland/ }).click();
  await done();
  expect(await worn(instance, chatId, wearer)).toMatchObject({
    top: [coat.id],
    bottom: [skirt.id],
    footwear: [boots.id],
  });

  await open();
  await dialog.getByRole('button', { name: 'History' }).click();
  await expect(dialog.getByText('Wearing now')).toBeVisible();
  await dialog.getByRole('button', { name: 'Wear again' }).first().click();
  await expect(dialog.getByText('Staged — on at Done')).toBeVisible();
  await done();
  expect(await worn(instance, chatId, wearer)).toMatchObject({ top: [coat.id], bottom: [], footwear: [] });
});
