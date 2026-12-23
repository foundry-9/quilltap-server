/** axe over the terminal tab with no terminal in it (5.0 port, lane L9). */

import { audit } from '../support/axe';
import { expect, test } from '../support/harness';
import { makeChat } from './support';

test('an empty terminal tab passes axe', async ({ page, ui, instance }) => {
  const chatId = await makeChat(instance, 'A quiet hour');
  await page.goto(`/workspace?open=terminal&chatId=${chatId}`);
  await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toHaveAttribute('aria-selected', 'true');
  await audit(page, ui, 'an empty terminal tab', []);
});
