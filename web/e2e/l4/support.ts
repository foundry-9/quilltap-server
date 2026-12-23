/** What the specs of the Salon's company share (5.0 port, lane L4), over the Salon's own (`../l3/support.ts`). */

import { expect, type Locator, type Page } from '@playwright/test';

import type { Instance } from '../support/harness';
import { makeChat } from '../l3/support';

export { PLAYED, VOICED, composer, line, latch, makeChat, openChat, quiet, say, speak } from '../l3/support';

export const THIRD = 'Mabel Thrush';

export const drawer = (page: Page): Locator => page.locator('.qt-chat-sidebar');

/** Unfolds the drawer, which starts as a strip of faces. */
export async function openDrawer(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Expand chat sidebar' }).click();
  await expect(drawer(page).getByRole('radiogroup', { name: 'Turn mode' })).toBeVisible();
  return drawer(page);
}

/** Opens one of the drawer's sections. The one that was open folds. */
export async function openSection(page: Page, title: 'Participants' | 'Concepts Named' | 'Chat' | 'Visibility' | 'Organize' | 'Edit Content'): Promise<void> {
  const header = drawer(page).getByRole('button', { name: new RegExp(`^${title}`), expanded: false });
  await header.click();
  await expect(header).toHaveCount(0);
}

/** One seat's card. */
export const card = (page: Page, name: string): Locator =>
  drawer(page)
    .locator('.qt-participant-card, .qt-participant-card-active, .qt-participant-card-inactive')
    .filter({ has: page.getByRole('combobox', { name: `Connection profile for ${name}` }) });

export const mode = (page: Page, name: string): Locator => page.getByRole('radio', { name, exact: true });

export interface Seat {
  id: string;
  status: string;
  controlledBy: string;
  talkativeness?: number | null;
  connectionProfile?: { id: string } | null;
  character?: { id: string; name: string } | null;
}

export interface KeptChat {
  isPaused: boolean;
  turnMode?: string;
  chatType?: string;
  impersonatingParticipantIds?: string[];
  participants: Seat[];
  [key: string]: unknown;
}

/** The chat as the server keeps it. */
export async function kept(instance: Instance, chatId: string): Promise<KeptChat> {
  return (await instance.api<{ chat: KeptChat }>(`/api/v1/chats/${chatId}`)).json!.chat;
}

export async function seatOf(instance: Instance, chatId: string, name: string): Promise<Seat | undefined> {
  return (await kept(instance, chatId)).participants.find((seat) => seat.character?.name === name);
}

export async function makeCharacter(instance: Instance, name: string): Promise<string> {
  const { json } = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name } });
  return json!.character.id;
}

/** An autonomous room of two characters. It sets off by itself. */
export async function makeRoom(instance: Instance, title: string): Promise<string> {
  const chatId = await makeChat(instance, `${title}, before`, [THIRD]);
  const { participants } = await kept(instance, chatId);
  const { json } = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
    method: 'POST',
    body: {
      title,
      chatType: 'autonomous',
      participants: participants
        .filter((seat) => seat.controlledBy === 'llm')
        .map((seat) => ({ type: 'CHARACTER', characterId: seat.character!.id, connectionProfileId: seat.connectionProfile!.id })),
    },
  });
  return json!.chat.id;
}

/**
 * Nothing about the chat has been asked for a while: the reads that follow a
 * turn have come back. React gives the floor away at any of them
 * (web/port/L4/divergences.md, "The floor").
 */
export async function atRest(page: Page): Promise<void> {
  let last = Date.now();
  const asked = (request: { url(): string }) => {
    if (/\/api\/v1\/(chats|messages)/.test(request.url())) last = Date.now();
  };
  page.on('request', asked);
  page.on('requestfinished', asked);
  await expect.poll(() => Date.now() - last, { message: 'milliseconds since the chat was last read' }).toBeGreaterThan(1500);
  page.off('request', asked);
  page.off('requestfinished', asked);
}
