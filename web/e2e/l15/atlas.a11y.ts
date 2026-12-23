/**
 * axe over the Atlas (5.0 port, lane L15): the browser at rest, in select mode
 * and finding nothing, a row's menu, the editor (new, refused, and an existing
 * entry), the wizard's inputs and review, the lorebook import with a book
 * chosen, the folder picker, the transfer dialog, a confirmation, and the
 * browser at a phone's width.
 */

import type { Page } from '@playwright/test';

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';

/** The shared folder picker's listbox, as L14 records it: React's markup, ported as it is. */
const LISTBOX_OF_LIST_ITEMS = {
  state: 'the folder picker',
  ui: 'both',
  reason: 'React wraps each option of the listbox in an <li>, and Angular keeps its markup until both change; reported by L14.',
} as const;

const KNOWN: readonly KnownFinding[] = [
  {
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-button-(h[1-6]|ol)/,
    state: /^(a new entry|a refused entry with a long prompt|an entry being edited|the wizard's inputs)$/,
    ui: 'both',
    reason: "The Markdown field's toolbar: a button reading \"H1\" is named \"Heading 1 (H1)\", in both UIs (`markdownButtonName`, `lib/editor/formatting-toolbar.ts`).",
  },
  { ...LISTBOX_OF_LIST_ITEMS, rule: 'aria-required-children', target: /^ul/ },
  { ...LISTBOX_OF_LIST_ITEMS, rule: 'aria-required-parent', target: /\.px-2|role="option"|\.qt-bg-muted/ },
  { ...LISTBOX_OF_LIST_ITEMS, rule: 'listitem', target: /^li/ },
  {
    rule: 'aria-roles',
    target: /alert-dialog-content/,
    state: 'the delete confirmation',
    ui: 'react',
    reason: "React's confirmation wraps its message in role=\"alert-dialog-content\", which is not a role; Angular's does not.",
  },
];

const menuOf = (page: Page, name: string) =>
  page
    .locator('.qt-card')
    .filter({ has: page.getByRole('button', { name: 'More actions' }), hasText: name })
    .getByRole('button', { name: 'More actions' });

let charted = false;

test.beforeEach(async ({ page, instance }) => {
  if (!charted) {
    charted = true;
    for (const body of [
      { name: 'Blue Yacht', aliases: ['the boat'], graphicPrompt: 'A brass rail', emoji: '⛵', alwaysOn: true },
      { name: 'Old Map', folder: 'Papers' },
    ]) {
      await instance.api('/api/v1/atlas', { method: 'POST', body });
    }
  }
  await page.goto('/workspace?open=atlas');
  await expect(page.getByText('Blue Yacht')).toBeVisible();
});

test('the browser', async ({ page, ui }) => {
  await audit(page, ui, 'the Atlas at rest', KNOWN);

  await menuOf(page, 'Blue Yacht').click();
  await expect(page.getByRole('menu')).toBeVisible();
  await audit(page, ui, "a row's menu open", KNOWN);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Select' }).click();
  await page.getByRole('checkbox', { name: 'Select Blue Yacht' }).check();
  await expect(page.getByText('1 selected')).toBeVisible();
  await audit(page, ui, 'select mode', KNOWN);

  await page.getByRole('searchbox').fill('zzzz');
  await expect(page.getByText('Nothing in the atlas answers to that.')).toBeVisible();
  await audit(page, ui, 'nothing found', KNOWN);
});

test('the editor', async ({ page, ui }) => {
  await page.getByRole('button', { name: '+ New Entry' }).click();
  await expect(page.getByRole('dialog', { name: 'New Atlas entry' })).toBeVisible();
  await audit(page, ui, 'a new entry', KNOWN);
  await page.getByRole('textbox', { name: 'Aliases' }).fill('the boat');
  await page.getByRole('textbox', { name: 'Graphic prompt' }).fill('Long. '.repeat(40));
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await audit(page, ui, 'a refused entry with a long prompt', KNOWN);
  await page.getByRole('button', { name: 'Cancel' }).click();

  await menuOf(page, 'Blue Yacht').click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.getByText('No pictures yet.')).toBeVisible();
  await audit(page, ui, 'an entry being edited', KNOWN);
});

test('the wizard and the lorebook import', async ({ page, ui, provider }) => {
  await page.getByRole('button', { name: 'New Entry from Lore…' }).click();
  await page.getByRole('textbox', { name: 'What shall Brahma write up?' }).fill('the harbour');
  await expect(page.getByRole('button', { name: 'Draft the entry' })).toHaveCSS('opacity', '1');
  await audit(page, ui, "the wizard's inputs", KNOWN);
  provider.reply = 'A harbour, and no more to say of it.';
  await page.getByRole('button', { name: 'Draft the entry' }).click();
  await expect(page.getByText('did not come back in proper order')).toBeVisible();
  await audit(page, ui, "the wizard's review", KNOWN);
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Import Lorebook…' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose file…' }).click();
  const entries = [
    { uid: 1, key: ['gulls'], comment: 'Gull Rock', content: 'Noisy.', constant: true },
    { uid: 2, key: ['fog'], content: '' },
  ];
  await (await chooser).setFiles({ name: 'harbour.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ entries })) });
  await expect(page.getByText('Left out (1):')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCSS('opacity', '1');
  await audit(page, ui, 'a lorebook chosen', KNOWN);
});

test('the pickers and the confirmation', async ({ page, ui }) => {
  const choose = async (action: string) => {
    await menuOf(page, 'Blue Yacht').click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
  };
  await choose('Copy to folder…');
  await page.getByRole('option', { name: 'Papers' }).click();
  await expect(page.getByRole('button', { name: 'Copy', exact: true })).toHaveCSS('opacity', '1');
  await audit(page, ui, 'the folder picker', KNOWN);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();

  await choose('Move to another atlas…');
  await expect(page.getByRole('combobox', { name: 'Destination' })).toBeVisible();
  await audit(page, ui, 'the transfer dialog', KNOWN);
  await page.keyboard.press('Escape');

  await choose('Delete');
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'the delete confirmation', KNOWN);
});

test('at a phone width', async ({ page, ui }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await expect(page.getByText('Blue Yacht')).toBeVisible();
  await audit(page, ui, 'narrow: the Atlas', KNOWN);
});
