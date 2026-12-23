/**
 * The settings cards of lane L23 (5.0 port) at work: their dialogs, their
 * unfolded parts and their lists with something in them, each read whole and
 * held to React's record. What a card lists comes from a made-up answer where
 * the server's own would differ from run to run.
 */

import type { Page } from '@playwright/test';

import { expect, test } from '../support/harness';
import { asRecorded, openCard } from './record';

/** Answer a GET of `path` (and its `action`, if given) with `json`. */
async function answer(page: Page, path: string, json: unknown, action?: string): Promise<void> {
  await page.route(
    (url) => url.pathname === path && (action === undefined || url.searchParams.get('action') === action),
    (route) => (route.request().method() === 'GET' ? route.fulfill({ json }) : route.fallback()),
  );
}

test('the roleplay template editor, its delimiters, a preview and a deletion', async ({ page, ui, instance }) => {
  await instance.api('/api/v1/roleplay-templates', {
    method: 'POST',
    body: { name: 'Plain prose', description: 'No marks.', systemPrompt: 'Write as in a novel.', narrationDelimiters: '*', delimiters: [] },
  });
  const card = await openCard(page, 'roleplay-templates', 'Roleplay Templates');

  await card.getByRole('button', { name: 'Create Template' }).click();
  const editor = page.getByRole('dialog', { name: 'Create Template' });
  await asRecorded(ui, editor, 'roleplay-templates: a new template');

  await editor.getByRole('radio', { name: 'Different open & close' }).first().check();
  await editor.getByRole('checkbox', { name: 'Style unmarked text' }).check();
  await editor.getByRole('button', { name: '+ Add Delimiter' }).click();
  await editor.getByRole('button', { name: '+ Add Delimiter' }).click();
  await editor.getByRole('button', { name: '+ Add Delimiter' }).click();
  await editor.getByRole('combobox', { name: 'Kind' }).nth(1).selectOption('linePrefix');
  await editor.getByRole('combobox', { name: 'Kind' }).nth(2).selectOption('tagPrefix');
  await asRecorded(ui, editor, 'roleplay-templates: every kind of delimiter');
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await expect(editor).toBeHidden();

  await card.getByRole('button', { name: 'Edit' }).click();
  await asRecorded(ui, page.getByRole('dialog', { name: 'Edit Template' }), 'roleplay-templates: an existing template');
  await page.getByRole('dialog', { name: 'Edit Template' }).getByRole('button', { name: 'Cancel' }).click();

  await card.getByRole('button', { name: 'Preview' }).nth(1).click();
  const preview = page.getByRole('dialog', { name: 'Quilltap RP' });
  await asRecorded(ui, preview, 'roleplay-templates: a preview');
  await preview.getByRole('button', { name: 'Close' }).last().click();

  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(card.getByText('Delete this template?')).toBeVisible();
  await asRecorded(ui, card, 'roleplay-templates: about to delete');
});

test('the prompt editor, a preview and a deletion', async ({ page, ui, instance }) => {
  await instance.api('/api/v1/prompt-templates', {
    method: 'POST',
    body: {
      name: 'Lighthouse keeper',
      description: 'A weary one.',
      content: '# Keep the lamp\n\nBe *brief*, and **kind**.\n\n- the lamp\n- the log\n\n> Fair weather.\n\n`{{char}}` keeps [the light](https://example.com/light).',
      category: 'Seafaring',
      modelHint: 'A patient model',
    },
  });
  const card = await openCard(page, 'prompts', 'Prompts');

  await card.getByRole('button', { name: 'Create Prompt' }).click();
  const editor = page.getByRole('dialog', { name: 'Create Prompt' });
  await asRecorded(ui, editor, 'prompts: a new prompt');
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await expect(editor).toBeHidden();

  await card.getByRole('button', { name: 'Edit' }).click();
  await asRecorded(ui, page.getByRole('dialog'), 'prompts: an existing prompt');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await card.getByRole('button', { name: 'Preview' }).last().click();
  await asRecorded(ui, page.getByRole('dialog', { name: 'Lighthouse keeper' }), 'prompts: a preview');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();

  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(card.getByText('Delete this template?')).toBeVisible();
  await asRecorded(ui, card, 'prompts: about to delete');
});

