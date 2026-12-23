/**
 * Changing things on lane L23's settings cards (5.0 port): a memory setting, a
 * Concierge setting, the lists a card keeps, a template and a prompt from
 * making to deletion, and the Almanack compiled, read and burned. Each change
 * is checked where it is kept, not only on screen.
 */

import type { Page } from '@playwright/test';

import { expect, test, type Instance } from '../support/harness';
import { ODILE, TOBIAS, dialog, inRoster, makeCompany, openChatList } from '../l2/cast';
import { openCard } from './record';

type Row = Record<string, never> & { [key: string]: Record<string, unknown> };
const chatSettings = async (instance: Instance) => (await instance.api<Row>('/api/v1/settings/chat')).json!;

test('a memory setting is kept, and read back', async ({ page, instance }) => {
  const kept = async () =>
    (await instance.api<{ settings: { enabled: boolean; perCharacterCap: number; phases: { demote: boolean } } }>('/api/v1/memories?action=maintenance-config')).json!
      .settings;
  let card = await openCard(page, 'memory-maintenance', 'Maintenance');
  const automatic = card.getByRole('checkbox', { name: /^Enable automatic maintenance/ });
  await expect(automatic).not.toBeChecked();
  await automatic.click();
  await expect(automatic).toBeChecked();
  await expect.poll(async () => (await kept()).enabled).toBe(true);

  const demote = card.getByRole('checkbox', { name: /^Demote over the cap/ });
  await expect(demote).toBeEnabled();
  await demote.click();
  await expect.poll(async () => (await kept()).phases.demote).toBe(false);

  const cap = card.getByRole('spinbutton', { name: 'Per-character cap' });
  await expect(cap).toBeEnabled();
  await cap.fill('3000');
  await cap.press('Tab');
  await expect.poll(async () => (await kept()).perCharacterCap).toBe(3000);

  await page.reload();
  card = await openCard(page, 'memory-maintenance', 'Maintenance');
  await expect(card.getByRole('spinbutton', { name: 'Per-character cap' })).toHaveValue('3000');
  await expect(card.getByRole('checkbox', { name: /^Demote over the cap/ })).not.toBeChecked();
});

test('how long a quiet chat keeps its working data', async ({ page, instance }) => {
  const kept = async () => (await instance.api<{ staleChatDays: number }>('/api/v1/settings/data-retention')).json!.staleChatDays;
  const card = await openCard(page, 'data-retention', 'Data Retention');
  const days = card.getByRole('spinbutton');
  await expect(days).toBeEnabled();
  const before = await days.inputValue();

  await test.step('an entry out of bounds goes back', async () => {
    await days.fill('0');
    await days.press('Tab');
    await expect(days).toHaveValue(before);
  });
  await days.fill('45');
  await days.press('Enter');
  await expect(page.getByText('Retention window saved')).toBeVisible();
  await expect.poll(kept).toBe(45);
});

test('a Concierge setting is kept, and going off duty lights the strip', async ({ page, instance }) => {
  const concierge = async () => (await chatSettings(instance))['conciergeSettings']!;
  const screening = await openCard(page, 'pre-screening', 'Pre-Screening (Advanced)');
  const prompt = screening.getByRole('textbox', { name: 'Custom classification prompt (optional)' });
  await prompt.fill('Treat a duel at dawn as ordinary business.');
  await prompt.press('Tab');
  await expect.poll(async () => JSON.stringify(await concierge())).toContain('Treat a duel at dawn as ordinary business.');

  const duty = await openCard(page, 'on-duty', 'On Duty');
  const onDuty = duty.getByRole('checkbox').first();
  await expect(onDuty).toBeChecked();
  await onDuty.click();
  await expect(onDuty).not.toBeChecked();
  await expect.poll(async () => (await concierge())['enabled']).toBe(false);
  await expect(page.getByRole('link', { name: 'The Concierge is off duty' })).toBeVisible();
  await expect(onDuty).toBeEnabled();
  await onDuty.click();
  await expect.poll(async () => (await concierge())['enabled']).toBe(true);
  // The one change does not disturb the other.
  expect(JSON.stringify(await concierge())).toContain('duel at dawn');
});

