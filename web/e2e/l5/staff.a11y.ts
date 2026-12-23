/** axe over the Staff's part of the Salon (5.0 port, lane L5). */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { messageText } from '../support/provider-stand-in';
import { composer, isTurn, makeChat, openChat, quiet, say, speak } from '../l3/support';
import { announce, heldTool, notice } from './support';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /./,
    ui: 'react',
    rule: 'label-content-name-mismatch',
    target: /qt-chat-sidebar-collapsed-avatar|button\[title="(Percival Quoin|Ada Thimble|Inez Marrow) \(#\d\)"\]/,
    reason: "A character in the folded sidebar shows an initial and a turn number, which its accessible name does not begin with. L4 owns the sidebar.",
  },
  {
    state: /^the dialog /,
    ui: 'both',
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-button-(h[1-6]|ol)/,
    reason: "The Markdown field's toolbar: a button reading \"H1\" is named \"Heading 1 (H1)\", in both UIs (`markdownButtonName`, `lib/editor/formatting-toolbar.ts`).",
  },
  {
    state: 'the dialog with a proposal',
    ui: 'both',
    rule: 'scrollable-region-focusable',
    target: /mb-3/,
    reason: 'The list of characters scrolls, and its buttons are disabled while a proposal is weighed. React’s markup, which this ports.',
  },
  {
    state: 'the board',
    ui: 'react',
    rule: 'label-content-name-mismatch',
    target: /aria-label="(Inez Marrow|Percival Quoin)"\]/,
    reason: "In the header, a name shortened for room to its initials is named in full. Angular's name has the initials in it too.",
  },
  {
    state: 'the board',
    ui: 'both',
    rule: 'nested-interactive',
    target: /qt-storyteller-card/,
    reason: 'A card is itself the handle that is dragged, and holds a checkbox. React’s markup, which this ports.',
  },
  {
    state: 'the board',
    ui: 'both',
    rule: 'target-size',
    target: /go ahead"\]/,
    reason: 'The checkbox of a card is the browser’s own size. React’s markup, which this ports.',
  },
  {
    state: 'a held roll',
    ui: 'both',
    rule: 'color-contrast',
    target: /qt-pascal-result--failure/,
    reason: 'Secondary text on the tint of a failed outcome. Both UIs take it from the shared sheet.',
  },
];

const OPENING = 'The kettle is on.';

test.describe('in a wide chat', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test('the Call Board passes axe, shown, open and folded', async ({ page, ui, instance, provider }) => {
    const chatId = await makeChat(instance, 'The Long Gallery');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await announce(instance, chatId, 'librarian', 'The atlas is overdue.');
    await expect(notice(page, 'The Librarian')).toBeVisible();
    await audit(page, ui, 'the Call Board', KNOWN);
    await notice(page, 'The Librarian').click();
    await expect(page.getByText('The atlas is overdue.')).toBeVisible();
    await audit(page, ui, 'an open notice', KNOWN);
    await page.getByRole('button', { name: 'Fold the Call Board away', exact: true }).click();
    await expect(page.getByRole('button', { name: /Show the Call Board\.$/ }).first()).toBeVisible();
    await audit(page, ui, 'the Call Board folded', KNOWN);
  });
});

test.describe('in a narrow chat', () => {
  test.use({ viewport: { width: 900, height: 800 } });

  test('the chips pass axe', async ({ page, ui, instance, provider }) => {
    const chatId = await makeChat(instance, 'Household Notices');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await announce(instance, chatId, 'librarian', 'The atlas is overdue.');
    await notice(page, 'The Librarian').click();
    await expect(page.getByText('The atlas is overdue.')).toBeVisible();
    await audit(page, ui, 'chips, and one open', KNOWN);
  });
});

test('the dialogs pass axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'By Proclamation');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  for (const [button, name] of [
    ['Insert announcement', 'Insert Announcement'],
    ['Post a letter', 'Compose Mail'],
    ['Inform the cast', 'Inform the cast'],
  ] as const) {
    await page.getByRole('button', { name: button, exact: true }).click();
    const dialog = page.getByRole('dialog', { name });
    await expect(dialog.getByRole('textbox').last()).toBeVisible();
    await audit(page, ui, `the dialog ${name}`, KNOWN);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test('a proposal in an absent character’s words passes axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'By Telegram');
  await instance.api('/api/v1/characters', { method: 'POST', body: { name: 'Zebedee Crane' } });
  speak(provider, OPENING, 'I am DETAINED, stop.');
  await openChat(page, chatId, OPENING);
  await page.getByRole('button', { name: 'Insert announcement', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Insert Announcement' });
  await dialog.getByRole('tab', { name: 'Off-scene character' }).click();
  await dialog.getByRole('button', { name: 'Zebedee Crane' }).click();
  await dialog.getByRole('textbox', { name: 'Announcement body' }).click();
  await page.keyboard.type('He is late.');
  await dialog.getByRole('button', { name: 'Preview in character', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Proposed announcement' })).toHaveText('I am DETAINED, stop.');
  await audit(page, ui, 'the dialog with a proposal', KNOWN);
});

test('a held roll passes axe', async ({ page, ui, instance, provider }) => {
  await heldTool(instance);
  const chatId = await makeChat(instance, 'The Green Baize');
  speak(provider, OPENING, 'Well, I never.');
  await openChat(page, chatId, OPENING);
  await say(page, "I'll wager it rains.");
  const held = page.getByRole('dialog', { name: 'Pascal holds: A Wager' });
  await expect(held).toBeVisible();
  await audit(page, ui, 'a held roll', KNOWN);
  await held.getByRole('button', { name: 'As rolled', exact: true }).click();
  await quiet(page);
});

test('the Storyteller’s board passes axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'Once Upon a Time', ['Inez Marrow']);
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await instance.api(`/api/v1/chats/${chatId}`, { method: 'PUT', body: { turnMode: 'storyteller' } });
  await page.reload();
  await expect(composer(page)).toBeEditable();
  provider.reply = (body) =>
    isTurn(body) && (body.messages ?? []).some((message) => messageText(message).includes('BID:')) ? 'BID: speak\nTIER: act\nPLAN: To move the chairs.' : '{}';
  await say(page, 'Who will begin?');
  const board = page.getByRole('region', { name: "The storyteller's board" });
  await expect(board.getByText('To move the chairs.')).toHaveCount(2);
  await quiet(page);
  // Stop dims when the words are whole; the cards open when the stream has closed.
  await expect(board.getByRole('checkbox', { name: /go ahead$/, disabled: false })).toHaveCount(2);
  await audit(page, ui, 'the board', KNOWN);
});