test('the steps of deleting everything, stopping short', async ({ page, ui }) => {
  await answer(
    page,
    '/api/v1/system/tools',
    {
      summary: {
        characters: 4, chats: 7, messages: 812, tags: 3, files: 21, memories: 96, archiveBundles: 1,
        profiles: { connection: 1, image: 0, embedding: 1 }, templates: { prompt: 2, roleplay: 1 },
        apiKeys: 1, backups: 0, projects: 2, groups: 1, plugins: 0,
      },
    },
    'delete-data-preview',
  );
  const card = await openCard(page, 'delete-all-data', 'Delete All Data');
  await card.getByRole('button', { name: 'Delete All Data', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete All Data' });
  await expect(dialog.getByText('Total Items')).toBeVisible();
  await asRecorded(ui, dialog, 'delete-all-data: what would go');

  await dialog.getByRole('button', { name: 'Continue' }).click();
  await asRecorded(ui, dialog, 'delete-all-data: the word to type');
  await dialog.getByRole('textbox', { name: 'Type DELETE to confirm' }).fill('delete');
  await expect(dialog.getByRole('button', { name: 'Delete everything' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Back' }).click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test('the Maintenance card unfolded, its ledger written in', async ({ page, ui }) => {
  const ID = '550e8400-e29b-41d4-a716-446655440001';
  await answer(page, '/api/v1/memories', { characters: [{ id: ID, name: 'Barnaby Quince', demotable: 2100, protected: 5 }] }, 'character-memory-counts');
  await answer(
    page,
    '/api/v1/memories',
    {
      ledger: [
        {
          characterId: ID,
          lastRun: { demote: { at: '2026-10-13T10:00:00.000Z', reason: 'watermark' }, retire: { at: '2026-10-13T10:00:00.000Z', reason: 'manual' } },
          lastSummary: {
            characterId: ID, reason: 'watermark', dryRun: false, finishedAt: '2026-10-13T10:00:00.000Z', durationMs: 50, phases: [],
            demote: { cap: 2000, hotTotal: 2105, demotable: 2100, protected: 5, excess: 100, demoted: 1, demotedIds: [], highestScoreDemoted: 0.2 },
          },
          lastDemotion: { at: '2026-10-13T10:00:00.000Z', excess: 100, demoted: 1, effective: false },
        },
      ],
    },
    'maintenance-status',
  );
  const card = await openCard(page, 'memory-maintenance', 'Maintenance');
  await card.getByRole('button', { name: /Per-character overrides/ }).click();
  await card.getByRole('button', { name: /Consolidation particulars/ }).click();
  await expect(card.getByText('Barnaby Quince').first()).toBeVisible();
  await asRecorded(ui, card, 'memory-maintenance: unfolded');
});

test('scheduled rooms, one in each state', async ({ page, ui }) => {
  const room = (id: string, title: string, runState: string, more: object = {}) => ({
    id, title, participants: [], runState, runStateMessage: null, currentRunId: null, runStartedAt: null, runEndedAt: null,
    runPausedAccumMs: 0, runTurnsConsumed: 0, runTokensConsumed: 0, scheduleCron: '0 9 * * *', scheduleNextRunAt: null,
    scheduleLastRunAt: null, scheduleFreshnessWindowMs: null, budgetMaxTurns: null, budgetMaxTokens: null, budgetMaxWallClockMs: null,
    budgetEstimatedSpendCapUSD: null, runDestructiveToolsAllowed: 0, runVisibility: null, createdAt: 'c', updatedAt: 'u', ...more,
  });
  await answer(page, '/api/v1/system/autonomous-rooms', {
    rooms: [
      room('one', 'The morning post', 'running', {
        runTurnsConsumed: 3, runTokensConsumed: 1200, budgetMaxTurns: 10, budgetMaxTokens: 50000, budgetMaxWallClockMs: 3600000,
        budgetEstimatedSpendCapUSD: 1.5, scheduleLastRunAt: '2026-10-13T10:00:00.000Z', scheduleNextRunAt: '2026-10-14T10:00:00.000Z',
      }),
      room('two', 'The night watch', 'paused', { runStateMessage: 'Asked to wait.' }),
      room('three', '', 'idle', { scheduleCron: null }),
      room('four', 'The spent candle', 'budgetExhausted'),
      room('five', 'The jammed press', 'error', { runStateMessage: 'The press has jammed.' }),
      room('six', 'Long finished', 'completed', { scheduleCron: null }),
    ],
  });
  const card = await openCard(page, 'autonomous-room-schedules', 'Scheduled Autonomous Rooms');
  await expect(card.getByText('The morning post')).toBeVisible();
  await asRecorded(ui, card, 'autonomous-room-schedules: rooms in every state');
});

test('the LLM logs, with something in them', async ({ page, ui }) => {
  const log = (id: string, type: string, more: object = {}) => ({
    id, type, provider: 'OPENAI_COMPATIBLE', modelName: 'stand-in-chat', createdAt: '2026-10-13T10:00:00.000Z', updatedAt: '2026-10-13T10:00:00.000Z',
    request: { messageCount: 1, messages: [] }, response: { content: 'Quite.', contentLength: 6 }, usage: null, durationMs: null, ...more,
  });
  await answer(page, '/api/v1/llm-logs', {
    logs: [
      log('one', 'CHAT_MESSAGE', { usage: { promptTokens: 1200, completionTokens: 34, totalTokens: 1234 }, durationMs: 2345 }),
      log('two', 'MEMORY_EXTRACTION'),
      log('three', 'TITLE_GENERATION'),
    ],
    count: 3, limit: 20, offset: 0,
  });
  const card = await openCard(page, 'llm-logs', 'LLM Logs');
  await expect(card.getByText('1,234 tokens')).toBeVisible();
  await asRecorded(ui, card, 'llm-logs: three calls');
});

test('cards whose switch unfolds more', async ({ page, ui, instance }) => {
  const save = (body: object) => instance.api('/api/v1/settings/chat', { method: 'PUT', body });
  await save({ contextCompressionSettings: { enabled: false, windowSize: 5, compressionTargetTokens: 800, systemPromptTargetTokens: 1500, projectContextReinjectInterval: 5 } });
  await save({ smartTypographySettings: { dashes: false, ellipsis: false, displayQuotes: true } });
  await save({ agentModeSettings: { maxTurns: 7, defaultEnabled: true } });
  await save({ autoLockSettings: { enabled: true, idleMinutes: 90 } });
  await save({ dynamicBackgrounds: { enabled: true, allowUncensored: true, refreshMinutes: 3 } });
  await save({ conciergeSettings: { ...(await instance.api<{ conciergeSettings: object }>('/api/v1/settings/chat')).json?.conciergeSettings, enabled: false } });
  for (const [id, title] of [
    ['context-compression', 'Context Compression'],
    ['smart-typography', 'Smart Typography'],
    ['agent-mode', 'Agent Mode'],
    ['auto-lock', 'Auto-Lock'],
    ['dynamic-backgrounds', 'Dynamic Backgrounds'],
    ['on-duty', 'On Duty'],
    ['pre-screening', 'Pre-Screening (Advanced)'],
    ['refusals', 'When a Provider Refuses'],
    ['uncensored-desk', 'The Uncensored Desk'],
  ] as const) {
    await asRecorded(ui, await openCard(page, id, title), `${id}: otherwise set`);
  }
});

test('the date and time card on the New Chat form', async ({ page, ui }) => {
  await page.goto('/workspace?open=salon-list');
  await page.getByRole('link', { name: 'New Chat', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('button', { name: 'More options' }).click();
  // The card has no role or hook of its own: it runs from its heading to the line that sums it up.
  const card = { from: /heading "Date and time"/, to: /Timestamp injection is disabled|Timestamps will be injected/ };
  await asRecorded(ui, form, 'date and time: at rest', card);
  await form.getByRole('radio', { name: /^Every message/i }).check();
  await form.getByRole('combobox', { name: 'Timestamp Format' }).selectOption('CUSTOM');
  await form.getByRole('checkbox', { name: /^Use fictional time/ }).check();
  await asRecorded(ui, form, 'date and time: a format and an hour of its own', card);
  await form.getByRole('radio', { name: /^Every X Minutes/ }).check();
  await asRecorded(ui, form, 'date and time: every so many minutes', card);
});

test('empty lists, and a list that fails to load', async ({ page, ui }) => {
  await answer(page, '/api/v1/settings/taboo', { phrases: [] });
  await asRecorded(ui, await openCard(page, 'taboo', 'Taboo'), 'taboo: nothing forbidden');
  await answer(page, '/api/v1/settings/text-replacements', { rules: [] });
  await asRecorded(ui, await openCard(page, 'text-replacements', 'Text Replacement'), 'text-replacements: no rules');
  await page.route(
    (url) => url.pathname === '/api/v1/llm-logs',
    (route) => route.fulfill({ status: 500, json: { error: 'The ledger is damp.' } }),
  );
  const card = await openCard(page, 'llm-logs', 'LLM Logs');
  // Each UI asks once more before it gives up.
  await expect(card.getByText(/failed: 500/)).toBeVisible({ timeout: 20_000 });
  await asRecorded(ui, card, 'llm-logs: a failure');
});
