/**
 * Terminals (5.0 port, lane L9): open one from a chat, run a command, close
 * it; hide it and come back; what ends it; the picker; and a terminal opened
 * from Ariel's announcement, in the Call Board's dialog and inline.
 */

import { expect, notPortedYet, recordedDifference, test } from '../support/harness';
import { announcement, chatTab, hidePane, makeChat, openChat, openTerminal, runCommand, runLine, runningTerminals, terminalInput, terminalTab } from './support';

test('open a terminal, run a command, close it', async ({ page, instance }) => {
  const title = 'A quiet hour';
  const chatId = await makeChat(instance, title);
  await openTerminal(page, chatId, title);
  await expect(page.getByText(/^Terminal — \/.*sh$/)).toBeVisible();
  await runCommand(page, 42);
  expect(await runningTerminals(instance, chatId)).toBe(1);

  await page.getByRole('button', { name: 'Kill terminal and close pane', exact: true }).click();
  await page.getByRole('button', { name: 'Click again to confirm: kill terminal and close pane' }).click();
  await expect(terminalTab(page, title)).toHaveCount(0);
  await expect(chatTab(page, title)).toHaveAttribute('aria-selected', 'true');
  // The shell is asked to end after the pane has gone.
  await expect.poll(() => runningTerminals(instance, chatId)).toBe(0);
});

test('a hidden terminal keeps running, and opening it again is the same shell', async ({ page, instance }) => {
  const title = 'The long corridor';
  const chatId = await makeChat(instance, title);
  await openTerminal(page, chatId, title);
  await runLine(page, 'kept=quoin; echo set', 'set');

  await hidePane(page, title);
  expect(await runningTerminals(instance, chatId)).toBe(1);

  await page.getByRole('button', { name: 'Open terminal', exact: true }).click();
  await expect(terminalTab(page, title)).toHaveAttribute('aria-selected', 'true');
  await expect(terminalInput(page)).toBeFocused();
  await runLine(page, 'echo still-$kept', 'still-quoin');
  expect(await runningTerminals(instance, chatId)).toBe(1);
});

test.describe('when the shell ends', () => {
  // On React the line is sometimes missing: the socket's close can hide the exit.
  recordedDifference('web/port/L9/divergences.md, "The end of a session is always said"');

  test('a terminal says when its shell has ended and takes no more typing', async ({ page, instance }) => {
    const title = 'Curtain down';
    const chatId = await makeChat(instance, title);
    await openTerminal(page, chatId, title);
    await runCommand(page, 3);
    await page.keyboard.type('exit 4');
    await page.keyboard.press('Enter');
    await expect(page.getByText('[session ended — exit code 4]')).toBeVisible();
    await expect(terminalInput(page)).toBeDisabled();
  });
});

test('F6 steps out of the terminal, which keeps Tab for the shell', async ({ page, instance }) => {
  const title = 'By the keyboard';
  const chatId = await makeChat(instance, title);
  await openTerminal(page, chatId, title);
  await page.keyboard.press('Tab');
  await expect(terminalInput(page)).toBeFocused();
  await page.keyboard.press('Shift+F6');
  await expect(page.getByRole('button', { name: 'Kill terminal and close pane', exact: true })).toBeFocused();
});

test('with other terminals running, the picker offers them', async ({ page, instance }) => {
  const title = 'Two at once';
  const chatId = await makeChat(instance, title);
  await instance.api('/api/v1/terminals', { method: 'POST', body: { chatId, label: 'The back room' } });
  await openChat(page, chatId);
  await page.getByRole('button', { name: 'Open terminal', exact: true }).click();

  const picker = page.getByRole('dialog', { name: 'Open Terminal Mode' });
  await expect(picker.getByRole('button', { name: 'New terminal' })).toBeVisible();
  await picker.getByRole('button', { name: /^The back room/ }).click();
  await expect(picker).toHaveCount(0);
  await expect(terminalTab(page, title)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(/^Terminal — .* \(The back room\)$/)).toBeVisible();
  await expect(terminalInput(page)).toBeFocused();
  await runCommand(page, 12);
  expect(await runningTerminals(instance, chatId)).toBe(1);
});

test.describe('on the Call Board', () => {
  notPortedYet('L5', 'the Call Board, and the folded announcements that open there');

  test('from the Call Board a terminal opens in a dialog, and closing the dialog leaves it running', async ({ page, instance }) => {
    const title = 'On the board';
    const chatId = await makeChat(instance, title);
    await openTerminal(page, chatId, title);
    await hidePane(page, title);
    await announcement(page).click();
    await expect(page.getByText('The session is running.', { exact: true })).toBeVisible();
    await expect(terminalInput(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'Open the terminal', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /^Terminal — \/.*sh$/ });
    await expect(terminalInput(page)).toBeFocused();
    // Escape is the shell's.
    await page.keyboard.press('Escape');
    await runCommand(page, 21);
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('The session is running.', { exact: true })).toBeVisible();
    expect(await runningTerminals(instance, chatId)).toBe(1);

    await page.getByRole('button', { name: 'Open the terminal', exact: true }).click();
    await dialog.getByRole('button', { name: 'Kill the terminal session' }).click();
    await expect(page.getByText('The session has ended.', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Kill the terminal session' })).toHaveCount(0);
    expect(await runningTerminals(instance, chatId)).toBe(0);
  });
});

test.describe('in a narrow chat', () => {
  notPortedYet('L5', 'the folded announcement a terminal opens in');
  test.use({ viewport: { width: 800, height: 900 } });

  test('a terminal is drawn in its announcement, folds, and stays folded', async ({ page, instance }) => {
    const title = 'In the margin';
    const chatId = await makeChat(instance, title);
    await openTerminal(page, chatId, title);
    await hidePane(page, title);
    await announcement(page).click();
    await expect(terminalInput(page)).toBeFocused();
    await runCommand(page, 33);

    await page.getByRole('button', { name: 'Collapse', exact: true }).click();
    await expect(terminalInput(page)).toHaveCount(0);
    await page.reload();
    await announcement(page).click();
    await page.getByRole('button', { name: 'Expand', exact: true }).click();
    await expect(terminalInput(page)).toBeVisible();
    expect(await runningTerminals(instance, chatId)).toBe(1);

    // In the pane, it is not drawn twice; ended from its announcement, the pane goes too.
    await page.getByRole('button', { name: 'Open terminal', exact: true }).click();
    await expect(terminalTab(page, title)).toHaveAttribute('aria-selected', 'true');
    await chatTab(page, title).click();
    await expect(page.getByText('Showing in Terminal Mode pane.')).toBeVisible();
    await page.getByRole('button', { name: 'Kill the terminal session' }).click();
    await expect(terminalTab(page, title)).toHaveCount(0);
    await expect.poll(() => runningTerminals(instance, chatId)).toBe(0);
  });
});
