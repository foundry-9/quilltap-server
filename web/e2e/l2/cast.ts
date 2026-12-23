/**
 * What the specs of the chat list and the New Chat dialog arrange and look for
 * (5.0 port, lane L2): a company of made-up characters, and the dialog's parts
 * by role and name.
 */

import type { Locator, Page } from '@playwright/test';

import type { Instance } from '../support/instance';

export const ODILE = 'Odile Marchbanks';
export const TOBIAS = 'Tobias Fenn';
export const PERPETUA = 'Perpetua Voss';

/** Three characters for the AI to play, made through the API. */
export async function makeCompany(instance: Instance): Promise<void> {
  const company = [
    { name: ODILE, title: 'Harbour pilot', personality: 'Dry, exact, and never late for a tide.' },
    { name: TOBIAS, title: 'Lamp keeper', personality: 'Cheerful in fog and gloomy in sun.' },
    { name: PERPETUA, title: 'Surveyor', personality: 'Counts the stairs of every house she enters.' },
  ];
  for (const one of company) {
    await instance.api('/api/v1/characters', {
      method: 'POST',
      body: { ...one, description: `${one.name}, of the end-to-end company.`, controlledBy: 'llm' },
    });
  }
}

/** A chat as the list's route sends it, the fields the specs read. */
export interface ListedChat {
  id: string;
  title: string;
  chatType?: string;
  participants: Array<{ characterId?: string | null; controlledBy?: string; character?: { name: string } | null }>;
}

/** Every chat the server has, rooms included. */
export async function chatsOf(instance: Instance): Promise<ListedChat[]> {
  const { json } = await instance.api<{ chats: ListedChat[] }>('/api/v1/chats?includeAutonomous=true');
  return json?.chats ?? [];
}

/** Who is in a chat and who plays them, in order: "Odile Marchbanks: llm". */
export async function castOf(instance: Instance, chatId: string): Promise<string[]> {
  const { json } = await instance.api<{ chat: { participants: Array<{ controlledBy: string; character?: { name: string } | null }> } }>(
    `/api/v1/chats/${chatId}`,
  );
  return (json?.chat.participants ?? []).map((p) => `${p.character?.name}: ${p.controlledBy}`).sort();
}

/** File a subprompt in a character's vault, through the API; answers its id. */
export async function fileSubprompt(instance: Instance, name: string, title: string): Promise<string> {
  const { json: roster } = await instance.api<{ characters: Array<{ id: string; name: string }> }>('/api/v1/characters');
  const { id } = roster!.characters.find((one) => one.name === name)!;
  const { json } = await instance.api<{ subprompt: { id: string } }>(`/api/v1/characters/${id}/subprompts`, {
    method: 'POST',
    body: { title, content: 'You answer in one line.' },
  });
  return json!.subprompt.id;
}

/** The subprompts a character carries into a chat. */
export async function subpromptsOf(instance: Instance, chatId: string, name: string): Promise<string[]> {
  const { json } = await instance.api<{
    chat: { participants: Array<{ character?: { name: string } | null; selectedSubpromptIds?: string[] | null }> };
  }>(`/api/v1/chats/${chatId}`);
  return json?.chat.participants.find((p) => p.character?.name === name)?.selectedSubpromptIds ?? [];
}

/**
 * The New Chat dialog, by any title it takes. Never just "a dialog": React's
 * Salon, which the new chat opens in, keeps a shut inspector panel that has
 * the role too.
 */
export const dialog = (page: Page): Locator =>
  page.getByRole('dialog', { name: /^(Start Chat|New Autonomous Room)/ });

/** A character in the dialog's roster. */
export const inRoster = (page: Page, name: string): Locator =>
  dialog(page).getByRole('button', { name: new RegExp(`${name}`) });

/** The tick beside a cast member the operator may play. */
export const playTick = (page: Page, name: string): Locator =>
  dialog(page).getByRole('group', { name: 'Characters you play' }).getByRole('checkbox', { name });

/** The list's cards, found by the hook they share. */
export const cards = (page: Page): Locator => page.locator('.qt-entity-card');

/** Go to the chat list and wait for it. */
export async function openChatList(page: Page): Promise<void> {
  await page.goto('/workspace?open=salon-list');
  await page.getByRole('heading', { level: 1, name: /^Chats/ }).waitFor();
}
