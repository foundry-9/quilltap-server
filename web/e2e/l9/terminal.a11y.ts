/**
 * axe over the terminals (5.0 port, lane L9): the pane in its tab, the session
 * picker, the Call Board's dialog and the terminal drawn inside an
 * announcement.
 */

import { audit, type KnownFinding } from '../support/axe';
import { expect, notPortedYet, test } from '../support/harness';
import { announcement, hidePane, makeChat, openChat, openTerminal, runCommand, terminalInput } from './support';

/** In the Salon's sidebar (lane L4), not in a terminal; React's markup, which is frozen (decision D16). */
const KNOWN: readonly KnownFinding[] = [
  {
    state: /^(the session picker|the terminal dialog|a terminal in its announcement|a folded terminal)$/,
    ui: 'react',
    rule: 'label-content-name-mismatch',
    target: /qt-chat-sidebar-collapsed-avatar|button\[title="Percival Quoin \(#2\)"\]/,
    reason: "A character in the folded sidebar shows an initial and a turn number, which its accessible name does not begin with. L4 owns the sidebar.",
  },
];

test('the terminal pane passes axe', async ({ page, ui, instance }) => {
  const title = 'A quiet hour';
  await openTerminal(page, await makeChat(instance, title), title);
  await runCommand(page, 5);
  await audit(page, ui, 'the terminal pane', KNOWN);
  await page.getByRole('button', { name: 'Kill terminal and close pane', exact: true }).click();
  await audit(page, ui, 'the terminal pane, asked to kill', KNOWN);
});

test('the session picker passes axe', async ({ page, ui, instance }) => {
  const chatId = await makeChat(instance, 'Two at once');
  await instance.api('/api/v1/terminals', { method: 'POST', body: { chatId, label: 'The back room' } });
  await openChat(page, chatId);
  await page.getByRole('button', { name: 'Open terminal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New terminal' })).toBeVisible();
  await audit(page, ui, 'the session picker', KNOWN);
});

test.describe('on the Call Board', () => {
  notPortedYet('L5', 'the Call Board, and the folded announcements that open there');

  test("the Call Board's terminal dialog passes axe", async ({ page, ui, instance }) => {
    const title = 'On the board';
    await openTerminal(page, await makeChat(instance, title), title);
    await hidePane(page, title);
    await announcement(page).click();
    await page.getByRole('button', { name: 'Open the terminal', exact: true }).click();
    await expect(terminalInput(page)).toBeFocused();
    await audit(page, ui, 'the terminal dialog', KNOWN);
  });
});

test.describe('in a narrow chat', () => {
  notPortedYet('L5', 'the folded announcement a terminal opens in');
  test.use({ viewport: { width: 800, height: 900 } });

  test('a terminal in its announcement passes axe', async ({ page, ui, instance }) => {
    const title = 'In the margin';
    await openTerminal(page, await makeChat(instance, title), title);
    await hidePane(page, title);
    await announcement(page).click();
    await expect(terminalInput(page)).toBeFocused();
    await audit(page, ui, 'a terminal in its announcement', KNOWN);
    await page.getByRole('button', { name: 'Collapse', exact: true }).click();
    await audit(page, ui, 'a folded terminal', KNOWN);
  });
});
