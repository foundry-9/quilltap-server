/** What the specs of the Salon's Staff share (5.0 port, lane L5), on top of the Salon's own (`l3/support.ts`). */

import type { Locator, Page } from '@playwright/test';

import type { Instance } from '../support/harness';

/** Has the Staff announce something, from the server. */
export async function announce(instance: Instance, chatId: string, staffId: string, words: string, seats: string[] | null = null): Promise<void> {
  await instance.api(`/api/v1/chats/${chatId}?action=announcement`, {
    method: 'POST',
    body: { contentMarkdown: words, sender: { kind: 'staff', staffId }, targetParticipantIds: seats },
  });
}

/** A notice of the Call Board, or a chip in the column: the button that opens it. */
export const notice = (page: Page, sender: string): Locator =>
  page.locator('.qt-call-board-entry-header, .qt-chat-announcement-chip').filter({ hasText: sender });

/** The Call Board's stacks of notices. */
export const stacks = (page: Page): Locator => page.locator('.qt-call-board-stack');

/** Puts a custom tool in the store every chat reaches. It is held for the operator, and "I'll wager" sets it off. */
export async function heldTool(instance: Instance): Promise<void> {
  // Phrases set tools off only where the operator has said so.
  await instance.api('/api/v1/settings/chat', { method: 'PUT', body: { customToolTriggers: true } });
  const { json } = await instance.api<{ mountPoints: Array<{ id: string; name: string }> }>('/api/v1/mount-points');
  const general = json!.mountPoints.find((store) => store.name === 'Quilltap General')!.id;
  const tool = {
    name: 'wager',
    title: 'A Wager',
    description: 'Settle a bet.',
    triggers: ["I'll wager"],
    intervention: { enabled: true },
    roll: { min: 0, max: 100, round: true },
    outcomes: [
      { when: { gte: 0 }, message: 'The house pays out.', state: 'success' },
      { when: true, message: 'The house keeps it.', state: 'failure' },
    ],
  };
  await instance.api(`/api/v1/mount-points/${general}/files/Tools/wager.tool.json`, {
    method: 'PUT',
    body: { content: Buffer.from(JSON.stringify(tool)).toString('base64'), encoding: 'base64' },
  });
}

/** The seats of a chat, by the name of who sits in them. */
export async function seatsOf(instance: Instance, chatId: string): Promise<Record<string, string>> {
  const { json } = await instance.api<{ chat: { participants: Array<{ id: string; character?: { name: string } }> } }>(`/api/v1/chats/${chatId}`);
  return Object.fromEntries(json!.chat.participants.map((seat) => [seat.character?.name ?? '', seat.id]));
}
