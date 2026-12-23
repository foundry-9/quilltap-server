/** axe over Pascal's Workbench (5.0 port, lane L27): the library, the form with every card open, the text, and each dialog. */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { card, coin, dialog, openLibrary, openTool, putTool, save } from './support';

const KNOWN: readonly KnownFinding[] = [
  {
    state: /^(the form|where to keep it|a file changed elsewhere)$/,
    ui: 'both',
    rule: 'target-size',
    target: /qt-intervene-toggle/,
    reason: 'The raised hands beside "Title" and "Chip label" are under 24 pixels and stand close to the field below. The size is the shared hook’s (qt-intervene-toggle), in both UIs.',
  },
  {
    state: /^the bench after a roll and an audit$/,
    ui: 'both',
    rule: 'target-size',
    target: /qt-intervene-toggle/,
    sometimes: true,
    reason: 'The same hands. axe measures only what is scrolled into sight, and the page has been scrolled to the bench.',
  },
  {
    state: /^(the form|the bench after a roll and an audit|where to keep it|a file changed elsewhere)$/,
    ui: 'react',
    rule: 'scrollable-region-focusable',
    target: /^pre$/,
    reason: 'The file as it would be saved scrolls and cannot be reached with the keyboard. Angular’s can.',
  },
];

const FULL = coin('full', 'The Full Table', {
  chipLabel: 'Coin — {{value}}',
  triggers: ['open sesame'],
  intervention: { enabled: true },
  parameters: { bonus: { type: 'number', default: 1, min: 0, max: 5 }, word: { type: 'string', default: '' }, quiet: { type: 'boolean', default: false } },
  availableWhen: [{ metadata: { rank: { eq: 'porter' } } }, { inventory: { Excalibur: { eq: 'equipped' } } }],
  llm: { prompt: 'Well?', errorMessage: 'Silence.', research: 'instance' },
  effects: [
    { target: 'state.count', value: 1 },
    { when: { gte: 3 }, log: 'Rolled.' },
    { wardrobe: { action: 'wear', items: ['Cloak'] } },
    { inventory: { action: 'pick_up', items: ['bow'] } },
    { file: { store: 'project', folder: 'Answers', title: '{{value}}', content: '{{llm}}' } },
  ],
});

test('the library passes axe', async ({ page, ui, instance }) => {
  await openLibrary(page);
  await expect(page.getByText('The baize is bare — not a single contrivance on the table.')).toBeVisible();
  await audit(page, ui, 'the bare table', KNOWN);
  await putTool(instance, 'full.tool.json', FULL);
  await putTool(instance, 'broken.tool.json', '{ "name": "broken" }');
  await openLibrary(page);
  await expect(page.getByRole('heading', { name: 'Cards that would not read' })).toBeVisible();
  await audit(page, ui, 'the library', KNOWN);
});

test('the form and the bench pass axe', async ({ page, ui, instance }) => {
  await putTool(instance, 'full.tool.json', FULL);
  await openTool(page, 'The Full Table');
  await expect(card(page, 'Side effects').getByRole('combobox', { name: /^Whose/ })).toBeVisible();
  await audit(page, ui, 'the form', KNOWN);
  await card(page, 'Mock inventory').getByRole('button', { name: 'add object' }).click();
  await page.getByRole('button', { name: 'Roll', exact: true }).click();
  await expect(card(page, 'The proving bench')).toContainText('The bench computes effects; it never applies them.');
  await page.getByRole('button', { name: 'Deal ten thousand hands' }).click();
  await expect(card(page, 'The audit')).toContainText('10,000 draws');
  await audit(page, ui, 'the bench after a roll and an audit', KNOWN);
  await page.getByRole('radio', { name: 'JSON' }).click();
  await page.getByRole('textbox', { name: 'Definition JSON' }).fill('{');
  await expect(page.getByText(/^Not valid JSON/)).toBeVisible();
  await audit(page, ui, 'the text, with a fault in it', KNOWN);
});

test('the dialogs pass axe', async ({ page, ui, instance }) => {
  await putTool(instance, 'full.tool.json', FULL);
  await openTool(page, 'The Full Table');
  await page.getByRole('button', { name: 'Save As…' }).click();
  await expect(dialog(page, 'Where shall Pascal keep this contrivance?').getByRole('button', { name: /^Quilltap General/ })).toBeVisible();
  await audit(page, ui, 'where to keep it', KNOWN);
  await dialog(page, 'Where shall Pascal keep this contrivance?').getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Mine.');
  await putTool(instance, 'full.tool.json', { ...FULL, description: 'Theirs.' });
  await save(page).click();
  await expect(page.getByRole('alertdialog', { name: 'The file has moved under your hand' })).toBeVisible();
  await audit(page, ui, 'a file changed elsewhere', KNOWN);
});
