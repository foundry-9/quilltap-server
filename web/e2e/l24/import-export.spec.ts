/**
 * Export and import (5.0 port, lane L24). An import can overwrite, so each way
 * of it is followed by a look at what the instance holds afterwards, through
 * the API. The tests of a file share an instance, in the order written.
 */

import type { Locator, Page } from '@playwright/test';

import { expect, recordedDifference, test, type Instance } from '../support/harness';
import { Instance as Quilltap } from '../support/instance';
import { browse, bytesOf, holdings, makeCharacter, makeMemory, makeTag, openCard, press, tally, watchPosts, wizard } from './data';

// One story told in order: a test that fails takes its instance, and the files, with it.
test.describe.configure({ mode: 'serial' });

const KINDS = [
  'Characters',
  'Chats',
  'Roleplay Templates',
  'Prompt Templates',
  'Connection Profiles',
  'Image Profiles',
  'Embedding Profiles',
  'Tags',
  'Projects',
  'Groups',
  'Document Stores',
  'Files',
  'Provider Models',
  'Plugin Settings',
  'Instance Settings',
];

/** The two characters exported by the first test, and the file that holds them. */
let bundle: Buffer;
let osric: string;
let lucasta: string;

/** The characters in the preview, whether they are here already or not; not their vaults, listed below them. */
const OSRIC = /^Osric Thimble( Exists)?$/;
const LUCASTA = /^Lucasta Fen( Exists)?$/;

const theBundle = () => ({ name: 'two-characters.qtap', buffer: bundle });
const describe = (instance: Instance, id: string, description: string) =>
  instance.api(`/api/v1/characters/${id}`, { method: 'PUT', body: { description } });

/** The records of an export, by kind. */
function recordsOf(file: Buffer): Array<{ kind: string; name?: string }> {
  return file
    .toString()
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { kind: string; data?: { name?: string } })
    .map(({ kind, data }) => ({ kind, name: data?.name }));
}

/** The import wizard, opened, given the bundle and brought to its preview. */
async function toPreview(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Import Data' }).click();
  const dialog = wizard(page, 'Import Data');
  await expect(dialog).toContainText('Step 1 of 5');
  await browse(page, dialog, theBundle());
  await expect(dialog).toContainText('two-characters.qtap');
  await press(dialog, 'Next');
  await expect(dialog.getByRole('checkbox', { name: OSRIC })).toBeVisible();
  return dialog;
}

const finished = async (dialog: Locator) => {
  await expect(dialog.getByRole('heading', { name: 'Import Complete' })).toBeVisible();
};
const shut = async (dialog: Locator) => {
  // The footer's Close; the header's is the first.
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(dialog).toHaveCount(0);
};

