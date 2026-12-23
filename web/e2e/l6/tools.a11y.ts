/** axe over the Salon's tools (5.0 port, lane L6): the cards, the menus and each dialog. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import type { StandInChatBody } from '../support/provider-stand-in';
import { isTurn, latch, line, makeChat, openChat, quiet, say, speak } from '../l3/support';
import { makeProject, openCard, openProject } from '../l17/arrange';
import { LOCKPICK, command, dialog, diceCards, fileInGeneral, hasResult } from './support';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /^(a call under way|a call’s request and response|the dice|the list of tools|a tool’s form|the roster|a custom tool’s form)$/,
    ui: 'react',
    rule: 'label-content-name-mismatch',
    target: /qt-chat-sidebar-collapsed-avatar|button\[title="(Percival Quoin|Ada Thimble) \(#2\)"\]/,
    reason: 'A character in the folded sidebar shows an initial and a turn number, which its accessible name does not begin with. L4 owns the sidebar.',
  },
  {
    state: /^(the tool settings|the state editor, with a fault in it)$/,
    ui: 'both',
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-/,
    reason: 'The formatting toolbar on the page behind the dialog: a button reading "H1" is named "Heading 1 (H1)", in both UIs. L8 owns the toolbar.',
    // axe reads only what is within the window, so it depends on where the page behind has scrolled to.
    sometimes: true,
  },
  {
    state: 'the dice',
    ui: 'both',
    rule: 'aria-required-children',
    target: /bottom-full/,
    reason: 'The dice menu holds steppers and number fields beside its items, which role="menu" does not allow. The markup is React’s, ported as it is.',
  },
];
const OPENING = 'The kettle is on.';

test('a tool’s calls pass axe, at work and done', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'The Oracle of the Die');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  const pause = latch();
  provider.reply = (body: StandInChatBody) => {
    if (!isTurn(body)) return '{}';
    if (!hasResult(body)) return { text: 'Let us consult the die.', toolCalls: [{ name: 'rng', arguments: { type: 6 } }] };
    return { text: 'The die has spoken, and so have I.', after: 2, until: pause.settled };
  };
  await say(page, 'Shall we go to the coast?');
  await expect(page.locator('.qt-chat-pending-tools')).toContainText('Complete');
  await audit(page, ui, 'a call under way', KNOWN);
  pause.release();
  await quiet(page);
  const reply = line(page, 'The die has spoken');
  await reply.getByRole('button', { name: /Tool Request/ }).click();
  await reply.getByRole('button', { name: /Tool Response/ }).click();
  await expect(diceCards(page)).toContainText('"type": 6');
  await audit(page, ui, 'a call’s request and response', KNOWN);
  await page.getByRole('button', { name: 'Random number generator', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Custom Roll' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Sides per die' })).toBeVisible();
  await audit(page, ui, 'the dice', KNOWN);
});

test('Run Tool passes axe', async ({ page, ui, instance, provider }) => {
  const chatId = await makeChat(instance, 'A Quiet Wager');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await command(page, 'tool');
  await expect(dialog(page, 'Run Tool').getByRole('button', { name: /Random Number/ })).toBeVisible();
  await audit(page, ui, 'the list of tools', KNOWN);
  await dialog(page, 'Run Tool').getByRole('button', { name: /Random Number/ }).click();
  await expect(dialog(page, /^Run Tool: /)).toContainText('Parameters');
  await audit(page, ui, 'a tool’s form', KNOWN);
});

test('Pascal’s table passes axe', async ({ page, ui, instance, provider }) => {
  await fileInGeneral(instance, 'Tools/unlock.tool.json', LOCKPICK);
  await fileInGeneral(instance, 'Tools/bad.tool.json', { name: 'bad' });
  const chatId = await makeChat(instance, 'The Strongroom');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await page.getByRole('button', { name: 'Custom tools', exact: true }).click();
  await expect(dialog(page, "Pascal's Table")).toContainText('Would not read');
  await audit(page, ui, 'the roster', KNOWN);
  await dialog(page, "Pascal's Table").getByRole('button', { name: /^Force the Lock/ }).first().click();
  await expect(dialog(page, 'Run Force the Lock')).toContainText('Save into');
  await audit(page, ui, 'a custom tool’s form', KNOWN);
});

test('the tool settings and the state editor pass axe', async ({ page, ui, instance }) => {
  await openProject(page, await makeProject(instance, 'The Dry House'), 'The Dry House');
  // Open for both audits, so that what stands behind the dialogs is the same each time.
  await expect((await openCard(page, 'Project Settings')).getByRole('button', { name: 'Heading 1 (H1)' })).toBeVisible();
  // axe reads only what the page is scrolled to, and a card that fills late moves the rest down.
  const toolbarInView = () => page.getByRole('button', { name: 'Heading 1 (H1)', includeHidden: true }).first().scrollIntoViewIfNeeded();
  await (await openCard(page, 'Model Behavior')).getByRole('button', { name: 'Configure' }).click();
  const settings = dialog(page, 'Default Tool Settings');
  await expect(settings).toContainText('tools enabled');
  await toolbarInView();
  await audit(page, ui, 'the tool settings', KNOWN);
  await settings.getByRole('button', { name: 'Cancel' }).click();
  await (await openCard(page, 'Project Settings')).getByRole('button', { name: 'View/Edit' }).click();
  const editor = dialog(page, /^Project State/);
  await editor.getByRole('button', { name: 'Edit' }).click();
  await editor.getByRole('textbox').fill('{');
  await expect(editor.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await toolbarInView();
  await audit(page, ui, 'the state editor, with a fault in it', KNOWN);
});
