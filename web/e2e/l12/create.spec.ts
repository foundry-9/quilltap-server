/** Making a character: by hand, with the AI Wizard's help, and from a card. */

import type { Locator } from '@playwright/test';

import { expect, recordedDifference, test } from '../support/harness';
import { askFor, openForm, readNamed, wizard, wizardReply } from './arrange';

test('a character made by hand is saved whole, and its page opens', async ({ page, instance }) => {
  await openForm(page);
  await page.getByRole('button', { name: 'Create Character' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'A character must have a name.' })).toBeVisible();

  await page.getByRole('textbox', { name: 'Name *' }).fill('Hesper Vane');
  await page.getByRole('textbox', { name: 'Title' }).fill('the rival');
  await page.getByRole('textbox', { name: 'Add alias' }).fill('Hes');
  await page.getByRole('textbox', { name: 'Add alias' }).press('Enter');
  await page.getByRole('radio', { name: /^Assistant/ }).check();
  await page.getByRole('textbox', { name: 'Identity' }).click();
  await page.keyboard.type('Lights the lamps on Quay Street.');
  await page.getByRole('textbox', { name: 'System Prompt' }).click();
  await page.keyboard.type('You are Hesper.');
  await page.getByRole('textbox', { name: 'Scenario' }).click();
  await page.keyboard.type('Dusk on the quay.');
  await page.getByRole('button', { name: 'Create Character' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Hesper Vane' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'New Character', exact: true })).toHaveCount(0);
  expect(await readNamed(instance, 'Hesper Vane')).toMatchObject({
    title: 'the rival',
    aliases: ['Hes'],
    kind: 'assistant',
    identity: 'Lights the lamps on Quay Street.',
    systemPrompts: [expect.objectContaining({ name: 'Default', content: 'You are Hesper.', isDefault: true })],
    scenarios: [expect.objectContaining({ title: 'Opening scene', content: 'Dusk on the quay.' })],
  });
});

test("the form's cards and the kind picker keep their distances", async ({ page }) => {
  await openForm(page);
  const gap = async (above: Locator, below: Locator) => {
    const [first, second] = [await above.boundingBox(), await below.boundingBox()];
    return first && second ? Math.round(second.y - first.y - first.height) : null;
  };
  const facts = page.getByRole('region', { name: 'Facts' });
  await expect.poll(() => gap(facts, page.getByRole('region', { name: 'Dossier' }))).toBe(32);
  await expect.poll(() => gap(facts.getByLabel('Birthday', { exact: true }), facts.locator('.qt-card'))).toBe(20);
});

test('the AI Wizard fills the form, and nothing is saved before Create', async ({ page, instance, provider }) => {
  provider.reply = wizardReply;
  await openForm(page);
  await page.getByRole('textbox', { name: 'Name *' }).fill('Isolde Quay');
  await page.getByRole('button', { name: 'AI Wizard' }).click();
  await askFor(wizard(page), [/^Title/, /^Scenarios/]);
  await wizard(page).getByRole('button', { name: 'Generate Character Content' }).click();
  await expect(wizard(page).getByRole('heading', { name: 'Generation Complete' })).toBeVisible();
  await wizard(page).getByRole('button', { name: 'Apply to Character' }).click();
  await expect(wizard(page)).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('The Lamplighter of Quay Street');
  expect(await readNamed(instance, 'Isolde Quay')).toBeUndefined();

  await page.getByRole('button', { name: 'Create Character' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Isolde Quay' })).toBeVisible();
  expect(await readNamed(instance, 'Isolde Quay')).toMatchObject({
    title: 'The Lamplighter of Quay Street',
    scenarios: [expect.objectContaining({ title: 'Low tide' })],
  });
});

test('a SillyTavern card becomes a character on the shelf', async ({ page, instance }) => {
  await page.goto('/workspace?open=aurora');
  await page.getByRole('button', { name: 'Import from SillyTavern' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import from SillyTavern' });
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'Orrin Pike', description: 'Mends nets.', personality: 'Slow to speak.', scenario: '', first_mes: 'Sit.', mes_example: '' },
  };
  await dialog.getByLabel('Select a SillyTavern character card (PNG, CharX or JSON)').setInputFiles({
    name: 'orrin.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(card)),
  });
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 2, name: /Orrin Pike/ })).toBeVisible();
  expect(await readNamed(instance, 'Orrin Pike')).toBeDefined();
});

test.describe('a prompt template', () => {
  recordedDifference('web/port/L12/divergences.md');
  test('a template does not replace a written prompt unasked', async ({ page }) => {
    await openForm(page);
    const prompt = page.getByRole('textbox', { name: 'System Prompt' });
    await prompt.click();
    await page.keyboard.type('You are Hesper.');
    await page.getByRole('button', { name: 'Import Template' }).click();
    const templates = page.getByRole('dialog', { name: 'Import from Template' });
    await templates.getByRole('button').filter({ hasNotText: /^$/ }).first().click();
    const question = page.getByRole('alertdialog');
    await question.getByRole('button', { name: 'Keep what is written' }).click();
    await templates.getByRole('button', { name: 'Close' }).click();
    await expect(prompt).toHaveText('You are Hesper.');
  });
});

