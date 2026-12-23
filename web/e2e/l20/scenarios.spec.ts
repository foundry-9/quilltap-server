/**
 * The Scenarios tab (5.0 port, lane L20): a scenario is made, edited, made the
 * default, renamed, archived and deleted; the Host sets one with the Scenario
 * Builder and it is filed. Each is checked on the screen and in what the
 * server kept.
 */

import type { Locator } from '@playwright/test';

import { messageText } from '../support/provider-stand-in';
import { expect, test } from '../support/harness';
import { builder, file, kept, openScenarios, row, sendTheHost } from './shelf';

test('a scenario is made and edited', async ({ page, instance }) => {
  await openScenarios(page);
  await expect(page.getByText("No general scenarios yet. Compose one and it'll appear in every New Chat dialog from now on.")).toBeVisible();
  await page.getByRole('button', { name: '+ New scenario' }).click();
  const editor = page.getByRole('dialog', { name: 'New scenario' });
  await editor.getByRole('button', { name: 'Create scenario' }).click();
  await expect(editor.getByRole('alert')).toHaveText('Scenario body cannot be empty.');

  await editor.getByRole('textbox', { name: 'Scenario body', exact: true }).click();
  await page.keyboard.type('Gulls over the harbour wall.');
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Harbour at Dawn');
  await editor.getByRole('button', { name: 'Create scenario' }).click();
  await expect(editor.getByRole('alert')).toHaveText('Filename is required.');
  await editor.getByRole('textbox', { name: 'Filename' }).fill('harbour-at-dawn');
  await editor.getByRole('textbox', { name: 'Description (optional)' }).fill('Before the boats go out');
  await editor.getByRole('checkbox', { name: 'Use this scenario as the general default for new chats' }).check();
  await editor.getByRole('button', { name: 'Create scenario' }).click();
  await expect(editor).toBeHidden();
  await expect(row(page, 'Harbour at Dawn')).toContainText('harbour-at-dawn.md');
  await expect(row(page, 'Harbour at Dawn')).toContainText('Before the boats go out');
  await expect(page.getByRole('radio', { name: 'Set Harbour at Dawn as general default' })).toBeChecked();
  expect(await kept(instance)).toMatchObject([
    { filename: 'harbour-at-dawn', name: 'Harbour at Dawn', isDefault: true, archived: false, body: 'Gulls over the harbour wall.' },
  ]);

  await row(page, 'Harbour at Dawn').getByRole('button', { name: 'Edit' }).click();
  const again = page.getByRole('dialog', { name: 'Edit scenario — Harbour at Dawn' });
  await expect(again.getByRole('textbox', { name: 'Scenario body', exact: true })).toHaveText('Gulls over the harbour wall.');
  await expect(again.getByRole('textbox', { name: 'Filename' })).toBeHidden();
  await again.getByRole('textbox', { name: 'Name', exact: true }).fill('Harbour at Dusk');
  await again.getByRole('button', { name: 'Save changes' }).click();
  await expect(again).toBeHidden();
  await expect(row(page, 'Harbour at Dusk')).toBeVisible();
  expect(await kept(instance)).toMatchObject([{ filename: 'harbour-at-dawn', name: 'Harbour at Dusk', body: 'Gulls over the harbour wall.' }]);
});

