/**
 * An Atlas entry found from a chat's chip (5.0 port, lane L15): a character
 * names the entry, the name wears a chip, and the chip's card is the entry
 * with its picture.
 *
 * The chips are drawn in the Salon's transcript, which the Salon's lanes
 * port, so on Angular this waits for them.
 */

import { expect, notPortedYet, test } from '../support/harness';
import { PICTURE } from './picture';

notPortedYet('L3', 'the Salon, whose transcript wears the chips');

test('a name in a chat wears a chip, whose card is the entry', async ({ page, instance, provider }) => {
  await instance.api('/api/v1/atlas', {
    method: 'POST',
    body: { name: 'Blue Yacht', aliases: ['the boat'], graphicPrompt: 'A brass rail', knowledge: 'It leaks at the stern.' },
  });
  await page.goto('/workspace?open=atlas');
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Upload a picture of Blue Yacht' }).click();
  await (await chooser).setFiles(PICTURE);
  await expect(page.getByRole('button', { name: 'View picture 1 of Blue Yacht full screen' })).toBeVisible();

  const cast = async (name: string) => {
    const answer = await instance.api<{ character: { id: string } }>('/api/v1/characters', {
      method: 'POST',
      body: { name, description: 'Often seen at the harbour.' },
    });
    return answer.json?.character.id;
  };
  const profiles = await instance.api<{ profiles: { id: string }[] }>('/api/v1/connection-profiles');
  provider.reply = 'Shall we take the boat out before supper?';
  const chat = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
    method: 'POST',
    body: {
      title: 'By the Harbour',
      participants: [
        {
          type: 'CHARACTER',
          characterId: await cast('Percival Dunmore'),
          connectionProfileId: profiles.json?.profiles[0].id,
          controlledBy: 'llm',
        },
        { type: 'CHARACTER', characterId: await cast('Hester Quill'), controlledBy: 'user' },
      ],
    },
  });

  await page.goto(`/salon/${chat.json?.chat.id}`);
  const chip = page.getByRole('button', { name: 'Blue Yacht, from the Atlas' });
  await expect(chip).toHaveText('the boat');
  await chip.click();
  // Hidden from the accessibility tree, so found by its hook, and its picture by its alternative text.
  const card = page.locator('.qt-tooltip');
  await expect(card).toContainText('It leaks at the stern.');
  await expect(card).toContainText('A brass rail');
  await expect(card).toContainText('From the Atlas · Quilltap General');
  await expect(card.getByAltText('A picture of Blue Yacht')).toBeVisible();
});
