/** axe over the Brahma Console (5.0 port, lane L26). */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { answer, ask, floating, makeStore, openConsole, query, question, readyEngine, tab, textFile } from './support';

/** React's markup, ported as it is, so recorded and reported, not fixed. */
const KNOWN: readonly KnownFinding[] = [
  {
    state: 'the engines',
    ui: 'both',
    rule: 'aria-input-field-name',
    target: /right-0/,
    reason: 'The list of engines is a listbox without a name (`ModelPicker`; `ui/console-model-picker.ts`, lane L29).',
  },
  {
    state: 'a conversation',
    ui: 'both',
    rule: 'label-content-name-mismatch',
    target: /Ran SQL on/,
    reason: 'A query card\'s line is named "Ran SQL on main: 1 row" and shows "Ran SQL", the database and "1 row" apart (`BrahmaToolCall`).',
  },
  ...['aria-required-children', 'aria-required-parent', 'listitem'].map(
    (rule): KnownFinding => ({
      state: 'filing it',
      ui: 'both',
      rule,
      target: /space-y-0|li:nth-child|text-left/,
      reason: 'React wraps each option of the folder listbox in an <li>, and Angular keeps its markup until both change; reported by L14.',
    }),
  ),
];

test('the Console passes axe', async ({ page, ui, provider, instance }) => {
  await readyEngine(instance);
  answer(provider, query('SELECT 1 AS one'), query('SELECT total FROM nowhere'), 'One, and nothing.');
  await openConsole(page);
  const console = tab(page);
  await expect(console.getByText(/^No prior conversations/)).toBeVisible();
  await audit(page, ui, 'the launcher', KNOWN);
  await console.getByRole('button', { name: 'OpenAI-Compatible - stand-in-chat' }).click();
  await audit(page, ui, 'the engines', KNOWN);
  await page.keyboard.press('Escape');

  const chooser = page.waitForEvent('filechooser');
  await console.getByRole('button', { name: 'Attach files' }).click();
  await (await chooser).setFiles(textFile('list.txt', 'One.'));
  await expect(console.getByRole('button', { name: 'Remove list.txt' })).toBeVisible();
  await expect(console.getByText('Uploading…')).toHaveCount(0);
  await audit(page, ui, 'a file waiting', KNOWN);
  await ask(console, 'Count them.');
  await expect(console.getByText('One, and nothing.')).toBeVisible();
  await expect(question(console)).toBeFocused();
  for (const words of ['1 row', 'Failed']) await console.getByText(words, { exact: true }).first().click();
  await expect(console.getByRole('cell')).toHaveText(['1']);
  await audit(page, ui, 'a conversation', KNOWN);

  await console.getByRole('button', { name: 'Past conversations' }).click();
  await console.getByRole('button', { name: /^Delete A Fresh/ }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'deleting one with a file', KNOWN);
});

test('the Writing Assistant passes axe', async ({ page, ui, provider, instance }) => {
  await readyEngine(instance);
  await makeStore(instance, 'Harbour Papers');
  answer(provider, '# The Lamp\n\nIt burned low.');
  await page.goto('/workspace');
  await page.getByRole('button', { name: 'Open the Brahma Console' }).click();
  const console = floating(page);
  await console.getByRole('switch', { name: 'Writing Assistant' }).click();
  await console.getByRole('button', { name: 'Add to context' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add to the Context' });
  await dialog.getByRole('checkbox', { name: 'Harbour Papers' }).check();
  await audit(page, ui, 'choosing sources', KNOWN);
  await dialog.getByRole('button', { name: 'Add 1' }).click();
  await ask(console, 'A lamp.');
  await expect(console.getByRole('heading', { name: 'The Lamp' })).toBeVisible();
  await expect(question(console)).toBeFocused();
  await audit(page, ui, 'a finished piece', KNOWN);
  await console.getByRole('button', { name: 'Save to a document store' }).click();
  // The folders are read after the dialog opens; until then it says "Loading folders…".
  await expect(page.getByRole('option', { name: 'Top of the store' })).toBeVisible();
  await audit(page, ui, 'filing it', KNOWN);
});
