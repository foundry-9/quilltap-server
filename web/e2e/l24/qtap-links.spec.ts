/**
 * `qtap://` links in a Library document (5.0 port, lane L24): one whose target
 * is there opens it, in a tab of its own; one whose target is not, or that only
 * a chat could follow, stays an inert mark. Links inside a chat are drawn by
 * the Salon and followed by `web/src/app/surfaces/qtap-links/`; their specs
 * come with it.
 */

import { expect, test } from '../support/harness';
import { fileText, uploadsStore } from './data';

test('a link to a document that is there opens it, and the others stay marks', async ({ page, instance }) => {
  const store = await uploadsStore(instance);
  await fileText(instance, store, 'ledger.md', '# The ledger\n\nTea, two shillings.');
  await fileText(
    instance,
    store,
    'almanac.md',
    [
      '# The almanac',
      'See [the ledger](qtap://Quilltap%20Uploads/ledger.md).',
      'Then [the lost page](qtap://Quilltap%20Uploads/lost.md).',
      'Then [my own note](qtap://self/note.md).',
    ].join('\n\n'),
  );

  await page.goto('/files');
  await page.getByText('almanac.md', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'The almanac' })).toBeVisible();
  const link = page.getByRole('link', { name: 'the ledger' });
  await expect(link).toHaveAttribute('title', 'Open qtap://Quilltap%20Uploads/ledger.md in Document Mode');
  // Said, and not links: the first answer is in, so theirs are too, or soon.
  for (const words of ['the lost page', 'my own note']) {
    await expect(page.getByText(words, { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: words })).toHaveCount(0);
  }

  await link.click();
  await expect(page).toHaveURL(/open=document-standalone/);
  await expect(page.getByRole('tab', { name: 'ledger.md' })).toHaveAttribute('aria-selected', 'true');
});
