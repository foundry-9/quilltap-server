/** axe over this lane's dialogs, dividers and cards (5.0 port, lane L7). */

import { card, makeCharacter, openPage, section } from '../l11/arrange';
import { makeProject, openCard, openProject } from '../l17/arrange';
import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { OPENING, action, keepRecord, line, openNewChat } from './support';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /^(the drafted items|the last look|a closed scene in the transcript|the record of a close|the inspector)$/,
    ui: 'react',
    rule: 'label-content-name-mismatch',
    target: /qt-chat-sidebar-collapsed-avatar|button\[title="(Percival Quoin|Ada Thimble) \(#2\)"\]/,
    reason: 'A character in the folded sidebar shows an initial and a turn number, which its accessible name does not begin with. L4 owns the sidebar.',
  },
  {
    state: /^(a closed scene in the transcript|the record of a close)$/,
    ui: 'react',
    rule: 'nested-interactive',
    target: /my-3/,
    reason: "React's divider is a separator with a button inside; Angular's has the button beside it.",
  },
  {
    state: 'the memory editor',
    ui: 'react',
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-/,
    reason: "React's formatting toolbar has buttons (H1 to H6, the ordered list) whose visible text axe does not find in their names. The Angular editor's toolbar is L8's to build.",
  },
  {
    state: 'the inspector',
    ui: 'both',
    rule: 'color-contrast',
    target: /qt-bg-info/,
    reason: 'The Memory badge is the info colour on its own pale ground, 4.05:1. Both UIs take the badge from `lib/ui/salon/llm-inspector.ts`; it is a theme fix (L7’s report).',
  },
  {
    state: 'a rehearsed maintenance run',
    ui: 'react',
    rule: 'scrollable-region-focusable',
    target: /p-6/,
    reason: "React's report scrolls and the keyboard cannot reach it; Angular's can.",
  },
];

const DRAFT = { title: 'Tea is made', items: [{ lead: 'The kettle was put on', text: 'Percival Quoin put the kettle on.', world_change: 'The kettle is on.' }] };

test('closing a scene passes axe, and its divider and record', async ({ page, ui, instance, provider }) => {
  keepRecord(provider, OPENING, DRAFT);
  await openNewChat(page, instance, 'Tea at Four');
  await action(line(page, OPENING), 'Close the scene through here').click();
  const dialog = page.getByRole('dialog', { name: 'Close the scene' });
  await expect(dialog.getByRole('textbox', { name: 'Lead' })).toBeVisible();
  await audit(page, ui, 'the drafted items', KNOWN);
  await dialog.getByRole('button', { name: /^Next: / }).click();
  await expect(dialog.getByRole('button', { name: 'Close the scene', exact: true })).toBeVisible();
  await audit(page, ui, 'the last look', KNOWN);
  await dialog.getByRole('button', { name: 'Close the scene', exact: true }).click();
  await expect(page.getByRole('separator', { name: 'Scene closed: Tea is made' })).toBeVisible();
  await audit(page, ui, 'a closed scene in the transcript', KNOWN);
  await page.getByRole('button', { name: 'Scene closed: Tea is made' }).click();
  await expect(page.getByRole('dialog', { name: 'Tea is made' })).toBeVisible();
  await audit(page, ui, 'the record of a close', KNOWN);
});

test('the LLM Inspector passes axe', async ({ page, ui, instance, provider }) => {
  keepRecord(provider, OPENING, DRAFT);
  await openNewChat(page, instance, 'Behind the Curtain');
  await page.getByRole('button', { name: 'Toggle LLM Inspector' }).click();
  await expect(page.getByRole('dialog', { name: /Inspector/ }).getByText('stand-in-chat').first()).toBeVisible();
  await audit(page, ui, 'the inspector', KNOWN);
});

test('a character’s memories pass axe, with the editor and maintenance', async ({ page, ui, instance }) => {
  const made = await makeCharacter(instance, 'Harriet Sorrel');
  await instance.api('/api/v1/memories', {
    method: 'POST',
    body: { characterId: made.id, summary: 'The bell is brass', content: 'The bell is brass, and dented.', keywords: ['bell'] },
  });
  await openPage(page, made, 'Harriet Sorrel');
  await section(page, 'History');
  await page.getByRole('button', { name: /^Memories/ }).click();
  const memories = card(page, 'Memories');
  await expect(memories.getByText('The bell is brass, and dented.')).toBeVisible();
  await audit(page, ui, 'the memory list', KNOWN);
  await memories.getByRole('button', { name: 'Maintenance' }).click();
  const maintenance = page.getByRole('dialog', { name: 'Memory Maintenance' });
  await maintenance.getByRole('button', { name: 'Dry run' }).click();
  await expect(maintenance.getByText(/^rehearsed · /).first()).toBeVisible();
  await audit(page, ui, 'a rehearsed maintenance run', KNOWN);
  await maintenance.getByRole('button', { name: 'Close', exact: true }).last().click();
  await memories.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Edit Memory' })).toBeVisible();
  await audit(page, ui, 'the memory editor', KNOWN);
});

test('a project’s history passes axe', async ({ page, ui, instance }) => {
  const id = await makeProject(instance, 'The Lighthouse Papers');
  await openProject(page, id, 'The Lighthouse Papers');
  const history = await openCard(page, 'History');
  await history.getByRole('button', { name: 'Keep a history' }).click();
  await expect(history.getByRole('checkbox', { name: 'Sweep daily' })).toBeVisible();
  await audit(page, ui, 'a history kept', KNOWN);
});
