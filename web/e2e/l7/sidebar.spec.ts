/**
 * What is opened from the chat's sidebar (5.0 port, lane L7). The dialogs are
 * this lane's; the sidebar that opens them is L4's, so on Angular each waits
 * for it.
 */

import { readFile } from 'node:fs/promises';

import { expect, notPortedYet, test } from '../support/harness';
import { OPENING, keepRecord, line, makeChat, openDrawer, openNewChat, readChat } from './support';

notPortedYet('L4', 'the chat’s sidebar, which opens these');

test.beforeEach(({ provider }) => keepRecord(provider, OPENING, { title: 'Tea is made', items: [{ lead: 'Tea', text: 'Tea was made.' }] }));

test('an inherited setting says where it comes from, and gives way to the chat’s own', async ({ page, instance }) => {
  const chatId = await openNewChat(page, instance, 'Tea at Four');
  const setting = (await openDrawer(page, 'Chat')).getByRole('combobox', { name: 'Announce Generated Images' });
  await expect(setting.getByRole('option').first()).toHaveText(/^Inherit \((on|off), (default|from Settings)\)$/);
  await setting.selectOption('disabled');
  await expect.poll(async () => (await readChat(instance, chatId))['alertCharactersOfLanternImages']).toBe(false);
});

test('the scene is closed through the newest line', async ({ page, instance }) => {
  await openNewChat(page, instance, 'Supper at Eight');
  await (await openDrawer(page, 'Chat')).getByRole('button', { name: 'Close Scene…' }).click();
  await expect(page.getByRole('dialog', { name: 'Close the scene' }).getByLabel('Title', { exact: true })).toHaveValue('Tea is made');
});

test('the chat is renamed', async ({ page, instance }) => {
  const chatId = await openNewChat(page, instance, 'Luncheon at One');
  await (await openDrawer(page, 'Organize')).getByRole('button', { name: 'Rename', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /Rename/ });
  const auto = dialog.getByRole('checkbox');
  if (await auto.isChecked()) await auto.click();
  await dialog.getByRole('textbox').fill('Luncheon at Two');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await readChat(instance, chatId))['title']).toBe('Luncheon at Two');
});

test('the chat is exported, for a machine and for a reader', async ({ page, instance }) => {
  await openNewChat(page, instance, 'Breakfast at Nine');
  const drawer = await openDrawer(page, 'Organize');
  for (const name of ['Export', 'Export Markdown']) {
    const [file] = await Promise.all([page.waitForEvent('download'), drawer.getByRole('button', { name, exact: true }).click()]);
    expect(await readFile(await file.path(), 'utf8')).toContain(OPENING);
  }
});

test('words are replaced in this chat only, and the transcript shows it', async ({ page, instance }) => {
  const other = await makeChat(instance, 'Another Kettle');
  await instance.api(`/api/v1/chats/${other}`);
  await openNewChat(page, instance, 'A Kettle of Fish');
  await (await openDrawer(page, 'Edit Content')).getByRole('button', { name: 'Replace', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /Search/ });
  await dialog.getByRole('textbox', { name: /Find/ }).fill('kettle');
  await dialog.getByRole('textbox', { name: /Replace/ }).fill('samovar');
  await expect(dialog.getByText('1 match', { exact: false }).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.getByRole('checkbox', { name: /understand/ }).click();
  await dialog.getByRole('button', { name: 'Replace All' }).click();
  await expect(dialog.getByText('Successfully updated 1 item.')).toBeVisible();
  await dialog.getByRole('button', { name: /Done|Close/ }).last().click();
  await expect(line(page, 'The samovar is on.')).toBeVisible();
  await expect(line(page, OPENING)).toHaveCount(0);
});

test('another conversation’s company is brought in', async ({ page, instance }) => {
  await makeChat(instance, 'The Regatta', ['Lucasta Merrow']);
  const chatId = await openNewChat(page, instance, 'A Quiet Evening');
  await (await openDrawer(page, 'Organize')).getByRole('button', { name: 'Merge In…' }).click();
  const dialog = page.getByRole('dialog', { name: /Merge/ });
  await dialog.getByRole('button', { name: /The Regatta/ }).click();
  await dialog.getByRole('button', { name: /^Merge In/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => ((await readChat(instance, chatId))['participants'] as Array<{ character?: { name: string } }>).map((one) => one.character?.name))
    .toContain('Lucasta Merrow');
});

test('the gallery opens on a chat with no pictures', async ({ page, instance }) => {
  await openNewChat(page, instance, 'Nothing to See');
  await (await openDrawer(page, 'Organize')).getByRole('button', { name: /^Gallery \(\d+\)$/ }).click();
  await expect(page.getByRole('dialog', { name: /Gallery|Photo|Image/ })).toBeVisible();
});
