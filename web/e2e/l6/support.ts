/** What the tools' specs share (5.0 port, lane L6): the tools a chat has, and the parts of the page they are run from. */

import { expect, type Locator, type Page } from '@playwright/test';

import type { Instance } from '../support/harness';
import type { StandInChatBody } from '../support/provider-stand-in';
import { composer } from '../l3/support';

/** Types a `/` command in the composer and takes it. */
export async function command(page: Page, name: string): Promise<void> {
  await expect(composer(page)).toBeEditable();
  await composer(page).click();
  // A pointer at rest where the list opens would light the command under it, in both UIs.
  await page.mouse.move(0, 0);
  await page.keyboard.type(`/${name}`);
  await expect(page.locator('.qt-typeahead-option-active')).toContainText(`/${name}`);
  await page.keyboard.press('Enter');
}

export const dialog = (page: Page, name: string | RegExp): Locator => page.getByRole('dialog', { name });

/** The cards of the dice in the transcript. */
export const diceCards = (page: Page): Locator => page.locator('.qt-chat-tool-call[data-tool="rng"]');

/** Whether a request is asked with the result of a tool in hand. */
export const hasResult = (body: StandInChatBody): boolean => body.messages?.at(-1)?.role === 'tool';

/** Puts a file in Quilltap General, which every chat reaches. */
export async function fileInGeneral(instance: Instance, path: string, content: unknown): Promise<string> {
  const { json } = await instance.api<{ mountPoints: Array<{ id: string; name: string }> }>('/api/v1/mount-points');
  const general = json!.mountPoints.find((store) => store.name === 'Quilltap General')!;
  const folder = path.split('/').slice(0, -1).join('/');
  await instance.api(`/api/v1/mount-points/${general.id}/folders`, { method: 'POST', body: { path: folder } }).catch(() => {});
  await instance.api(`/api/v1/mount-points/${general.id}/files/${path}`, {
    method: 'PUT',
    body: { content: JSON.stringify(content, null, 2), force: true },
  });
  return general.id;
}

export const LOCKPICK = {
  name: 'unlock',
  title: 'Force the Lock',
  description: 'Attempt to pick the lock.',
  parameters: { bonus: { type: 'number', default: 0, description: 'Skill bonus added to the roll.', min: 0, max: 10 }, quiet: { type: 'boolean', default: false } },
  roll: { min: 1, max: 1, offset: { $param: 'bonus' } },
  outcomes: [
    { when: { gte: 4 }, message: 'The lock clicks open.', state: 'success' },
    { when: true, message: 'Still locked.', state: 'failure' },
  ],
};
