/**
 * axe over the Scenarios tab (5.0 port, lane L20): the shelf empty and stocked,
 * a row's menu, the editor (new, refused, and an existing scenario), the
 * delete confirmation, the Scenario Builder's inputs, its review and its Save
 * dialog, the shelf at a phone's width, and the scenario browser.
 */

import { audit, type KnownFinding } from '../support/axe';
import { expect, test } from '../support/harness';
import { builder, file, openScenarios, row, sendTheHost } from './shelf';

const KNOWN: readonly KnownFinding[] = [
  {
    rule: 'label-content-name-mismatch',
    target: /qt-formatting-button-(h[1-6]|ol)/,
    state: /^(a new scenario|a refused scenario|a scenario being edited|the builder's inputs|the builder's review|filing the scene)$/,
    ui: 'both',
    reason: "The Markdown field's toolbar: a button reading \"H1\" is named \"Heading 1 (H1)\", in both UIs (`markdownButtonName`, `lib/editor/formatting-toolbar.ts`).",
  },
  {
    rule: 'aria-roles',
    target: /alert-dialog-content/,
    state: 'the delete confirmation',
    ui: 'react',
    reason: "React's confirmation wraps its message in role=\"alert-dialog-content\", which is not a role; Angular's does not.",
  },
  {
    rule: 'color-contrast',
    target: /opacity-60/,
    state: 'the scenario browser',
    ui: 'both',
    reason: 'React draws an owner with nothing on their shelf in the secondary colour at 60% opacity (`ScenarioBrowserDialog.tsx`), and Angular keeps its markup until both change; reported by L20.',
  },
  {
    rule: 'scrollable-region-focusable',
    target: /max-h-/,
    state: 'the scenario browser',
    ui: 'both',
    sometimes: true,
    reason:
      "React's list of scenes scrolls and holds nothing that takes focus (the arrows are the search box's), and Angular keeps its markup until both change; reported by L20. Whether these few scenes overflow it depends on how tall the platform's fonts make a row.",
  },
];

test('the shelf and its editor', async ({ page, ui, instance }) => {
  await openScenarios(page);
  await audit(page, ui, 'an empty shelf', KNOWN);
  await page.getByRole('button', { name: '+ New scenario' }).click();
  const fresh = page.getByRole('dialog', { name: 'New scenario' });
  await expect(fresh).toBeVisible();
  await audit(page, ui, 'a new scenario', KNOWN);
  await fresh.getByRole('button', { name: 'Create scenario' }).click();
  await expect(fresh.getByRole('alert')).toBeVisible();
  await audit(page, ui, 'a refused scenario', KNOWN);
  await fresh.getByRole('button', { name: 'Cancel' }).click();

  await file(instance, { filename: 'moor', name: 'The Moor', description: 'Fog', isDefault: true, body: 'Fog to the knees.' });
  await file(instance, { filename: 'pier', name: 'Old Pier', archived: true, body: 'Rust.' });
  await openScenarios(page);
  await page.getByRole('checkbox', { name: 'Show archived' }).check();
  await expect(row(page, 'Old Pier')).toBeVisible();
  await audit(page, ui, 'a stocked shelf', KNOWN);
  await row(page, 'The Moor').getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit scenario — The Moor' })).toBeVisible();
  await audit(page, ui, 'a scenario being edited', KNOWN);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await row(page, 'Old Pier').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit(page, ui, 'the delete confirmation', KNOWN);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();

  await page.setViewportSize({ width: 420, height: 800 });
  await audit(page, ui, 'narrow: the shelf', KNOWN);
  await page.getByRole('button', { name: 'More actions for The Moor' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await audit(page, ui, "narrow: a row's menu open", KNOWN);
});

test('the Scenario Builder', async ({ page, ui, provider }) => {
  await openScenarios(page);
  await page.getByRole('button', { name: 'Ask the Host to set the scene' }).click();
  await expect(builder(page).getByRole('status')).toBeVisible();
  await audit(page, ui, "the builder's inputs", KNOWN);
  provider.reply = 'Lamps burn low along the quay.';
  await sendTheHost(page, 'the old quay', 'a foggy night');
  await expect(builder(page).getByRole('textbox', { name: 'The scene', exact: true })).toBeVisible();
  await expect(builder(page).getByRole('button', { name: 'Save as scenario…' })).toHaveCSS('opacity', '1');
  await audit(page, ui, "the builder's review", KNOWN);
  await builder(page).getByRole('button', { name: 'Save as scenario…' }).click();
  await expect(page.getByRole('dialog', { name: 'File this scene as a scenario' })).toBeVisible();
  await audit(page, ui, 'filing the scene', KNOWN);
});

test('the scenario browser', async ({ page, ui, instance }) => {
  await instance.api('/api/v1/characters', { method: 'POST', body: { name: 'Odile Marchbanks', description: 'A pilot.', controlledBy: 'llm' } });
  await file(instance, { filename: 'quay', name: 'The Quay', description: 'Wet', body: 'Lamps and *fog*.' });
  await page.goto('/workspace?open=salon-list');
  await page.getByRole('link', { name: 'New Chat', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Odile Marchbanks/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'More options' }).click();
  await page.getByRole('combobox', { name: 'Starting Scenario (Optional)' }).selectOption({ label: 'Browse all scenarios…' });
  await page.getByRole('listbox', { name: 'Scenarios' }).getByRole('option', { name: /The Quay/ }).click();
  await expect(page.getByRole('emphasis')).toHaveText('fog');
  await expect(page.getByRole('button', { name: 'Use this scenario' })).toHaveCSS('opacity', '1');
  await audit(page, ui, 'the scenario browser', KNOWN);
});