test('phrases are forbidden and pardoned', async ({ page, instance }) => {
  const kept = async () => (await instance.api<{ phrases: string[] }>('/api/v1/settings/taboo')).json!.phrases;
  const card = await openCard(page, 'taboo', 'Taboo');
  const phrase = card.getByRole('textbox', { name: 'Forbidden phrase' });
  await phrase.fill('by gaslight, darkly');
  await phrase.press('Enter');
  await expect(card.getByRole('button', { name: 'Remove "by gaslight, darkly" from the Taboo list' })).toBeVisible();
  await expect(phrase).toHaveValue('');
  await expect.poll(kept).toEqual(['by gaslight, darkly']);
  await card.getByRole('button', { name: 'Remove "by gaslight, darkly" from the Taboo list' }).click();
  await expect.poll(kept).toEqual([]);
});

test('a text replacement is made, tried, changed and struck out', async ({ page, instance }) => {
  const kept = async () =>
    (await instance.api<{ rules: { fromText: string; toText: string }[] }>('/api/v1/settings/text-replacements')).json!.rules.map((rule) => [
      rule.fromText,
      rule.toText,
    ]);
  const card = await openCard(page, 'text-replacements', 'Text Replacement');
  await card.getByRole('textbox', { name: 'Trigger' }).fill('teh');
  await card.getByRole('textbox', { name: 'Replacement', exact: true }).fill('the');
  await card.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(card.getByRole('listitem')).toHaveCount(1);
  await expect.poll(kept).toEqual([['teh', 'the']]);

  const trial = card.getByRole('textbox', { name: 'Try text replacement' });
  await trial.pressSequentially('teh lamp');
  await expect(trial).toHaveValue('the lamp');

  const into = card.getByRole('textbox', { name: 'With this text' });
  await into.fill('that');
  await into.press('Tab');
  await expect.poll(kept).toEqual([['teh', 'that']]);
  await card.getByRole('button', { name: 'Delete rule for "teh"' }).click();
  await expect.poll(kept).toEqual([]);
});

test('typography tried out in its own box', async ({ page }) => {
  const card = await openCard(page, 'smart-typography', 'Smart Typography');
  const trial = card.getByRole('textbox', { name: 'Try smart typography' });
  await trial.pressSequentially('rain--fog---then...');
  await expect(trial).toHaveValue('rain–fog—then…');
});

test('a roleplay template from making to deletion', async ({ page, instance }) => {
  const mine = async () =>
    (await instance.api<{ name: string; isBuiltIn: boolean; delimiters: { name: string }[] }[]>('/api/v1/roleplay-templates')).json!.filter(
      (one) => !one.isBuiltIn,
    );
  const card = await openCard(page, 'roleplay-templates', 'Roleplay Templates');
  await card.getByRole('button', { name: 'Create Template' }).click();
  const editor = page.getByRole('dialog', { name: 'Create Template' });
  const create = editor.getByRole('button', { name: 'Create Template' });
  await expect(create).toBeDisabled();
  await editor.getByRole('textbox', { name: 'Name *' }).fill('Radio play');
  await editor.getByRole('button', { name: '+ Add Delimiter' }).click();
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Sound');
  await editor.getByRole('textbox', { name: 'Button Label' }).fill('Snd');
  await editor.getByRole('combobox', { name: 'Style (CSS class)' }).fill('qt-chat-narration');
  await editor.getByRole('textbox', { name: 'Delimiter', exact: true }).fill('~');
  await editor.getByRole('button', { name: 'Draft formatting instructions' }).click();
  await expect(editor.getByRole('textbox', { name: 'Template LLM prompt' })).toContainText('Sound');
  await create.click();
  await expect(editor).toBeHidden();
  await expect(card.getByRole('heading', { name: 'Radio play' })).toBeVisible();
  expect((await mine()).map((one) => [one.name, one.delimiters.map((delimiter) => delimiter.name)])).toEqual([['Radio play', ['Sound']]]);

  await card.getByRole('combobox', { name: 'Template for New Chats' }).selectOption({ label: 'Radio play' });
  await expect.poll(async () => typeof (await chatSettings(instance))['defaultRoleplayTemplateId']).toBe('string');

  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await card.getByRole('button', { name: 'Delete template' }).click();
  await expect(card.getByRole('heading', { name: 'Radio play' })).toHaveCount(0);
  expect(await mine()).toEqual([]);
});