test('chosen characters are exported, once, with what was asked', async ({ page, instance }) => {
  osric = await makeCharacter(instance, 'Osric Thimble', 'Mends clocks.');
  lucasta = await makeCharacter(instance, 'Lucasta Fen', 'Rows the ferry.');
  await makeCharacter(instance, 'Zebedee Marl', 'Stays behind.');
  await makeMemory(instance, osric, 'The church clock runs four minutes fast.');
  const before = await holdings(instance);

  await openCard(page, 'import-export');
  const sent = watchPosts(page);
  await page.getByRole('button', { name: 'Export Data' }).click();
  const dialog = wizard(page, 'Export Data');
  await expect(dialog.getByRole('radio')).toHaveCount(KINDS.length);
  for (const kind of KINDS) await expect(dialog.getByRole('radio', { name: kind, exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();

  await dialog.getByRole('radio', { name: 'Characters', exact: true }).check();
  await expect(dialog).toContainText('Step 1 of 5');
  await press(dialog, 'Next');
  await expect(dialog.getByRole('radio', { name: 'Export All' })).toBeChecked();
  await dialog.getByRole('radio', { name: 'Select Specific' }).check();
  await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: 'Osric Thimble' }).check();
  await dialog.getByRole('textbox', { name: 'Search entities...' }).fill('fen');
  await expect(dialog.getByRole('checkbox')).toHaveCount(1);
  await dialog.getByRole('checkbox', { name: 'Lucasta Fen' }).check();
  await expect(dialog).toContainText(/2 of \d+ selected/);
  await dialog.getByRole('textbox', { name: 'Search entities...' }).fill('nobody');
  await expect(dialog).toContainText('No entities found');

  await press(dialog, 'Next');
  await expect(dialog).toContainText('Step 3 of 5');
  await expect(dialog).toContainText('1 memories will be included');
  await expect(dialog).toContainText(/2 vaults packed and labelled: \d+ papers?.* Expect a trunk of roughly .* — the photographs, as ever, are the heavy luggage\./);
  await dialog.getByRole('checkbox', { name: /^Include associated memories/ }).check();
  const saved = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export', exact: true }).dblclick();
  const download = await saved;
  expect(download.suggestedFilename()).toMatch(/^quilltap-characters-\d{4}-\d\d-\d\d\.qtap$/);
  await expect(dialog).toHaveCount(0);

  expect(sent).toEqual([
    { to: 'tools?action=export', said: { type: 'characters', scope: 'selected', selectedIds: [osric, lucasta], includeMemories: true } },
  ]);
  bundle = await bytesOf(download);
  const records = recordsOf(bundle);
  expect(records.filter((one) => one.kind === 'character').map((one) => one.name).sort()).toEqual(['Lucasta Fen', 'Osric Thimble']);
  expect(records.filter((one) => one.kind === 'memory')).toHaveLength(1);
  expect(await holdings(instance)).toEqual(before);
});

test('a kind without memories is exported from the second step, and a failure says why', async ({ page, instance }) => {
  await makeTag(instance, 'riverside');
  await openCard(page, 'import-export');
  const sent = watchPosts(page);
  await page.getByRole('button', { name: 'Export Data' }).click();
  const dialog = wizard(page, 'Export Data');
  await dialog.getByRole('radio', { name: 'Tags', exact: true }).check();
  await expect(dialog).toContainText('Step 1 of 4');
  await press(dialog, 'Next');
  await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();

  await page.route('**/api/v1/system/tools?action=export', (route) => route.fulfill({ status: 500, json: { error: 'The binder is out' } }));
  await press(dialog, 'Export');
  await expect(dialog.getByRole('heading', { name: 'Export Failed' })).toBeVisible();
  await expect(dialog).toContainText('The binder is out');
  await expect(dialog).toContainText('Step 3 of 4');
  await page.unroute('**/api/v1/system/tools?action=export');

  await press(dialog, 'Back');
  await expect(dialog.getByRole('radio', { name: 'Export All' })).toBeChecked();
  const saved = page.waitForEvent('download');
  await press(dialog, 'Export');
  expect(recordsOf(await bytesOf(await saved)).filter((one) => one.kind === 'tag').map((one) => one.name)).toEqual(['riverside']);
  await expect(dialog).toHaveCount(0);
  expect(sent.at(-1)).toEqual({ to: 'tools?action=export', said: { type: 'tags', scope: 'all', includeMemories: false } });
});

test('giving an import up at any step changes nothing, and starts the next one afresh', async ({ page, instance }) => {
  const before = await holdings(instance);
  await openCard(page, 'import-export');
  const sent = watchPosts(page);
  const dialog = wizard(page, 'Import Data');

  await test.step('before a file is chosen, and with one', async () => {
    await page.getByRole('button', { name: 'Import Data' }).click();
    await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    await browse(page, dialog, theBundle());
    await expect(dialog).toContainText('two-characters.qtap');
    await press(dialog, 'Cancel');
    await expect(dialog).toHaveCount(0);
    expect(sent).toEqual([]);
  });

  await test.step('at the preview', async () => {
    await toPreview(page);
    await expect(dialog.getByRole('checkbox', { name: OSRIC })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Osric Thimble Exists', exact: true })).toBeVisible();
    await expect(dialog).toContainText('2 of 2');
    await dialog.getByRole('checkbox', { name: OSRIC }).uncheck();
    await expect(dialog).toContainText('1 of 2');
    await dialog.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  await test.step('at the options, with overwriting chosen', async () => {
    await toPreview(page);
    await expect(dialog).toContainText('2 of 2');
    await press(dialog, 'Next');
    await dialog.getByRole('combobox', { name: 'Conflict Strategy' }).selectOption('overwrite');
    await expect(dialog).toContainText('Existing entities will be overwritten with imported versions.');
    await press(dialog, 'Cancel');
    await expect(dialog).toHaveCount(0);
  });

  await test.step('and the next one keeps what is here', async () => {
    await toPreview(page);
    await press(dialog, 'Next');
    await expect(dialog.getByRole('combobox', { name: 'Conflict Strategy' })).toHaveValue('skip');
    await expect(dialog).toContainText('Existing entities will be kept unchanged.');
    await expect(dialog.getByRole('checkbox', { name: /^Import associated memories/ })).toBeChecked();
    await press(dialog, 'Cancel');
  });

  expect(sent.filter((one) => one.to !== 'tools?action=import-preview')).toEqual([]);
  expect(await holdings(instance)).toEqual(before);
});

test('skipping leaves what is here alone', async ({ page, instance }) => {
  await describe(instance, osric, 'Has taken up the fiddle.');
  const before = await holdings(instance);
  await openCard(page, 'import-export');
  const sent = watchPosts(page);
  const dialog = await toPreview(page);
  await press(dialog, 'Next');
  await dialog.getByRole('button', { name: 'Import', exact: true }).dblclick();
  await finished(dialog);
  await expect(dialog).toContainText(/characters \(skipped\)\s*2/);
  await shut(dialog);
  const imports = sent.filter((one) => one.to === 'tools?action=import-execute');
  expect(imports).toHaveLength(1);
  const { selectedIds, ...choices } = imports[0].said as { selectedIds: Record<string, string[]> };
  expect(choices).toEqual({ conflictStrategy: 'skip', importMemories: true });
  expect([...selectedIds.characters].sort()).toEqual([osric, lucasta].sort());
  expect((await holdings(instance)).characters).toEqual(before.characters);
});

test('overwriting replaces what was ticked, and leaves alone what was not', async ({ page, instance }) => {
  await describe(instance, lucasta, 'Has sold the ferry.');
  const before = await holdings(instance);
  await openCard(page, 'import-export');
  const sent = watchPosts(page);
  const dialog = await toPreview(page);
  await dialog.getByRole('checkbox', { name: LUCASTA }).uncheck();
  await press(dialog, 'Next');
  await dialog.getByRole('combobox', { name: 'Conflict Strategy' }).selectOption('overwrite');
  await dialog.getByRole('checkbox', { name: /^Import associated memories/ }).uncheck();
  expect(await holdings(instance)).toEqual(before);
  await press(dialog, 'Import');
  await finished(dialog);
  await shut(dialog);
  expect(sent.at(-1)!.said).toMatchObject({ selectedIds: { characters: [osric] }, conflictStrategy: 'overwrite', importMemories: false });

  const after = await holdings(instance);
  expect(after.characters[osric]).toBe('Osric Thimble: Mends clocks.');
  expect({ ...after.characters, [osric]: '' }).toEqual({ ...before.characters, [osric]: '' });
  expect(after.chats).toEqual(before.chats);
  expect(after.tags).toEqual(before.tags);
});

test('duplicating adds copies under ids of their own', async ({ page, instance }) => {
  const before = await holdings(instance);
  await openCard(page, 'import-export');
  const dialog = await toPreview(page);
  await press(dialog, 'Next');
  await dialog.getByRole('combobox', { name: 'Conflict Strategy' }).selectOption('duplicate');
  await expect(dialog).toContainText('Imported entities will be created with new IDs.');
  await press(dialog, 'Import');
  await finished(dialog);
  await shut(dialog);
  const after = await holdings(instance);
  expect(after.characters).toMatchObject(before.characters);
  const added = Object.fromEntries(Object.entries(after.characters).filter(([id]) => !(id in before.characters)));
  expect(Object.keys(added)).toHaveLength(2);
  expect(Object.values(tally(added))).toEqual([1, 1]);
});

test('an import the server refuses says why, and may be tried again', async ({ page, instance }) => {
  const before = await holdings(instance);
  await openCard(page, 'import-export');
  const dialog = await toPreview(page);
  await press(dialog, 'Next');
  await page.route('**/api/v1/system/tools?action=import-execute', (route) => route.fulfill({ status: 500, json: { error: 'The crate split' } }));
  await press(dialog, 'Import');
  await expect(dialog.getByRole('heading', { name: 'Import Failed' })).toBeVisible();
  await expect(dialog).toContainText('The crate split');
  await press(dialog, 'Back');
  await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  await press(dialog, 'Cancel');
  expect(await holdings(instance)).toEqual(before);
});

test('a character exported here can be brought into a fresh instance', async ({ browser, ui }) => {
  const fresh = await Quilltap.start(ui, 'ready');
  const context = await browser.newContext({ baseURL: fresh.baseUrl });
  try {
    const before = await holdings(fresh);
    const page = await context.newPage();
    await openCard(page, 'import-export');
    const dialog = await toPreview(page);
    await expect(dialog.getByText('Exists', { exact: true })).toHaveCount(0);
    await press(dialog, 'Next');
    await press(dialog, 'Import');
    await finished(dialog);
    await expect(dialog).toContainText(/characters\s*\+2/);
    await shut(dialog);
    const after = await holdings(fresh);
    expect(after.characters).toMatchObject(before.characters);
    // An import gives what it adds ids of its own.
    const added = Object.keys(after.characters).filter((id) => !(id in before.characters));
    expect(added.map((id) => after.characters[id]).sort()).toEqual(['Lucasta Fen: Rows the ferry.', 'Osric Thimble: Mends clocks.']);
    expect(added.flatMap((id) => after.memories[id] ?? [])).toEqual(['The church clock runs four minutes fast.']);
  } finally {
    await context.close();
    await fresh.stop();
  }
});

test.describe('an import is what was shown and confirmed', () => {
  recordedDifference(
    "web/port/L24/divergences.md, 'Guarded presses', 'Only what was shown' and 'A failed import is called one': in React a second Enter on Next runs the import, a file whose preview failed can be imported whole, and a refused import reads as complete",
  );

  test('a second Enter on Next does not import, and a file that could not be shown goes no further', async ({ page, instance }) => {
    const before = await holdings(instance);
    await openCard(page, 'import-export');
    const sent = watchPosts(page);
    const dialog = await toPreview(page);
    await press(dialog, 'Next');
    await dialog.getByRole('combobox', { name: 'Conflict Strategy' }).selectOption('overwrite');
    await press(dialog, 'Back');
    await dialog.getByRole('button', { name: 'Next', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toContainText('Step 3 of 5');
    await expect(dialog).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(dialog).toContainText('Step 3 of 5');

    await press(dialog, 'Back');
    await press(dialog, 'Back');
    await page.route('**/api/v1/system/tools?action=import-preview', (route) => route.fulfill({ status: 500, json: { error: 'No light' } }));
    await press(dialog, 'Next');
    await expect(dialog).toContainText('Step 2 of 5');
    await expect(dialog.getByRole('checkbox')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    await press(dialog, 'Cancel');

    expect(sent.filter((one) => one.to === 'tools?action=import-execute')).toEqual([]);
    expect(await holdings(instance)).toEqual(before);
  });

  test('an import that stopped partway is not called complete', async ({ page }) => {
    await openCard(page, 'import-export');
    const dialog = await toPreview(page);
    await press(dialog, 'Next');
    await page.route('**/api/v1/system/tools?action=import-execute', (route) =>
      route.fulfill({
        json: { success: false, imported: { tags: 3, characters: 0 }, skipped: {}, warnings: ['A page was blank', 'Import failed: The ink ran out'] },
      }),
    );
    await press(dialog, 'Import');
    await expect(dialog.getByRole('heading', { name: 'Import Failed' })).toBeVisible();
    await expect(dialog).toContainText('Import failed: The ink ran out');
    await expect(dialog).toContainText(/they remain:\s*tags\s*\+3/);
    await expect(dialog).toContainText('A page was blank');
    await expect(dialog.getByRole('heading', { name: 'Import Complete' })).toHaveCount(0);
    await press(dialog, 'Cancel');
  });
});
