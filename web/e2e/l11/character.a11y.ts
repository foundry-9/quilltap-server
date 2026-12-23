/** axe over the character page (L11): each section, its dialogs, the archived record and the vault report. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { card, makeCharacter, openPage, section } from './arrange';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /./,
    ui: 'react',
    rule: 'label-content-name-mismatch',
    target: /\.qt-formatting-/,
    reason: "React's formatting toolbar has buttons (H1 to H6, the ordered list) whose visible text axe does not find in their names. The Angular editor's toolbar is L8's to build.",
    // axe reads only what is within the window, so it depends on which editor the page has scrolled to.
    sometimes: true,
  },
];

test('the sections', async ({ page, instance, ui }) => {
  test.setTimeout(120_000);
  const made = await makeCharacter(instance, 'Ottilie Crane', {
    title: 'The ferrywoman',
    aliases: ['Tilly'],
    birthday: '1990-04-02',
    pronouns: { subject: 'she', object: 'her', possessive: 'her' },
    personality: 'Patient with fog. Ottilie Crane never hurries.',
    scenarios: [{ title: 'The night ferry', content: 'Fog on the crossing.' }],
  });
  await instance.api(`/api/v1/characters/${made.id}/subprompts`, { method: 'POST', body: { title: 'Keep it brief', content: 'You answer in one line.' } });
  await instance.api(`/api/v1/characters/${made.id}/prompts`, { method: 'POST', body: { name: 'Plain', content: 'You are {{char}}.' } });
  await openPage(page, made, 'Ottilie Crane');
  await expect(page.locator('.qt-character-stats')).toContainText('1 scenario');
  await audit(page, ui, 'Details', KNOWN);

  const settledOn: Record<string, () => Promise<void>> = {
    Prompts: () => expect(page.getByRole('heading', { name: 'Keep it brief' })).toBeVisible(),
    Appearance: () => expect(card(page, 'Physical description')).toBeVisible(),
    Abilities: () => expect(card(page, 'Control')).toBeVisible(),
    'Chat Defaults': () => expect(card(page, 'Connection profile')).toBeVisible(),
    History: async () => {
      await card(page, 'Conversations').getByRole('button', { name: /^Conversations/ }).click();
      await expect(page.getByText('No conversations with Ottilie Crane yet')).toBeVisible();
    },
  };
  for (const [name, settled] of Object.entries(settledOn)) {
    await section(page, name);
    await settled();
    await audit(page, ui, name, KNOWN);
  }
});

test('the dialogs and the menus', async ({ page, instance, ui }) => {
  test.setTimeout(120_000);
  const made = await makeCharacter(instance, 'Cormac Weir');
  await openPage(page, made, 'Cormac Weir');
  await page.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Archive…' })).toBeVisible();
  await audit(page, ui, 'the overflow menu', KNOWN);
  await page.keyboard.press('Escape');

  const shown = async (name: string) => {
    const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
    await expect(dialog).toBeVisible();
    await audit(page, ui, name, KNOWN);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  };
  await page.getByRole('button', { name: '+ Add Progression' }).click();
  await shown('the progression editor');
  await page.getByRole('button', { name: 'Edit metadata.json…' }).click();
  await shown('the metadata editor');
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('menuitem', { name: 'Non-Quilltap prompt…' }).click();
  await expect(page.getByLabel('LLM Connection Profile *')).toBeVisible();
  await shown('the external prompt dialog');
  await section(page, 'Prompts');
  await page.getByRole('button', { name: '+ Add Scenario' }).click();
  await shown('the scenario editor');
  await page.getByRole('button', { name: 'Create First Prompt' }).click();
  await shown('the system prompt editor');
  await page.getByRole('button', { name: 'Create First Subprompt' }).click();
  await shown('the subprompt editor');
  await section(page, 'History');
  await page.getByRole('button', { name: /^Rename \/ Replace/ }).click();
  await shown('the rename dialog');
});

test('an archived character, and a broken vault', async ({ page, instance, ui }) => {
  const resting = await makeCharacter(instance, 'Philippa Sedge');
  await instance.api(`/api/v1/characters/${resting.id}?action=archive`, { method: 'POST' });
  await openPage(page, resting, 'Philippa Sedge');
  await expect(page.getByRole('button', { name: 'Rehydrate' })).toBeVisible();
  await audit(page, ui, 'an archived character', KNOWN);

  const broken = await makeCharacter(instance, 'Silas Marrow');
  await instance.api(`/api/v1/mount-points/${broken.storeId}/files/properties.json`, { method: 'DELETE' });
  await page.goto(`/aurora/${broken.id}`);
  await expect(page.getByRole('button', { name: 'Restore properties.json' })).toBeVisible();
  await audit(page, ui, 'the vault report', KNOWN);
});
