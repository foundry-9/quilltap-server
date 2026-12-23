/** axe over the Aurora shelf (L10): empty-handed and full, its dialogs, and a group's page. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { archiveCharacter, cardOf, makeCharacter, makeChat, openShelf } from './arrange';

const KNOWN: readonly KnownFinding[] = [
  {
    state: 'the delete dialog',
    ui: 'both',
    rule: 'color-contrast',
    target: /^li$/,
    reason: "React's markup: the list of exclusive chats is the warning's own colour at 80% opacity, 3.56:1. Both UIs draw it so; it is a React fix first (L10's report).",
  },
];

test('the shelf and its dialogs', async ({ page, instance, ui }) => {
  const id = await makeCharacter(instance, 'Lucasta Fen', { title: 'Boatwright', description: 'Builds small boats.' });
  await makeChat(instance, 'Tea at the boathouse', id);
  await archiveCharacter(instance, await makeCharacter(instance, 'Araminta Quill'));
  await openShelf(page);
  await expect(cardOf(page, 'Lucasta Fen')).toContainText('1 chat');
  await audit(page, ui, 'the shelf with no groups', KNOWN);

  await page.getByRole('button', { name: 'Show Archived' }).click();
  await expect(cardOf(page, 'Araminta Quill')).toBeVisible();
  await audit(page, ui, 'the shelf with the archived shown', KNOWN);

  await page.getByRole('button', { name: 'Delete Lucasta Fen' }).click();
  await expect(page.getByRole('checkbox', { name: 'Delete exclusive chats' })).toBeVisible();
  await audit(page, ui, 'the delete dialog', KNOWN);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alertdialog')).toBeHidden();

  for (const name of ['Import from SillyTavern', 'Reset Built-in Characters', 'Create Group']) {
    await page.getByRole('button', { name, exact: true }).click();
    const dialog = page.getByRole(name === 'Reset Built-in Characters' ? 'alertdialog' : 'dialog', { name });
    await expect(dialog).toBeVisible();
    await audit(page, ui, `the dialog ${name}`, KNOWN);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test("a group's page", async ({ page, instance, ui }) => {
  const { json } = await instance.api<{ group: { id: string } }>('/api/v1/groups', { method: 'POST', body: { name: 'The Night Post' } });
  await openShelf(page);
  await expect(cardOf(page, 'The Night Post')).toBeVisible();
  await audit(page, ui, 'the shelf with a group', KNOWN);

  await page.goto(`/workspace?open=aurora&groupId=${json!.group.id}`);
  await expect(page.getByLabel('Group Name *')).toHaveValue('The Night Post');
  await page.getByRole('button', { name: /^Members/ }).click();
  await page.getByRole('button', { name: 'Add Member' }).click();
  await page.getByRole('button', { name: /^The Scriptorium/ }).click();
  // A group has a store of its own from the start.
  await expect(page.getByRole('button', { name: 'Unlink document store' })).toBeVisible();
  await audit(page, ui, "a group's page with its cards open", KNOWN);
});
