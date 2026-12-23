/** Pascal's Workbench (5.0 port, lane L27): a tool made, proved, kept, run, and its mark left on the state. */

import { expect, recordedDifference, test, type Instance } from '../support/harness';
import { makeChat, openChat, speak } from '../l3/support';
import { card, coin, dialog, entry, openLibrary, openTool, putTool, readTool, save, unsaved } from './support';

const OPENING = 'The kettle is on.';

const generalState = async (instance: Instance) =>
  (await instance.api<{ state: Record<string, unknown> }>('/api/v1/settings/general-state')).json!.state;

test('a tool is made, proved on the bench, kept, and run in a chat, where it changes the state', async ({ page, instance, provider }) => {
  await instance.api('/api/v1/settings/general-state', { method: 'PUT', body: { state: { bell: { rings: 4 } } } });
  await openLibrary(page);
  await page.getByRole('button', { name: 'New contrivance' }).click();
  await expect(save(page)).toBeDisabled();
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Ring the Bell');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('ring_the_bell');
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Ring the bell over the door.');

  const roll = card(page, 'The roll');
  await roll.getByRole('spinbutton', { name: 'Min', exact: true }).fill('3');
  await roll.getByRole('spinbutton', { name: 'Max', exact: true }).fill('3');
  await expect(roll).toContainText('Values land in [3, 3).');
  await page.getByRole('button', { name: 'Delete outcome 1' }).click();
  await expect(page.getByRole('textbox', { name: 'Outcome message' })).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Outcome message' }).fill('The bell rings out: ');
  await page.getByRole('button', { name: 'Insert value ▾' }).click();
  await page.getByRole('menuitem', { name: 'Value', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Outcome message' })).toHaveValue('The bell rings out: {{value}}');

  const effects = card(page, 'Side effects');
  await effects.getByRole('button', { name: /^Add effect/ }).click();
  await effects.getByRole('textbox', { name: 'Effect target' }).fill('state.bell.rings');
  await effects.getByRole('textbox', { name: 'Effect value' }).fill('{{state.bell.rings}} + 1');

  // The bench deals from the draft, against a state of its own, and writes nothing.
  await page.getByRole('textbox', { name: 'Mock merged state (JSON object)' }).fill('{"bell": {"rings": 10}}');
  const bench = card(page, 'The proving bench');
  await bench.getByRole('button', { name: 'Roll', exact: true }).click();
  await expect(bench).toContainText('The bell rings out: 3');
  await expect(bench).toContainText('→ state.bell.rings = 11 (would write)');
  await page.getByRole('button', { name: 'Deal ten thousand hands' }).click();
  await expect(card(page, 'The audit')).toContainText('10,000 draws · values 3–3 · mean 3');
  expect(await generalState(instance)).toEqual({ bell: { rings: 4 } });

  await save(page).click();
  const picker = dialog(page, 'Where shall Pascal keep this contrivance?');
  await expect(picker.getByRole('button', { name: 'Keep it here' })).toBeDisabled();
  // The heading stands twelve pixels over the first shelf.
  const below = async () => {
    const [heading, shelf] = await Promise.all([picker.getByRole('heading').boundingBox(), picker.getByText('◈ The General Store').boundingBox()]);
    return Math.round(shelf!.y - heading!.y - heading!.height);
  };
  await expect.poll(below).toBe(12);
  await picker.getByRole('button', { name: 'Quilltap General' }).click();
  await picker.getByRole('button', { name: 'Keep it here' }).click();
  await expect(page.getByText('Pascal has filed the contrivance.')).toBeVisible();
  await expect(unsaved(page)).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'ring_the_bell' })).toBeVisible();
  expect(await readTool(instance, 'ring_the_bell.tool.json')).toMatchObject({ title: 'Ring the Bell', roll: { min: 3, max: 3 } });

  const chatId = await makeChat(instance, 'At the Door');
  speak(provider, OPENING);
  await openChat(page, chatId, OPENING);
  await page.getByRole('button', { name: 'Custom tools', exact: true }).click();
  await dialog(page, "Pascal's Table").getByRole('button', { name: /^Ring the Bell/ }).first().click();
  await dialog(page, 'Run Ring the Bell').getByRole('button', { name: 'Run Ring the Bell' }).click();
  await expect(page.getByText('The bell rings out: 3')).toBeVisible();
  await expect.poll(() => generalState(instance)).toEqual({ bell: { rings: 5 } });
});

