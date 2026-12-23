/**
 * axe over the chat list and the New Chat dialog (5.0 port, lane L2): the list
 * empty and with chats in it, the dialog at rest, with a cast and every option
 * open, as an autonomous room, and in a narrow window.
 */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { ODILE, TOBIAS, cards, dialog, inRoster, makeCompany, openChatList } from './cast';

/**
 * All three are the chat card's own markup, the same on both UIs: React's card
 * is frozen (decision D16), so they are recorded and reported, not fixed.
 */
const KNOWN: readonly KnownFinding[] = [
  {
    state: /^a list of chats/,
    ui: 'both',
    rule: 'nested-interactive',
    target: /(\.qt-entity-card|qt-chat-card)$/,
    reason: 'The whole card is a button (it opens the chat) and holds the badges, the link and the delete button.',
  },
  {
    state: /^a list of chats/,
    ui: 'both',
    rule: 'target-size',
    target: /\.px-2$/,
    reason: 'The transcription badge is an icon button 16 pixels tall.',
  },
  {
    state: /^a list of chats/,
    ui: 'both',
    rule: 'target-size',
    target: /\.hover\\:qt-bg-primary\\\/20$/,
    sometimes: true,
    reason:
      'The memory badge is as tall as its line of text, half a pixel under the 24 that are asked on macOS; how tall the line is depends on the fonts the platform measures it with.',
  },
  {
    state: /^a list of chats/,
    ui: 'both',
    rule: 'target-size',
    target: /\.qt-bg-destructive\\\/10$/,
    sometimes: true,
    reason:
      'The search-index badge is 16 pixels tall, and is on the card only until the new chat has been indexed, so whether the audit meets it depends on timing.',
  },
];

test('the chat list and the dialog pass axe', async ({ page, ui, instance }) => {
  await makeCompany(instance);
  await openChatList(page);
  await audit(page, ui, 'an empty list', KNOWN);

  await page.getByRole('link', { name: 'New Chat', exact: true }).click();
  await expect(inRoster(page, ODILE)).toBeVisible();
  await audit(page, ui, 'the dialog at rest', KNOWN);

  await inRoster(page, ODILE).click();
  await inRoster(page, TOBIAS).click();
  await dialog(page).getByRole('button', { name: 'More options' }).click();
  await expect(dialog(page).getByRole('combobox', { name: 'The Concierge' })).toBeVisible();
  await audit(page, ui, 'the dialog with a cast and every option', KNOWN);

  await dialog(page).getByRole('radio', { name: /^Autonomous room/ }).check();
  await expect(dialog(page).getByRole('textbox', { name: 'Max turns' })).toBeVisible();
  await audit(page, ui, 'an autonomous room', KNOWN);

  await dialog(page).getByRole('radio', { name: /^Chat as/ }).check();
  await dialog(page).getByRole('button', { name: 'Start Chat' }).click();
  await expect(dialog(page)).toBeHidden();
  await openChatList(page);
  await expect(cards(page)).toHaveCount(1);
  await audit(page, ui, 'a list of chats', KNOWN);

  await page.setViewportSize({ width: 420, height: 800 });
  await audit(page, ui, 'a list of chats in a narrow window', KNOWN);
});
