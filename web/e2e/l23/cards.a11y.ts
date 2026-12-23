/**
 * axe over lane L23's settings cards (5.0 port): every card unfolded, and the
 * dialogs they open.
 */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { openCard } from './record';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /^(Default Aesthetics|the template editor with a delimiter|the prompt editor)$/,
    ui: 'both',
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-/,
    reason: "The Markdown field's toolbar: a button reading \"H1\" is named \"Heading 1 (H1)\", in both UIs (`markdownButtonName`, `lib/editor/formatting-toolbar.ts`).",
  },
  {
    state: 'what deleting everything would take',
    ui: 'both',
    rule: 'color-contrast',
    target: /font-(semibold|medium)/,
    reason: 'the destructive red on its own ten-per-cent tint, and the total on the muted panel: 4.49 to 1 where 4.5 is asked. The theme’s colours; owner: coordinator.',
  },
];

/** The cards by the state their audit is reported under. A card opened by its link stays open while the next is. */
const GROUPS: readonly (readonly [state: string, cards: readonly (readonly [id: string, title: string])[]])[] = [
  ['composer and display', [
    ['composition-mode', 'Composition Mode'], ['composer-spellcheck', 'Composer'], ['composer-slash-commands', 'Slash Commands'],
    ['composer-doc-references', 'Document References'], ['text-replacements', 'Text Replacement'], ['smart-typography', 'Smart Typography'],
    ['auto-scroll', 'Auto-Scroll'], ['token-display', 'Token Display'], ['time-zone', 'Time Zone'], ['thinking-display', 'Thinking / Reasoning'],
  ]],
  ['connections', [['cheap-llm', 'Cheap LLM Settings'], ['chat-parallel-calls', 'Parallel Calls in Chats']]],
  ['context and memory', [
    ['context-compression', 'Context Compression'], ['memory-cascade', 'Memory Cascade'], ['data-retention', 'Data Retention'],
    ['running-history', 'Running Histories'], ['character-log', 'The Log'], ['memory-extraction-grain', 'Extraction Grain'],
    ['memory-recall', 'Recall Relevance'], ['memory-maintenance', 'Maintenance'], ['memory-backfill', 'Repair Missing Embeddings'],
    ['memory-regenerate', 'Regenerate Memories'], ['conversation-summaries-regenerate', 'Regenerate Conversation Summaries'],
  ]],
  ['characters and prompts', [
    ['roleplay-templates', 'Roleplay Templates'], ['prompts', 'Prompts'], ['core-whisper', "Aurora's Core Whisper"], ['taboo', 'Taboo'],
    ['character-generation', 'Character Generation'], ['avatar-settings', 'Avatar Settings'],
  ]],
  ['images', [
    ['story-backgrounds', 'Story Backgrounds'], ['wardrobe-images', 'Wardrobe Images'], ['image-description', 'Image Description'],
    ['dynamic-backgrounds', 'Dynamic Backgrounds'],
    // Last: its toolbar's known finding would show in every audit after it.
    ['default-aesthetics', 'Default Aesthetics'],
  ]],
  ['games and tools', [
    ['automation', 'Automation'], ['custom-tools', 'Custom Tools'], ['general-state', 'General State'], ['agent-mode', 'Agent Mode'],
    ['answer-confirmation', 'Answer Confirmation'], ['brahma-console', 'Brahma Console'], ['web-search', 'Web Search Provider'],
    ['autonomous-rooms', 'Autonomous Rooms'], ['autonomous-room-schedules', 'Scheduled Autonomous Rooms'],
  ]],
  ['moderation', [
    ['on-duty', 'On Duty'], ['uncensored-desk', 'The Uncensored Desk'], ['refusals', 'When a Provider Refuses'], ['display', 'Display'],
    ['pre-screening', 'Pre-Screening (Advanced)'],
  ]],
  ['appearance, security and data', [
    ['calliope', 'Calliope'], ['encryption-passphrase', 'Encryption Passphrase'], ['auto-lock', 'Auto-Lock'], ['delete-all-data', 'Delete All Data'],
    ['llm-logging', 'LLM Logging'], ['llm-logs', 'LLM Logs'], ['capabilities-report', 'The Almanack (System Report)'],
  ]],
];

for (const [state, cards] of GROUPS) {
  test(`the cards of ${state}`, async ({ page, ui }) => {
    test.slow();
    for (const [id, title] of cards) {
      const card = await openCard(page, id, title);
      await expect(card.getByText(/(Loading|Consulting)\b.*(…|\.\.\.)/)).toHaveCount(0);
      // Angular fetches the list of providers apart from its card.
      if (id === 'web-search') await expect(card.getByRole('combobox', { name: 'Web search provider' })).toBeEnabled();
      await audit(page, ui, title, KNOWN);
    }
  });
}

test('the template and prompt editors, and deleting everything', async ({ page, ui }) => {
  const templates = await openCard(page, 'roleplay-templates', 'Roleplay Templates');
  await templates.getByRole('button', { name: 'Create Template' }).click();
  const editor = page.getByRole('dialog', { name: 'Create Template' });
  await editor.getByRole('checkbox', { name: 'Style unmarked text' }).check();
  await editor.getByRole('button', { name: '+ Add Delimiter' }).click();
  await audit(page, ui, 'the template editor with a delimiter', KNOWN);
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await templates.getByRole('button', { name: 'Preview' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await audit(page, ui, 'a template previewed', KNOWN);

  const prompts = await openCard(page, 'prompts', 'Prompts');
  await prompts.getByRole('button', { name: 'Create Prompt' }).first().click();
  await expect(page.getByRole('dialog', { name: 'Create Prompt' })).toBeVisible();
  await audit(page, ui, 'the prompt editor', KNOWN);

  const deletion = await openCard(page, 'delete-all-data', 'Delete All Data');
  await deletion.getByRole('button', { name: 'Delete All Data', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByText('Total Items')).toBeVisible();
  await audit(page, ui, 'what deleting everything would take', KNOWN);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await audit(page, ui, 'the word to type', KNOWN);
});
