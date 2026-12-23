/** axe over the Salon (5.0 port, lane L3): the chat at rest, answering, with a line open for editing, and its dialogs. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { action, latch, line, makeChat, openChat, quiet, saved, say, speak } from './support';

/** In the Salon's sidebar (lane L4); React's markup, which is frozen (decision D16). */
const KNOWN: readonly KnownFinding[] = [
  {
    state: /^(the chat at rest|a reply arriving|a line open for editing|a reply that never came|the re-attribute dialog|the library file picker)$/,
    ui: 'react',
    rule: 'label-content-name-mismatch',
    target: /qt-chat-sidebar-collapsed-avatar|button\[title="(Percival Quoin|Ada Thimble) \(#2\)"\]/,
    reason: 'A character in the folded sidebar shows an initial and a turn number, which its accessible name does not begin with. L4 owns the sidebar.',
  },
];

const OPENING = 'The kettle is on.';

test('the chat passes axe, at rest and while somebody answers', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'Tea at Four');
  const pause = latch();
  speak(provider, OPENING, { text: 'One lump or two, my dear?', after: 3, until: pause.settled });
  await openChat(page, chatId, OPENING);
  await audit(page, ui, 'the chat at rest', KNOWN);
  await say(page, 'Sugar, if you please.');
  await expect(page.getByText('One lump or')).toBeVisible();
  await audit(page, ui, 'a reply arriving', KNOWN);
  pause.release();
  await quiet(page);
  await saved(line(page, 'Sugar, if you please.'));
  await action(line(page, 'Sugar, if you please.'), 'Edit message').click();
  await expect(page.getByRole('textbox', { name: 'Edit message' })).toBeVisible();
  await expect(page.getByText(/already been put before a model/)).toBeVisible();
  await audit(page, ui, 'a line open for editing', KNOWN);
});

test('a line that got no answer passes axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Lost Post');
  speak(provider, OPENING, { status: 400, message: 'The line to the coast is down.' });
  await openChat(page, chatId, OPENING);
  await say(page, 'Any news?');
  await expect(line(page, 'Any news?')).toContainText('The reply went astray:');
  await audit(page, ui, 'a reply that never came', KNOWN);
});

test('the dialogs of a chat pass axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'Mistaken Identity');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await action(line(page, OPENING), 'Re-attribute to a different participant').click();
  await expect(page.getByRole('dialog', { name: 'Re-attribute Message' })).toBeVisible();
  await audit(page, ui, 'the re-attribute dialog', KNOWN);
  // React hands the composer the caret when a reply ends, dialog or no, and Escape then goes past the dialog.
  await page.getByRole('dialog', { name: 'Re-attribute Message' }).getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Attach file from library', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Choose File Source' })).toContainText('Quilltap Uploads');
  await audit(page, ui, 'the library file picker', KNOWN);
});

test.describe('in a narrow chat', () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test('the composer and its tools pass axe', async ({ page, ui, instance, provider }) => {
    const chatId = await makeChat(instance, 'By Telephone');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await audit(page, ui, 'a narrow chat', KNOWN);
    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Tools' })).toBeVisible();
    await audit(page, ui, 'the tools of a narrow chat', KNOWN);
  });
});