test('a room is renamed from the scheduled rooms', async ({ page, instance }) => {
  await makeCompany(instance);
  await openChatList(page);
  await page.getByRole('link', { name: 'New Autonomous Room' }).click();
  await inRoster(page, ODILE).click();
  await inRoster(page, TOBIAS).click();
  await dialog(page).getByRole('textbox', { name: 'Schedule (cron, optional)' }).fill('0 4 * * *');
  await dialog(page).getByRole('button', { name: 'Create Autonomous Room' }).click();
  await expect(dialog(page)).toBeHidden();

  const card = await openCard(page, 'autonomous-room-schedules', 'Scheduled Autonomous Rooms');
  await card.getByRole('button', { name: 'Edit' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit Enclave' });
  await expect(editor.getByRole('textbox', { name: 'Schedule (cron, optional)' })).toHaveValue('0 4 * * *');
  await editor.getByRole('textbox', { name: 'Room Title' }).fill('The night watch');
  await editor.getByRole('textbox', { name: 'Max turns' }).fill('7');
  await editor.getByRole('button', { name: 'Save Changes' }).click();
  await expect(editor).toBeHidden();
  await expect(card.getByRole('link', { name: 'The night watch' })).toBeVisible();
  await expect(card.getByText('0/7 turns', { exact: false })).toBeVisible();
});

test('a prompt is written, changed and deleted', async ({ page, instance }) => {
  const mine = async () =>
    (await instance.api<{ templates: { name: string; content: string; isBuiltIn: boolean }[] }>('/api/v1/prompt-templates')).json!.templates.filter((one) => !one.isBuiltIn);
  const card = await openCard(page, 'prompts', 'Prompts');
  await card.getByRole('button', { name: 'Create Prompt' }).first().click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('textbox', { name: 'Name *' }).fill('Lighthouse keeper');
  await editor.getByRole('textbox', { name: 'Prompt content' }).click();
  await page.keyboard.type('Keep the lamp lit.');
  await editor.getByRole('button', { name: 'Create Prompt' }).click();
  await expect(card.getByRole('heading', { name: 'Lighthouse keeper' })).toBeVisible();
  expect((await mine()).map((one) => one.content.trim())).toEqual(['Keep the lamp lit.']);

  await card.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'Name *' }).fill('Harbour master');
  await page.getByRole('dialog').getByRole('button', { name: 'Save Changes' }).click();
  await expect(card.getByRole('heading', { name: 'Harbour master' })).toBeVisible();

  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await card.getByRole('button', { name: 'Delete template' }).click();
  await expect.poll(async () => (await mine()).length).toBe(0);
});

test('a house aesthetic is written and saved', async ({ page, instance }) => {
  const card = await openCard(page, 'default-aesthetics', 'Default Aesthetics');
  await card.getByRole('textbox', { name: 'Default Image Aesthetic' }).click();
  await page.keyboard.type('Etched copper plate.');
  await card.getByRole('button', { name: 'Save' }).first().click();
  await expect
    .poll(async () => (await instance.api('/api/v1/system/image-aesthetics?kind=lantern')).text)
    .toContain('Etched copper plate.');
});

test('the Almanack is compiled, read and burned', async ({ page }) => {
  test.slow();
  const card = await openCard(page, 'capabilities-report', 'The Almanack (System Report)');
  await expect(card.getByText('No editions yet.', { exact: false })).toBeVisible();
  await card.getByRole('button', { name: 'Compile the Almanack' }).click();
  // The new edition opens of its own accord.
  const report = page.getByRole('dialog');
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report.getByRole('heading').nth(1)).toBeVisible();
  await expect(report.getByRole('table').first()).toBeVisible();
  await expect(report.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /capabilities-report-get.*download=true/);
  await report.getByRole('button', { name: 'Close' }).last().click();
  await expect(report).toBeHidden();

  await card.getByRole('button', { name: 'View Report' }).click();
  await expect(page.getByRole('dialog').getByRole('table').first()).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByRole('dialog')).toBeHidden();

  await burn(page);
  await expect(card.getByText('No editions yet.', { exact: false })).toBeVisible();
});

async function burn(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Delete Report' }).click();
  const question = page.getByRole('alertdialog');
  await question.getByRole('button', { name: /^Delete/ }).click();
}
