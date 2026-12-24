/** axe over the New Character form and the generators (L12), at each step that looks different. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import {
  chatImport,
  chooseFile,
  fromGenerateMenu,
  makeCharacter,
  openForm,
  openPage,
  optimizer,
  optimizerReply,
  SILLYTAVERN_CHAT,
  summon,
  summonReply,
  wizard,
  wizardReply,
} from './arrange';

const BOTH = "Reported by L12.";

const KNOWN: readonly KnownFinding[] = [
  {
    state: 'the optimizer, a proposal',
    rule: 'color-contrast',
    target: /qt-text-brand/,
    reason: `The caption over the proposed wording is the brand colour at 70%, 3.44:1. ${BOTH}`,
  },
  {
    state: /^the optimizer, (a proposal|amending)$/,
    rule: 'target-size',
    target: /^\.(w-|qt-bg-primary|hover)/,
    reason: `The dots that turn to a proposal are 10px high; Previous and Next do the same. ${BOTH}`,
  },
  {
    state: /^the (summoning, the material|chat import, the file)$/,
    rule: 'label-content-name-mismatch',
    target: /border-2/,
    reason: `The drop area's name says the same as its words, in other words. ${BOTH}`,
  },
  {
    state: 'the summoning, imported',
    rule: 'color-contrast',
    target: /qt-text-success/,
    reason: `The success heading on its own pale ground, 4.41:1. ${BOTH}`,
  },
  {
    state: 'the chat import, the speakers',
    rule: 'color-contrast',
    target: /qt-bg-success/,
    reason: `The User badge, 3.87:1. ${BOTH}`,
  },
  // The chat list behind the dialog follows the import (#866), so the new
  // chat's card is on the page once the hint has landed. The findings are the
  // card's own, recorded by L2 (`l2/new-chat.a11y.ts`).
  {
    state: 'the chat import, the memories',
    rule: 'nested-interactive',
    target: /(\.qt-entity-card|qt-chat-card)$/,
    sometimes: true,
    reason: 'The whole chat card is a button (it opens the chat) and holds the badges, the link and the delete button; reported by L2.',
  },
  {
    state: 'the chat import, the memories',
    rule: 'target-size',
    target: /\.hover\\:qt-bg-primary\\\/20$/,
    sometimes: true,
    reason: 'The chat card\'s memory badge is as tall as its line of text, half a pixel under 24; reported by L2.',
  },
  {
    state: 'the chat import, the memories',
    rule: 'target-size',
    target: /\.(px-2|qt-bg-destructive\\\/10|qt-bg-warning\\\/10|qt-bg-success\\\/10)$/,
    sometimes: true,
    reason: 'The chat card\'s search-index badge is an icon button 16 pixels tall; reported by L2.',
  },
];

test('the New Character form', async ({ page }) => {
  await openForm(page);
  await audit(page, 'the empty form', KNOWN);
  await page.getByRole('button', { name: 'Create Character' }).click();
  await expect(page.getByText('A character must have a name.')).toBeVisible();
  await audit(page, 'the form with no name', KNOWN);
});

test('the AI Wizard', async ({ page, instance, provider }) => {
  provider.reply = wizardReply;
  const id = await makeCharacter(instance, 'Hesper Vane');
  await openPage(page, id, 'Hesper Vane');
  await fromGenerateMenu(page, 'AI Wizard…');
  const dialog = wizard(page);
  await expect(dialog.getByRole('heading', { name: 'Selected Profile' })).toBeVisible();
  await audit(page, 'the wizard, the model', KNOWN);
  await dialog.getByRole('button', { name: 'Next' }).click();
  await dialog.getByRole('radio', { name: /^Upload a new image/ }).check();
  await expect(dialog.getByRole('heading', { name: 'Vision Profile Required' })).toBeVisible();
  await audit(page, 'the wizard, a picture to upload', KNOWN);
  await dialog.getByRole('radio', { name: /^Use existing character data/ }).check();
  await dialog.getByRole('button', { name: 'Next' }).click();
  for (const field of [/^Title/, /^Scenarios/, /^Physical Description/]) await dialog.getByRole('checkbox', { name: field }).check();
  await audit(page, 'the wizard, the fields', KNOWN);
  await dialog.getByRole('button', { name: 'Review & Generate' }).click();
  await audit(page, 'the wizard, ready', KNOWN);
  await dialog.getByRole('button', { name: 'Generate Character Content' }).click();
  await dialog.getByRole('button', { name: 'Physical Description' }).click();
  await expect(dialog.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await audit(page, 'the wizard, the review', KNOWN);
});

test('the optimizer', async ({ page, instance, provider }) => {
  provider.reply = optimizerReply;
  const id = await makeCharacter(instance, 'Ilse Marrow', { identity: 'Lights the lamps on Quay Street.' });
  await openPage(page, id, 'Ilse Marrow');
  await fromGenerateMenu(page, 'Refine from memories & instructions…');
  const dialog = optimizer(page);
  await dialog.getByText('Filter Memories').click();
  await audit(page, 'the optimizer before a run', KNOWN);
  await dialog.getByRole('textbox', { name: /^Your Instructions/ }).fill('Soften her temper.');
  await dialog.getByRole('checkbox', { name: /^Consult the Commonplace Book/ }).uncheck();
  await dialog.getByRole('button', { name: 'Commence Refinement' }).click();
  await expect(dialog.getByText('Proposal 1 of 2')).toBeVisible();
  await audit(page, 'the optimizer, a proposal', KNOWN);
  await dialog.getByRole('button', { name: 'Edit & Accept' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Amend the Proposed Wording' })).toBeVisible();
  await audit(page, 'the optimizer, amending', KNOWN);
  await dialog.getByRole('button', { name: 'Accept Amended Version' }).click();
  await dialog.getByRole('button', { name: 'Review & Apply Changes' }).click();
  await expect(dialog.getByRole('heading', { name: '1 Amendment Awaiting Commission' })).toBeVisible();
  await audit(page, 'the optimizer, before applying', KNOWN);
});

test('Summon From Lore', async ({ page, provider }) => {
  provider.reply = summonReply;
  await page.goto('/workspace?open=aurora');
  await page.getByRole('button', { name: 'Summon From Lore' }).click();
  const dialog = summon(page);
  await dialog.getByRole('textbox', { name: 'Freeform text' }).fill('Hesper Vane lights the lamps on Quay Street.');
  await audit(page, 'the summoning, the material', KNOWN);
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Connection profile' })).toBeVisible();
  await audit(page, 'the summoning, the settings', KNOWN);
  await dialog.getByRole('button', { name: 'Generate Character' }).click();
  await dialog.getByText('Identity', { exact: true }).click();
  await audit(page, 'the summoning, the review', KNOWN);
  await dialog.getByRole('button', { name: 'Import Character' }).click();
  await expect(dialog.getByRole('heading', { name: 'Import Successful!' })).toBeVisible();
  await audit(page, 'the summoning, imported', KNOWN);
});

test('the SillyTavern chat import', async ({ page, instance }) => {
  await makeCharacter(instance, 'Orrin Pike');
  await page.goto('/workspace?open=salon-list');
  await page.getByRole('button', { name: 'Import SillyTavern Chat' }).click();
  const dialog = chatImport(page);
  await expect(dialog).toBeVisible();
  await audit(page, 'the chat import, the file', KNOWN);
  await chooseFile(page, dialog.getByRole('button', { name: /^Choose a chat file/ }), 'quay.jsonl', SILLYTAVERN_CHAT);
  await dialog.getByRole('button', { name: 'Analyze File' }).click();
  await dialog.getByRole('radio', { name: 'Map to existing character' }).first().check();
  await audit(page, 'the chat import, the speakers', KNOWN);
  await dialog.getByRole('button', { name: 'Import Chat' }).click();
  await dialog.getByRole('button', { name: 'Analyze for Memories...' }).click();
  await expect(page.getByRole('dialog', { name: 'Analyze Messages for Memories' })).toBeVisible();
  await audit(page, 'the chat import, the memories', KNOWN);
});
