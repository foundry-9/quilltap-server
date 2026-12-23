/** What the generators' specs and audits share. Every name is made up. */

import { expect, type Locator, type Page } from '@playwright/test';

import type { Instance } from '../support/instance';
import { messageText, type StandInChatBody, type StandInReply } from '../support/provider-stand-in';

export async function makeCharacter(instance: Instance, name: string, fields: Record<string, unknown> = {}): Promise<string> {
  const { json } = await instance.api<{ character: { id: string } }>('/api/v1/characters', { method: 'POST', body: { name, ...fields } });
  return json!.character.id;
}

/** The character as stored. */
export async function read(instance: Instance, id: string): Promise<Record<string, unknown>> {
  const { json } = await instance.api<{ character: Record<string, unknown> }>(`/api/v1/characters/${id}`);
  return json!.character;
}

/** The character of that name as stored, or undefined while there is none. */
export async function readNamed(instance: Instance, name: string): Promise<Record<string, unknown> | undefined> {
  const { json } = await instance.api<{ characters: Array<{ id: string; name: string }> }>('/api/v1/characters');
  const row = json!.characters.find((one) => one.name === name);
  return row && read(instance, row.id);
}

export async function openPage(page: Page, id: string, name: string): Promise<void> {
  await page.goto(`/aurora/${id}`);
  await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

/** Open an entry of the character page's Generate menu. */
export async function fromGenerateMenu(page: Page, entry: string): Promise<void> {
  await page.getByRole('button', { name: 'Generate' }).click();
  await page.getByRole('menuitem', { name: entry }).click();
}

/** Open the New Character form. */
export async function openForm(page: Page): Promise<void> {
  await page.goto('/aurora/new');
  await expect(page.getByRole('heading', { level: 1, name: 'Create Character' })).toBeVisible();
}

export const wizard = (page: Page): Locator => page.getByRole('dialog', { name: 'AI Wizard' });
export const optimizer = (page: Page): Locator => page.getByRole('dialog', { name: 'Refine from Memories & Instructions' });
export const summon = (page: Page): Locator => page.getByRole('dialog', { name: 'Summon From Lore' });
export const chatImport = (page: Page): Locator => page.getByRole('dialog', { name: 'Import SillyTavern Chat' });

/** From the wizard's first step to its last, with these fields ticked. */
export async function askFor(dialog: Locator, fields: RegExp[]): Promise<void> {
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.getByRole('heading', { name: 'Physical Description Source' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Next' }).click();
  for (const field of fields) await dialog.getByRole('checkbox', { name: field }).check();
  await dialog.getByRole('button', { name: 'Review & Generate' }).click();
}

/** Everything a request says, whichever message says it. */
const said = (body: StandInChatBody): string => (body.messages ?? []).map(messageText).join('\n');

/** A model that knows Hesper, and answers each of the wizard's questions about her. */
export const wizardReply: StandInReply = (body) => {
  const asked = said(body);
  if (asked.includes('title or epithet')) return 'The Lamplighter of Quay Street';
  if (asked.includes('distinct scenarios')) return JSON.stringify([{ title: 'Low tide', content: 'Mud, gulls and a lantern.' }]);
  if (asked.includes('markdown format')) return '## Overview\n\nTall, with grey eyes.';
  return 'tall, grey eyes, a scar on the chin';
};

const REFINEMENTS = [
  {
    field: 'identity',
    currentValue: 'Lights the lamps on Quay Street.',
    proposedValue: 'Lights every lamp on Quay Street, and is known by name to each house.',
    rationale: 'The instructions ask for a warmer reputation.',
    significance: 0.8,
    memoryExcerpts: [],
  },
  {
    field: 'personality',
    currentValue: 'You keep your own counsel.',
    proposedValue: 'You keep your own counsel, and laugh more than you let on.',
    rationale: 'The instructions ask for a softer temper.',
    significance: 0.5,
    memoryExcerpts: [],
  },
];

/** A model with one reading of the instructions and two refinements to propose. */
export const optimizerReply: StandInReply = (body) => {
  const asked = said(body);
  if (!/Respond with a JSON array/.test(asked)) {
    return JSON.stringify({ behavioralPatterns: [{ pattern: 'A softer temper', evidence: 'Asked for outright.', frequency: 'Often' }], summary: 'Warmer all round.' });
  }
  return asked.includes('general fields') ? JSON.stringify(REFINEMENTS) : '[]';
};

/** A model that can draw Hesper from her lore, each part in the shape it is asked for. */
export const summonReply: StandInReply = (body) => {
  const asked = said(body);
  if (asked.includes('Create system prompts')) return JSON.stringify([{ name: 'Main', content: 'You are Hesper Vane.', isDefault: true }]);
  if (asked.includes('headAndShouldersPrompt')) {
    const looks = 'tall, grey eyes';
    return JSON.stringify({
      headAndShouldersPrompt: looks,
      shortPrompt: looks,
      mediumPrompt: looks,
      longPrompt: looks,
      completePrompt: looks,
      fullDescription: '## Overview\n\nTall, with grey eyes.',
    });
  }
  if (asked.includes('Determine the character')) {
    return JSON.stringify({ pronouns: { subject: 'she', object: 'her', possessive: 'her' }, aliases: ['Hes'] });
  }
  if (asked.includes('Generate a first message')) return JSON.stringify({ firstMessage: 'Mind the step.', exampleDialogues: '{{char}}: Mind the step.' });
  if (/wardrobe/i.test(asked) && asked.includes('componen')) return '[]';
  return JSON.stringify({
    name: 'Hesper Vane',
    title: 'The Lamplighter',
    identity: 'Lights the lamps on Quay Street.',
    description: 'Hums as she works.',
    manifesto: 'You never leave a lamp unlit.',
    personality: 'You keep your own counsel.',
    scenario: 'Dusk on the quay.',
  });
};

/** A short SillyTavern chat between Hesper Vane and somebody called Tobit. */
export const SILLYTAVERN_CHAT = [
  { user_name: 'Tobit', character_name: 'Hesper Vane', create_date: '2026-01-01' },
  { name: 'Hesper Vane', is_user: false, mes: 'Mind the step.', send_date: 1767225600000 },
  { name: 'Tobit', is_user: true, mes: 'I shall.', send_date: 1767225660000 },
  { name: 'Hesper Vane', is_user: false, mes: 'Good.', send_date: 1767225720000 },
]
  .map((line) => JSON.stringify(line))
  .join('\n');

/** Give the file chooser that `opener` opens one file. */
export async function chooseFile(page: Page, opener: Locator, name: string, contents: string): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), opener.click()]);
  await chooser.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(contents) });
}
