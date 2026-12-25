/**
 * The terminal tab itself (5.0 port, lane L9). It belongs to a chat, whose
 * Salon draws the terminal in it; with no terminal open it is empty.
 */

import { expect, test } from '../support/harness';
import { makeChat } from './support';

test("a terminal's address opens its tab beside its chat's, and Close closes it", async ({ page, instance }) => {
  const chatId = await makeChat(instance, 'A quiet hour');
  await page.goto(`/workspace?open=terminal&chatId=${chatId}`);
  const tab = page.getByRole('tab', { name: 'Terminal: A quiet hour', exact: true });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab')).toHaveCount(3);
  await expect(page.getByText(/kind "terminal"/)).toHaveCount(0);

  await tab.press('Delete');
  await expect(tab).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(2);
});
