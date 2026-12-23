/** axe over Prospero (L17): the list empty and full, its dialogs, and a project's page at rest, open and being edited. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { cardHead, cardOf, makeCharacter, makeProject, makeProjectChat, makeStore, openList, openCard, openProject, pageCard } from './arrange';

const KNOWN: readonly KnownFinding[] = [
  {
    rule: 'aria-roles',
    target: /alert-dialog-content/,
    state: 'the delete question',
    ui: 'react',
    reason: "React's confirmation wraps its message in role=\"alert-dialog-content\", which is not a role; Angular's does not.",
  },
  {
    rule: 'nested-interactive',
    target: /(\.qt-entity-card|qt-chat-card)$/,
    state: /^(a project's page|the head being edited)/,
    ui: 'both',
    reason: 'The whole chat card is a button (it opens the chat) and holds the link and the remove button; reported by L2.',
  },
];

test('the list and its dialogs', async ({ page, instance, ui }) => {
  await openList(page);
  await expect(page.getByText('No projects yet')).toBeVisible();
  await audit(page, ui, 'the empty list', KNOWN);
  await makeProject(instance, 'The Harbour Almanac', { description: 'Tides and tempers.', icon: '⚓' });
  await openList(page);
  await expect(cardOf(page, 'The Harbour Almanac')).toBeVisible();
  await audit(page, ui, 'the list', KNOWN);

  await page.getByRole('button', { name: 'Create Project', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Create Project' })).toBeVisible();
  await audit(page, ui, 'the Create Project dialog', KNOWN);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Delete project' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'the delete question', KNOWN);
});

test("a project's page", async ({ page, instance, ui }) => {
  const wren = await makeCharacter(instance, 'Philippa Wren');
  await makeCharacter(instance, 'Lucasta Fen');
  await makeStore(instance, 'Tide tables');
  const id = await makeProject(instance, 'The Night Post', { allowAnyCharacter: false });
  await instance.api(`/api/v1/projects/${id}?action=add-character`, { method: 'POST', body: { characterId: wren } });
  await makeProjectChat(instance, id, 'Tea at the lighthouse', wren);
  await openProject(page, id, 'The Night Post');
  await expect(page.getByRole('heading', { name: 'Tea at the lighthouse' })).toBeVisible();
  await expect(cardHead(page, 'Characters')).toContainText('1 character in roster');
  for (const title of ['Files', 'The Scriptorium', /^Scenarios/, /^Wardrobe/, /^Inventory/, /^The Atlas/, /^Disguises/, 'Characters', 'Model Behavior', 'Project Settings', 'Image Generation']) {
    await openCard(page, title);
  }
  await pageCard(page, 'Characters').getByRole('button', { name: 'Add character' }).click();
  await expect(pageCard(page, 'Characters').getByRole('button', { name: /Lucasta Fen/ })).toBeVisible();
  await pageCard(page, 'The Scriptorium').getByRole('button', { name: 'Link Document Store', exact: true }).click();
  await audit(page, ui, "a project's page with its cards open", KNOWN);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Project name' })).toBeVisible();
  await audit(page, ui, 'the head being edited', KNOWN);

  await page.reload();
  await expect(cardHead(page, 'Characters')).toHaveAttribute('aria-expanded', 'false');
  await audit(page, ui, "a project's page with its cards shut", KNOWN);
});
