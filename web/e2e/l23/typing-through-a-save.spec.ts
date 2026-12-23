/**
 * Going on to the next field of a settings card while the last one is still
 * being saved. The card disables its fields for the length of a save, and the
 * browser takes the focus from a field that is disabled, so what is typed next
 * would go nowhere: the field being typed in stays open instead, and is saved
 * once the save before it is done.
 */

import { expect, recordedDifference, test } from '../support/harness';
import { openCard } from './record';

recordedDifference('web/port/L23/divergences.md, "Typing through a save"');

test('what is typed in the next field while the last is being saved is kept', async ({ page, instance }) => {
  const kept = async () =>
    (await instance.api<{ settings: { minClusterSize: number; maxClusterSize: number } }>('/api/v1/memories?action=consolidation-config')).json!.settings;
  const card = await openCard(page, 'memory-maintenance', 'Maintenance');
  await card.getByRole('button', { name: /Consolidation particulars/ }).click();

  const sent: unknown[] = [];
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route(/action=consolidation-config/, async (route) => {
    if (route.request().method() === 'POST') {
      sent.push(route.request().postDataJSON());
      if (sent.length === 1) await answered;
    }
    await route.continue();
  });

  await card.getByRole('spinbutton', { name: 'Smallest cluster' }).fill('4');
  await page.keyboard.press('Tab');
  await expect.poll(() => sent).toEqual([{ minClusterSize: 4 }]);
  // The save is on its way, and has shut the card's other fields.
  await expect(card.getByRole('spinbutton', { name: 'Watermark' })).toBeDisabled();

  const largest = card.getByRole('spinbutton', { name: 'Largest cluster' });
  await expect(largest).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('25');
  await page.keyboard.press('Tab');
  await expect(largest).toHaveValue('25');
  await expect(largest).toBeDisabled();
  expect(sent).toHaveLength(1);

  answer();
  await expect.poll(kept).toMatchObject({ minClusterSize: 4, maxClusterSize: 25 });
  expect(sent).toEqual([{ minClusterSize: 4 }, { maxClusterSize: 25 }]);
  await expect(largest).toHaveValue('25');
});
