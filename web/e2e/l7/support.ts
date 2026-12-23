/** What this lane's specs share: the Salon of lane L3's, a record-keeper who has something to say, and the chat's sidebar. */

import { expect, type Locator, type Page } from '@playwright/test';

import { isTurn, makeChat, openChat } from '../l3/support';
import type { Instance } from '../support/harness';
import type { ProviderStandIn, StandInAnswer } from '../support/provider-stand-in';

export { PLAYED, VOICED, action, line, makeChat, openChat, quiet, say } from '../l3/support';

export const OPENING = 'The kettle is on.';

/** Characters say `line`; the record-keeper answers a close with `draft`, and the rest of the background hears `{}`. */
export function keepRecord(provider: ProviderStandIn, line: StandInAnswer, draft: object | (() => StandInAnswer)): void {
  provider.reply = (body) => {
    // The record-keeper may ask the characters' own model, so he is known by his instructions.
    if (!JSON.stringify(body.messages).includes('You keep the record of a story')) return isTurn(body) ? line : '{}';
    return typeof draft === 'function' ? (draft as () => StandInAnswer)() : JSON.stringify(draft);
  };
}

/** A chat whose first turn has been spoken, open in its tab. */
export async function openNewChat(page: Page, instance: Instance, title: string, others?: string[]): Promise<string> {
  const chatId = await makeChat(instance, title, others);
  await openChat(page, chatId, OPENING);
  return chatId;
}

/** The chat as the server has it. */
export async function readChat(instance: Instance, chatId: string): Promise<Record<string, unknown>> {
  const { json } = await instance.api<{ chat: Record<string, unknown> }>(`/api/v1/chats/${chatId}`);
  return json!.chat;
}

/** Open the sidebar, if it is folded, at one of its sections. */
export async function openDrawer(page: Page, section: string): Promise<Locator> {
  const card = page.locator('.qt-collapsible-card').filter({ has: page.getByRole('heading', { level: 3, name: section, exact: true }) });
  const expand = page.getByRole('button', { name: 'Expand chat sidebar', exact: true });
  await expect(card.or(expand).first()).toBeVisible();
  if (await expand.isVisible()) await expand.click();
  const head = card.locator('.qt-collapsible-card-header');
  await expect(head).toBeVisible();
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  return card;
}

/** Quick-hide's panel in the rail, open. */
export async function openQuickHide(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Quick-hide', exact: true }).click();
  await expect(page.getByText('Content Filters')).toBeVisible();
}
