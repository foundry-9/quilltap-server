/**
 * The space between a settings card's pieces: the pieces most apt to lose it in
 * Angular, a component's host standing where the old React UI had a plain
 * element. Each distance was measured in the old React UI.
 */

import type { Locator } from '@playwright/test';

import { expect, test } from '../support/harness';
import { openCard } from './record';

/** The pixels from the foot of one piece to the head of the next. */
async function gap(above: Locator, below: Locator): Promise<number> {
  const [first, second] = [await above.boundingBox(), await below.boundingBox()];
  if (!first || !second) throw new Error('a piece to measure is not on screen');
  return Math.round(second.y - (first.y + first.height));
}

test('rows, sections and lists keep their distance', async ({ page, instance }) => {
  await test.step('two boxed switches', async () => {
    const card = await openCard(page, 'token-display', 'Token Display');
    const rows = card.getByRole('checkbox');
    await expect.poll(() => gap(rows.nth(0), rows.nth(1))).toBe(74);
    await expect.poll(() => gap(rows.nth(1), rows.nth(2))).toBe(74);
  });
  await test.step('two of the Concierge’s boxes', async () => {
    const card = await openCard(page, 'pre-screening', 'Pre-Screening (Advanced)');
    const rows = card.getByRole('checkbox');
    await expect.poll(() => gap(rows.nth(1), rows.nth(2))).toBe(74);
  });
  await test.step('a dial and the next paragraph', async () => {
    const card = await openCard(page, 'running-history', 'Running Histories');
    await expect.poll(() => gap(card.getByText(/^\s*A soft cap/), card.getByText(/^\s*At the start of a conversation/))).toBe(24);
  });
  await test.step('the last line of a card and its foot', async () => {
    const card = await openCard(page, 'chat-parallel-calls', 'Parallel Calls in Chats');
    await expect
      .poll(async () => {
        const [whole, last] = [await card.boundingBox(), await card.getByText(/^\s*A word of caution:.*building a character\.\s*$/).boundingBox()];
        return whole && last ? Math.round(whole.y + whole.height - (last.y + last.height)) : null;
      })
      .toBe(21);
  });
  await test.step('two sections of the Maintenance card', async () => {
    const card = await openCard(page, 'memory-maintenance', 'Maintenance');
    await expect
      .poll(() => gap(card.getByText(/^\s*The Commonplace files in each vault/), card.getByRole('heading', { name: 'The cap' })))
      .toBe(41);
  });
  await test.step('two rules of a list, which a line divides', async () => {
    for (const fromText of ['teh', 'adn']) {
      await instance.api('/api/v1/settings/text-replacements', { method: 'POST', body: { fromText, toText: 'x', caseSensitive: false } });
    }
    const card = await openCard(page, 'text-replacements', 'Text Replacement');
    const rules = card.getByRole('listitem');
    await expect.poll(() => gap(rules.nth(0), rules.nth(1))).toBe(0);
  });
});
