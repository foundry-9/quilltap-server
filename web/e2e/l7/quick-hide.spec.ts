/** Quick-hide from the rail: Home, the chat list and the character shelf leave out what is hidden (5.0 port, lane L7). */

import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../support/harness';
import type { Instance } from '../support/harness';
import { makeCharacter, makeChat } from '../l11/arrange';
import { openQuickHide } from './support';

/** The title on the tab in front: the tabs behind keep what they drew. */
const shown = (page: Page, title: string): Locator => page.getByText(title).filter({ visible: true });

async function arrange(instance: Instance): Promise<void> {
  const { json } = await instance.api<{ tag: { id: string } }>('/api/v1/tags', { method: 'POST', body: { name: 'Clandestine' } });
  const tagId = json!.tag.id;
  await instance.api(`/api/v1/tags/${tagId}`, { method: 'PUT', body: { quickHide: true } });
  const secret = await makeCharacter(instance, 'Mortimer Vane');
  await instance.api(`/api/v1/characters/${secret.id}?action=add-tag`, { method: 'POST', body: { tagId } });
  const plain = await makeCharacter(instance, 'Harriet Sorrel');
  await makeChat(instance, 'The Smugglers’ Cove', secret.id);
  await makeChat(instance, 'The Village Fête', plain.id);
  await makeChat(instance, 'The Flower Show', plain.id);
  const frank = await makeChat(instance, 'The Unexpurgated Memoirs', plain.id);
  await instance.api(`/api/v1/chats/${frank}`, { method: 'PUT', body: { conciergeState: 'unmoderated' } });
}

test('a hidden tag takes its chats off Home and the chat list, and its character off the shelf, and a reload remembers', async ({ page, instance }) => {
  await arrange(instance);
  await page.goto('/');
  await expect(shown(page, 'The Smugglers’ Cove')).not.toHaveCount(0);
  await openQuickHide(page);
  await page.getByRole('button', { name: 'Clandestine' }).click();
  await expect(shown(page, 'The Smugglers’ Cove')).toHaveCount(0);
  await expect(shown(page, 'The Village Fête')).not.toHaveCount(0);

  await page.goto('/salon');
  await expect(shown(page, 'The Village Fête')).not.toHaveCount(0);
  await expect(shown(page, 'The Smugglers’ Cove')).toHaveCount(0);
  await page.goto('/aurora');
  await expect(page.getByRole('heading', { name: 'Harriet Sorrel' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mortimer Vane' })).toHaveCount(0);

  await openQuickHide(page);
  await page.getByRole('button', { name: 'Clandestine' }).click();
  await expect(page.getByRole('heading', { name: 'Mortimer Vane' })).toBeVisible();
});

test('“Dangerous Chats” takes the Unmoderated ones off the chat list', async ({ page }) => {
  await page.goto('/salon');
  await expect(shown(page, 'The Unexpurgated Memoirs')).not.toHaveCount(0);
  await openQuickHide(page);
  await page.getByRole('button', { name: 'Dangerous Chats' }).click();
  await expect(shown(page, 'The Unexpurgated Memoirs')).toHaveCount(0);
  await expect(shown(page, 'The Flower Show')).not.toHaveCount(0);
});