test('another is made the default, renamed, archived, and deleted once that is confirmed', async ({ page, instance }) => {
  await file(instance, { filename: 'night-train', name: 'Night Train', body: 'Steam and velvet.' });
  await openScenarios(page);
  const train = row(page, 'Night Train');
  const named = async (name: string) => (await kept(instance)).find((scenario) => scenario.name === name);

  await page.getByRole('radio', { name: 'Set Night Train as general default' }).click();
  await expect(train.getByText('Default', { exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Set Night Train as general default' })).toBeChecked();
  expect(await named('Night Train')).toMatchObject({ isDefault: true });

  await train.getByRole('button', { name: 'Rename' }).click();
  const ask = page.getByRole('dialog', { name: 'Rename scenario "night-train" to:' });
  await ask.getByRole('textbox').fill('sleeper-car');
  await ask.getByRole('button', { name: 'OK' }).click();
  await expect(train).toContainText('sleeper-car.md');

  await train.getByRole('button', { name: 'Archive' }).click();
  await expect(train).toBeHidden();
  await page.getByRole('checkbox', { name: 'Show archived' }).check();
  await expect(train.getByText('Archived', { exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Set Night Train as general default' })).toBeDisabled();
  expect(await named('Night Train')).toMatchObject({ filename: 'sleeper-car', archived: true, isDefault: false, body: 'Steam and velvet.' });
  await train.getByRole('button', { name: 'Restore' }).click();
  await expect(train.getByRole('button', { name: 'Archive' })).toBeVisible();

  await train.getByRole('button', { name: 'Delete' }).click();
  const sure = page.getByRole('alertdialog');
  await expect(sure).toContainText('Delete scenario "Night Train"? This cannot be undone.');
  await sure.getByRole('button', { name: 'Cancel' }).click();
  await expect(train).toBeVisible();
  await train.getByRole('button', { name: 'Delete' }).click();
  await sure.getByRole('button', { name: 'Delete scenario' }).click();
  await expect(train).toBeHidden();
  expect(await named('Night Train')).toBeUndefined();
});

test('a refused name leaves the row as it was, and says why', async ({ page, instance }) => {
  for (const name of ['Alder', 'Birch']) await file(instance, { filename: name, name, body: 'Leaves.' });
  await openScenarios(page);
  await row(page, 'Alder').getByRole('button', { name: 'Rename' }).click();
  const ask = page.getByRole('dialog', { name: 'Rename scenario "Alder" to:' });
  await ask.getByRole('textbox').fill('Birch');
  await ask.getByRole('button', { name: 'OK' }).click();
  // By its words: the router's own announcer, which the React page has, is an empty alert.
  await expect(page.getByRole('alert').filter({ hasText: 'A scenario named "Birch" already exists' })).toBeVisible();
  await expect(row(page, 'Alder')).toContainText('Alder.md');
});

test('on a narrow page the actions are one menu', async ({ page, instance }) => {
  await file(instance, { filename: 'cedar', name: 'Cedar', body: 'Resin.' });
  // Tall enough to need no scrolling, which would close the menu.
  await page.setViewportSize({ width: 420, height: 1600 });
  await openScenarios(page);
  await expect(row(page, 'Cedar').getByRole('button', { name: 'Edit' })).toBeHidden();
  await page.getByRole('button', { name: 'More actions for Cedar' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Edit', 'Rename', 'Archive', 'Delete']);
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit scenario — Cedar' })).toBeVisible();
});

test('the Host sets a scene, goes round again, and it is filed', async ({ page, instance, provider }) => {
  await instance.api('/api/v1/characters', { method: 'POST', body: { name: 'Odile Marchbanks', description: 'A pilot.', controlledBy: 'llm' } });
  await openScenarios(page);
  provider.reply = 'Lamps burn low along the quay.';
  await page.getByRole('button', { name: 'Ask the Host to set the scene' }).click();
  await expect(builder(page).getByRole('radio', { name: 'Real' })).toBeChecked();
  await expect(builder(page).getByRole('status')).toContainText('I regret that the wider world is out of reach on this occasion');
  await builder(page).getByRole('radio', { name: 'In-world' }).check();
  await expect(builder(page).getByRole('status')).toBeHidden();
  await expect(builder(page).getByRole('button', { name: 'Set the scene' })).toBeDisabled();
  await builder(page).getByRole('textbox', { name: 'Further details', exact: true }).click();
  await page.keyboard.type('Low tide.');
  await sendTheHost(page, 'the old quay', 'a foggy night');

  const scene = builder(page).getByRole('textbox', { name: 'The scene', exact: true });
  await expect(scene).toHaveText('Lamps burn low along the quay.');
  const asked = provider.chatRequests.flatMap((body) => body.messages ?? []).map(messageText).join('\n');
  for (const words of ['the old quay', 'a foggy night', 'Low tide.']) expect(asked).toContain(words);
  await expect(builder(page).getByRole('button', { name: 'Use this scene' })).toBeHidden();

  provider.reply = 'Rain hisses on the lamps along the quay.';
  await builder(page).getByRole('textbox', { name: 'Revise' }).fill('make it raining');
  await builder(page).getByRole('button', { name: 'Revise' }).click();
  await expect(scene).toHaveText('Rain hisses on the lamps along the quay.');
  await expect(builder(page).getByRole('textbox', { name: 'Revise' })).toHaveValue('');
  // The draft is the operator's to amend.
  await scene.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' A bell.');

  await builder(page).getByRole('button', { name: 'Save as scenario…' }).click();
  const save = page.getByRole('dialog', { name: 'File this scene as a scenario' });
  await expect(save.getByRole('textbox', { name: 'Name' })).toHaveValue('the old quay — a foggy night');
  await expect(save.getByRole('combobox', { name: 'Where it lives' })).toHaveValue('general');
  await save.getByRole('textbox', { name: 'Name' }).fill('The Old Quay');
  await save.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('“The Old Quay” has been filed among the scenarios.')).toBeVisible();
  await expect(save).toBeHidden();
  const body = 'Rain hisses on the lamps along the quay. A bell.';
  expect((await kept(instance)).find((scenario) => scenario.name === 'The Old Quay')).toMatchObject({ body });

  // Filed once more, among a character's own.
  await builder(page).getByRole('button', { name: 'Save as scenario…' }).click();
  await save.getByRole('combobox', { name: 'Where it lives' }).selectOption({ label: 'Odile Marchbanks’s scenarios' });
  await expect(save.getByText('A character’s own scenarios keep a title and a body only.')).toBeVisible();
  await expect(save.getByRole('textbox', { name: 'Description (optional)' })).toBeDisabled();
  await save.getByRole('button', { name: 'Save' }).click();
  await expect(save).toBeHidden();
  const everywhere = await instance.api<{ sources: Array<{ scope: string; name: string; scenarios: Array<{ name: string }> }> }>(
    '/api/v1/scenarios?action=everywhere',
  );
  expect(everywhere.json?.sources.find((source) => source.name === 'Odile Marchbanks')?.scenarios).toMatchObject([
    { name: 'the old quay — a foggy night' },
  ]);

  await builder(page).getByRole('button', { name: 'Close' }).click();
  await expect(builder(page)).toBeHidden();
  await expect(row(page, 'The Old Quay')).toBeVisible();
});

test('a run that fails leaves the inputs as they were', async ({ page, provider }) => {
  await openScenarios(page);
  await page.getByRole('button', { name: 'Ask the Host to set the scene' }).click();
  provider.reply = () => {
    throw new Error('The line is down');
  };
  await sendTheHost(page, 'the observatory', 'midnight');
  await expect(builder(page).getByRole('alert')).toBeVisible({ timeout: 30_000 });
  await expect(builder(page).getByRole('textbox', { name: 'Location' })).toHaveValue('the observatory');
  await builder(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(builder(page)).toBeHidden();
});

test('the page keeps its spacing', async ({ page, instance }) => {
  for (const name of ['Spire One', 'Spire Two']) await file(instance, { filename: name, name, description: 'Tall', body: 'Stone.' });
  await openScenarios(page);
  const box = async (of: Locator) => (await of.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const gap = async (above: Locator, below: Locator) => {
    const [first, second] = [await box(above), await box(below)];
    return Math.round(second.y - first.y - first.height);
  };
  // The rows share a hairline, and the first stands a little under the buttons (12 pixels, and what the row of buttons is taller than one).
  await expect.poll(() => gap(row(page, 'Spire One'), row(page, 'Spire Two'))).toBe(0);
  const make = page.getByRole('button', { name: '+ New scenario', includeHidden: true });
  const first = page.getByRole('listitem').filter({ has: page.getByRole('radio', { includeHidden: true }) }).first();
  let atRest = 0;
  await expect(async () => {
    atRest = await gap(make, first);
    expect(atRest).toBeGreaterThanOrEqual(12);
    expect(atRest).toBeLessThanOrEqual(16);
  }).toPass({ timeout: 5_000 });
  // An open dialog moves nothing beneath it.
  await make.click();
  const editor = page.getByRole('dialog', { name: 'New scenario' });
  await expect(editor).toBeVisible();
  await expect.poll(() => gap(make, first)).toBe(atRest);
  // The editor's fields stand 16 pixels apart.
  await expect.poll(() => gap(editor.getByRole('textbox', { name: 'Filename' }), editor.getByText('Name', { exact: true }))).toBe(16);
});
