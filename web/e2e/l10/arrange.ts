/** What the Aurora specs set up through the API: characters, chats with them, and groups. Every name is made up. */

import { expect, type Locator, type Page } from '@playwright/test';

import { OPERATOR_NAME, type Instance } from '../support/harness';

export async function makeCharacter(instance: Instance, name: string, fields: Record<string, unknown> = {}): Promise<string> {
  const { json } = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name, ...fields } });
  return json!.character.id;
}

export async function archiveCharacter(instance: Instance, id: string): Promise<void> {
  await instance.api(`/api/v1/characters/${id}?action=archive`, { method: 'POST' });
}

/** A chat between the operator and one character, on the instance's own connection profile (the stand-in). */
export async function makeChat(instance: Instance, title: string, characterId: string): Promise<string> {
  const { json: listed } = await instance.api<{ profiles: Array<{ id: string }> }>('/api/v1/connection-profiles');
  const connectionProfileId = listed!.profiles[0].id;
  const { json: cast } = await instance.api<{ characters: Array<{ id: string; name: string }> }>('/api/v1/characters');
  const operator = cast!.characters.find((one) => one.name === OPERATOR_NAME)!;
  const { json } = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
    method: 'POST',
    body: {
      title,
      participants: [
        { type: 'CHARACTER', characterId, connectionProfileId },
        { type: 'CHARACTER', characterId: operator.id, controlledBy: 'user' },
      ],
    },
  });
  return json!.chat.id;
}

/** Open the Characters tab by its address and wait for the shelf. */
export async function openShelf(page: Page): Promise<void> {
  await page.goto('/workspace?open=aurora');
  await expect(page.getByRole('heading', { level: 1, name: 'Characters' })).toBeVisible();
}

/** The card of the character or group named, on the shelf. */
export function cardOf(page: Page, name: string): Locator {
  return page.locator('.qt-entity-card').filter({ has: page.getByRole('heading', { level: 2, name }) });
}

/** The names of the cards showing, in order: the groups first, then the characters. */
export function namesShown(page: Page): Promise<string[]> {
  return page
    .locator('.qt-entity-card')
    .getByRole('heading', { level: 2 })
    .evaluateAll((headings) => headings.map((one) => (one.textContent ?? '').replace(/\s+/g, ' ').trim()));
}
