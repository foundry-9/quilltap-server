/** Which tools are offered, and the state they keep (5.0 port, lane L6). */

import { expect, notPortedYet, recordedDifference, test, type Instance } from '../support/harness';
import { makeChat, openChat, speak } from '../l3/support';
import { makeProject, openCard, openProject, projectRecord } from '../l17/arrange';
import { dialog } from './support';

const OPENING = 'The kettle is on.';

const stateOf = async (instance: Instance, path: string) => {
  const { json } = await instance.api<Record<string, unknown>>(`/api/v1/${path}?action=get-state`);
  return json!;
};

test('a project’s new chats start without a tool that was switched off', async ({ page, instance }) => {
  const project = await makeProject(instance, 'The Dry House');
  await openProject(page, project, 'The Dry House');
  const card = await openCard(page, 'Model Behavior');
  await card.getByRole('button', { name: 'Configure' }).click();
  const settings = dialog(page, 'Default Tool Settings');
  await expect(settings.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await settings.getByRole('checkbox', { name: /^Random Number/ }).uncheck();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Default tool settings saved')).toBeVisible();
  await expect(settings).toBeHidden();
  await expect(card).toContainText('1 tool disabled');
  expect((await projectRecord(instance, project)).defaultDisabledTools).toEqual(['rng']);
});

test('a project’s state is read, edited and swept clean', async ({ page, instance }) => {
  const project = await makeProject(instance, 'The Ledger Room');
  await openProject(page, project, 'The Ledger Room');
  await (await openCard(page, 'Project Settings')).getByRole('button', { name: 'View/Edit' }).click();
  const editor = dialog(page, 'Project State - The Ledger Room');
  const text = editor.getByRole('textbox', { name: /State \(JSON\)/ });
  await expect(text).not.toBeEditable();
  await editor.getByRole('button', { name: 'Edit' }).click();
  await text.fill('{ "lamp": ');
  await expect(editor.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await text.fill('{ "lamp": "lit" }');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('State saved')).toBeVisible();
  expect((await stateOf(instance, `projects/${project}`)).state).toEqual({ lamp: 'lit' });

  await editor.getByRole('button', { name: 'Reset State' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reset state' }).click();
  await expect(page.getByText('State reset')).toBeVisible();
  expect((await stateOf(instance, `projects/${project}`)).state).toEqual({});
});

test.describe('a state another hand is writing', () => {
  recordedDifference('web/port/L6/divergences.md, "What a person has written is not lost where React loses it"');

  test('keeps what that hand wrote', async ({ page, instance }) => {
    const project = await makeProject(instance, 'The Shared Ledger');
    const put = (state: object) => instance.api(`/api/v1/projects/${project}?action=set-state`, { method: 'PUT', body: { state } });
    await put({ lamp: 'lit', oil: 3 });
    await openProject(page, project, 'The Shared Ledger');
    await (await openCard(page, 'Project Settings')).getByRole('button', { name: 'View/Edit' }).click();
    const editor = dialog(page, /^Project State/);
    await expect(editor.getByRole('textbox')).toHaveValue(/"oil": 3/);
    await editor.getByRole('button', { name: 'Edit' }).click();
    await editor.getByRole('textbox').fill('{ "lamp": "out", "oil": 3 }');
    await put({ lamp: 'lit', oil: 2, visitor: 'Inez' });
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('State saved')).toBeVisible();
    expect((await stateOf(instance, `projects/${project}`)).state).toEqual({ lamp: 'out', oil: 2, visitor: 'Inez' });
  });
});

test.describe('from the chat’s sidebar', () => {
  notPortedYet('L4', 'the sidebar’s Tools… and State… buttons (SalonDialogs.open(\'tool-settings\') and open(\'state-editor\'))');

  test('a tool is switched off in a chat', async ({ page, instance, provider }) => {
    const chatId = await makeChat(instance, 'No Dice');
    speak(provider, OPENING);
    await openChat(page, chatId, OPENING);
    await page.getByRole('button', { name: 'Expand chat sidebar' }).click();
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await page.getByRole('button', { name: 'Tools…' }).click();
    const settings = dialog(page, 'LLM Tool Settings');
    await settings.getByRole('checkbox', { name: /^Random Number/ }).uncheck();
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(settings).toBeHidden();
    const { json } = await instance.api<{ chat: { disabledTools: string[] } }>(`/api/v1/chats/${chatId}`);
    expect(json!.chat.disabledTools).toEqual(['rng']);
  });
});