test('the library is searched, set under its stores, and a tool in it copied and deleted', async ({ page, instance }) => {
  await putTool(instance, 'penny.tool.json', coin('penny', 'Toss a Penny'));
  await putTool(instance, 'florin.tool.json', coin('florin', 'Toss a Florin', { effects: [{ log: 'Tossed.' }] }));
  await openLibrary(page);
  await expect(entry(page, 'Toss a Florin')).toContainText('write');
  await expect(entry(page, 'Toss a Penny')).toContainText('The General Store');
  // The cards stand sixteen pixels apart.
  const gap = async () => {
    const [florin, penny] = await Promise.all([entry(page, 'Toss a Florin').boundingBox(), entry(page, 'Toss a Penny').boundingBox()]);
    return Math.round(penny!.y - florin!.y - florin!.height);
  };
  await expect.poll(gap).toBe(16);
  await page.getByRole('searchbox', { name: 'Search custom tools' }).fill('penny');
  await expect(entry(page, 'Toss a Florin')).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Group by store' }).check();
  await expect(page.getByRole('heading', { name: 'Quilltap General' })).toBeVisible();

  await entry(page, 'Toss a Penny').getByRole('button', { name: 'Duplicate as a new contrivance' }).click();
  await expect(page.getByText('unsaved — Pascal has nowhere to keep it yet')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('penny');
  await save(page).click();
  const picker = dialog(page, 'Where shall Pascal keep this contrivance?');
  await picker.getByRole('button', { name: /^Quilltap General/ }).click();
  await expect(picker).toContainText('two files with one name in one store would both be refused at deal time.');
  await expect(picker.getByRole('button', { name: 'Keep it here' })).toBeDisabled();
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('main').getByRole('button', { name: 'Library', exact: true }).click();

  await entry(page, 'Toss a Penny').getByRole('button', { name: 'Delete the definition file' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete tool' }).click();
  await expect(page.getByText('Toss a Penny has been cleared from the table.')).toBeVisible();
  await expect(entry(page, 'Toss a Penny')).toHaveCount(0);
  expect(await readTool(instance, 'penny.tool.json')).toBeNull();
});

test('a card that would not read is mended as text, and then as a form', async ({ page, instance }) => {
  await putTool(instance, 'broken.tool.json', '{ "name": "broken" }');
  await openLibrary(page);
  await expect(page.getByRole('heading', { name: 'Cards that would not read' })).toBeVisible();
  await page.getByRole('button', { name: 'Repair' }).click();
  await expect(page.getByText('This card would not read, so the form is off the table until it validates.')).toBeVisible();
  const text = page.getByRole('textbox', { name: 'Definition JSON' });
  await expect(page.getByRole('radio', { name: 'Form' })).toBeDisabled();
  await text.fill(JSON.stringify(coin('broken', 'A Mended Card'), null, 2));
  await expect(page.getByRole('radio', { name: 'Form' })).toBeEnabled();
  await page.getByRole('radio', { name: 'Form' }).click();
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('A Mended Card');
  await save(page).click();
  await expect(page.getByText('Pascal has filed the contrivance.')).toBeVisible();
  expect(await readTool(instance, 'broken.tool.json')).toMatchObject({ title: 'A Mended Card' });
});

test('a file that changed elsewhere is not written over unasked', async ({ page, instance }) => {
  await putTool(instance, 'shared.tool.json', coin('shared', 'A Shared Coin'));
  await openTool(page, 'A Shared Coin');
  const about = page.getByRole('textbox', { name: 'Description', exact: true });
  await about.fill('Mine.');
  await putTool(instance, 'shared.tool.json', coin('shared', 'A Shared Coin', { description: 'Theirs.' }));
  await save(page).click();
  const ask = page.getByRole('alertdialog', { name: 'The file has moved under your hand' });
  await expect(ask).toBeVisible();
  expect(await readTool(instance, 'shared.tool.json')).toMatchObject({ description: 'Theirs.' });
  await page.keyboard.press('Escape');
  await expect(about).toHaveValue('Mine.');
  await save(page).click();
  await ask.getByRole('button', { name: 'Overwrite with mine' }).click();
  await expect(page.getByText('Pascal has filed the contrivance.')).toBeVisible();
  expect(await readTool(instance, 'shared.tool.json')).toMatchObject({ description: 'Mine.' });
});

test('a gate and a row are built from their chips, and the bench says who would be offered the tool', async ({ page, instance }) => {
  await putTool(instance, 'gate.tool.json', coin('gate', 'The Side Gate'));
  await openTool(page, 'The Side Gate');
  const gate = card(page, 'Who may reach for it');
  await gate.getByRole('radio', { name: 'Only show if…' }).click();
  await gate.getByRole('button', { name: 'add condition' }).click();
  await gate.getByRole('textbox', { name: 'Metadata key' }).fill('rank');
  await gate.getByRole('combobox', { name: 'Literal type' }).selectOption('text');
  await gate.getByRole('textbox', { name: 'Operand text' }).fill('porter');
  const sheet = card(page, 'The fact sheet');
  await expect(sheet).toContainText('✕ This sheet would never be offered the tool');
  await sheet.getByRole('textbox', { name: 'Hand-typed fact sheet (JSON object)' }).fill('{"rank": "porter"}');
  await expect(sheet).toContainText('✓ This sheet would be offered the tool.');

  const table = card(page, 'The outcome table');
  await table.getByRole('button', { name: 'add condition' }).click();
  await expect(table.getByRole('combobox', { name: 'Comparator' })).toHaveCount(2);
  await table.getByRole('spinbutton', { name: 'Operand number' }).nth(1).fill('9.5');
  await table.getByRole('button', { name: 'Joined by AND — switch to OR' }).click();
  await save(page).click();
  await expect(page.getByText('Pascal has filed the contrivance.')).toBeVisible();
  const kept = await readTool(instance, 'gate.tool.json');
  expect(kept).toMatchObject({ availableWhen: { metadata: { rank: { eq: 'porter' } } } });
  expect((kept!.outcomes as Array<{ when: unknown }>)[0].when).toEqual([{ gte: 5 }, { gt: 9.5 }]);
});

test.describe('what a person has typed', () => {
  recordedDifference('web/port/L27/divergences.md, "What a person has typed is not lost where React loses it"');

  test('is still there when a renamed file has been saved', async ({ page, instance }) => {
    await putTool(instance, 'old_name.tool.json', coin('old_name', 'A Coin Renamed'));
    await openTool(page, 'A Coin Renamed');
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('new_name');
    await save(page).click();
    await page.getByRole('dialog').or(page.getByRole('alertdialog')).getByRole('button', { name: 'OK' }).click();
    await expect(page.getByText('Filed under its new name.')).toBeVisible();
    const about = page.getByRole('textbox', { name: 'Description', exact: true });
    await about.fill('Typed after it was renamed.');
    await save(page).click();
    await expect(page.getByText('Pascal has filed the contrivance.')).toBeVisible();
    expect(await readTool(instance, 'old_name.tool.json')).toBeNull();
    expect(await readTool(instance, 'new_name.tool.json')).toMatchObject({ description: 'Typed after it was renamed.' });
  });

  test('is asked about before its tab is closed', async ({ page, instance }) => {
    await putTool(instance, 'closing.tool.json', coin('closing', 'A Coin Kept'));
    await openTool(page, 'A Coin Kept');
    const about = page.getByRole('textbox', { name: 'Description', exact: true });
    await about.fill('Half a sentence');
    await page.getByRole('tab', { name: 'closing' }).press('Delete');
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(about).toHaveValue('Half a sentence');
  });

  test('on the bench is there when the bench is shown again', async ({ page, instance }) => {
    await putTool(instance, 'bench.tool.json', coin('bench', 'A Coin on the Bench'));
    await openTool(page, 'A Coin on the Bench');
    const state = page.getByRole('textbox', { name: 'Mock merged state (JSON object)' });
    await state.fill('{"lamp": "lit"}');
    await page.getByRole('button', { name: 'Hide the proving bench' }).click();
    await expect(state).toBeHidden();
    await page.getByRole('button', { name: 'Show the proving bench' }).click();
    await expect(state).toHaveValue('{"lamp": "lit"}');
  });

  test('is not made over by a parameter’s name left empty for a moment', async ({ page, instance }) => {
    await putTool(instance, 'named.tool.json', coin('named', 'A Weighted Coin', { parameters: { bonus: { type: 'number', default: 1 } }, roll: { min: 1, max: 6, offset: { $param: 'bonus' } } }));
    await openTool(page, 'A Weighted Coin');
    const name = page.getByRole('textbox', { name: 'Parameter name' });
    await name.fill('');
    await name.blur();
    await name.fill('edge');
    await name.blur();
    await expect(page.getByRole('combobox', { name: 'Offset parameter' })).toHaveValue('edge');
    await expect(save(page)).toBeEnabled();
  });
});
